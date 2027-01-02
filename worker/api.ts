import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { runInBackground, runWithWaitUntil } from './bg';
import { unlockUserInBotAfterVerify } from './bot';
import { maskDeviceHash, redactSensitive, sha256Hex, verifyTelegramInitData } from './crypto';
import {
  ensureRuntimeSanity,
  getForceChannelDiagnostics,
  getOrCreateDeviceSalt,
  getSettings,
  getUser,
  isAdminUser,
  isUserDeviceVerified,
  logNewUserJoined,
  upsertUserProfile,
  verifyAndBindDevice,
  verifyUserForceChannels,
} from './db';
import { checkRateLimit, getClientIp } from './ratelimit';
import {
  BOT_HANDLE,
  getAllowedOrigins,
  getBotDeepLink,
  getBotUsername,
  getMiniAppUrl,
  type Env,
} from './types';

interface DeviceSignals {
  fingerprint?: string;
  webdriver?: boolean;
  renderer?: string;
  timezone?: string;
  languagesCount?: number;
  touchPoints?: number;
  emulatorHint?: boolean;
}

function evaluateDeviceRisk(
  userAgent: string,
  signals: DeviceSignals,
): string | undefined {
  const ua = userAgent.toLowerCase();
  const renderer = (signals.renderer || '').toLowerCase();

  if (signals.webdriver === true) {
    return 'Automated browser / webdriver detected';
  }
  if (signals.emulatorHint === true) {
    return 'Emulator environment heuristic triggered';
  }
  if (/bluestacks|noxplayer|genymotion|memu|ldplayer|android sdk built for x86|vbox86/.test(ua)) {
    return 'Emulator signature detected in User-Agent';
  }
  if (/swiftshader|llvmpipe|software rasterizer|bluestacks|vmware|virtualbox/.test(renderer)) {
    return 'Virtual/emulator graphics driver detected';
  }
  if (/headlesschrome|phantomjs|puppeteer|playwright/.test(ua)) {
    return 'Headless clone environment detected';
  }
  return undefined;
}

function extractInitData(c: { req: { header: (name: string) => string | undefined } }, bodyInitData?: string): string {
  const raw = (bodyInitData || c.req.header('X-Telegram-Init-Data') || '').trim();
  return raw.replace(/^[?#]+/, '');
}

/**
 * STRICTLY DEVICE-VERIFICATION-ONLY Mini App API.
 * All wallet, payout, bonus, gift code, survey, and Admin endpoints have been removed
 * so the Mini App cannot credit balances, approve payouts, or mutate user money.
 */
export function createApiRouter(): Hono<{ Bindings: Env }> {
  const api = new Hono<{ Bindings: Env }>();

  api.use(
    '*',
    cors({
      origin: (origin, c) => {
        if (!origin) return '';
        const allowed = getAllowedOrigins(c.env);
        if (allowed.includes(origin)) return origin;
        try {
          const parsed = new URL(origin);
          if (origin === new URL(c.req.url).origin) return origin;
          if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.run.app')) return origin;
        } catch {
          // ignore
        }
        return '';
      },
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'X-Telegram-Init-Data', 'Cache-Control', 'Pragma'],
      credentials: true,
    }),
  );

  api.use('*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    c.header('Pragma', 'no-cache');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
  });

  api.onError((err, c) => {
    console.error('[api] Unhandled error:', redactSensitive(err));
    return c.json({ ok: false, error: 'Verification service temporarily unavailable.' }, 500);
  });

  api.get('/health', async (c) => {
    const sanity = await ensureRuntimeSanity(c.env.DB);
    const botLink = getBotDeepLink(c.env);
    return c.json({
      ok: sanity.ok,
      mode: 'device-verification-only',
      bot_handle: BOT_HANDLE,
      bot_username: getBotUsername(c.env),
      bot_link: botLink,
      referral_base: `${botLink}?start=ref_`,
      mini_app_url: getMiniAppUrl(c.env),
    });
  });

  /**
   * Step 1 & 2: Verify Telegram initData HMAC-SHA256 & confirm Force Channels are passed.
   * Does NOT credit money or expose wallet/stock/admin data.
   */
  api.post('/device/status', async (c) => {
    const ip = getClientIp(c.req.raw.headers);
    const rl = checkRateLimit(`dev_status:${ip}`, 25, 60_000);
    if (!rl.allowed) {
      c.header('Retry-After', String(rl.retryAfterSec));
      return c.json({ ok: false, status: 'rate_limited', error: 'Too many status checks. Please retry shortly.' }, 429);
    }

    const botLink = getBotDeepLink(c.env);
    const body = (await c.req.json().catch(() => ({}))) as { initData?: string };
    const initData = extractInitData(c, body.initData);

    if (!initData) {
      return c.json(
        {
          ok: false,
          status: 'missing_init_data',
          bot_handle: BOT_HANDLE,
          bot_link: botLink,
          error: `Open this verification gate from ${BOT_HANDLE} in Telegram.`,
        },
        401,
      );
    }

    if (!c.env.BOT_TOKEN || !c.env.BOT_TOKEN.trim()) {
      return c.json(
        {
          ok: false,
          status: 'missing_bot_token',
          bot_handle: BOT_HANDLE,
          bot_link: botLink,
          error: 'Verification service is missing BOT_TOKEN in Cloudflare settings.',
        },
        503,
      );
    }

    const verified = await verifyTelegramInitData(initData, c.env.BOT_TOKEN);
    if (!verified.ok || !verified.user) {
      return c.json(
        {
          ok: false,
          status: 'invalid_init_data',
          bot_handle: BOT_HANDLE,
          bot_link: botLink,
          error: verified.error || 'Telegram session could not be verified. Reopen from the bot.',
        },
        401,
      );
    }

    await ensureRuntimeSanity(c.env.DB);

    const { user, isNew } = await upsertUserProfile(c.env.DB, {
      tg_id: verified.user.id,
      username: verified.user.username,
      first_name: verified.user.first_name,
    });
    if (isNew) {
      let waitUntil: ((p: Promise<unknown>) => void) | undefined;
      try {
        const execCtx = c.executionCtx;
        if (execCtx && typeof execCtx.waitUntil === 'function') {
          waitUntil = execCtx.waitUntil.bind(execCtx);
        }
      } catch {
        waitUntil = undefined;
      }
      await runWithWaitUntil(waitUntil, async () => {
        runInBackground(logNewUserJoined(c.env, user), `api_new_user_log:${user.tg_id}`);
      });
    }

    if (user.is_banned) {
      return c.json(
        { ok: false, status: 'banned', bot_handle: BOT_HANDLE, bot_link: botLink, error: 'Account is suspended.' },
        403,
      );
    }

    const adminBypass = await isAdminUser(c.env, user.tg_id);
    const settings = await getSettings(c.env.DB);
    if (adminBypass) {
      return c.json({
        ok: true,
        channels_passed: true,
        already_verified: true,
        admin_bypass: true,
        device_epoch: settings.device_epoch,
        bot_handle: BOT_HANDLE,
        bot_link: botLink,
        first_name: user.first_name || 'Admin',
      });
    }

    const botGate = await verifyUserForceChannels(c.env, user.tg_id, 'bot_start');
    const appGate = await verifyUserForceChannels(c.env, user.tg_id, 'app_open');
    const channelsPassed = botGate.passed && appGate.passed;

    const alreadyVerified = await isUserDeviceVerified(c.env.DB, user, settings, false);

    return c.json({
      ok: true,
      channels_passed: channelsPassed,
      already_verified: alreadyVerified,
      admin_bypass: false,
      device_epoch: settings.device_epoch,
      bot_handle: BOT_HANDLE,
      bot_link: botLink,
      first_name: user.first_name || 'Member',
    });
  });

  /**
   * Step 3, 4 & 5: Compute salted device hash, evaluate emulator/clone/VPN heuristics,
   * bind in D1 device_bindings, set users.device_verified = 1 + device_epoch,
   * and unlock the main bot menu while deleting the temporary Verify Device button.
   */
  api.post('/device/verify', async (c) => {
    const ip = getClientIp(c.req.raw.headers);
    const rl = checkRateLimit(`dev_verify:${ip}`, 15, 60_000);
    if (!rl.allowed) {
      c.header('Retry-After', String(rl.retryAfterSec));
      return c.json({ ok: false, status: 'rate_limited', error: 'Too many verification attempts. Wait a minute and retry.' }, 429);
    }

    const botLink = getBotDeepLink(c.env);
    const body = (await c.req.json().catch(() => ({}))) as { initData?: string } & DeviceSignals;
    const initData = extractInitData(c, body.initData);

    if (!initData) {
      return c.json(
        {
          ok: false,
          status: 'missing_init_data',
          bot_handle: BOT_HANDLE,
          bot_link: botLink,
          error: `Open this verification gate from ${BOT_HANDLE} in Telegram.`,
        },
        401,
      );
    }

    if (!c.env.BOT_TOKEN || !c.env.BOT_TOKEN.trim()) {
      return c.json(
        {
          ok: false,
          status: 'missing_bot_token',
          bot_handle: BOT_HANDLE,
          bot_link: botLink,
          error: 'Verification service is missing BOT_TOKEN in Cloudflare settings.',
        },
        503,
      );
    }

    const verified = await verifyTelegramInitData(initData, c.env.BOT_TOKEN);
    if (!verified.ok || !verified.user) {
      return c.json(
        {
          ok: false,
          status: 'invalid_init_data',
          bot_handle: BOT_HANDLE,
          bot_link: botLink,
          error: verified.error || 'Invalid Telegram authentication.',
        },
        401,
      );
    }

    await ensureRuntimeSanity(c.env.DB);
    const isAdmin = await isAdminUser(c.env, verified.user.id);
    let user = await getUser(c.env.DB, verified.user.id);
    if (isAdmin && !user) {
      const upserted = await upsertUserProfile(c.env.DB, {
        tg_id: verified.user.id,
        username: verified.user.username,
        first_name: verified.user.first_name,
      });
      user = upserted.user;
    }

    if (!user || (!isAdmin && user.is_banned)) {
      return c.json(
        { ok: false, status: 'not_registered', bot_handle: BOT_HANDLE, bot_link: botLink, error: 'Start the bot with /start first.' },
        403,
      );
    }

    // Admin bypass: primary admin 8838351233 & DB admins are never locked out by device_bindings or heuristics
    if (isAdmin) {
      const settings = await getSettings(c.env.DB);
      await verifyAndBindDevice(c.env, user.tg_id, 'admin-bypass', 'admin-bypass');
      await unlockUserInBotAfterVerify(c.env, user.tg_id);
      return c.json({
        ok: true,
        status: 'bypassed',
        admin_bypass: true,
        device_epoch: settings.device_epoch,
        bot_handle: BOT_HANDLE,
        bot_link: botLink,
      });
    }

    const botGate = await verifyUserForceChannels(c.env, user.tg_id, 'bot_start');
    const appGate = await verifyUserForceChannels(c.env, user.tg_id, 'app_open');
    if (!botGate.passed || !appGate.passed) {
      return c.json(
        {
          ok: false,
          status: 'channels_missing',
          bot_handle: BOT_HANDLE,
          bot_link: botLink,
          error: 'Please return to the bot and join all required channels before verifying your device.',
        },
        403,
      );
    }

    const rawFp = String(body.fingerprint || '').trim();
    if (rawFp.length < 10) {
      return c.json({ ok: false, error: 'Missing device hardware signals.' }, 400);
    }

    const userAgent = c.req.header('User-Agent') || 'unknown';
    const salt = await getOrCreateDeviceSalt(c.env.DB);
    const saltedDeviceHash = await sha256Hex(`${salt}|${rawFp}`);
    const uaHash = await sha256Hex(`${salt}|${userAgent}`);

    const flaggedReason = evaluateDeviceRisk(userAgent, body);
    const result = await verifyAndBindDevice(
      c.env,
      user.tg_id,
      saltedDeviceHash,
      uaHash,
      flaggedReason ? { flaggedReason } : undefined,
    );

    if (!result.ok) {
      return c.json(
        {
          ok: false,
          status: result.status,
          bot_handle: BOT_HANDLE,
          bot_link: botLink,
          masked_device: result.maskedId || maskDeviceHash(saltedDeviceHash),
          error: result.error || 'Device verification blocked.',
        },
        403,
      );
    }

    // Sync verification status directly to Telegram chat: deletes temp Verify button, credits one-time bonus & unlocks bot menu
    await unlockUserInBotAfterVerify(c.env, user.tg_id);

    return c.json({
      ok: true,
      status: result.status,
      masked_device: result.maskedId,
      device_epoch: result.epoch,
      bot_handle: BOT_HANDLE,
      bot_link: botLink,
    });
  });

  // Strictly server-authenticated admin-only gate diagnostic (HMAC-SHA256 initData + isAdminUser)
  api.post('/admin/debug-gate', async (c) => {
    const ip = getClientIp(c.req.raw.headers);
    const rl = checkRateLimit(`adm_dbg:${ip}`, 15, 60_000);
    if (!rl.allowed) {
      c.header('Retry-After', String(rl.retryAfterSec));
      return c.json({ ok: false, error: 'Too many diagnostic requests.' }, 429);
    }

    const body = (await c.req.json().catch(() => ({}))) as { initData?: string; target_user_id?: number };
    const initData = extractInitData(c, body.initData);
    if (!initData) {
      return c.json({ ok: false, error: 'Missing Telegram initData.' }, 401);
    }
    if (!c.env.BOT_TOKEN || !c.env.BOT_TOKEN.trim()) {
      return c.json({ ok: false, error: 'Missing BOT_TOKEN.' }, 503);
    }

    const verified = await verifyTelegramInitData(initData, c.env.BOT_TOKEN);
    if (!verified.ok || !verified.user) {
      return c.json({ ok: false, error: 'Invalid Telegram initData signature.' }, 401);
    }

    const adminOk = await isAdminUser(c.env, verified.user.id);
    if (!adminOk) {
      return c.json({ ok: false, error: 'Admin access required.' }, 403);
    }

    await ensureRuntimeSanity(c.env.DB);
    const targetId =
      typeof body.target_user_id === 'number' && Number.isSafeInteger(body.target_user_id) && body.target_user_id > 0
        ? body.target_user_id
        : verified.user.id;
    const diagnostics = await getForceChannelDiagnostics(c.env, targetId);
    return c.json({ ok: true, bot_handle: BOT_HANDLE, diagnostics });
  });

  // Block ALL non-verification routes on the Mini App API
  api.all('*', (c) =>
    c.json(
      {
        ok: false,
        bot_handle: BOT_HANDLE,
        bot_link: getBotDeepLink(c.env),
        error: `This Mini App is strictly a one-time Device Verification gate. Use ${BOT_HANDLE} in Telegram for all actions.`,
      },
      403,
    ),
  );

  return api;
}
