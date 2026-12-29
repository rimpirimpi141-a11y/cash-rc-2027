import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { isSafeExternalUrl, sha256Hex, verifyTelegramInitData } from './crypto';
import {
  checkBotAdminInChannel,
  creditVerifiedSignupAndReferral,
  ensureRuntimeSanity,
  executeAtomicWithdrawal,
  getActiveChannels,
  getRecentAuditLogs,
  getSettings,
  getUser,
  logAudit,
  processBroadcastQueueTick,
  redeemGiftcode,
  runDeepSelfTest,
  setSetting,
  upsertUserProfile,
  verifyAndBindDevice,
  verifyUserForceChannels,
} from './db';
import { getAllowedOrigins, getMiniAppUrl, isAdminId, type Env, type ForceChannelRow, type ForceChannelStage, type WithdrawalRow } from './types';

type Variables = {
  tgId: number;
  isAdmin: boolean;
};

export function createApiRouter(): Hono<{ Bindings: Env; Variables: Variables }> {
  const api = new Hono<{ Bindings: Env; Variables: Variables }>();

  api.use('*', cors({
    origin: (origin, c) => {
      if (!origin) return '';
      const allowed = getAllowedOrigins(c.env);
      if (allowed.includes(origin)) return origin;
      // Allow same-origin requests served directly from the Worker domain
      try {
        const reqOrigin = new URL(c.req.url).origin;
        if (origin === reqOrigin) return origin;
      } catch {
        // Ignore URL parse error
      }
      return '';
    },
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'X-Telegram-Init-Data'],
    credentials: true,
  }));

  // Public health check
  api.get('/health', async (c) => {
    const sanity = await ensureRuntimeSanity(c.env.DB);
    return c.json({
      ok: sanity.ok,
      missingTables: sanity.missingTables,
      runtime: 'cloudflare-workers-d1',
      mini_app_url: getMiniAppUrl(c.env),
    });
  });

  // Authenticate & verify initData + app_open channels + device fingerprint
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
        is_admin: isAdminId(freshUser.tg_id, c.env),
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

  // Auth middleware for all protected user & admin routes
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
    c.set('isAdmin', isAdminId(verified.user.id, c.env));
    return next();
  });

  // Full user state + masked withdrawal history (tax/fee hidden until withdrawal placed!)
  api.get('/me', async (c) => {
    const tgId = c.get('tgId');
    const user = await getUser(c.env.DB, tgId);
    if (!user) return c.json({ ok: false, error: 'Not registered' }, 404);

    const settings = await getSettings(c.env.DB);
    const channelGate = await verifyUserForceChannels(c.env, tgId, 'app_open');

    const { results: withdrawals } = await c.env.DB
      .prepare('SELECT id, gross_amount, fee_amount, net_rc_value, rc_code, masked_code, status, created_at FROM withdrawals WHERE tg_id = ? ORDER BY id DESC LIMIT 30')
      .bind(tgId)
      .all<WithdrawalRow>();

    const survey = await c.env.DB
      .prepare('SELECT q1, q2, q3, q4, q5, completed_at FROM survey_responses WHERE tg_id = ?')
      .bind(tgId)
      .first();

    const botUsername = c.env.BOT_USERNAME || 'CashRC2027Bot';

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
        is_admin: c.get('isAdmin'),
        refer_link: `https://t.me/${botUsername}?start=ref_${user.tg_id}`,
      },
      config: {
        signup_bonus: settings.signup_bonus,
        refer_bonus: settings.refer_bonus,
        min_withdraw: settings.min_withdraw,
        leave_penalty: settings.leave_penalty,
        leave_window_hours: settings.leave_window_hours,
        device_verify_enabled: settings.device_verify_enabled,
        total_funds: settings.total_funds,
        maintenance_mode: settings.maintenance_mode,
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
        device_verified: !settings.device_verify_enabled || Boolean(user.device_verified),
      },
      survey: survey || null,
      withdrawals: withdrawals || [],
    });
  });

  api.post('/channels/verify', async (c) => {
    const tgId = c.get('tgId');
    const gate = await verifyUserForceChannels(c.env, tgId, 'app_open');
    return c.json({
      ok: true,
      passed: gate.passed,
      missing_channels: gate.missing,
      disabled_count: gate.disabledCount,
    });
  });

  api.post('/survey', async (c) => {
    const tgId = c.get('tgId');
    const body = (await c.req.json().catch(() => ({}))) as {
      q1?: string; q2?: string; q3?: string; q4?: string; q5?: string;
    };
    const sanitize = (v?: string) => (v || '').trim().slice(0, 240);
    const now = Date.now();
    await c.env.DB.batch([
      c.env.DB
        .prepare(
          `INSERT INTO survey_responses (tg_id, q1, q2, q3, q4, q5, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(tg_id) DO UPDATE SET q1=excluded.q1, q2=excluded.q2, q3=excluded.q3, q4=excluded.q4, q5=excluded.q5, completed_at=excluded.completed_at`,
        )
        .bind(tgId, sanitize(body.q1), sanitize(body.q2), sanitize(body.q3), sanitize(body.q4), sanitize(body.q5), now),
      c.env.DB
        .prepare('UPDATE users SET survey_completed = 1, updated_at = ? WHERE tg_id = ?')
        .bind(now, tgId),
    ]);
    await logAudit(c.env.DB, 'survey_completed', tgId, {});
    return c.json({ ok: true });
  });

  api.post('/withdraw', async (c) => {
    const tgId = c.get('tgId');
    const gate = await verifyUserForceChannels(c.env, tgId, 'app_open');
    if (!gate.passed) {
      return c.json({ ok: false, error: 'Complete required channel joins first' }, 403);
    }
    const res = await executeAtomicWithdrawal(c.env, tgId);
    if (!res.ok) return c.json(res, 400);
    return c.json(res);
  });

  api.post('/giftcode/redeem', async (c) => {
    const tgId = c.get('tgId');
    const gate = await verifyUserForceChannels(c.env, tgId, 'app_open');
    if (!gate.passed) {
      return c.json({ ok: false, error: 'Complete required channel joins first' }, 403);
    }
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
    const botUsername = c.env.BOT_USERNAME || 'CashRC2027Bot';
    return c.json({
      ok: true,
      refer_link: `https://t.me/${botUsername}?start=ref_${tgId}`,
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
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM users) AS total_users,
          (SELECT COUNT(*) FROM withdrawals) AS total_withdrawals`,
      )
      .first<{ total_users: number; total_withdrawals: number }>();
    return c.json({
      ok: true,
      total_users: row?.total_users ?? 0,
      total_withdrawals: row?.total_withdrawals ?? 0,
      total_funds: settings.total_funds,
    });
  });

  // ==================== ADMIN ENDPOINTS ====================
  api.use('/admin/*', async (c, next) => {
    if (!c.get('isAdmin')) {
      return c.json({ ok: false, error: 'Admin privileges required' }, 403);
    }
    return next();
  });

  api.get('/admin/overview', async (c) => {
    const settings = await getSettings(c.env.DB);
    const metrics = await c.env.DB
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM users) AS total_users,
          (SELECT COUNT(*) FROM users WHERE device_verified = 1) AS verified_users,
          (SELECT COUNT(*) FROM users WHERE is_banned = 1) AS banned_users,
          (SELECT COUNT(*) FROM rc_stock WHERE status = 'unused') AS stock_unused,
          (SELECT COUNT(*) FROM rc_stock WHERE status = 'claimed') AS stock_claimed,
          (SELECT COUNT(*) FROM withdrawals) AS total_withdrawals,
          (SELECT COALESCE(SUM(gross_amount), 0) FROM withdrawals) AS total_gross_withdrawn,
          (SELECT COUNT(*) FROM device_bindings WHERE flagged = 1) AS flagged_devices`,
      )
      .first();

    return c.json({ ok: true, settings, metrics });
  });

  api.post('/admin/settings', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const allowed = ['logs_channel_id', 'total_funds', 'device_verify_enabled', 'maintenance_mode'];
    for (const key of allowed) {
      if (key in body) {
        const val = typeof body[key] === 'boolean' ? (body[key] ? '1' : '0') : String(body[key] ?? '');
        await setSetting(c.env.DB, key, val.trim());
      }
    }
    await logAudit(c.env.DB, 'admin_settings_updated', c.get('tgId'), { keys: Object.keys(body).filter((k) => allowed.includes(k)) });
    return c.json({ ok: true, settings: await getSettings(c.env.DB) });
  });

  api.get('/admin/channels', async (c) => {
    const { results } = await c.env.DB.prepare('SELECT * FROM force_channels ORDER BY stage ASC, id ASC').all<ForceChannelRow>();
    return c.json({ ok: true, channels: results || [] });
  });

  api.post('/admin/channels', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      chat_id?: string; title?: string; invite_link?: string; stage?: ForceChannelStage; is_active?: boolean;
    };
    const chat_id = (body.chat_id || '').trim();
    const title = (body.title || '').trim();
    const invite_link = (body.invite_link || '').trim();
    const stage: ForceChannelStage = body.stage === 'app_open' ? 'app_open' : 'bot_start';
    if (!chat_id || !title || !isSafeExternalUrl(invite_link)) {
      return c.json({ ok: false, error: 'Provide valid chat_id, title, and https/tg invite_link' }, 400);
    }
    await c.env.DB
      .prepare(
        `INSERT INTO force_channels (chat_id, title, invite_link, stage, is_active, bot_is_admin, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(chat_id) DO UPDATE SET title=excluded.title, invite_link=excluded.invite_link, stage=excluded.stage, is_active=excluded.is_active`,
      )
      .bind(chat_id, title, invite_link, stage, body.is_active === false ? 0 : 1, Date.now())
      .run();
    const { results } = await c.env.DB.prepare('SELECT * FROM force_channels ORDER BY stage, id').all<ForceChannelRow>();
    return c.json({ ok: true, channels: results || [] });
  });

  api.delete('/admin/channels/:id', async (c) => {
    const id = Number(c.req.param('id'));
    await c.env.DB.prepare('DELETE FROM force_channels WHERE id = ?').bind(id).run();
    return c.json({ ok: true });
  });

  api.post('/admin/channels/sync', async (c) => {
    const { results } = await c.env.DB.prepare('SELECT * FROM force_channels WHERE is_active = 1').all<ForceChannelRow>();
    let healthy = 0;
    let disabled = 0;
    for (const ch of results || []) {
      const check = await checkBotAdminInChannel(c.env, ch);
      if (check.isAdmin) healthy++;
      else disabled++;
    }
    return c.json({ ok: true, healthy, disabled });
  });

  api.get('/admin/rc-stock', async (c) => {
    const { results } = await c.env.DB.prepare('SELECT * FROM rc_stock ORDER BY id DESC LIMIT 100').all();
    return c.json({ ok: true, stock: results || [] });
  });

  api.post('/admin/rc-stock', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { codesText?: string; denomination?: number };
    const settings = await getSettings(c.env.DB);
    const denom = Number(body.denomination) || settings.net_rc_value;
    const lines = (body.codesText || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 6);
    let inserted = 0;
    for (const code of lines) {
      const r = await c.env.DB
        .prepare("INSERT OR IGNORE INTO rc_stock (code, denomination, status) VALUES (?, ?, 'unused')")
        .bind(code, denom)
        .run();
      if ((r.meta.changes ?? 0) > 0) inserted++;
    }
    return c.json({ ok: true, inserted, skipped: lines.length - inserted });
  });

  api.get('/admin/giftcodes', async (c) => {
    const { results } = await c.env.DB.prepare('SELECT * FROM giftcodes ORDER BY code ASC').all();
    return c.json({ ok: true, giftcodes: results || [] });
  });

  api.post('/admin/giftcodes', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      code?: string; reward_amount?: number; max_claims?: number; expires_at?: number | null;
    };
    const code = (body.code || '').trim().toUpperCase();
    const reward = Math.floor(Number(body.reward_amount));
    const maxClaims = Math.max(1, Math.floor(Number(body.max_claims || 1)));
    if (!code || !Number.isFinite(reward) || reward <= 0) {
      return c.json({ ok: false, error: 'Valid code and positive reward_amount required' }, 400);
    }
    await c.env.DB
      .prepare(
        `INSERT INTO giftcodes (code, reward_amount, max_claims, claimed_count, expires_at, is_active)
         VALUES (?, ?, ?, 0, ?, 1)
         ON CONFLICT(code) DO UPDATE SET reward_amount=excluded.reward_amount, max_claims=excluded.max_claims, expires_at=excluded.expires_at, is_active=1`,
      )
      .bind(code, reward, maxClaims, body.expires_at || null)
      .run();
    return c.json({ ok: true });
  });

  api.get('/admin/users', async (c) => {
    const q = (c.req.query('q') || '').trim();
    if (q && /^\d+$/.test(q)) {
      const { results } = await c.env.DB.prepare('SELECT * FROM users WHERE tg_id = ?').bind(Number(q)).all();
      return c.json({ ok: true, users: results || [] });
    }
    if (q) {
      const pattern = `%${q}%`;
      const { results } = await c.env.DB
        .prepare('SELECT * FROM users WHERE username LIKE ? OR first_name LIKE ? ORDER BY joined_at DESC LIMIT 50')
        .bind(pattern, pattern)
        .all();
      return c.json({ ok: true, users: results || [] });
    }
    const { results } = await c.env.DB.prepare('SELECT * FROM users ORDER BY joined_at DESC LIMIT 50').all();
    return c.json({ ok: true, users: results || [] });
  });

  api.post('/admin/users/:tgId/ban', async (c) => {
    const targetId = Number(c.req.param('tgId'));
    const body = (await c.req.json().catch(() => ({}))) as { banned?: boolean };
    await c.env.DB
      .prepare('UPDATE users SET is_banned = ?, updated_at = ? WHERE tg_id = ?')
      .bind(body.banned ? 1 : 0, Date.now(), targetId)
      .run();
    await logAudit(c.env.DB, body.banned ? 'user_banned' : 'user_unbanned', targetId, { by_admin: c.get('tgId') });
    return c.json({ ok: true });
  });

  api.post('/admin/users/:tgId/unbind-device', async (c) => {
    const targetId = Number(c.req.param('tgId'));
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM device_bindings WHERE primary_tg_id = ?').bind(targetId),
      c.env.DB.prepare('UPDATE users SET device_hash = NULL, device_verified = 0, device_verified_at = NULL WHERE tg_id = ?').bind(targetId),
    ]);
    await logAudit(c.env.DB, 'device_unbound', targetId, { by_admin: c.get('tgId') });
    return c.json({ ok: true });
  });

  api.get('/admin/broadcast', async (c) => {
    const { results } = await c.env.DB.prepare('SELECT * FROM broadcast_jobs ORDER BY id DESC LIMIT 20').all();
    return c.json({ ok: true, jobs: results || [] });
  });

  api.post('/admin/broadcast', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { payload_html?: string };
    const html = (body.payload_html || '').trim();
    if (!html) return c.json({ ok: false, error: 'Message HTML cannot be empty' }, 400);
    const cnt = await c.env.DB.prepare('SELECT COUNT(*) AS c FROM users WHERE is_banned = 0').first<{ c: number }>();
    const now = Date.now();
    await c.env.DB
      .prepare(
        `INSERT INTO broadcast_jobs (created_by, payload_html, status, total_users, sent_count, failed_count, cursor_tg_id, created_at, updated_at)
         VALUES (?, ?, 'queued', ?, 0, 0, 0, ?, ?)`,
      )
      .bind(c.get('tgId'), html, cnt?.c ?? 0, now, now)
      .run();
    return c.json({ ok: true, total_users: cnt?.c ?? 0 });
  });

  api.post('/admin/broadcast/tick', async (c) => {
    const res = await processBroadcastQueueTick(c.env);
    return c.json({ ok: true, ...res });
  });

  api.post('/admin/self-test', async (c) => {
    const res = await runDeepSelfTest(c.env);
    return c.json(res);
  });

  api.get('/admin/logs', async (c) => {
    const logs = await getRecentAuditLogs(c.env.DB, 50);
    return c.json({ ok: true, logs });
  });

  // Reference check to ensure active channels list helper stays exported/clean
  api.get('/admin/channels/active', async (c) => {
    const channels = await getActiveChannels(c.env.DB);
    return c.json({ ok: true, channels });
  });

  return api;
}
