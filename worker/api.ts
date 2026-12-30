import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { isSafeExternalUrl, sha256Hex, verifyTelegramInitData } from './crypto';
import {
  checkBotAdminInChannel,
  claimDailyBonus,
  creditVerifiedSignupAndReferral,
  ensureRuntimeSanity,
  getBonusStatus,
  getChannelsWithCounts,
  getRcStockSummary,
  getRecentAuditLogs,
  getSettings,
  getUser,
  isAdminUser,
  logAudit,
  performHardReset,
  processBroadcastQueueTick,
  processInstantStockWithdrawal,
  redeemGiftcode,
  resolveAndSaveForceChannel,
  runDeepSelfTest,
  setSetting,
  upsertUserProfile,
  verifyAndBindDevice,
  verifyUserForceChannels,
} from './db';
import {
  BOT_HANDLE,
  getAllowedOrigins,
  getMiniAppUrl,
  getReferralLink,
  type Env,
  type ForceChannelRow,
  type ForceChannelStage,
  type WithdrawalRow,
} from './types';

type Variables = {
  tgId: number;
  isAdmin: boolean;
};

export function createApiRouter(): Hono<{ Bindings: Env; Variables: Variables }> {
  const api = new Hono<{ Bindings: Env; Variables: Variables }>();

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
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'X-Telegram-Init-Data'],
      credentials: true,
    }),
  );

  // Strict no-cache headers so Bot <-> Mini App balance and state stay synced instantly
  api.use('*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    c.header('Pragma', 'no-cache');
  });

  api.get('/health', async (c) => {
    const sanity = await ensureRuntimeSanity(c.env.DB);
    return c.json({
      ok: sanity.ok,
      missingTables: sanity.missingTables,
      runtime: 'cloudflare-workers-d1',
      bot_handle: BOT_HANDLE,
      mini_app_url: getMiniAppUrl(c.env),
    });
  });

  api.post('/auth/verify', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      initData?: string;
      deviceFingerprint?: string;
    };
    const initData = body.initData || c.req.header('X-Telegram-Init-Data') || '';
    const verified = await verifyTelegramInitData(initData, c.env.BOT_TOKEN);
    if (!verified.ok || !verified.user) {
      return c.json({ ok: false, error: verified.error || 'Invalid Telegram authentication' }, 401);
    }

    await ensureRuntimeSanity(c.env.DB);

    let referrerId: number | null = null;
    if (verified.startParam && verified.startParam.startsWith('ref_')) {
      const refNum = Number(verified.startParam.slice(4));
      if (Number.isSafeInteger(refNum) && refNum > 0 && refNum !== verified.user.id) {
        referrerId = refNum;
      }
    }

    const { user } = await upsertUserProfile(c.env.DB, {
      tg_id: verified.user.id,
      username: verified.user.username,
      first_name: verified.user.first_name,
      referrer_id: referrerId,
    });

    if (user.is_banned) {
      return c.json({ ok: false, error: 'Account is suspended' }, 403);
    }

    const channelGate = await verifyUserForceChannels(c.env, user.tg_id, 'app_open');

    let deviceStatus: { ok: boolean; status: string; error?: string } = {
      ok: Boolean(user.device_verified),
      status: user.device_verified ? 'verified' : 'pending',
    };

    if (channelGate.passed && body.deviceFingerprint && body.deviceFingerprint.trim().length >= 8) {
      const deviceHash = await sha256Hex(body.deviceFingerprint.trim());
      const uaHash = await sha256Hex(c.req.header('User-Agent') || 'unknown');
      deviceStatus = await verifyAndBindDevice(c.env, user.tg_id, deviceHash, uaHash);
      if (deviceStatus.ok) {
        await creditVerifiedSignupAndReferral(c.env, user.tg_id);
      }
    }

    const freshUser = (await getUser(c.env.DB, user.tg_id))!;
    const settings = await getSettings(c.env.DB);

    return c.json({
      ok: true,
      user: {
        tg_id: freshUser.tg_id,
        username: freshUser.username,
        first_name: freshUser.first_name,
        balance: freshUser.balance,
        pending_penalty: freshUser.pending_penalty,
        total_earned: freshUser.total_earned,
        total_withdrawn: freshUser.total_withdrawn,
        refer_count: freshUser.refer_count,
        device_verified: Boolean(freshUser.device_verified),
        survey_completed: Boolean(freshUser.survey_completed),
        refer_link: getReferralLink(freshUser.tg_id, c.env),
      },
      gate: {
        channels_passed: channelGate.passed,
        missing_channels: channelGate.missing.map((ch) => ({
          id: ch.id,
          chat_id: ch.chat_id,
          title: ch.title,
          invite_link: ch.invite_link,
          stage: ch.stage,
        })),
        device_verify_enabled: settings.device_verify_enabled,
        device_verified: deviceStatus.ok,
        device_status: deviceStatus.status,
        device_error: deviceStatus.error,
      },
    });
  });

  // Strict server-side initData HMAC-SHA256 verification for all protected routes
  api.use('/*', async (c, next) => {
    if (c.req.path.endsWith('/health') || c.req.path.endsWith('/auth/verify')) {
      return next();
    }
    const initData = c.req.header('X-Telegram-Init-Data') || '';
    const verified = await verifyTelegramInitData(initData, c.env.BOT_TOKEN);
    if (!verified.ok || !verified.user) {
      return c.json({ ok: false, error: verified.error || 'Unauthorized' }, 401);
    }
    const user = await getUser(c.env.DB, verified.user.id);
    if (user?.is_banned) {
      return c.json({ ok: false, error: 'Account suspended' }, 403);
    }
    c.set('tgId', verified.user.id);
    c.set('isAdmin', await isAdminUser(c.env, verified.user.id));
    return next();
  });

  api.get('/me', async (c) => {
    const tgId = c.get('tgId');
    const user = await getUser(c.env.DB, tgId);
    if (!user) return c.json({ ok: false, error: 'Not registered' }, 404);

    const settings = await getSettings(c.env.DB);
    const channelGate = await verifyUserForceChannels(c.env, tgId, 'app_open');
    const bonus = await getBonusStatus(c.env, tgId);

    const { results: withdrawals } = await c.env.DB
      .prepare('SELECT id, gross_amount, fee_amount, net_rc_value, rc_code, masked_code, status, created_at FROM withdrawals WHERE tg_id = ? ORDER BY id DESC LIMIT 30')
      .bind(tgId)
      .all<WithdrawalRow>();

    const survey = await c.env.DB
      .prepare('SELECT q1, q2, q3, q4, q5, completed_at FROM survey_responses WHERE tg_id = ?')
      .bind(tgId)
      .first();

    return c.json({
      ok: true,
      user: {
        tg_id: user.tg_id,
        username: user.username,
        first_name: user.first_name,
        balance: user.balance,
        pending_penalty: user.pending_penalty,
        total_earned: user.total_earned,
        total_withdrawn: user.total_withdrawn,
        refer_count: user.refer_count,
        device_verified: Boolean(user.device_verified),
        survey_completed: Boolean(user.survey_completed),
        joined_at: user.joined_at,
        refer_link: getReferralLink(user.tg_id, c.env),
      },
      config: {
        signup_bonus: settings.signup_bonus,
        refer_bonus: settings.refer_bonus,
        bonus_amount: settings.bonus_amount,
        bonus_cooldown_hours: settings.bonus_cooldown_hours,
        min_withdraw: settings.min_withdraw,
        withdraw_amount: settings.withdraw_amount,
        net_rc_value: settings.net_rc_value,
        leave_penalty: settings.leave_penalty,
        leave_window_hours: settings.leave_window_hours,
        device_verify_enabled: settings.device_verify_enabled,
        total_funds: settings.total_funds,
        maintenance_mode: settings.maintenance_mode,
        bot_handle: BOT_HANDLE,
      },
      bonus,
      gate: {
        channels_passed: channelGate.passed,
        missing_channels: channelGate.missing.map((ch) => ({
          id: ch.id,
          chat_id: ch.chat_id,
          title: ch.title,
          invite_link: ch.invite_link,
          stage: ch.stage,
        })),
        device_verified: !settings.device_verify_enabled || Boolean(user.device_verified),
      },
      survey: survey || null,
      withdrawals: withdrawals || [],
    });
  });

  api.post('/channels/verify', async (c) => {
    const gate = await verifyUserForceChannels(c.env, c.get('tgId'), 'app_open');
    return c.json({ ok: true, passed: gate.passed, missing_channels: gate.missing, disabled_count: gate.disabledCount });
  });

  api.post('/bonus/claim', async (c) => {
    const tgId = c.get('tgId');
    const gate = await verifyUserForceChannels(c.env, tgId, 'app_open');
    if (!gate.passed) return c.json({ ok: false, error: 'Join all required channels first' }, 403);
    const res = await claimDailyBonus(c.env, tgId);
    if (!res.ok) return c.json(res, 400);
    return c.json(res);
  });

  api.post('/survey', async (c) => {
    const tgId = c.get('tgId');
    const body = (await c.req.json().catch(() => ({}))) as Record<string, string>;
    const clean = (v?: string) => String(v || '').trim().slice(0, 240);
    const now = Date.now();
    await c.env.DB.batch([
      c.env.DB
        .prepare(
          `INSERT INTO survey_responses (tg_id, q1, q2, q3, q4, q5, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(tg_id) DO UPDATE SET q1=excluded.q1, q2=excluded.q2, q3=excluded.q3, q4=excluded.q4, q5=excluded.q5, completed_at=excluded.completed_at`,
        )
        .bind(tgId, clean(body.q1), clean(body.q2), clean(body.q3), clean(body.q4), clean(body.q5), now),
      c.env.DB.prepare('UPDATE users SET survey_completed = 1, updated_at = ? WHERE tg_id = ?').bind(now, tgId),
    ]);
    await logAudit(c.env.DB, 'survey_completed', tgId, {});
    return c.json({ ok: true });
  });

  api.post('/withdraw', async (c) => {
    const tgId = c.get('tgId');
    const gate = await verifyUserForceChannels(c.env, tgId, 'app_open');
    if (!gate.passed) return c.json({ ok: false, error: 'Complete required channel joins first' }, 403);
    const res = await processInstantStockWithdrawal(c.env, tgId, { sendBotReceipt: true });
    if (!res.ok) return c.json(res, 400);
    return c.json(res);
  });

  api.post('/giftcode/redeem', async (c) => {
    const tgId = c.get('tgId');
    const gate = await verifyUserForceChannels(c.env, tgId, 'app_open');
    if (!gate.passed) return c.json({ ok: false, error: 'Complete required channel joins first' }, 403);
    const body = (await c.req.json().catch(() => ({}))) as { code?: string };
    const res = await redeemGiftcode(c.env, tgId, body.code || '');
    if (!res.ok) return c.json(res, 400);
    return c.json(res);
  });

  api.get('/refer', async (c) => {
    const tgId = c.get('tgId');
    const user = await getUser(c.env.DB, tgId);
    const settings = await getSettings(c.env.DB);
    const { results: referrals } = await c.env.DB
      .prepare('SELECT tg_id, first_name, username, joined_at, device_verified FROM users WHERE referrer_id = ? ORDER BY joined_at DESC LIMIT 25')
      .bind(tgId)
      .all();
    return c.json({
      ok: true,
      refer_link: getReferralLink(tgId, c.env),
      refer_count: user?.refer_count ?? 0,
      refer_bonus: settings.refer_bonus,
      leave_penalty: settings.leave_penalty,
      leave_window_hours: settings.leave_window_hours,
      referrals: referrals || [],
    });
  });

  api.get('/leaderboard', async (c) => {
    const { results } = await c.env.DB
      .prepare('SELECT tg_id, first_name, username, refer_count, total_earned FROM users WHERE is_banned = 0 ORDER BY refer_count DESC, total_earned DESC LIMIT 20')
      .all();
    return c.json({ ok: true, leaderboard: results || [] });
  });

  api.get('/stats', async (c) => {
    const settings = await getSettings(c.env.DB);
    const row = await c.env.DB
      .prepare('SELECT (SELECT COUNT(*) FROM users) AS total_users, (SELECT COUNT(*) FROM withdrawals) AS total_withdrawals')
      .first<{ total_users: number; total_withdrawals: number }>();
    return c.json({
      ok: true,
      total_users: row?.total_users ?? 0,
      total_withdrawals: row?.total_withdrawals ?? 0,
      total_funds: settings.total_funds,
      withdraw_amount: settings.withdraw_amount,
    });
  });

  // Strict server-side admin-only API routes (never surfaced inside Mini App UI)
  api.use('/admin/*', async (c, next) => {
    if (!c.get('isAdmin')) return c.json({ ok: false, error: 'Admin privileges required' }, 403);
    return next();
  });

  api.get('/admin/overview', async (c) => {
    const settings = await getSettings(c.env.DB);
    const stock = await getRcStockSummary(c.env.DB);
    const metrics = await c.env.DB
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM users) AS total_users,
          (SELECT COUNT(*) FROM users WHERE device_verified = 1) AS verified_users,
          (SELECT COUNT(*) FROM users WHERE is_banned = 1) AS banned_users,
          (SELECT COUNT(*) FROM withdrawals WHERE status IN ('completed', 'approved')) AS completed_withdrawals,
          (SELECT COUNT(*) FROM device_bindings WHERE flagged = 1) AS flagged_devices`,
      )
      .first();
    return c.json({ ok: true, settings, metrics, stock });
  });

  api.get('/admin/stock', async (c) => {
    return c.json({ ok: true, stock: await getRcStockSummary(c.env.DB) });
  });

  api.post('/admin/stock', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { codes?: string[]; denomination?: number };
    const settings = await getSettings(c.env.DB);
    const denom = Math.max(1, Math.floor(Number(body.denomination || settings.net_rc_value || 10)));
    const rawCodes = Array.isArray(body.codes) ? body.codes : [];
    let inserted = 0;
    for (const raw of rawCodes) {
      const code = String(raw || '').trim();
      if (code.length < 6) continue;
      const r = await c.env.DB
        .prepare("INSERT OR IGNORE INTO rc_stock (code, denomination, status) VALUES (?, ?, 'unused')")
        .bind(code, denom)
        .run();
      if ((r.meta.changes ?? 0) > 0) inserted++;
    }
    return c.json({ ok: true, inserted, stock: await getRcStockSummary(c.env.DB) });
  });

  api.get('/admin/channels', async (c) => {
    return c.json({ ok: true, channels: await getChannelsWithCounts(c.env.DB) });
  });

  api.post('/admin/channels', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      input?: string;
      chat_id?: string;
      title?: string;
      invite_link?: string;
      stage?: ForceChannelStage;
    };
    const stage: ForceChannelStage = body.stage === 'app_open' ? 'app_open' : 'bot_start';
    const raw = (body.input || body.chat_id || '').trim();
    const res = await resolveAndSaveForceChannel(c.env, raw, stage, {
      inviteLinkOverride: body.invite_link && isSafeExternalUrl(body.invite_link) ? body.invite_link : undefined,
      titleOverride: body.title,
    });
    if (!res.ok) return c.json(res, 400);
    return c.json({ ok: true, channel: res.channel, channels: await getChannelsWithCounts(c.env.DB) });
  });

  api.post('/admin/channels/sync', async (c) => {
    const { results } = await c.env.DB.prepare('SELECT * FROM force_channels WHERE is_active = 1').all<ForceChannelRow>();
    let healthy = 0;
    let disabled = 0;
    for (const ch of results || []) {
      if ((await checkBotAdminInChannel(c.env, ch)).isAdmin) healthy++;
      else disabled++;
    }
    return c.json({ ok: true, healthy, disabled });
  });

  api.post('/admin/settings', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const allowed = [
      'logs_channel_id',
      'total_funds',
      'signup_bonus',
      'refer_bonus',
      'bonus_amount',
      'bonus_cooldown_hours',
      'min_withdraw',
      'withdraw_amount',
      'withdraw_fee',
      'net_rc_value',
      'leave_penalty',
      'leave_window_hours',
      'device_verify_enabled',
      'maintenance_mode',
    ];
    for (const key of allowed) {
      if (key in body) {
        const val = typeof body[key] === 'boolean' ? (body[key] ? '1' : '0') : String(body[key] ?? '');
        await setSetting(c.env.DB, key, val.trim());
      }
    }
    await logAudit(c.env.DB, 'admin_settings_updated', c.get('tgId'), { keys: Object.keys(body).filter((k) => allowed.includes(k)) });
    return c.json({ ok: true, settings: await getSettings(c.env.DB) });
  });

  api.post('/admin/reset', async (c) => {
    await performHardReset(c.env, c.get('tgId'));
    return c.json({ ok: true });
  });

  api.post('/admin/broadcast/tick', async (c) => {
    return c.json({ ok: true, ...(await processBroadcastQueueTick(c.env)) });
  });

  api.post('/admin/self-test', async (c) => {
    return c.json(await runDeepSelfTest(c.env));
  });

  api.get('/admin/logs', async (c) => {
    return c.json({ ok: true, logs: await getRecentAuditLogs(c.env.DB, 50) });
  });

  return api;
}
