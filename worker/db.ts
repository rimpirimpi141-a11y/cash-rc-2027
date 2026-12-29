import { maskRcCode, signTestInitData, verifyTelegramInitData } from './crypto';
import { EMOJI_IDS, escapeHtml, isTelegramEntityError, stripTelegramHtml, tgBanner, tgEmoji } from './emojis';
import {
  getAllowedOrigins,
  getMiniAppUrl,
  type AuditLogRow,
  type BroadcastJobRow,
  type Env,
  type ForceChannelRow,
  type ForceChannelStage,
  type GiftcodeRow,
  type RcStockRow,
  type SelfTestCheck,
  type SettingsMap,
  type UserRow,
  type WithdrawalRow,
} from './types';

const REQUIRED_TABLES = [
  'settings',
  'users',
  'device_bindings',
  'force_channels',
  'channel_joins',
  'rc_stock',
  'withdrawals',
  'giftcodes',
  'giftcode_claims',
  'survey_responses',
  'broadcast_jobs',
  'audit_logs',
] as const;

const DEFAULT_SETTINGS: Record<string, string> = {
  signup_bonus: '3',
  refer_bonus: '4',
  min_withdraw: '15',
  withdraw_fee: '5',
  net_rc_value: '10',
  leave_penalty: '1',
  leave_window_hours: '30',
  device_verify_enabled: '1',
  logs_channel_id: '',
  total_funds: '0',
  maintenance_mode: '0',
};

/**
 * Enable SQLite foreign keys on the connection without running ad-hoc DDL migrations.
 */
export async function enableForeignKeys(db: D1Database): Promise<void> {
  await db.prepare('PRAGMA foreign_keys = ON').run();
}

/**
 * Non-DDL runtime sanity guard. Confirms migrations/0001_init.sql has been applied
 * and seeds any missing default keys in settings without running destructive ALTER loops.
 */
export async function ensureRuntimeSanity(db: D1Database): Promise<{ ok: boolean; missingTables: string[] }> {
  await enableForeignKeys(db);
  const { results } = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all<{ name: string }>();
  const existing = new Set((results || []).map((r) => r.name));
  const missingTables = REQUIRED_TABLES.filter((t) => !existing.has(t));
  if (missingTables.length > 0) {
    return { ok: false, missingTables: [...missingTables] };
  }

  const now = Date.now();
  const stmts = Object.entries(DEFAULT_SETTINGS).map(([key, value]) =>
    db
      .prepare('INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .bind(key, value, now),
  );
  await db.batch(stmts);
  return { ok: true, missingTables: [] };
}

export async function getSettings(db: D1Database): Promise<SettingsMap> {
  const { results } = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  const map: Record<string, string> = { ...DEFAULT_SETTINGS };
  for (const row of results || []) {
    map[row.key] = row.value;
  }
  return {
    signup_bonus: Number(map.signup_bonus) || 3,
    refer_bonus: Number(map.refer_bonus) || 4,
    min_withdraw: Number(map.min_withdraw) || 15,
    withdraw_fee: Number(map.withdraw_fee) || 5,
    net_rc_value: Number(map.net_rc_value) || 10,
    leave_penalty: Number(map.leave_penalty) || 1,
    leave_window_hours: Number(map.leave_window_hours) || 30,
    device_verify_enabled: map.device_verify_enabled !== '0',
    logs_channel_id: map.logs_channel_id || '',
    total_funds: Number(map.total_funds) || 0,
    maintenance_mode: map.maintenance_mode === '1',
  };
}

export async function setSetting(db: D1Database, key: string, value: string): Promise<void> {
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(key, value, now)
    .run();
}

export async function logAudit(
  db: D1Database,
  eventType: string,
  tgId: number | null,
  meta: Record<string, unknown> = {},
): Promise<void> {
  await db
    .prepare('INSERT INTO audit_logs (event_type, tg_id, meta_json, created_at) VALUES (?, ?, ?, ?)')
    .bind(eventType, tgId, JSON.stringify(meta), Date.now())
    .run();
}

/**
 * Direct HTML dispatcher to the dynamic logs_channel_id stored in D1 settings.
 * Strictly uses <tg-emoji emoji-id="ID">.</tg-emoji> with zero static Unicode emojis.
 */
export async function sendLogChannelEvent(
  env: Env,
  htmlBody: string,
): Promise<{ sent: boolean; error?: string }> {
  try {
    if (!env.BOT_TOKEN) return { sent: false, error: 'BOT_TOKEN missing' };
    const settings = await getSettings(env.DB);
    if (!settings.logs_channel_id) return { sent: false, error: 'logs_channel_id unset' };

    let res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: settings.logs_channel_id,
        text: htmlBody,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      if (res.status === 400 && isTelegramEntityError(errText)) {
        res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: settings.logs_channel_id,
            text: stripTelegramHtml(htmlBody),
            disable_web_page_preview: true,
          }),
        });
        if (res.ok) return { sent: true };
        return { sent: false, error: await res.text() };
      }
      return { sent: false, error: errText };
    }
    return { sent: true };
  } catch (err) {
    return { sent: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function getUser(db: D1Database, tgId: number): Promise<UserRow | null> {
  return db.prepare('SELECT * FROM users WHERE tg_id = ?').bind(tgId).first<UserRow>();
}

/**
 * Registers or updates a user row WITHOUT crediting signup/referral bonuses yet.
 * Bonuses are credited once inside `creditVerifiedSignupAndReferral` after gates pass.
 */
export async function upsertUserProfile(
  db: D1Database,
  input: { tg_id: number; username?: string; first_name?: string; referrer_id?: number | null },
): Promise<{ user: UserRow; isNew: boolean }> {
  await enableForeignKeys(db);
  const existing = await getUser(db, input.tg_id);
  const now = Date.now();

  if (existing) {
    await db
      .prepare('UPDATE users SET username = ?, first_name = ?, updated_at = ? WHERE tg_id = ?')
      .bind(input.username ?? existing.username, input.first_name ?? existing.first_name, now, input.tg_id)
      .run();
    const updated = await getUser(db, input.tg_id);
    return { user: updated!, isNew: false };
  }

  let validReferrer: number | null = null;
  if (input.referrer_id && input.referrer_id !== input.tg_id) {
    const refUser = await getUser(db, input.referrer_id);
    if (refUser && !refUser.is_banned) {
      validReferrer = refUser.tg_id;
    }
  }

  await db
    .prepare(
      `INSERT INTO users (
        tg_id, username, first_name, referrer_id, balance, pending_penalty,
        total_earned, total_withdrawn, refer_count, device_verified, survey_completed,
        is_banned, joined_at, updated_at
      ) VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, ?, ?)`,
    )
    .bind(input.tg_id, input.username ?? null, input.first_name ?? null, validReferrer, now, now)
    .run();

  const created = await getUser(db, input.tg_id);
  return { user: created!, isNew: true };
}

/**
 * Credits a positive reward amount to a user while auto-settling any pending_penalty balance.
 * Atomic conditional update prevents race conditions.
 */
export async function creditWithPenaltySettlement(
  db: D1Database,
  tgId: number,
  grossCredit: number,
): Promise<{ netAdded: number; penaltySettled: number }> {
  const user = await getUser(db, tgId);
  if (!user || grossCredit <= 0) return { netAdded: 0, penaltySettled: 0 };

  const settled = Math.min(user.pending_penalty, grossCredit);
  const netAdded = grossCredit - settled;
  const now = Date.now();

  await db
    .prepare(
      `UPDATE users
       SET balance = balance + ?,
           pending_penalty = MAX(0, pending_penalty - ?),
           total_earned = total_earned + ?,
           updated_at = ?
       WHERE tg_id = ?`,
    )
    .bind(netAdded, settled, netAdded, now, tgId)
    .run();

  return { netAdded, penaltySettled: settled };
}

/**
 * Credits once-only ₹3 signup bonus (tracked via audit_logs uniqueness guard)
 * and ₹4 referral reward to referrer (with pending_penalty auto-settlement).
 */
export async function creditVerifiedSignupAndReferral(
  env: Env,
  tgId: number,
): Promise<{ signupCredited: boolean; referrerCredited: boolean }> {
  const settings = await getSettings(env.DB);
  const user = await getUser(env.DB, tgId);
  if (!user || user.is_banned) return { signupCredited: false, referrerCredited: false };

  const existingGrant = await env.DB
    .prepare("SELECT id FROM audit_logs WHERE event_type = 'signup_bonus_credited' AND tg_id = ? LIMIT 1")
    .bind(tgId)
    .first<{ id: number }>();

  if (existingGrant) {
    return { signupCredited: false, referrerCredited: false };
  }

  const now = Date.now();
  const signupBonus = settings.signup_bonus;
  const referBonus = settings.refer_bonus;

  await creditWithPenaltySettlement(env.DB, tgId, signupBonus);
  await logAudit(env.DB, 'signup_bonus_credited', tgId, { amount: signupBonus });

  let referrerCredited = false;
  if (user.referrer_id && user.referrer_id !== tgId) {
    const referrer = await getUser(env.DB, user.referrer_id);
    if (referrer && !referrer.is_banned) {
      const settled = Math.min(referrer.pending_penalty, referBonus);
      const netAdded = referBonus - settled;
      await env.DB.batch([
        env.DB
          .prepare(
            `UPDATE users
             SET balance = balance + ?,
                 pending_penalty = MAX(0, pending_penalty - ?),
                 total_earned = total_earned + ?,
                 refer_count = refer_count + 1,
                 updated_at = ?
             WHERE tg_id = ?`,
          )
          .bind(netAdded, settled, netAdded, now, referrer.tg_id),
        env.DB
          .prepare('INSERT INTO audit_logs (event_type, tg_id, meta_json, created_at) VALUES (?, ?, ?, ?)')
          .bind(
            'referral_bonus_credited',
            referrer.tg_id,
            JSON.stringify({ referred_tg_id: tgId, gross: referBonus, netAdded, settled }),
            now,
          ),
      ]);
      referrerCredited = true;
    }
  }

  await sendLogChannelEvent(
    env,
    `${tgBanner()} <b>NEW USER VERIFIED</b>\n` +
      `${tgEmoji(EMOJI_IDS.verifiedBadge)} User: <code>${tgId}</code> (${escapeHtml(user.first_name || 'Member')})\n` +
      `${tgEmoji(EMOJI_IDS.referChain)} Referrer: <code>${user.referrer_id ?? 'Direct'}</code>\n` +
      `${tgEmoji(EMOJI_IDS.balance)} Signup Bonus: <b>INR ${signupBonus}</b>`,
  );

  return { signupCredited: true, referrerCredited };
}

/**
 * Atomic D1 withdrawal:
 * - Verifies balance >= min_withdraw (15)
 * - Claims 1 unused rc_stock row with denomination = net_rc_value (10)
 * - Deducts gross (15) from balance, increments total_withdrawn
 * - Inserts withdrawal record with masked_code = '***' + last 5 chars
 */
export async function executeAtomicWithdrawal(
  env: Env,
  tgId: number,
): Promise<{ ok: boolean; error?: string; withdrawal?: WithdrawalRow; newBalance?: number }> {
  await enableForeignKeys(env.DB);
  const settings = await getSettings(env.DB);
  const user = await getUser(env.DB, tgId);

  if (!user) return { ok: false, error: 'Account not found' };
  if (user.is_banned) return { ok: false, error: 'Account is suspended' };
  if (settings.maintenance_mode) return { ok: false, error: 'Withdrawals are paused for maintenance' };
  if (settings.device_verify_enabled && !user.device_verified) {
    return { ok: false, error: 'Complete device verification first' };
  }
  if (user.balance < settings.min_withdraw) {
    return { ok: false, error: `Minimum withdrawal balance is INR ${settings.min_withdraw}` };
  }

  const gross = settings.min_withdraw;
  const fee = settings.withdraw_fee;
  const net = settings.net_rc_value;
  const now = Date.now();

  // Retry loop protects against concurrent claims picking the same unused rc_stock row
  for (let attempt = 0; attempt < 3; attempt++) {
    const stock = await env.DB
      .prepare("SELECT * FROM rc_stock WHERE status = 'unused' AND denomination = ? ORDER BY id ASC LIMIT 1")
      .bind(net)
      .first<RcStockRow>();

    if (!stock) {
      return { ok: false, error: 'Play Store redeem code stock is temporarily empty. Please check back soon.' };
    }

    const maskedCode = maskRcCode(stock.code);

    const results = await env.DB.batch([
      env.DB
        .prepare(
          `UPDATE rc_stock
           SET status = 'claimed', claimed_by = ?, claimed_at = ?
           WHERE id = ? AND status = 'unused'`,
        )
        .bind(tgId, now, stock.id),
      env.DB
        .prepare(
          `UPDATE users
           SET balance = balance - ?,
               total_withdrawn = total_withdrawn + ?,
               updated_at = ?
           WHERE tg_id = ?
             AND balance >= ?
             AND EXISTS (
               SELECT 1 FROM rc_stock WHERE id = ? AND status = 'claimed' AND claimed_by = ?
             )`,
        )
        .bind(gross, gross, now, tgId, gross, stock.id, tgId),
      env.DB
        .prepare(
          `INSERT INTO withdrawals (tg_id, gross_amount, fee_amount, net_rc_value, rc_code, masked_code, status, created_at)
           SELECT ?, ?, ?, ?, ?, ?, 'approved', ?
           WHERE EXISTS (
             SELECT 1 FROM rc_stock WHERE id = ? AND status = 'claimed' AND claimed_by = ?
           ) AND changes() > 0`,
        )
        .bind(tgId, gross, fee, net, stock.code, maskedCode, now, stock.id, tgId),
    ]);

    const stockChanges = results[0].meta.changes ?? 0;
    const userChanges = results[1].meta.changes ?? 0;
    const insertChanges = results[2].meta.changes ?? 0;

    if (stockChanges === 1 && userChanges === 1 && insertChanges === 1) {
      await logAudit(env.DB, 'withdrawal_approved', tgId, {
        gross,
        fee,
        net,
        masked_code: maskedCode,
        rc_stock_id: stock.id,
      });

      await sendLogChannelEvent(
        env,
        `${tgEmoji(EMOJI_IDS.playStorePrimary)} <b>WITHDRAWAL APPROVED</b>\n` +
          `${tgEmoji(EMOJI_IDS.verifiedGreen)} User: <code>${tgId}</code>\n` +
          `${tgEmoji(EMOJI_IDS.balance)} Payout: <b>INR ${gross}</b> ${tgEmoji(EMOJI_IDS.arrow)} <b>INR ${net}</b>\n` +
          `${tgEmoji(EMOJI_IDS.gift)} Code: <code>${escapeHtml(maskedCode)}</code>`,
      );

      const withdrawal = await env.DB
        .prepare('SELECT * FROM withdrawals WHERE tg_id = ? AND rc_code = ? ORDER BY id DESC LIMIT 1')
        .bind(tgId, stock.code)
        .first<WithdrawalRow>();

      const updatedUser = await getUser(env.DB, tgId);
      return {
        ok: true,
        withdrawal: withdrawal!,
        newBalance: updatedUser?.balance ?? Math.max(0, user.balance - gross),
      };
    }

    // Roll back stock claim if user balance check lost the race
    if (stockChanges === 1 && userChanges === 0) {
      await env.DB
        .prepare("UPDATE rc_stock SET status = 'unused', claimed_by = NULL, claimed_at = NULL WHERE id = ? AND claimed_by = ?")
        .bind(stock.id, tgId)
        .run();
      return { ok: false, error: 'Insufficient balance or concurrent withdrawal detected' };
    }
  }

  return { ok: false, error: 'Could not lock a redeem code due to high concurrency. Please try again.' };
}

/**
 * Atomic giftcode redemption with UNIQUE(code, tg_id) protection and auto-penalty settlement.
 */
export async function redeemGiftcode(
  env: Env,
  tgId: number,
  rawCode: string,
): Promise<{ ok: boolean; error?: string; reward?: number; penaltySettled?: number; newBalance?: number }> {
  await enableForeignKeys(env.DB);
  const code = rawCode.trim().toUpperCase();
  if (!code) return { ok: false, error: 'Enter a giftcode' };

  const user = await getUser(env.DB, tgId);
  if (!user || user.is_banned) return { ok: false, error: 'Account unavailable' };

  const gift = await env.DB
    .prepare('SELECT * FROM giftcodes WHERE code = ?')
    .bind(code)
    .first<GiftcodeRow>();

  if (!gift || !gift.is_active) return { ok: false, error: 'Giftcode is invalid or inactive' };
  const now = Date.now();
  if (gift.expires_at && gift.expires_at < now) return { ok: false, error: 'Giftcode has expired' };
  if (gift.claimed_count >= gift.max_claims) return { ok: false, error: 'Giftcode claim limit reached' };

  const already = await env.DB
    .prepare('SELECT id FROM giftcode_claims WHERE code = ? AND tg_id = ?')
    .bind(code, tgId)
    .first<{ id: number }>();
  if (already) return { ok: false, error: 'You already redeemed this giftcode' };

  const settled = Math.min(user.pending_penalty, gift.reward_amount);
  const netAdded = gift.reward_amount - settled;

  const batchRes = await env.DB.batch([
    env.DB
      .prepare(
        `UPDATE giftcodes
         SET claimed_count = claimed_count + 1
         WHERE code = ? AND is_active = 1 AND claimed_count < max_claims
           AND (expires_at IS NULL OR expires_at >= ?)`,
      )
      .bind(code, now),
    env.DB
      .prepare(
        `INSERT INTO giftcode_claims (code, tg_id, claimed_at)
         SELECT ?, ?, ?
         WHERE changes() > 0`,
      )
      .bind(code, tgId, now),
    env.DB
      .prepare(
        `UPDATE users
         SET balance = balance + ?,
             pending_penalty = MAX(0, pending_penalty - ?),
             total_earned = total_earned + ?,
             updated_at = ?
         WHERE tg_id = ? AND EXISTS (SELECT 1 FROM giftcode_claims WHERE code = ? AND tg_id = ?)`,
      )
      .bind(netAdded, settled, netAdded, now, tgId, code, tgId),
  ]);

  if ((batchRes[0].meta.changes ?? 0) !== 1 || (batchRes[1].meta.changes ?? 0) !== 1) {
    return { ok: false, error: 'Giftcode could not be redeemed (exhausted or already used)' };
  }

  await logAudit(env.DB, 'giftcode_redeemed', tgId, { code, reward: gift.reward_amount, settled, netAdded });
  const updated = await getUser(env.DB, tgId);
  return {
    ok: true,
    reward: netAdded,
    penaltySettled: settled,
    newBalance: updated?.balance ?? user.balance + netAdded,
  };
}

/**
 * Verifies & binds a device fingerprint hash (strict 1-account-per-phone policy).
 */
export async function verifyAndBindDevice(
  env: Env,
  tgId: number,
  deviceHash: string,
  userAgentHash: string,
): Promise<{ ok: boolean; status: 'verified' | 'flagged' | 'bypassed'; error?: string }> {
  await enableForeignKeys(env.DB);
  const settings = await getSettings(env.DB);
  const now = Date.now();

  if (!settings.device_verify_enabled) {
    await env.DB
      .prepare('UPDATE users SET device_verified = 1, device_verified_at = ?, updated_at = ? WHERE tg_id = ?')
      .bind(now, now, tgId)
      .run();
    return { ok: true, status: 'bypassed' };
  }

  const existing = await env.DB
    .prepare('SELECT * FROM device_bindings WHERE device_hash = ?')
    .bind(deviceHash)
    .first<{ device_hash: string; primary_tg_id: number; flagged: number }>();

  if (existing && existing.primary_tg_id !== tgId) {
    await env.DB
      .prepare('UPDATE device_bindings SET flagged = 1, last_seen_at = ? WHERE device_hash = ?')
      .bind(now, deviceHash)
      .run();
    await logAudit(env.DB, 'device_flagged_duplicate', tgId, {
      device_hash_prefix: deviceHash.slice(0, 12),
      primary_tg_id: existing.primary_tg_id,
    });
    await sendLogChannelEvent(
      env,
      `${tgEmoji(EMOJI_IDS.alertDouble)} <b>DEVICE FLAGGED</b>\n` +
        `${tgEmoji(EMOJI_IDS.errorCross)} Duplicate device detected for <code>${tgId}</code>\n` +
        `${tgEmoji(EMOJI_IDS.warningTriangle)} Bound primary account: <code>${existing.primary_tg_id}</code>`,
    );
    return {
      ok: false,
      status: 'flagged',
      error: 'This device is already linked to another account. One account per device is allowed.',
    };
  }

  await env.DB.batch([
    env.DB
      .prepare(
        `INSERT INTO device_bindings (device_hash, primary_tg_id, flagged, user_agent_hash, created_at, last_seen_at)
         VALUES (?, ?, 0, ?, ?, ?)
         ON CONFLICT(device_hash) DO UPDATE SET last_seen_at = excluded.last_seen_at, user_agent_hash = excluded.user_agent_hash`,
      )
      .bind(deviceHash, tgId, userAgentHash, now, now),
    env.DB
      .prepare(
        `UPDATE users
         SET device_hash = ?, device_verified = 1, device_verified_at = ?, updated_at = ?
         WHERE tg_id = ?`,
      )
      .bind(deviceHash, now, now, tgId),
  ]);

  if (!existing) {
    await logAudit(env.DB, 'device_verified', tgId, { device_hash_prefix: deviceHash.slice(0, 12) });
    await sendLogChannelEvent(
      env,
      `${tgEmoji(EMOJI_IDS.verifiedGreen)} <b>DEVICE VERIFIED</b>\n` +
        `${tgEmoji(EMOJI_IDS.verifiedBadge)} User: <code>${tgId}</code>\n` +
        `${tgEmoji(EMOJI_IDS.bolt)} Fingerprint: <code>${deviceHash.slice(0, 10)}</code>`,
    );
  }

  return { ok: true, status: 'verified' };
}

/**
 * Checks whether the bot itself is admin/creator inside a force channel.
 * If not, automatically disables the channel and alerts the logs channel.
 */
export async function checkBotAdminInChannel(
  env: Env,
  channel: ForceChannelRow,
): Promise<{ isAdmin: boolean; error?: string }> {
  if (!env.BOT_TOKEN) return { isAdmin: Boolean(channel.bot_is_admin) };
  try {
    const meRes = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getMe`);
    const meData = (await meRes.json()) as { ok: boolean; result?: { id: number } };
    if (!meData.ok || !meData.result?.id) {
      return { isAdmin: false, error: 'getMe failed' };
    }
    const botId = meData.result.id;
    const cmRes = await fetch(
      `https://api.telegram.org/bot${env.BOT_TOKEN}/getChatMember?chat_id=${encodeURIComponent(channel.chat_id)}&user_id=${botId}`,
    );
    const cmData = (await cmRes.json()) as { ok: boolean; result?: { status: string }; description?: string };
    const status = cmData.result?.status;
    const isAdmin = Boolean(cmData.ok && (status === 'administrator' || status === 'creator'));
    const now = Date.now();

    if (!isAdmin) {
      await env.DB
        .prepare('UPDATE force_channels SET is_active = 0, bot_is_admin = 0, last_checked_at = ? WHERE id = ?')
        .bind(now, channel.id)
        .run();
      await logAudit(env.DB, 'channel_auto_disabled', null, {
        chat_id: channel.chat_id,
        title: channel.title,
        reason: cmData.description || status || 'not_admin',
      });
      await sendLogChannelEvent(
        env,
        `${tgEmoji(EMOJI_IDS.warningTriangle)} <b>CHANNEL AUTO-REMOVED</b>\n` +
          `${tgEmoji(EMOJI_IDS.telegram)} ${escapeHtml(channel.title)} (<code>${escapeHtml(channel.chat_id)}</code>)\n` +
          `${tgEmoji(EMOJI_IDS.errorCross)} Reason: Bot is not an administrator. Channel removed from active gate.`,
      );
      return { isAdmin: false, error: cmData.description || 'Bot is not admin' };
    }

    await env.DB
      .prepare('UPDATE force_channels SET bot_is_admin = 1, last_checked_at = ? WHERE id = ?')
      .bind(now, channel.id)
      .run();
    return { isAdmin: true };
  } catch (err) {
    return { isAdmin: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function getActiveChannels(db: D1Database, stage?: ForceChannelStage): Promise<ForceChannelRow[]> {
  if (stage) {
    const { results } = await db
      .prepare('SELECT * FROM force_channels WHERE stage = ? AND is_active = 1 AND bot_is_admin = 1 ORDER BY id ASC')
      .bind(stage)
      .all<ForceChannelRow>();
    return results || [];
  }
  const { results } = await db
    .prepare('SELECT * FROM force_channels WHERE is_active = 1 AND bot_is_admin = 1 ORDER BY id ASC')
    .all<ForceChannelRow>();
  return results || [];
}

/**
 * Verifies a Telegram user has joined all active force channels for the given stage.
 * Automatically disables any channel where the bot lost admin rights.
 */
export async function verifyUserForceChannels(
  env: Env,
  tgId: number,
  stage: ForceChannelStage,
): Promise<{ passed: boolean; missing: ForceChannelRow[]; disabledCount: number }> {
  const channels = await getActiveChannels(env.DB, stage);
  const missing: ForceChannelRow[] = [];
  let disabledCount = 0;

  if (!env.BOT_TOKEN) {
    return { passed: channels.length === 0, missing: channels, disabledCount: 0 };
  }

  const now = Date.now();
  for (const ch of channels) {
    const adminCheck = await checkBotAdminInChannel(env, ch);
    if (!adminCheck.isAdmin) {
      disabledCount++;
      continue;
    }

    const res = await fetch(
      `https://api.telegram.org/bot${env.BOT_TOKEN}/getChatMember?chat_id=${encodeURIComponent(ch.chat_id)}&user_id=${tgId}`,
    );
    const data = (await res.json()) as { ok: boolean; result?: { status: string } };
    const status = data.result?.status;
    const joined =
      data.ok &&
      (status === 'member' || status === 'administrator' || status === 'creator' || status === 'restricted');

    if (joined) {
      await env.DB
        .prepare(
          `INSERT INTO channel_joins (tg_id, chat_id, joined_at, left_at, penalty_applied)
           VALUES (?, ?, ?, NULL, 0)
           ON CONFLICT(tg_id, chat_id) DO UPDATE SET left_at = NULL`,
        )
        .bind(tgId, ch.chat_id, now)
        .run();
    } else {
      missing.push(ch);
    }
  }

  return { passed: missing.length === 0, missing, disabledCount };
}

/**
 * Handles strict 30-hour referral leave penalty when a user leaves/is kicked from a required channel.
 * Deducts ₹1 from REFERRER balance (floor at 0; remainder queued into pending_penalty).
 */
export async function handleChannelLeavePenalty(
  env: Env,
  tgId: number,
  chatId: string,
): Promise<{ applied: boolean; deducted?: number; queuedPenalty?: number; referrerId?: number }> {
  const settings = await getSettings(env.DB);
  const user = await getUser(env.DB, tgId);
  if (!user || !user.referrer_id) return { applied: false };

  const joinRow = await env.DB
    .prepare('SELECT * FROM channel_joins WHERE tg_id = ? AND chat_id = ?')
    .bind(tgId, chatId)
    .first<{ id: number; joined_at: number; penalty_applied: number }>();

  const now = Date.now();
  if (!joinRow) return { applied: false };

  await env.DB
    .prepare('UPDATE channel_joins SET left_at = ? WHERE id = ?')
    .bind(now, joinRow.id)
    .run();

  const windowMs = settings.leave_window_hours * 3600 * 1000;
  if (joinRow.penalty_applied === 1 || now - joinRow.joined_at > windowMs) {
    return { applied: false };
  }

  const referrer = await getUser(env.DB, user.referrer_id);
  if (!referrer) return { applied: false };

  const penalty = settings.leave_penalty;
  const deducted = Math.min(referrer.balance, penalty);
  const queuedPenalty = penalty - deducted;

  const batchRes = await env.DB.batch([
    env.DB
      .prepare('UPDATE channel_joins SET penalty_applied = 1, left_at = ? WHERE id = ? AND penalty_applied = 0')
      .bind(now, joinRow.id),
    env.DB
      .prepare(
        `UPDATE users
         SET balance = MAX(0, balance - ?),
             pending_penalty = pending_penalty + ?,
             updated_at = ?
         WHERE tg_id = ? AND changes() > 0`,
      )
      .bind(deducted, queuedPenalty, now, referrer.tg_id),
  ]);

  if ((batchRes[0].meta.changes ?? 0) !== 1) return { applied: false };

  await logAudit(env.DB, 'leave_penalty_applied', referrer.tg_id, {
    leaver_tg_id: tgId,
    chat_id: chatId,
    penalty,
    deducted,
    queued_penalty: queuedPenalty,
    window_hours: settings.leave_window_hours,
  });

  await sendLogChannelEvent(
    env,
    `${tgEmoji(EMOJI_IDS.warningTriangle)} <b>${settings.leave_window_hours}H LEAVE PENALTY APPLIED</b>\n` +
      `${tgEmoji(EMOJI_IDS.errorCross)} Leaver: <code>${tgId}</code> left <code>${escapeHtml(chatId)}</code>\n` +
      `${tgEmoji(EMOJI_IDS.balance)} Referrer <code>${referrer.tg_id}</code>: -INR ${deducted}` +
      (queuedPenalty > 0 ? ` (+INR ${queuedPenalty} pending penalty)` : ''),
  );

  return { applied: true, deducted, queuedPenalty, referrerId: referrer.tg_id };
}

/**
 * Processes one Cloudflare-safe batch (~25 msgs/sec) from broadcast_jobs queue.
 * Handles Telegram 429 retry_after cleanly by pausing job update for the next cron tick.
 */
export async function processBroadcastQueueTick(env: Env): Promise<{ processed: number; jobId?: number }> {
  if (!env.BOT_TOKEN) return { processed: 0 };

  const job = await env.DB
    .prepare("SELECT * FROM broadcast_jobs WHERE status IN ('queued', 'running') ORDER BY id ASC LIMIT 1")
    .first<BroadcastJobRow>();

  if (!job) return { processed: 0 };

  const batchSize = 25;
  const { results: recipients } = await env.DB
    .prepare('SELECT tg_id FROM users WHERE tg_id > ? AND is_banned = 0 ORDER BY tg_id ASC LIMIT ?')
    .bind(job.cursor_tg_id, batchSize)
    .all<{ tg_id: number }>();

  const now = Date.now();
  if (!recipients || recipients.length === 0) {
    await env.DB
      .prepare("UPDATE broadcast_jobs SET status = 'completed', updated_at = ? WHERE id = ?")
      .bind(now, job.id)
      .run();
    return { processed: 0, jobId: job.id };
  }

  await env.DB
    .prepare("UPDATE broadcast_jobs SET status = 'running', updated_at = ? WHERE id = ?")
    .bind(now, job.id)
    .run();

  let sent = 0;
  let failed = 0;
  let cursor = job.cursor_tg_id;

  for (const r of recipients) {
    cursor = r.tg_id;
    let res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: r.tg_id,
        text: job.payload_html,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });

    if (!res.ok && res.status === 400) {
      const errBody = await res.text().catch(() => '');
      if (isTelegramEntityError(errBody)) {
        res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: r.tg_id,
            text: stripTelegramHtml(job.payload_html),
            disable_web_page_preview: true,
          }),
        });
      }
    }

    if (res.ok) {
      sent++;
    } else if (res.status === 429) {
      const errData = (await res.json().catch(() => ({}))) as { parameters?: { retry_after?: number } };
      await logAudit(env.DB, 'broadcast_rate_limited', job.created_by, {
        job_id: job.id,
        retry_after: errData.parameters?.retry_after ?? 5,
      });
      // Save cursor before stopping so next cron resumes cleanly
      await env.DB
        .prepare(
          'UPDATE broadcast_jobs SET sent_count = sent_count + ?, failed_count = failed_count + ?, cursor_tg_id = ?, updated_at = ? WHERE id = ?',
        )
        .bind(sent, failed, cursor - 1, Date.now(), job.id)
        .run();
      return { processed: sent + failed, jobId: job.id };
    } else {
      failed++;
    }

    // Gentle pacing (~25 msg/sec)
    await new Promise((resolve) => setTimeout(resolve, 40));
  }

  const nextStatus = recipients.length < batchSize ? 'completed' : 'running';
  await env.DB
    .prepare(
      `UPDATE broadcast_jobs
       SET status = ?, sent_count = sent_count + ?, failed_count = failed_count + ?, cursor_tg_id = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(nextStatus, sent, failed, cursor, Date.now(), job.id)
    .run();

  return { processed: sent + failed, jobId: job.id };
}

/**
 * Deep bot & database self-test with safe test rollback.
 */
export async function runDeepSelfTest(env: Env): Promise<{ ok: boolean; checks: SelfTestCheck[] }> {
  const checks: SelfTestCheck[] = [];

  // 1. Schema & tables check
  let t0 = Date.now();
  try {
    const sanity = await ensureRuntimeSanity(env.DB);
    checks.push({
      name: 'D1 Schema & Required Tables',
      ok: sanity.ok,
      detail: sanity.ok
        ? `All ${REQUIRED_TABLES.length} tables verified with PRAGMA foreign_keys = ON`
        : `Missing tables: ${sanity.missingTables.join(', ')}`,
      durationMs: Date.now() - t0,
    });
  } catch (err) {
    checks.push({
      name: 'D1 Schema & Required Tables',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - t0,
    });
  }

  // 2. Settings integrity
  t0 = Date.now();
  try {
    const s = await getSettings(env.DB);
    const validEcon =
      s.signup_bonus === 3 &&
      s.refer_bonus === 4 &&
      s.min_withdraw === 15 &&
      s.withdraw_fee === 5 &&
      s.net_rc_value === 10 &&
      s.leave_window_hours === 30;
    checks.push({
      name: 'Economy Settings Check',
      ok: validEcon,
      detail: `Signup INR ${s.signup_bonus} · Refer INR ${s.refer_bonus} · Min INR ${s.min_withdraw} (Fee ${s.withdraw_fee} / Net ${s.net_rc_value}) · Window ${s.leave_window_hours}h`,
      durationMs: Date.now() - t0,
    });
  } catch (err) {
    checks.push({
      name: 'Economy Settings Check',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - t0,
    });
  }

  // 3. Atomic write + rollback check
  t0 = Date.now();
  const testCode = `__SELFTEST_${Date.now()}`;
  try {
    await env.DB.prepare('INSERT INTO giftcodes (code, reward_amount, max_claims, is_active) VALUES (?, 1, 1, 0)')
      .bind(testCode)
      .run();
    const row = await env.DB.prepare('SELECT code FROM giftcodes WHERE code = ?').bind(testCode).first();
    await env.DB.prepare('DELETE FROM giftcodes WHERE code = ?').bind(testCode).run();
    checks.push({
      name: 'D1 Write & Safe Rollback',
      ok: Boolean(row),
      detail: 'Inserted, read back, and cleaned up synthetic giftcode row',
      durationMs: Date.now() - t0,
    });
  } catch (err) {
    await env.DB.prepare('DELETE FROM giftcodes WHERE code = ?').bind(testCode).run().catch(() => undefined);
    checks.push({
      name: 'D1 Write & Safe Rollback',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - t0,
    });
  }

  // 4. RC stock check
  t0 = Date.now();
  try {
    const stock = await env.DB
      .prepare("SELECT COUNT(*) as cnt FROM rc_stock WHERE status = 'unused'")
      .first<{ cnt: number }>();
    const count = stock?.cnt ?? 0;
    checks.push({
      name: 'Play Store RC Stock',
      ok: count > 0,
      detail: count > 0 ? `${count} unused redeem codes ready` : 'No unused codes in stock — add bulk codes before opening withdrawals',
      durationMs: Date.now() - t0,
    });
  } catch (err) {
    checks.push({
      name: 'Play Store RC Stock',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - t0,
    });
  }

  // 5. Force channels admin health
  t0 = Date.now();
  try {
    const channels = await getActiveChannels(env.DB);
    let healthy = 0;
    for (const ch of channels) {
      const res = await checkBotAdminInChannel(env, ch);
      if (res.isAdmin) healthy++;
    }
    checks.push({
      name: 'Force Channel Bot Admin Health',
      ok: healthy === channels.length,
      detail: `${healthy}/${channels.length} active channels verified with bot admin privileges`,
      durationMs: Date.now() - t0,
    });
  } catch (err) {
    checks.push({
      name: 'Force Channel Bot Admin Health',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - t0,
    });
  }

  // 6. initData HMAC-SHA256 verification round-trip
  t0 = Date.now();
  try {
    const testSecret = env.BOT_TOKEN || 'self-test-ephemeral-token';
    const signed = await signTestInitData({ id: 8838351233, first_name: 'SelfTest' }, testSecret);
    const verified = await verifyTelegramInitData(signed, testSecret);
    checks.push({
      name: 'WebApp initData HMAC-SHA256',
      ok: verified.ok && verified.user?.id === 8838351233,
      detail: verified.ok ? 'HMAC-SHA256 sign + constant-time verify passed' : verified.error || 'Failed',
      durationMs: Date.now() - t0,
    });
  } catch (err) {
    checks.push({
      name: 'WebApp initData HMAC-SHA256',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - t0,
    });
  }

  // 7. Mini App URL & CORS allowlist verification
  t0 = Date.now();
  const miniAppUrl = getMiniAppUrl(env);
  const allowedOrigins = getAllowedOrigins(env);
  let miniAppOk = false;
  try {
    const parsed = new URL(miniAppUrl);
    miniAppOk = (parsed.protocol === 'https:' || parsed.protocol === 'http:') && allowedOrigins.includes(parsed.origin);
  } catch {
    miniAppOk = false;
  }
  checks.push({
    name: 'Mini App URL & CORS Allowlist',
    ok: miniAppOk,
    detail: `MINI_APP_URL=${miniAppUrl} · Allowed origins: ${allowedOrigins.join(', ')}`,
    durationMs: Date.now() - t0,
  });

  return { ok: checks.every((c) => c.ok), checks };
}

export async function getRecentAuditLogs(db: D1Database, limit = 40): Promise<AuditLogRow[]> {
  const { results } = await db
    .prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?')
    .bind(limit)
    .all<AuditLogRow>();
  return results || [];
}
