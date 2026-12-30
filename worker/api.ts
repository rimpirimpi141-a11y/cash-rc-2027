import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { unlockUserInBotAfterVerify } from './bot';
import { maskDeviceHash, sha256Hex, verifyTelegramInitData } from './crypto';
import {
  ensureRuntimeSanity,
  getOrCreateDeviceSalt,
  getSettings,
  getUser,
  isUserDeviceVerified,
  logNewUserJoined,
  upsertUserProfile,
  verifyAndBindDevice,
  verifyUserForceChannels,
} from './db';
import {
  BOT_HANDLE,
  getAllowedOrigins,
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
          if (origin === new URL(c.req.url).origin) return origin;
        } catch {
          // ignore
        }
        return '';
      },
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'X-Telegram-Init-Data'],
      credentials: true,
    }),
  );

  api.use('*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    c.header('Pragma', 'no-cache');
  });

  api.get('/health', async (c) => {
    const sanity = await ensureRuntimeSanity(c.env.DB);
    return c.json({
      ok: sanity.ok,
      mode: 'device-verification-only',
      bot_handle: BOT_HANDLE,
      mini_app_url: getMiniAppUrl(c.env),
    });
  });

  /**
   * Step 1 & 2: Verify Telegram initData HMAC-SHA256 & confirm Force Channels are passed.
   * Does NOT credit money or expose wallet/stock/admin data.
   */
  api.post('/device/status', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { initData?: string };
    const initData = body.initData || c.req.header('X-Telegram-Init-Data') || '';
    const verified = await verifyTelegramInitData(initData, c.env.BOT_TOKEN);
    if (!verified.ok || !verified.user) {
      return c.json({ ok: false, error: verified.error || 'Open this verification gate from @cashrc2027app in Telegram.' }, 401);
    }

    await ensureRuntimeSanity(c.env.DB);

    const { user, isNew } = await upsertUserProfile(c.env.DB, {
      tg_id: verified.user.id,
      username: verified.user.username,
      first_name: verified.user.first_name,
    });
    if (isNew) await logNewUserJoined(c.env, user);

    if (user.is_banned) {
      return c.json({ ok: false, error: 'Account is suspended.' }, 403);
    }

    const botGate = await verifyUserForceChannels(c.env, user.tg_id, 'bot_start');
    const appGate = await verifyUserForceChannels(c.env, user.tg_id, 'app_open');
    const channelsPassed = botGate.passed && appGate.passed;

    const settings = await getSettings(c.env.DB);
    const alreadyVerified = await isUserDeviceVerified(c.env.DB, user, settings);

    return c.json({
      ok: true,
      channels_passed: channelsPassed,
      already_verified: alreadyVerified,
      device_epoch: settings.device_epoch,
      bot_handle: BOT_HANDLE,
      first_name: user.first_name || 'Member',
    });
  });

  /**
   * Step 3, 4 & 5: Compute salted device hash, evaluate emulator/clone/VPN heuristics,
   * bind in D1 device_bindings, set users.device_verified = 1 + device_epoch,
   * and unlock the main bot menu while deleting the temporary Verify Device button.
   */
  api.post('/device/verify', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { initData?: string } & DeviceSignals;
    const initData = body.initData || c.req.header('X-Telegram-Init-Data') || '';
    const verified = await verifyTelegramInitData(initData, c.env.BOT_TOKEN);
    if (!verified.ok || !verified.user) {
      return c.json({ ok: false, error: verified.error || 'Invalid Telegram authentication.' }, 401);
    }

    await ensureRuntimeSanity(c.env.DB);
    const user = await getUser(c.env.DB, verified.user.id);
    if (!user || user.is_banned) {
      return c.json({ ok: false, error: 'Start the bot with /start first.' }, 403);
    }

    const botGate = await verifyUserForceChannels(c.env, user.tg_id, 'bot_start');
    const appGate = await verifyUserForceChannels(c.env, user.tg_id, 'app_open');
    if (!botGate.passed || !appGate.passed) {
      return c.json(
        {
          ok: false,
          status: 'channels_missing',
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
          masked_device: result.maskedId || maskDeviceHash(saltedDeviceHash),
          error: result.error || 'Device verification blocked.',
        },
        403,
      );
    }

    // Sync verification status directly to Telegram chat: deletes temp Verify button & unlocks bot menu
    await unlockUserInBotAfterVerify(c.env, user.tg_id);

    return c.json({
      ok: true,
      status: result.status,
      masked_device: result.maskedId,
      device_epoch: result.epoch,
      bot_handle: BOT_HANDLE,
    });
  });

  // Block ALL non-verification routes on the Mini App API
  api.all('*', (c) =>
    c.json(
      {
        ok: false,
        error: 'This Mini App is strictly a one-time Device Verification gate. Use @cashrc2027app in Telegram for all actions.',
      },
      403,
    ),
  );

  return api;
}
