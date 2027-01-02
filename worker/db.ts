import { fetchWithTimeout, runInBackground } from './bg';
import { isSafeExternalUrl, maskDeviceHash, maskRcCode, redactSensitive, signTestInitData, verifyTelegramInitData } from './crypto';
import {
  EMOJI_IDS,
  escapeHtml,
  isTelegramEntityError,
  stripTelegramHtml,
  tgQuoteLog,
} from './emojis';
import {
  PRIMARY_ADMIN_ID,
  getAllowedOrigins,
  getMiniAppUrl,
  isAdminId,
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
  bonus_amount: '1',
  bonus_cooldown_hours: '24',
  min_withdraw: '10',
  withdraw_amount: '10',
  withdraw_fee: '0',
  net_rc_value: '10',
  leave_penalty: '1',
  leave_window_hours: '30',
  device_verify_enabled: '1',
  device_epoch: '1',
  logs_channel_id: '',
  total_funds: '0',
  extra_admin_ids: '',
  maintenance_mode: '0',
};

export interface ChatState {
  action: string;
  step?: number;
  data?: Record<string, unknown>;
  expiresAt: number;
}

export async function enableForeignKeys(db: D1Database): Promise<void> {
  await db.prepare('PRAGMA foreign_keys = ON').run();
}

const SANITY_CACHE_TTL_MS = 10 * 60 * 1000;
let lastSanityOkAt = 0;

export async function ensureRuntimeSanity(db: D1Database, force = false): Promise<{ ok: boolean; missingTables: string[] }> {
  if (!force && lastSanityOkAt > 0 && Date.now() - lastSanityOkAt < SANITY_CACHE_TTL_MS) {
    return { ok: true, missingTables: [] };
  }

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
  await repairAndNormalizeForceChannels(db).catch((err) => {
    console.warn('[force_channel_repair] non-fatal startup repair error:', redactSensitive(err));
  });
  lastSanityOkAt = now;
  return { ok: true, missingTables: [] };
}

export async function getSettings(db: D1Database): Promise<SettingsMap> {
  const { results } = await db
    .prepare(
      `SELECT key, value FROM settings
       WHERE key NOT LIKE 'chat_state:%'
         AND key NOT LIKE 'bonus_last:%'
         AND key NOT LIKE 'onetime_verify_bonus:%'
         AND key NOT LIKE 'onetime_ref_bonus:%'
         AND key NOT LIKE 'idem_wd:%'
         AND key NOT LIKE 'device_epoch:%'
         AND key NOT LIKE 'verify_msg_id:%'
         AND key != 'device_salt'`,
    )
    .all<{ key: string; value: string }>();
  const map: Record<string, string> = { ...DEFAULT_SETTINGS };
  for (const row of results || []) {
    map[row.key] = row.value;
  }
  const minW = Math.max(1, Number(map.min_withdraw) || 10);
  const withdrawAmt = Math.max(1, Number(map.withdraw_amount) || minW);
  const fee = Math.max(0, Number(map.withdraw_fee) || 0);
  const netVal = Math.max(1, Number(map.net_rc_value) || Math.max(1, withdrawAmt - fee));

  return {
    signup_bonus: Math.max(0, Number(map.signup_bonus) || 0),
    refer_bonus: Math.max(0, Number(map.refer_bonus) || 0),
    bonus_amount: Math.max(0, Number(map.bonus_amount) || 0),
    bonus_cooldown_hours: Math.max(1, Number(map.bonus_cooldown_hours) || 24),
    min_withdraw: minW,
    withdraw_amount: withdrawAmt,
    withdraw_fee: fee,
    net_rc_value: netVal,
    leave_penalty: Math.max(0, Number(map.leave_penalty) || 0),
    leave_window_hours: Math.max(1, Number(map.leave_window_hours) || 30),
    device_verify_enabled: map.device_verify_enabled !== '0',
    device_epoch: Math.max(1, Math.floor(Number(map.device_epoch) || 1)),
    logs_channel_id: map.logs_channel_id || '',
    total_funds: Math.max(0, Number(map.total_funds) || 0),
    extra_admin_ids: map.extra_admin_ids || '',
    maintenance_mode: map.maintenance_mode === '1',
  };
}

export async function getOrCreateDeviceSalt(db: D1Database): Promise<string> {
  const existing = await getRawSetting(db, 'device_salt');
  if (existing && existing.length >= 16) return existing;
  const fresh = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
  await setSetting(db, 'device_salt', fresh);
  return fresh;
}

export async function isUserDeviceVerified(
  db: D1Database,
  user: UserRow,
  settings?: SettingsMap,
  isAdmin = false,
): Promise<boolean> {
  // Primary admin 8838351233 & DB admins always bypass the Device Verification gate
  if (isAdmin || user.tg_id === PRIMARY_ADMIN_ID) return true;
  const s = settings || (await getSettings(db));
  if (!s.device_verify_enabled) return true;
  if (!user.device_verified) return false;
  const userEpoch = Number((await getRawSetting(db, `device_epoch:${user.tg_id}`)) || '0');
  return userEpoch >= s.device_epoch;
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

export async function getRawSetting(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

export async function deleteSetting(db: D1Database, key: string): Promise<void> {
  await db.prepare('DELETE FROM settings WHERE key = ?').bind(key).run();
}

export async function getChatState(db: D1Database, tgId: number): Promise<ChatState | null> {
  const raw = await getRawSetting(db, `chat_state:${tgId}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ChatState;
    if (!parsed || parsed.expiresAt < Date.now()) {
      await deleteSetting(db, `chat_state:${tgId}`);
      return null;
    }
    return parsed;
  } catch {
    await deleteSetting(db, `chat_state:${tgId}`);
    return null;
  }
}

export async function setChatState(
  db: D1Database,
  tgId: number,
  state: Omit<ChatState, 'expiresAt'>,
  ttlMs = 10 * 60 * 1000,
): Promise<void> {
  const payload: ChatState = { ...state, expiresAt: Date.now() + ttlMs };
  await setSetting(db, `chat_state:${tgId}`, JSON.stringify(payload));
}

export async function clearChatState(db: D1Database, tgId: number): Promise<void> {
  await deleteSetting(db, `chat_state:${tgId}`);
}

export async function isAdminUser(env: Env, tgId: number): Promise<boolean> {
  if (tgId === PRIMARY_ADMIN_ID) return true;
  if (isAdminId(tgId, env)) return true;
  const extra = await getRawSetting(env.DB, 'extra_admin_ids');
  return isAdminId(tgId, env, extra || '');
}

export async function getAllAdminIds(env: Env): Promise<number[]> {
  const set = new Set<number>([PRIMARY_ADMIN_ID]);
  for (const part of (env.ADMIN_IDS || '').split(',')) {
    const n = Number(part.trim());
    if (Number.isSafeInteger(n) && n > 0) set.add(n);
  }
  const extra = (await getRawSetting(env.DB, 'extra_admin_ids')) || '';
  for (const part of extra.split(',')) {
    const n = Number(part.trim());
    if (Number.isSafeInteger(n) && n > 0) set.add(n);
  }
  return Array.from(set).sort((a, b) => a - b);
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

export async function sendTelegramMessageSafe(
  botToken: string,
  chatId: string | number,
  htmlBody: string,
): Promise<{ sent: boolean; status?: number; retryAfter?: number; error?: string }> {
  try {
    let res = await fetchWithTimeout(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: htmlBody,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        }),
      },
      3000,
    );

    if (res.ok) return { sent: true, status: res.status };

    if (res.status === 429) {
      const errData = (await res.json().catch(() => ({}))) as { parameters?: { retry_after?: number } };
      return { sent: false, status: 429, retryAfter: errData.parameters?.retry_after ?? 5 };
    }

    const errText = await res.text().catch(() => '');
    if (res.status === 400 && isTelegramEntityError(errText)) {
      res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: stripTelegramHtml(htmlBody),
          disable_web_page_preview: true,
        }),
      });
      if (res.ok) return { sent: true, status: res.status };
      return { sent: false, status: res.status, error: await res.text().catch(() => '') };
    }

    return { sent: false, status: res.status, error: redactSensitive(errText) };
  } catch (err) {
    return { sent: false, error: redactSensitive(err) };
  }
}

export async function sendLogChannelEvent(
  env: Env,
  htmlBody: string,
): Promise<{ sent: boolean; error?: string }> {
  if (!env.BOT_TOKEN) return { sent: false, error: 'BOT_TOKEN missing' };
  const settings = await getSettings(env.DB);
  if (!settings.logs_channel_id) return { sent: false, error: 'logs_channel_id unset' };
  const res = await sendTelegramMessageSafe(env.BOT_TOKEN, settings.logs_channel_id, htmlBody);
  return { sent: res.sent, error: res.error };
}

export async function getUser(db: D1Database, tgId: number): Promise<UserRow | null> {
  return db.prepare('SELECT * FROM users WHERE tg_id = ?').bind(tgId).first<UserRow>();
}

export async function upsertUserProfile(
  db: D1Database,
  input: { tg_id: number; username?: string; first_name?: string; referrer_id?: number | null },
): Promise<{ user: UserRow; isNew: boolean }> {
  const existing = await getUser(db, input.tg_id);
  const now = Date.now();

  if (existing) {
    const nextUsername = input.username ?? existing.username;
    const nextFirstName = input.first_name ?? existing.first_name;
    if (nextUsername !== existing.username || nextFirstName !== existing.first_name) {
      await db
        .prepare('UPDATE users SET username = ?, first_name = ?, updated_at = ? WHERE tg_id = ?')
        .bind(nextUsername, nextFirstName, now, input.tg_id)
        .run()
        .catch((err) => {
          console.warn(`[db] upsertUserProfile update user_id=${input.tg_id}:`, err instanceof Error ? err.message : String(err));
        });
    }
    return {
      user: {
        ...existing,
        username: nextUsername,
        first_name: nextFirstName,
        updated_at: now,
      },
      isNew: false,
    };
  }

  // Isolate referral check so a missing/invalid referrer never aborts new user signup
  let validReferrer: number | null = null;
  if (input.referrer_id && input.referrer_id !== input.tg_id) {
    try {
      const refUser = await getUser(db, input.referrer_id);
      if (refUser && !refUser.is_banned) validReferrer = refUser.tg_id;
    } catch (err) {
      console.warn(`[db] referrer lookup user_id=${input.tg_id} ref=${input.referrer_id}:`, err instanceof Error ? err.message : String(err));
    }
  }

  // Race-safe insert: double-tapping /start cannot throw a UNIQUE constraint error
  await db
    .prepare(
      `INSERT INTO users (
        tg_id, username, first_name, referrer_id, balance, pending_penalty,
        total_earned, total_withdrawn, refer_count, device_verified, survey_completed,
        is_banned, joined_at, updated_at
      ) VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, ?, ?)
      ON CONFLICT(tg_id) DO NOTHING`,
    )
    .bind(input.tg_id, input.username ?? null, input.first_name ?? null, validReferrer, now, now)
    .run();

  const saved = await getUser(db, input.tg_id);
  if (saved) {
    return { user: saved, isNew: saved.joined_at === now };
  }

  return {
    user: {
      tg_id: input.tg_id,
      username: input.username ?? null,
      first_name: input.first_name ?? null,
      referrer_id: validReferrer,
      balance: 0,
      pending_penalty: 0,
      total_earned: 0,
      total_withdrawn: 0,
      refer_count: 0,
      device_hash: null,
      device_verified: 0,
      device_verified_at: null,
      survey_completed: 0,
      is_banned: 0,
      joined_at: now,
      updated_at: now,
    },
    isNew: true,
  };
}

export async function logNewUserJoined(env: Env, user: UserRow): Promise<void> {
  await sendLogChannelEvent(
    env,
    tgQuoteLog(
      'NEW USER JOINED',
      [
        `User: <code>${user.tg_id}</code> (${escapeHtml(user.first_name || 'Member')})`,
        ...(user.username ? [`Handle: @${escapeHtml(user.username)}`] : []),
        `Referred By: <code>${user.referrer_id ?? 'Direct'}</code>`,
      ],
      EMOJI_IDS.newBadge,
    ),
  );
}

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
 * STRICTLY ONE-TIME post-device-verification bonus (plus one-time referral credit).
 * Uses atomic INSERT OR IGNORE primary-key markers in D1 so it can NEVER double-credit,
 * even under concurrent requests or repeated /start calls.
 */
export async function creditVerifiedSignupAndReferral(
  env: Env,
  tgId: number,
): Promise<{ signupCredited: boolean; referrerCredited: boolean; rewardAmount?: number }> {
  const settings = await getSettings(env.DB);
  const user = await getUser(env.DB, tgId);
  if (!user || user.is_banned) return { signupCredited: false, referrerCredited: false };

  const adminBypass = await isAdminUser(env, tgId);
  // Strictly credit ONLY after device verification completes (admins bypass gate but still claim at most once)
  if (!adminBypass && settings.device_verify_enabled && !user.device_verified) {
    return { signupCredited: false, referrerCredited: false };
  }

  // Respect legacy audit_logs entries so previously credited accounts are never double-credited
  const existingLegacy = await env.DB
    .prepare(
      `SELECT id FROM audit_logs
       WHERE event_type IN ('signup_bonus_credited', 'onetime_verify_bonus_credited')
         AND tg_id = ?
       LIMIT 1`,
    )
    .bind(tgId)
    .first<{ id: number }>();

  const claimKey = `onetime_verify_bonus:${tgId}`;
  const now = Date.now();

  if (existingLegacy) {
    // Backfill the unique key silently so future checks hit the PK directly
    await env.DB
      .prepare('INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .bind(claimKey, `legacy:${existingLegacy.id}`, now)
      .run()
      .catch(() => undefined);
    return { signupCredited: false, referrerCredited: false };
  }

  const settled = Math.min(user.pending_penalty, settings.signup_bonus);
  const netAdded = Math.max(0, settings.signup_bonus - settled);

  // Single atomic D1 batch: unique flag insert gates both balance update & ledger entry
  const bonusBatch = await env.DB.batch([
    env.DB
      .prepare('INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .bind(claimKey, `amt:${settings.signup_bonus}:at:${now}`, now),
    env.DB
      .prepare(
        `UPDATE users
         SET balance = balance + ?,
             pending_penalty = MAX(0, pending_penalty - ?),
             total_earned = total_earned + ?,
             updated_at = ?
         WHERE tg_id = ? AND changes() = 1`,
      )
      .bind(netAdded, settled, netAdded, now, tgId),
    env.DB
      .prepare(
        `INSERT INTO audit_logs (event_type, tg_id, meta_json, created_at)
         SELECT 'onetime_verify_bonus_credited', ?, ?, ?
         WHERE changes() = 1`,
      )
      .bind(tgId, JSON.stringify({ gross: settings.signup_bonus, netAdded, penaltySettled: settled }), now),
  ]);

  const signupCredited = (bonusBatch[0].meta.changes ?? 0) === 1 && (bonusBatch[1].meta.changes ?? 0) === 1;
  if (!signupCredited) {
    return { signupCredited: false, referrerCredited: false };
  }

  let referrerCredited = false;
  if (user.referrer_id && user.referrer_id !== tgId) {
    const referrer = await getUser(env.DB, user.referrer_id);
    if (referrer && !referrer.is_banned) {
      const refClaimKey = `onetime_ref_bonus:${tgId}`;
      const refSettled = Math.min(referrer.pending_penalty, settings.refer_bonus);
      const refNet = Math.max(0, settings.refer_bonus - refSettled);
      const refBatch = await env.DB.batch([
        env.DB
          .prepare('INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
          .bind(refClaimKey, `ref:${referrer.tg_id}:amt:${settings.refer_bonus}`, now),
        env.DB
          .prepare(
            `UPDATE users
             SET balance = balance + ?,
                 pending_penalty = MAX(0, pending_penalty - ?),
                 total_earned = total_earned + ?,
                 refer_count = refer_count + 1,
                 updated_at = ?
             WHERE tg_id = ? AND changes() = 1`,
          )
          .bind(refNet, refSettled, refNet, now, referrer.tg_id),
        env.DB
          .prepare(
            `INSERT INTO audit_logs (event_type, tg_id, meta_json, created_at)
             SELECT 'referral_bonus_credited', ?, ?, ?
             WHERE changes() = 1`,
          )
          .bind(
            referrer.tg_id,
            JSON.stringify({ referred_tg_id: tgId, gross: settings.refer_bonus, netAdded: refNet, settled: refSettled }),
            now,
          ),
      ]);
      referrerCredited = (refBatch[0].meta.changes ?? 0) === 1 && (refBatch[1].meta.changes ?? 0) === 1;
    }
  }

  await sendLogChannelEvent(
    env,
    tgQuoteLog(
      'ONE-TIME BONUS CREDITED',
      [
        `User: <code>${tgId}</code> (${escapeHtml(user.first_name || 'Member')})`,
        `Referrer: <code>${user.referrer_id ?? 'Direct'}</code>`,
        `Verify Bonus: <b>INR ${netAdded}</b>` + (settled > 0 ? ` (Settled INR ${settled})` : ''),
        `Refer Reward: <b>${referrerCredited ? `INR ${settings.refer_bonus}` : 'N/A'}</b>`,
      ],
      EMOJI_IDS.verifiedBadge,
    ),
  );

  return { signupCredited: true, referrerCredited, rewardAmount: netAdded };
}

export async function getOneTimeBonusStatus(
  env: Env,
  tgId: number,
): Promise<{ claimed: boolean; deviceVerified: boolean; amount: number }> {
  const settings = await getSettings(env.DB);
  const user = await getUser(env.DB, tgId);
  const isAdmin = await isAdminUser(env, tgId);
  const deviceVerified = user ? await isUserDeviceVerified(env.DB, user, settings, isAdmin) : false;

  const flag = await getRawSetting(env.DB, `onetime_verify_bonus:${tgId}`);
  if (flag) {
    return { claimed: true, deviceVerified, amount: settings.signup_bonus };
  }
  const legacy = await env.DB
    .prepare(
      `SELECT id FROM audit_logs
       WHERE event_type IN ('signup_bonus_credited', 'onetime_verify_bonus_credited')
         AND tg_id = ?
       LIMIT 1`,
    )
    .bind(tgId)
    .first<{ id: number }>();

  return {
    claimed: Boolean(legacy),
    deviceVerified,
    amount: settings.signup_bonus,
  };
}

export async function claimOneTimeVerifyBonus(
  env: Env,
  tgId: number,
): Promise<{ ok: boolean; error?: string; reward?: number; newBalance?: number }> {
  const settings = await getSettings(env.DB);
  const user = await getUser(env.DB, tgId);
  if (!user || user.is_banned) return { ok: false, error: 'Account unavailable' };

  const isAdmin = await isAdminUser(env, tgId);
  const verified = await isUserDeviceVerified(env.DB, user, settings, isAdmin);
  if (!verified) {
    return { ok: false, error: 'Complete one-time Device Verification first to unlock this bonus.' };
  }

  const res = await creditVerifiedSignupAndReferral(env, tgId);
  if (!res.signupCredited) {
    return { ok: false, error: 'Your one-time verification bonus has already been claimed.' };
  }

  const updated = await getUser(env.DB, tgId);
  return {
    ok: true,
    reward: res.rewardAmount ?? settings.signup_bonus,
    newBalance: updated?.balance ?? user.balance,
  };
}

/**
 * Admin-only helper: returns RC Stock inventory breakdown by denomination.
 * Never expose this to regular user API responses or user-facing bot menus.
 */
export async function getRcStockSummary(
  db: D1Database,
): Promise<{ totalUnused: number; totalClaimed: number; byDenom: Array<{ denomination: number; unused: number; claimed: number }> }> {
  const { results } = await db
    .prepare(
      `SELECT denomination,
              SUM(CASE WHEN status = 'unused' THEN 1 ELSE 0 END) AS unused,
              SUM(CASE WHEN status = 'claimed' THEN 1 ELSE 0 END) AS claimed
       FROM rc_stock
       GROUP BY denomination
       ORDER BY denomination ASC`,
    )
    .all<{ denomination: number; unused: number; claimed: number }>();

  let totalUnused = 0;
  let totalClaimed = 0;
  const byDenom = (results || []).map((r) => {
    const unused = Number(r.unused || 0);
    const claimed = Number(r.claimed || 0);
    totalUnused += unused;
    totalClaimed += claimed;
    return { denomination: Number(r.denomination), unused, claimed };
  });

  return { totalUnused, totalClaimed, byDenom };
}

/**
 * Instant atomic stock-backed withdrawal:
 * - Verifies balance, Device Shield, Live Funds pool, and available RC code in stock.
 * - Claims one unused code, deducts user balance, decrements Live Funds pool, records receipt as 'completed'.
 * - Immediately delivers full code to user receipt/chat & logs masked code (***27828) to Logs Group.
 * - Never leaks raw stock counts to normal users.
 */
export async function processInstantStockWithdrawal(
  env: Env,
  tgId: number,
  opts?: { sendBotReceipt?: boolean; idempotencyKey?: string },
): Promise<{
  ok: boolean;
  error?: string;
  withdrawal?: WithdrawalRow;
  newBalance?: number;
  remainingFunds?: number;
}> {
  await enableForeignKeys(env.DB);
  const settings = await getSettings(env.DB);
  const user = await getUser(env.DB, tgId);

  if (!user) return { ok: false, error: 'Account not found' };
  if (user.is_banned) return { ok: false, error: 'Account is suspended' };
  if (settings.maintenance_mode) return { ok: false, error: 'Withdrawals are temporarily paused for maintenance.' };

  const adminBypass = await isAdminUser(env, tgId);
  const verified = await isUserDeviceVerified(env.DB, user, settings, adminBypass);
  if (!verified) {
    return { ok: false, error: 'Complete Device Verification in the Mini App first.' };
  }

  const gross = settings.withdraw_amount;
  const fee = settings.withdraw_fee;
  const net = settings.net_rc_value;
  const requiredBalance = Math.max(settings.min_withdraw, gross);

  if (user.balance < requiredBalance) {
    return { ok: false, error: `Minimum withdrawal balance is INR ${requiredBalance}.` };
  }
  if (settings.total_funds < gross) {
    return { ok: false, error: 'Live Funds pool is temporarily low. Please try again after restock.' };
  }

  // Optional idempotency guard prevents double-tap / replay duplicate withdrawals
  const cleanIdem = (opts?.idempotencyKey || '').replace(/[^a-zA-Z0-9:_-]/g, '').slice(0, 64);
  const idemKey = cleanIdem ? `idem_wd:${tgId}:${cleanIdem}` : '';
  if (idemKey) {
    const reserve = await env.DB
      .prepare('INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .bind(idemKey, 'pending', Date.now())
      .run();
    if ((reserve.meta.changes ?? 0) !== 1) {
      return { ok: false, error: 'This withdrawal request was already processed.' };
    }
  }

  let claimedStock: RcStockRow | null = null;
  let claimedAt = 0;

  // Atomic conditional voucher claim + atomic Live Funds decrement + atomic balance debit (retries on contention)
  for (let attempt = 0; attempt < 3; attempt++) {
    let candidate = await env.DB
      .prepare("SELECT * FROM rc_stock WHERE status = 'unused' AND denomination = ? ORDER BY id ASC LIMIT 1")
      .bind(net)
      .first<RcStockRow>();
    if (!candidate && gross !== net) {
      candidate = await env.DB
        .prepare("SELECT * FROM rc_stock WHERE status = 'unused' AND denomination = ? ORDER BY id ASC LIMIT 1")
        .bind(gross)
        .first<RcStockRow>();
    }
    if (!candidate) {
      if (idemKey) await deleteSetting(env.DB, idemKey).catch(() => undefined);
      return {
        ok: false,
        error: `INR ${net} Play Store codes are temporarily out of supply. Please check back shortly.`,
      };
    }

    const now = Date.now() + attempt;
    const masked = maskRcCode(candidate.code);

    const claimBatch = await env.DB.batch([
      env.DB
        .prepare("UPDATE rc_stock SET status = 'claimed', claimed_by = ?, claimed_at = ? WHERE id = ? AND status = 'unused'")
        .bind(tgId, now, candidate.id),
      env.DB
        .prepare(
          `UPDATE settings
           SET value = CAST(CAST(value AS INTEGER) - ? AS TEXT),
               updated_at = ?
           WHERE key = 'total_funds'
             AND CAST(value AS INTEGER) >= ?
             AND EXISTS (SELECT 1 FROM rc_stock WHERE id = ? AND status = 'claimed' AND claimed_by = ? AND claimed_at = ?)`,
        )
        .bind(gross, now, gross, candidate.id, tgId, now),
      env.DB
        .prepare(
          `UPDATE users
           SET balance = balance - ?,
               total_withdrawn = total_withdrawn + ?,
               updated_at = ?
           WHERE tg_id = ? AND balance >= ? AND changes() = 1`,
        )
        .bind(gross, gross, now, tgId, requiredBalance),
      env.DB
        .prepare(
          `INSERT INTO withdrawals (tg_id, gross_amount, fee_amount, net_rc_value, rc_code, masked_code, status, created_at)
           SELECT ?, ?, ?, ?, ?, ?, 'completed', ?
           WHERE changes() = 1`,
        )
        .bind(tgId, gross, fee, net, candidate.code, masked, now),
    ]);

    const stockOk = (claimBatch[0].meta.changes ?? 0) === 1;
    const fundsOk = (claimBatch[1].meta.changes ?? 0) === 1;
    const debitOk = (claimBatch[2].meta.changes ?? 0) === 1;
    const insertOk = (claimBatch[3].meta.changes ?? 0) === 1;

    if (stockOk && fundsOk && debitOk && insertOk) {
      claimedStock = candidate;
      claimedAt = now;
      break;
    }

    // Compensating rollback if a later conditional guard failed
    if (stockOk) {
      await env.DB
        .prepare("UPDATE rc_stock SET status = 'unused', claimed_by = NULL, claimed_at = NULL WHERE id = ? AND claimed_by = ? AND claimed_at = ?")
        .bind(candidate.id, tgId, now)
        .run()
        .catch(() => undefined);
    }
    if (fundsOk && !debitOk) {
      await env.DB
        .prepare("UPDATE settings SET value = CAST(CAST(value AS INTEGER) + ? AS TEXT), updated_at = ? WHERE key = 'total_funds'")
        .bind(gross, Date.now())
        .run()
        .catch(() => undefined);
      if (idemKey) await deleteSetting(env.DB, idemKey).catch(() => undefined);
      return { ok: false, error: 'Insufficient balance for this withdrawal.' };
    }
    if (stockOk && !fundsOk) {
      if (idemKey) await deleteSetting(env.DB, idemKey).catch(() => undefined);
      return { ok: false, error: 'Live Funds pool is temporarily low. Please try again after restock.' };
    }
    // Otherwise another request grabbed candidate.id — loop retries cleanly with next unused code
  }

  if (!claimedStock) {
    if (idemKey) await deleteSetting(env.DB, idemKey).catch(() => undefined);
    return { ok: false, error: 'Could not complete payout due to high traffic. Please retry.' };
  }

  const masked = maskRcCode(claimedStock.code);
  const withdrawal = await env.DB
    .prepare('SELECT * FROM withdrawals WHERE tg_id = ? AND created_at = ? ORDER BY id DESC LIMIT 1')
    .bind(tgId, claimedAt)
    .first<WithdrawalRow>();

  if (idemKey) {
    await setSetting(env.DB, idemKey, `done:${withdrawal?.id ?? 0}`).catch(() => undefined);
  }

  const freshSettings = await getSettings(env.DB);
  const nextFunds = freshSettings.total_funds;

  await logAudit(env.DB, 'withdrawal_instant_completed', tgId, {
    withdrawal_id: withdrawal?.id,
    gross,
    fee,
    net,
    masked_code: masked,
    remaining_funds: nextFunds,
  });

  if (opts?.sendBotReceipt !== false && env.BOT_TOKEN) {
    await sendTelegramMessageSafe(
      env.BOT_TOKEN,
      tgId,
      tgQuoteLog(
        'INSTANT PAYOUT DELIVERED',
        [
          `Receipt: <code>#${withdrawal?.id ?? 0}</code>`,
          `Deducted: <b>INR ${gross}</b>` + (fee > 0 ? ` (Fee INR ${fee})` : ''),
          `Play Store RC Value: <b>INR ${net}</b>`,
          `Code: <code>${escapeHtml(claimedStock.code)}</code>`,
          `Ref: <code>${escapeHtml(masked)}</code>`,
        ],
        EMOJI_IDS.verifiedGreen,
      ),
    );
  }

  await sendLogChannelEvent(
    env,
    tgQuoteLog(
      'INSTANT PAYOUT SETTLED',
      [
        `User: <code>${tgId}</code> (${escapeHtml(user.first_name || 'Member')})`,
        `Receipt: <code>#${withdrawal?.id ?? 0}</code>`,
        `Deducted: <b>INR ${gross}</b> -> RC <b>INR ${net}</b>` + (fee > 0 ? ` (Fee INR ${fee})` : ''),
        `Code: <code>${escapeHtml(masked)}</code>`,
        `Live Funds Left: <b>INR ${nextFunds}</b>`,
      ],
      EMOJI_IDS.playStorePrimary,
    ),
  );

  const updatedUser = await getUser(env.DB, tgId);
  return {
    ok: true,
    withdrawal: withdrawal!,
    newBalance: updatedUser?.balance ?? Math.max(0, user.balance - gross),
    remainingFunds: nextFunds,
  };
}

export async function redeemGiftcode(
  env: Env,
  tgId: number,
  rawCode: string,
): Promise<{ ok: boolean; error?: string; reward?: number; penaltySettled?: number; newBalance?: number }> {
  await enableForeignKeys(env.DB);
  const code = rawCode.trim().toUpperCase();
  if (!code) return { ok: false, error: 'Enter a gift code' };

  const user = await getUser(env.DB, tgId);
  if (!user || user.is_banned) return { ok: false, error: 'Account unavailable' };

  const settings = await getSettings(env.DB);
  const adminBypass = await isAdminUser(env, tgId);
  const verified = await isUserDeviceVerified(env.DB, user, settings, adminBypass);
  if (!verified) {
    return { ok: false, error: 'Complete one-time Device Verification first.' };
  }

  const gift = await env.DB.prepare('SELECT * FROM giftcodes WHERE code = ?').bind(code).first<GiftcodeRow>();
  if (!gift || !gift.is_active) return { ok: false, error: 'Gift code is invalid or inactive' };
  const now = Date.now();
  if (gift.expires_at && gift.expires_at < now) return { ok: false, error: 'Gift code has expired' };
  if (gift.claimed_count >= gift.max_claims) return { ok: false, error: 'Gift code claim limit reached' };

  const already = await env.DB
    .prepare('SELECT id FROM giftcode_claims WHERE code = ? AND tg_id = ?')
    .bind(code, tgId)
    .first<{ id: number }>();
  if (already) return { ok: false, error: 'You already redeemed this gift code' };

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
      .prepare('INSERT OR IGNORE INTO giftcode_claims (code, tg_id, claimed_at) SELECT ?, ?, ? WHERE changes() > 0')
      .bind(code, tgId, now),
    env.DB
      .prepare(
        `UPDATE users
         SET balance = balance + ?,
             pending_penalty = MAX(0, pending_penalty - ?),
             total_earned = total_earned + ?,
             updated_at = ?
         WHERE tg_id = ? AND changes() = 1`,
      )
      .bind(netAdded, settled, netAdded, now, tgId),
  ]);

  if ((batchRes[0].meta.changes ?? 0) !== 1 || (batchRes[1].meta.changes ?? 0) !== 1 || (batchRes[2].meta.changes ?? 0) !== 1) {
    return { ok: false, error: 'Gift code could not be redeemed (exhausted or already used)' };
  }

  await logAudit(env.DB, 'giftcode_redeemed', tgId, {
    masked_code: maskRcCode(code),
    reward: gift.reward_amount,
    settled,
    netAdded,
  });
  const updated = await getUser(env.DB, tgId);
  return {
    ok: true,
    reward: netAdded,
    penaltySettled: settled,
    newBalance: updated?.balance ?? user.balance + netAdded,
  };
}

export async function verifyAndBindDevice(
  env: Env,
  tgId: number,
  deviceHash: string,
  userAgentHash: string,
  risk?: { flaggedReason?: string },
): Promise<{ ok: boolean; status: 'verified' | 'flagged' | 'bypassed'; error?: string; maskedId?: string; epoch?: number }> {
  await enableForeignKeys(env.DB);
  const settings = await getSettings(env.DB);
  const now = Date.now();
  const maskedId = maskDeviceHash(deviceHash);

  const adminBypass = await isAdminUser(env, tgId);
  if (adminBypass || !settings.device_verify_enabled) {
    await env.DB.batch([
      env.DB
        .prepare('UPDATE users SET device_verified = 1, device_verified_at = ?, updated_at = ? WHERE tg_id = ?')
        .bind(now, now, tgId),
      env.DB
        .prepare(
          `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .bind(`device_epoch:${tgId}`, String(settings.device_epoch), now),
    ]);
    return { ok: true, status: 'bypassed', maskedId: adminBypass ? 'ADMIN' : maskedId, epoch: settings.device_epoch };
  }

  // Flag suspicious emulator / clone / VPN heuristics cleanly with masked device ID
  if (risk?.flaggedReason) {
    await logAudit(env.DB, 'device_flagged_heuristic', tgId, {
      masked_device: maskedId,
      reason: risk.flaggedReason,
    });
    await sendLogChannelEvent(
      env,
      tgQuoteLog(
        'CLONE / EMULATOR / VPN FLAG',
        [
          `User: <code>${tgId}</code>`,
          `Device ID: <code>${escapeHtml(maskedId)}</code>`,
          `Reason: <b>${escapeHtml(risk.flaggedReason)}</b>`,
        ],
        EMOJI_IDS.alertDouble,
      ),
    );
    return {
      ok: false,
      status: 'flagged',
      maskedId,
      error: `Security check blocked this device: ${risk.flaggedReason}. Disable VPN/emulator and retry.`,
    };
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
      masked_device: maskedId,
      primary_tg_id: existing.primary_tg_id,
    });
    await sendLogChannelEvent(
      env,
      tgQuoteLog(
        'DUPLICATE DEVICE FLAG',
        [
          `Blocked User: <code>${tgId}</code>`,
          `Primary Bound User: <code>${existing.primary_tg_id}</code>`,
          `Device ID: <code>${escapeHtml(maskedId)}</code>`,
          `Reason: <b>Duplicate device / clone detected</b>`,
        ],
        EMOJI_IDS.alertDouble,
      ),
    );
    return {
      ok: false,
      status: 'flagged',
      maskedId,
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
      .prepare('UPDATE users SET device_hash = ?, device_verified = 1, device_verified_at = ?, updated_at = ? WHERE tg_id = ?')
      .bind(deviceHash, now, now, tgId),
    env.DB
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(`device_epoch:${tgId}`, String(settings.device_epoch), now),
  ]);

  await logAudit(env.DB, 'device_verified', tgId, {
    masked_device: maskedId,
    epoch: settings.device_epoch,
  });
  await sendLogChannelEvent(
    env,
    tgQuoteLog(
      'DEVICE VERIFIED',
      [
        `User: <code>${tgId}</code>`,
        `Device ID: <code>${escapeHtml(maskedId)}</code>`,
        `Version Epoch: <b>v${settings.device_epoch}</b>`,
        `Shield Status: <b>Passed</b>`,
      ],
      EMOJI_IDS.verifiedGreen,
    ),
  );

  return { ok: true, status: 'verified', maskedId, epoch: settings.device_epoch };
}

export async function resetSingleUserDevice(
  env: Env,
  targetId: number,
  adminTgId: number,
): Promise<void> {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM device_bindings WHERE primary_tg_id = ?').bind(targetId),
    env.DB
      .prepare('UPDATE users SET device_hash = NULL, device_verified = 0, device_verified_at = NULL, updated_at = ? WHERE tg_id = ?')
      .bind(Date.now(), targetId),
    env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(`device_epoch:${targetId}`),
    env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(`verify_msg_id:${targetId}`),
  ]);
  await logAudit(env.DB, 'device_unbound', targetId, { by_admin: adminTgId });
  await sendLogChannelEvent(
    env,
    tgQuoteLog(
      'USER DEVICE RESET',
      [
        `Target User: <code>${targetId}</code>`,
        `Reset By Admin: <code>${adminTgId}</code>`,
        `Action: User must re-verify on next /start.`,
      ],
      EMOJI_IDS.warningTriangle,
    ),
  );
}

/**
 * Increments global device_epoch and clears device_verified across ALL users,
 * forcing everyone back through the one-time Mini App Device Verification gate.
 */
export async function resetAllDeviceVerifications(
  env: Env,
  adminTgId: number,
): Promise<{ newEpoch: number }> {
  const settings = await getSettings(env.DB);
  const newEpoch = settings.device_epoch + 1;
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM device_bindings'),
    env.DB.prepare('UPDATE users SET device_hash = NULL, device_verified = 0, device_verified_at = NULL, updated_at = ?').bind(now),
    env.DB.prepare("DELETE FROM settings WHERE key LIKE 'device_epoch:%' OR key LIKE 'verify_msg_id:%'"),
    env.DB
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES ('device_epoch', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(String(newEpoch), now),
  ]);
  await logAudit(env.DB, 'device_global_reset', adminTgId, { new_epoch: newEpoch });
  await sendLogChannelEvent(
    env,
    tgQuoteLog(
      'GLOBAL RE-VERIFY TRIGGERED',
      [
        `New Device Epoch: <b>v${newEpoch}</b>`,
        `Triggered By Admin: <code>${adminTgId}</code>`,
        `All users must re-verify their device before accessing the bot.`,
      ],
      EMOJI_IDS.alertDouble,
    ),
  );
  return { newEpoch };
}

let cachedBotIdToken = '';
let cachedBotId = 0;

async function getBotTelegramId(botToken: string): Promise<number | null> {
  if (cachedBotId > 0 && cachedBotIdToken === botToken) return cachedBotId;
  const meRes = await fetchWithTimeout(`https://api.telegram.org/bot${botToken}/getMe`, undefined, 2500);
  const meData = (await meRes.json()) as { ok: boolean; result?: { id: number } };
  if (!meData.ok || !meData.result?.id) return null;
  cachedBotIdToken = botToken;
  cachedBotId = meData.result.id;
  return cachedBotId;
}

const adminAlertCache = new Map<string, number>();
const ADMIN_ALERT_COOLDOWN_MS = 30 * 60 * 1000;

/**
 * Normalizes Telegram channel identifiers cleanly:
 * - Preserves -100... IDs and @usernames
 * - Converts bare positive 9-14 digit numeric channel IDs into -100<id>
 * - Extracts @username from t.me/<name> links
 */
export function normalizeChannelId(raw: string): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return '';
  if (/^-100\d+$/.test(cleaned)) return cleaned;
  if (/^\d{9,14}$/.test(cleaned)) return `-100${cleaned}`;
  if (/^@[A-Za-z0-9_]{4,}$/.test(cleaned)) return cleaned;
  const pub = cleaned.match(/^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/([A-Za-z0-9_]{4,})(?:\/.*)?$/i);
  if (pub && !pub[1].startsWith('+') && pub[1].toLowerCase() !== 'joinchat') {
    return `@${pub[1]}`;
  }
  return cleaned;
}

export function channelIdsMatch(a: string, b: string): boolean {
  const na = normalizeChannelId(a).toLowerCase();
  const nb = normalizeChannelId(b).toLowerCase();
  if (!na || !nb) return false;
  if (na === nb) return true;
  const stripNeg100 = (v: string) => v.replace(/^-100/, '').replace(/^-/, '');
  if (/^-?\d{6,}$/.test(na) && /^-?\d{6,}$/.test(nb)) {
    return stripNeg100(na) === stripNeg100(nb);
  }
  return false;
}

/**
 * Resolves a safe clickable Telegram URL for a force-channel inline button.
 * Falls back to https://t.me/<username> when invite_link is missing or lacks scheme.
 */
export function resolveChannelButtonUrl(
  ch: Pick<ForceChannelRow, 'chat_id' | 'invite_link'>,
): string | null {
  const rawLink = (ch.invite_link || '').trim();
  if (rawLink) {
    if (isSafeExternalUrl(rawLink)) return rawLink;
    if (/^(?:t\.me|telegram\.me)\/.+/i.test(rawLink)) {
      const prefixed = `https://${rawLink}`;
      if (isSafeExternalUrl(prefixed)) return prefixed;
    }
  }
  const cid = (ch.chat_id || '').trim();
  if (/^@[A-Za-z0-9_]{4,}$/.test(cid)) {
    const built = `https://t.me/${cid.slice(1)}`;
    if (isSafeExternalUrl(built)) return built;
  }
  return null;
}

export interface ForceChannelRepairSummary {
  totalBefore: number;
  repaired: number;
  purged: number;
  deduped: number;
  migratedJoins: number;
  remaining: number;
}

/**
 * Deterministic, schema-safe D1 repair helper for force_channels & channel_joins.
 * Normalizes chat_id (-100... / @username) and invite_link (https://...),
 * purges corrupted/unusable rows with no valid URL, deduplicates collisions,
 * and keeps channel_joins aligned with canonical chat_id values.
 */
export async function repairAndNormalizeForceChannels(db: D1Database): Promise<ForceChannelRepairSummary> {
  const { results: rawRows } = await db
    .prepare('SELECT * FROM force_channels ORDER BY is_active DESC, bot_is_admin DESC, id DESC')
    .all<ForceChannelRow>();
  const rows = rawRows || [];

  let repaired = 0;
  let purged = 0;
  let deduped = 0;
  let migratedJoins = 0;
  const seenCanonical = new Map<string, string>(); // lower(canonical) -> canonical chat_id
  const validCanonicalLower = new Set<string>();

  for (const row of rows) {
    const rawChatId = String(row.chat_id || '').trim();
    const normChatId = normalizeChannelId(rawChatId);
    const stageValid = row.stage === 'bot_start' || row.stage === 'app_open';
    const resolvedUrl = resolveChannelButtonUrl({ chat_id: normChatId, invite_link: row.invite_link });

    if (!normChatId || !stageValid || !resolvedUrl) {
      await db.prepare('DELETE FROM force_channels WHERE id = ?').bind(row.id).run();
      purged++;
      continue;
    }

    const key = normChatId.toLowerCase();
    if (seenCanonical.has(key)) {
      await db.prepare('DELETE FROM force_channels WHERE id = ?').bind(row.id).run();
      deduped++;
      continue;
    }
    seenCanonical.set(key, normChatId);
    validCanonicalLower.add(key);

    const nextTitle = String(row.title || '').trim() || normChatId;
    if (normChatId !== rawChatId || resolvedUrl !== (row.invite_link || '').trim() || nextTitle !== row.title) {
      const res = await db
        .prepare('UPDATE force_channels SET chat_id = ?, title = ?, invite_link = ? WHERE id = ?')
        .bind(normChatId, nextTitle, resolvedUrl, row.id)
        .run()
        .catch(() => null);
      if (res) repaired++;
    }
  }

  // Align channel_joins chat_id values & remove orphaned rows pointing at purged channels
  const { results: joinRows } = await db
    .prepare('SELECT id, tg_id, chat_id FROM channel_joins')
    .all<{ id: number; tg_id: number; chat_id: string }>()
    .catch(() => ({ results: [] as Array<{ id: number; tg_id: number; chat_id: string }> }));

  for (const jr of joinRows || []) {
    const rawCid = String(jr.chat_id || '').trim();
    const normCid = normalizeChannelId(rawCid);
    const canonical = seenCanonical.get(normCid.toLowerCase());
    if (!canonical || !validCanonicalLower.has(canonical.toLowerCase())) {
      // Only remove orphan join rows when force_channels itself is empty or row truly doesn't match any valid channel
      await db.prepare('DELETE FROM channel_joins WHERE id = ?').bind(jr.id).run().catch(() => undefined);
      migratedJoins++;
      continue;
    }
    if (rawCid !== canonical) {
      const upd = await db
        .prepare('UPDATE OR IGNORE channel_joins SET chat_id = ? WHERE id = ?')
        .bind(canonical, jr.id)
        .run()
        .catch(() => null);
      if (!upd || (upd.meta.changes ?? 0) === 0) {
        await db.prepare('DELETE FROM channel_joins WHERE id = ?').bind(jr.id).run().catch(() => undefined);
      }
      migratedJoins++;
    }
  }

  const summary: ForceChannelRepairSummary = {
    totalBefore: rows.length,
    repaired,
    purged,
    deduped,
    migratedJoins,
    remaining: seenCanonical.size,
  };
  if (repaired > 0 || purged > 0 || deduped > 0 || migratedJoins > 0) {
    console.info('[force_channel_repair]', JSON.stringify(summary));
  }
  return summary;
}

/**
 * Hard-resets all force_channels and channel_joins rows cleanly (admin action).
 */
export async function resetForceChannelsHard(
  env: Env,
  adminTgId: number,
): Promise<{ deletedChannels: number; deletedJoins: number }> {
  const chCount = (await env.DB.prepare('SELECT COUNT(*) AS c FROM force_channels').first<{ c: number }>())?.c ?? 0;
  const jCount = (await env.DB.prepare('SELECT COUNT(*) AS c FROM channel_joins').first<{ c: number }>())?.c ?? 0;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM channel_joins'),
    env.DB.prepare('DELETE FROM force_channels'),
  ]);
  await logAudit(env.DB, 'force_channels_hard_reset', adminTgId, {
    deleted_channels: chCount,
    deleted_joins: jCount,
  });
  return { deletedChannels: chCount, deletedJoins: jCount };
}

export interface ForceChannelDiagnosticEntry {
  id: number;
  raw_chat_id: string;
  normalized_chat_id: string;
  title: string;
  stage: ForceChannelStage;
  is_active: boolean;
  db_bot_is_admin: boolean;
  resolved_url: string | null;
  invite_ok: boolean;
  bot_live_status: string;
  bot_error_code: number | null;
  bot_error_desc: string | null;
  user_live_status: string;
  user_error_code: number | null;
  user_error_desc: string | null;
  user_join_request_found: boolean;
  user_active_join_found: boolean;
  total_joined: number;
  pending_requests: number;
}

export interface ForceChannelDiagnostics {
  repair: ForceChannelRepairSummary;
  total_channels: number;
  active_channels: number;
  disabled_channels: number;
  bot_token_present: boolean;
  bot_id: number | null;
  target_user_id: number;
  channels: ForceChannelDiagnosticEntry[];
}

/**
 * Admin-only live diagnostic snapshot for force channels:
 * returns exact channel count, normalized IDs, resolved URLs, live bot admin status,
 * target user membership status, and raw Telegram error codes/descriptions.
 */
export async function getForceChannelDiagnostics(
  env: Env,
  targetUserId: number,
): Promise<ForceChannelDiagnostics> {
  const repair = await repairAndNormalizeForceChannels(env.DB);
  const rows = await getChannelsWithCounts(env.DB);
  const botTokenPresent = Boolean(env.BOT_TOKEN && env.BOT_TOKEN.trim());
  const botId = botTokenPresent ? await getBotTelegramId(env.BOT_TOKEN) : null;

  const { results: userJoins } = await env.DB
    .prepare('SELECT chat_id, left_at FROM channel_joins WHERE tg_id = ?')
    .bind(targetUserId)
    .all<{ chat_id: string; left_at: number | null }>()
    .catch(() => ({ results: [] as Array<{ chat_id: string; left_at: number | null }> }));

  const entries: ForceChannelDiagnosticEntry[] = await Promise.all(
    rows.map(async (ch) => {
      const normalizedChatId = normalizeChannelId(ch.chat_id);
      const resolvedUrl = resolveChannelButtonUrl(ch);
      const matchingJoins = (userJoins || []).filter((j) => channelIdsMatch(j.chat_id, ch.chat_id));
      const userJoinReq = matchingJoins.some((j) => j.left_at === -1);
      const userActiveJoin = matchingJoins.some((j) => j.left_at === null);

      let botLiveStatus = 'unchecked';
      let botErrCode: number | null = null;
      let botErrDesc: string | null = null;
      let userLiveStatus = 'unchecked';
      let userErrCode: number | null = null;
      let userErrDesc: string | null = null;

      if (botTokenPresent && botId) {
        try {
          const bRes = await fetchWithTimeout(
            `https://api.telegram.org/bot${env.BOT_TOKEN}/getChatMember?chat_id=${encodeURIComponent(normalizedChatId)}&user_id=${botId}`,
            undefined,
            3000,
          );
          const bJson = (await bRes.json().catch(() => ({ ok: false }))) as {
            ok: boolean;
            error_code?: number;
            description?: string;
            result?: { status?: string };
          };
          if (bJson.ok && bJson.result?.status) {
            botLiveStatus = bJson.result.status;
          } else {
            botLiveStatus = 'error';
            botErrCode = bJson.error_code ?? bRes.status;
            botErrDesc = redactSensitive(bJson.description || `HTTP ${bRes.status}`).slice(0, 120);
          }
        } catch (err) {
          botLiveStatus = 'timeout_or_net';
          botErrDesc = redactSensitive(err).slice(0, 120);
        }
      } else if (!botTokenPresent) {
        botLiveStatus = 'missing_bot_token';
      }

      if (botTokenPresent && targetUserId > 0) {
        try {
          const uRes = await fetchWithTimeout(
            `https://api.telegram.org/bot${env.BOT_TOKEN}/getChatMember?chat_id=${encodeURIComponent(normalizedChatId)}&user_id=${targetUserId}`,
            undefined,
            3000,
          );
          const uJson = (await uRes.json().catch(() => ({ ok: false }))) as {
            ok: boolean;
            error_code?: number;
            description?: string;
            result?: { status?: string };
          };
          if (uJson.ok && uJson.result?.status) {
            userLiveStatus = uJson.result.status;
          } else {
            userLiveStatus = 'error';
            userErrCode = uJson.error_code ?? uRes.status;
            userErrDesc = redactSensitive(uJson.description || `HTTP ${uRes.status}`).slice(0, 120);
          }
        } catch (err) {
          userLiveStatus = 'timeout_or_net';
          userErrDesc = redactSensitive(err).slice(0, 120);
        }
      }

      return {
        id: ch.id,
        raw_chat_id: ch.chat_id,
        normalized_chat_id: normalizedChatId,
        title: ch.title,
        stage: ch.stage,
        is_active: Boolean(ch.is_active),
        db_bot_is_admin: Boolean(ch.bot_is_admin),
        resolved_url: resolvedUrl,
        invite_ok: Boolean(resolvedUrl),
        bot_live_status: botLiveStatus,
        bot_error_code: botErrCode,
        bot_error_desc: botErrDesc,
        user_live_status: userLiveStatus,
        user_error_code: userErrCode,
        user_error_desc: userErrDesc,
        user_join_request_found: userJoinReq,
        user_active_join_found: userActiveJoin,
        total_joined: ch.join_count ?? 0,
        pending_requests: ch.pending_request_count ?? 0,
      };
    }),
  );

  return {
    repair,
    total_channels: entries.length,
    active_channels: entries.filter((e) => e.is_active && e.db_bot_is_admin).length,
    disabled_channels: entries.filter((e) => !e.is_active || !e.db_bot_is_admin).length,
    bot_token_present: botTokenPresent,
    bot_id: botId,
    target_user_id: targetUserId,
    channels: entries,
  };
}

export async function sendAdminForceChannelAlert(
  env: Env,
  channel: Pick<ForceChannelRow, 'id' | 'chat_id' | 'title'>,
  reason: string,
  title = 'FORCE CHANNEL ALERT',
): Promise<void> {
  const key = `${channel.chat_id}:${title}`;
  const now = Date.now();
  const last = adminAlertCache.get(key) ?? 0;
  if (now - last < ADMIN_ALERT_COOLDOWN_MS) return;
  adminAlertCache.set(key, now);

  const safeReason = redactSensitive(reason).slice(0, 220);
  const msg = tgQuoteLog(
    title,
    [
      `Channel: <b>${escapeHtml(channel.title)}</b>`,
      `Chat ID: <code>${escapeHtml(channel.chat_id)}</code>`,
      `Detail: ${escapeHtml(safeReason)}`,
    ],
    EMOJI_IDS.warningTriangle,
  );

  await sendLogChannelEvent(env, msg).catch(() => undefined);
  if (env.BOT_TOKEN) {
    await sendTelegramMessageSafe(env.BOT_TOKEN, PRIMARY_ADMIN_ID, msg).catch(() => undefined);
  }
}

export async function checkBotAdminInChannel(
  env: Env,
  channel: ForceChannelRow,
): Promise<{ isAdmin: boolean; transient?: boolean; error?: string }> {
  if (!env.BOT_TOKEN) return { isAdmin: Boolean(channel.bot_is_admin) };
  try {
    const botId = await getBotTelegramId(env.BOT_TOKEN);
    if (!botId) return { isAdmin: Boolean(channel.bot_is_admin), transient: true, error: 'getMe failed' };

    const cmRes = await fetchWithTimeout(
      `https://api.telegram.org/bot${env.BOT_TOKEN}/getChatMember?chat_id=${encodeURIComponent(channel.chat_id)}&user_id=${botId}`,
      undefined,
      2500,
    );
    const cmData = (await cmRes.json().catch(() => ({ ok: false, description: `http_${cmRes.status}` }))) as {
      ok: boolean;
      result?: { status: string; can_invite_users?: boolean };
      description?: string;
    };

    // Never disable an active channel on transient 429/5xx errors
    if (cmRes.status === 429 || cmRes.status >= 500) {
      return {
        isAdmin: Boolean(channel.bot_is_admin),
        transient: true,
        error: cmData.description || `HTTP ${cmRes.status}`,
      };
    }

    const status = cmData.result?.status;
    const isAdmin = Boolean(cmData.ok && (status === 'administrator' || status === 'creator'));
    const now = Date.now();

    if (!isAdmin) {
      const reason = cmData.description || status || 'not_admin';
      console.warn(
        `[force_channel] Auto-disabled channel_id=${channel.id} chat_id=${channel.chat_id} http=${cmRes.status} error=${redactSensitive(reason)}`,
      );
      await env.DB
        .prepare('UPDATE force_channels SET is_active = 0, bot_is_admin = 0, last_checked_at = ? WHERE id = ?')
        .bind(now, channel.id)
        .run();
      await logAudit(env.DB, 'channel_auto_disabled', null, {
        chat_id: channel.chat_id,
        title: channel.title,
        reason: redactSensitive(reason),
      });
      await sendAdminForceChannelAlert(
        env,
        channel,
        `Bot lost admin rights or channel is inaccessible (${reason}). Deactivated from gate.`,
        'CHANNEL AUTO-DISABLED',
      );
      return { isAdmin: false, error: reason };
    }

    await env.DB
      .prepare('UPDATE force_channels SET bot_is_admin = 1, last_checked_at = ? WHERE id = ?')
      .bind(now, channel.id)
      .run();
    return { isAdmin: true };
  } catch (err) {
    return { isAdmin: Boolean(channel.bot_is_admin), transient: true, error: redactSensitive(err) };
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
 * Records a pending Telegram chat_join_request using left_at = -1 sentinel
 * so join-request/approval-required channels work cleanly with all 12 existing D1 tables.
 */
export async function recordJoinRequest(db: D1Database, tgId: number, chatId: string): Promise<void> {
  const now = Date.now();
  const normalized = normalizeChannelId(chatId);
  await db
    .prepare(
      `INSERT INTO channel_joins (tg_id, chat_id, joined_at, left_at, penalty_applied)
       VALUES (?, ?, ?, -1, 0)
       ON CONFLICT(tg_id, chat_id) DO UPDATE SET
         joined_at = CASE WHEN channel_joins.left_at IS NULL THEN channel_joins.joined_at ELSE excluded.joined_at END,
         left_at = CASE WHEN channel_joins.left_at IS NULL THEN NULL ELSE -1 END`,
    )
    .bind(tgId, normalized, now)
    .run();
}

/**
 * Universal Force Channel resolver:
 * Accepts numeric ID (-100...), @username, public t.me/... link, or private t.me/+... / joinchat link.
 * Auto-resolves chat metadata via Telegram getChat, checks bot admin rights, and saves to D1.
 */
export async function resolveAndSaveForceChannel(
  env: Env,
  rawInput: string,
  stage: ForceChannelStage,
  opts?: { inviteLinkOverride?: string; titleOverride?: string },
): Promise<{
  ok: boolean;
  needsChatId?: boolean;
  inviteLink?: string;
  channel?: ForceChannelRow;
  error?: string;
}> {
  const input = rawInput.trim();
  if (!input) return { ok: false, error: 'Send a channel ID, @username, or t.me link.' };

  let chatRef = '';
  let inviteLink = opts?.inviteLinkOverride?.trim() || '';
  let titleOverride = opts?.titleOverride?.trim() || '';

  // Optional legacy pipe format still supported cleanly
  if (input.includes('|')) {
    const parts = input.split('|').map((p) => p.trim());
    chatRef = normalizeChannelId(parts[0] || '');
    if (parts[1]) titleOverride = parts[1];
    if (parts[2]) inviteLink = parts[2];
    if (parts[3] === 'app_open' || parts[3] === 'bot_start') stage = parts[3];
  } else if (/^-100\d+$/.test(input) || /^-\d{6,}$/.test(input)) {
    chatRef = input;
  } else if (/^\d{9,14}$/.test(input)) {
    chatRef = `-100${input}`;
  } else if (/^@[A-Za-z0-9_]{4,}$/.test(input)) {
    chatRef = input;
    if (!inviteLink) inviteLink = `https://t.me/${input.slice(1)}`;
  } else {
    const normalized = input.startsWith('http://') || input.startsWith('https://') ? input : `https://${input}`;
    const privMatch = normalized.match(/^https?:\/\/(?:t\.me|telegram\.me)\/(\+[A-Za-z0-9_-]+|joinchat\/[A-Za-z0-9_-]+)/i);
    if (privMatch) {
      return {
        ok: false,
        needsChatId: true,
        inviteLink: normalized,
        error: 'Private invite link saved. Now send the channel numeric ID (-100...) OR forward any message from that channel.',
      };
    }
    const pubMatch = normalized.match(/^https?:\/\/(?:t\.me|telegram\.me)\/([A-Za-z0-9_]{4,})(?:\/.*)?$/i);
    if (pubMatch) {
      chatRef = `@${pubMatch[1]}`;
      if (!inviteLink) inviteLink = `https://t.me/${pubMatch[1]}`;
    } else {
      return {
        ok: false,
        error: 'Could not recognize that channel. Send -100..., @username, t.me/name, or t.me/+inviteLink.',
      };
    }
  }

  if (!env.BOT_TOKEN) {
    return { ok: false, error: 'BOT_TOKEN is missing.' };
  }

  // Auto-resolve chat info from Telegram Bot API
  const chatRes = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getChat?chat_id=${encodeURIComponent(chatRef)}`);
  const chatData = (await chatRes.json()) as {
    ok: boolean;
    result?: { id: number; title?: string; username?: string; invite_link?: string };
    description?: string;
  };
  if (!chatData.ok || !chatData.result) {
    return {
      ok: false,
      error: `Telegram could not access ${chatRef}. Make sure the bot is added as Admin there first. (${chatData.description || 'Not found'})`,
    };
  }

  const canonicalChatId = String(chatData.result.id);
  const resolvedTitle = titleOverride || chatData.result.title || chatData.result.username || canonicalChatId;

  // Verify bot is actually admin right now
  const meRes = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getMe`);
  const meData = (await meRes.json()) as { ok: boolean; result?: { id: number } };
  if (!meData.ok || !meData.result?.id) {
    return { ok: false, error: 'Could not verify bot identity.' };
  }

  const cmRes = await fetch(
    `https://api.telegram.org/bot${env.BOT_TOKEN}/getChatMember?chat_id=${encodeURIComponent(canonicalChatId)}&user_id=${meData.result.id}`,
  );
  const cmData = (await cmRes.json()) as { ok: boolean; result?: { status: string }; description?: string };
  const botStatus = cmData.result?.status;
  if (!cmData.ok || (botStatus !== 'administrator' && botStatus !== 'creator')) {
    return {
      ok: false,
      error: `Bot is NOT an Admin in "${resolvedTitle}". Promote the bot to Admin (with Invite/Manage Join Requests) and try again.`,
    };
  }

  // Resolve invite link automatically
  if (!inviteLink) {
    if (chatData.result.username) {
      inviteLink = `https://t.me/${chatData.result.username}`;
    } else if (chatData.result.invite_link) {
      inviteLink = chatData.result.invite_link;
    } else {
      const expRes = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/exportChatInviteLink`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: canonicalChatId }),
      });
      const expData = (await expRes.json()) as { ok: boolean; result?: string };
      if (expData.ok && expData.result) inviteLink = expData.result;
    }
  }
  // Validate & normalize invite link before saving active channel
  const safeInvite = resolveChannelButtonUrl({
    chat_id: chatData.result.username ? `@${chatData.result.username}` : canonicalChatId,
    invite_link: inviteLink,
  });
  if (!safeInvite) {
    return {
      ok: false,
      error: 'Could not generate a valid invite link. Grant "Invite Users" permission to the bot or send the t.me/+ invite link first.',
    };
  }
  inviteLink = safeInvite;

  const now = Date.now();
  await env.DB
    .prepare(
      `INSERT INTO force_channels (chat_id, title, invite_link, stage, is_active, bot_is_admin, last_checked_at, created_at)
       VALUES (?, ?, ?, ?, 1, 1, ?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET
         title = excluded.title,
         invite_link = excluded.invite_link,
         stage = excluded.stage,
         is_active = 1,
         bot_is_admin = 1,
         last_checked_at = excluded.last_checked_at`,
    )
    .bind(canonicalChatId, resolvedTitle, inviteLink, stage, now, now)
    .run();

  const saved = await env.DB
    .prepare('SELECT * FROM force_channels WHERE chat_id = ?')
    .bind(canonicalChatId)
    .first<ForceChannelRow>();
  return { ok: true, channel: saved! };
}

/**
 * Returns all force channels with real per-channel verified join counts and pending join-request counts.
 */
export async function getChannelsWithCounts(db: D1Database): Promise<ForceChannelRow[]> {
  const { results } = await db
    .prepare(
      `SELECT fc.*,
              COALESCE(SUM(CASE WHEN cj.left_at IS NULL AND cj.id IS NOT NULL THEN 1 ELSE 0 END), 0) AS join_count,
              COALESCE(SUM(CASE WHEN cj.left_at = -1 THEN 1 ELSE 0 END), 0) AS pending_request_count
       FROM force_channels fc
       LEFT JOIN channel_joins cj ON LOWER(cj.chat_id) = LOWER(fc.chat_id)
       GROUP BY fc.id
       ORDER BY fc.stage ASC, fc.id ASC`,
    )
    .all<ForceChannelRow>();
  return results || [];
}

export async function verifyUserForceChannels(
  env: Env,
  tgId: number,
  stage: ForceChannelStage,
): Promise<{ passed: boolean; missing: ForceChannelRow[]; disabledCount: number; bypassReason?: string }> {
  let channels: ForceChannelRow[] = [];
  try {
    channels = await getActiveChannels(env.DB, stage);
  } catch (err) {
    console.warn(
      '[force_channel_diag]',
      JSON.stringify({
        user_id: tgId,
        stage,
        active_channel_count: 0,
        per_channel: [],
        join_request_found: false,
        bypass_reason: 'db_error_get_active_channels',
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return { passed: true, missing: [], disabledCount: 0, bypassReason: 'db_error_get_active_channels' };
  }

  if (channels.length === 0) {
    console.info(
      '[force_channel_diag]',
      JSON.stringify({
        user_id: tgId,
        stage,
        active_channel_count: 0,
        per_channel: [],
        join_request_found: false,
        bypass_reason: 'zero_active_channels',
      }),
    );
    return { passed: true, missing: [], disabledCount: 0, bypassReason: 'zero_active_channels' };
  }

  if (!env.BOT_TOKEN) {
    console.warn(
      '[force_channel_diag]',
      JSON.stringify({
        user_id: tgId,
        stage,
        active_channel_count: channels.length,
        per_channel: [],
        join_request_found: false,
        bypass_reason: 'missing_bot_token',
      }),
    );
    return { passed: true, missing: [], disabledCount: channels.length, bypassReason: 'missing_bot_token' };
  }

  const now = Date.now();
  const diagChannels: Array<{
    chat_id: string;
    title: string;
    status: string;
    error?: string;
    join_request_found: boolean;
    invite_valid: boolean;
    outcome: 'joined' | 'missing' | 'disabled' | 'unreachable_skipped' | 'invalid_invite_skipped';
  }> = [];

  // Fetch ALL stored join/join-request rows for this user in one fast D1 read for flexible ID matching
  const userJoinsRes = await env.DB
    .prepare('SELECT id, chat_id, left_at FROM channel_joins WHERE tg_id = ?')
    .bind(tgId)
    .all<{ id: number; chat_id: string; left_at: number | null }>()
    .catch(() => ({ results: [] as Array<{ id: number; chat_id: string; left_at: number | null }> }));
  const userJoins = userJoinsRes.results || [];

  // Check ALL active channels concurrently with short timeouts + stored join_request fallback
  const outcomes = await Promise.allSettled(
    channels.map(async (ch): Promise<{
      kind: 'joined' | 'missing' | 'disabled' | 'unreachable_skipped' | 'invalid_invite_skipped';
      channel: ForceChannelRow;
      status: string;
      error?: string;
      joinRequestFound: boolean;
      inviteValid: boolean;
    }> => {
      const normalizedButtonUrl = resolveChannelButtonUrl(ch);
      const inviteValid = Boolean(normalizedButtonUrl);
      const matchingJoinRows = userJoins.filter((r) => channelIdsMatch(r.chat_id, ch.chat_id));
      const joinRow = matchingJoinRows.find((r) => r.left_at === null) || matchingJoinRows[0] || null;
      const joinRequestFound = matchingJoinRows.some((r) => r.left_at === -1);
      const hadActiveJoin = matchingJoinRows.some((r) => r.left_at === null);
      let tgStatus = 'unchecked';
      let tgError: string | undefined;

      // Always verify live Telegram membership while honoring D1 join_request records
      const cmResult = await Promise.allSettled([
        fetchWithTimeout(
          `https://api.telegram.org/bot${env.BOT_TOKEN}/getChatMember?chat_id=${encodeURIComponent(normalizeChannelId(ch.chat_id))}&user_id=${tgId}`,
          undefined,
          2500,
        ).then(async (res) => {
          const json = (await res.json().catch(() => ({ ok: false, description: `http_${res.status}_bad_json` }))) as {
            ok: boolean;
            description?: string;
            result?: { status: string; is_member?: boolean };
          };
          return { httpStatus: res.status, json };
        }),
      ]).then((arr) => arr[0]);

      if (cmResult.status === 'fulfilled') {
        const { httpStatus, json } = cmResult.value;
        if (json.ok && json.result?.status) {
          tgStatus = json.result.status;
          const isJoined =
            tgStatus === 'member' ||
            tgStatus === 'administrator' ||
            tgStatus === 'creator' ||
            (tgStatus === 'restricted' && json.result.is_member !== false);

          if (isJoined) {
            runInBackground(
              env.DB
                .prepare(
                  `INSERT INTO channel_joins (tg_id, chat_id, joined_at, left_at, penalty_applied)
                   VALUES (?, ?, ?, NULL, 0)
                   ON CONFLICT(tg_id, chat_id) DO UPDATE SET left_at = NULL`,
                )
                .bind(tgId, ch.chat_id, now)
                .run(),
              `channel_join_upsert:${tgId}:${ch.chat_id}`,
            );
            return { kind: 'joined', channel: ch, status: tgStatus, joinRequestFound, inviteValid };
          }
        } else {
          tgStatus = `api_error_${httpStatus}`;
          tgError = json.description || `HTTP ${httpStatus}`;
          const desc = tgError.toLowerCase();

          // Fail-open ONLY on confirmed dead/deleted/kicked/inaccessible channels + alert admin
          if (
            /chat not found|channel_invalid|bot was kicked|bot is not a member|channel_private|forbidden|member list is inaccessible|need administrator|not enough rights/.test(
              desc,
            )
          ) {
            console.warn(
              `[force_channel] Dead/inaccessible channel_id=${ch.id} chat_id=${ch.chat_id} http=${httpStatus} user_id=${tgId} error=${redactSensitive(tgError)}`,
            );
            runInBackground(checkBotAdminInChannel(env, ch), `audit_ch_admin:${ch.chat_id}`);
            runInBackground(
              sendAdminForceChannelAlert(
                env,
                ch,
                `Channel check failed for user ${tgId}: HTTP ${httpStatus} (${tgError}). Marked fail-open to avoid trapping users.`,
              ),
              `alert_ch_dead:${ch.chat_id}`,
            );
            return { kind: 'disabled', channel: ch, status: tgStatus, error: tgError, joinRequestFound, inviteValid };
          }

          // Transient Telegram API error / rate limit: honor D1 join_request / prior verified join, else keep actionable gate
          if (httpStatus === 429 || httpStatus >= 500 || /too many requests|internal server|bad gateway|gateway timeout/.test(desc)) {
            if (joinRequestFound || hadActiveJoin) {
              return { kind: 'joined', channel: ch, status: tgStatus, error: tgError, joinRequestFound, inviteValid };
            }
            console.warn(
              `[force_channel] Transient error channel_id=${ch.id} chat_id=${ch.chat_id} http=${httpStatus} user_id=${tgId} error=${redactSensitive(tgError)}`,
            );
          }
        }
      } else {
        tgStatus = 'network_or_timeout';
        tgError = redactSensitive(cmResult.reason);
        if (joinRequestFound || hadActiveJoin) {
          return { kind: 'joined', channel: ch, status: tgStatus, error: tgError, joinRequestFound, inviteValid };
        }
        console.warn(
          `[force_channel] Timeout/network channel_id=${ch.id} chat_id=${ch.chat_id} user_id=${tgId} error=${tgError}`,
        );
      }

      // Stored pending chat_join_request (approval-required private channel) passes the gate
      if (joinRequestFound) {
        return { kind: 'joined', channel: ch, status: tgStatus, error: tgError, joinRequestFound: true, inviteValid };
      }

      // Missing channel with no valid URL: alert admin so it gets fixed; still include so user gets Verify Channels fallback cleanly
      if (!inviteValid) {
        runInBackground(
          sendAdminForceChannelAlert(
            env,
            ch,
            `Channel has no valid public username or invite link. Fix it in Force Channels.`,
            'CHANNEL LINK MISSING',
          ),
          `alert_ch_nolink:${ch.chat_id}`,
        );
      }

      if (joinRow && joinRow.left_at === null && tgStatus !== 'network_or_timeout' && !tgStatus.startsWith('api_error_')) {
        runInBackground(handleChannelLeavePenalty(env, tgId, joinRow.chat_id), `leave_penalty:${tgId}:${joinRow.chat_id}`);
      }

      return { kind: 'missing', channel: ch, status: tgStatus, error: tgError, joinRequestFound, inviteValid };
    }),
  );

  const missing: ForceChannelRow[] = [];
  let disabledCount = 0;
  let skippedCount = 0;
  let anyJoinRequestFound = false;

  for (const outcome of outcomes) {
    if (outcome.status === 'fulfilled') {
      const val = outcome.value;
      if (val.joinRequestFound) anyJoinRequestFound = true;
      diagChannels.push({
        chat_id: val.channel.chat_id,
        title: val.channel.title,
        status: val.status,
        ...(val.error ? { error: val.error } : {}),
        join_request_found: val.joinRequestFound,
        invite_valid: val.inviteValid,
        outcome: val.kind,
      });
      if (val.kind === 'missing') missing.push(val.channel);
      else if (val.kind === 'disabled') disabledCount++;
      else if (val.kind === 'unreachable_skipped' || val.kind === 'invalid_invite_skipped') skippedCount++;
    }
  }

  let bypassReason: string | undefined;
  if (missing.length === 0) {
    if (disabledCount === channels.length) bypassReason = 'all_channels_inaccessible';
    else if (skippedCount > 0 && disabledCount + skippedCount === channels.length) bypassReason = 'all_channels_unreachable';
    else if (skippedCount > 0) bypassReason = 'partial_unreachable_skipped';
  }

  // Diagnostic log inside force-channel gate handler
  console.info(
    '[force_channel_diag]',
    JSON.stringify({
      user_id: tgId,
      stage,
      active_channel_count: channels.length,
      missing_count: missing.length,
      disabled_count: disabledCount,
      join_request_found: anyJoinRequestFound,
      bypass_reason: bypassReason || null,
      per_channel: diagChannels,
    }),
  );

  return { passed: missing.length === 0, missing, disabledCount, bypassReason };
}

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

  await env.DB.prepare('UPDATE channel_joins SET left_at = ? WHERE id = ?').bind(now, joinRow.id).run();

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
    tgQuoteLog(
      `${settings.leave_window_hours}H LEAVE PENALTY`,
      [
        `Leaver: <code>${tgId}</code> left <code>${escapeHtml(chatId)}</code>`,
        `Referrer: <code>${referrer.tg_id}</code>`,
        `Deducted: <b>INR ${deducted}</b>` + (queuedPenalty > 0 ? ` (+INR ${queuedPenalty} pending)` : ''),
      ],
      EMOJI_IDS.warningTriangle,
    ),
  );

  return { applied: true, deducted, queuedPenalty, referrerId: referrer.tg_id };
}

export async function performHardReset(env: Env, adminTgId: number): Promise<void> {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM giftcode_claims'),
    env.DB.prepare('DELETE FROM giftcodes'),
    env.DB.prepare('DELETE FROM withdrawals'),
    env.DB.prepare('DELETE FROM rc_stock'),
    env.DB.prepare('DELETE FROM survey_responses'),
    env.DB.prepare('DELETE FROM channel_joins'),
    env.DB.prepare('DELETE FROM force_channels'),
    env.DB.prepare('DELETE FROM device_bindings'),
    env.DB.prepare('DELETE FROM broadcast_jobs'),
    env.DB.prepare('DELETE FROM audit_logs'),
    env.DB.prepare('DELETE FROM users'),
    env.DB.prepare("DELETE FROM settings WHERE key LIKE 'chat_state:%' OR key LIKE 'bonus_last:%' OR key LIKE 'onetime_verify_bonus:%' OR key LIKE 'onetime_ref_bonus:%' OR key LIKE 'idem_wd:%' OR key LIKE 'device_epoch:%' OR key LIKE 'verify_msg_id:%'"),
    env.DB
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES ('total_funds', '0', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(now),
    env.DB
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES ('device_epoch', '1', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(now),
  ]);
  await logAudit(env.DB, 'hard_reset_executed', adminTgId, { reset_at: now });
  await sendLogChannelEvent(
    env,
    tgQuoteLog(
      'HARD RESET EXECUTED',
      [`Triggered By Admin: <code>${adminTgId}</code>`, `All demo users, balances, channels, stock &amp; device bindings wiped.`],
      EMOJI_IDS.warningTriangle,
    ),
  );
}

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
    await env.DB.prepare("UPDATE broadcast_jobs SET status = 'completed', updated_at = ? WHERE id = ?").bind(now, job.id).run();
    return { processed: 0, jobId: job.id };
  }

  await env.DB.prepare("UPDATE broadcast_jobs SET status = 'running', updated_at = ? WHERE id = ?").bind(now, job.id).run();

  let sent = 0;
  let failed = 0;
  let cursor = job.cursor_tg_id;

  for (const r of recipients) {
    cursor = r.tg_id;
    const res = await sendTelegramMessageSafe(env.BOT_TOKEN, r.tg_id, job.payload_html);
    if (res.sent) {
      sent++;
    } else if (res.status === 429) {
      await logAudit(env.DB, 'broadcast_rate_limited', job.created_by, {
        job_id: job.id,
        retry_after: res.retryAfter ?? 5,
      });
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

export async function runDeepSelfTest(env: Env): Promise<{ ok: boolean; checks: SelfTestCheck[] }> {
  const checks: SelfTestCheck[] = [];

  let t0 = Date.now();
  try {
    const sanity = await ensureRuntimeSanity(env.DB);
    checks.push({
      name: 'D1 Schema & 12 Tables',
      ok: sanity.ok,
      detail: sanity.ok ? 'All 12 tables verified' : `Missing: ${sanity.missingTables.join(', ')}`,
      durationMs: Date.now() - t0,
    });
  } catch (err) {
    checks.push({ name: 'D1 Schema & 12 Tables', ok: false, detail: String(err), durationMs: Date.now() - t0 });
  }

  t0 = Date.now();
  try {
    const s = await getSettings(env.DB);
    checks.push({
      name: 'Dynamic Economy & Live Funds',
      ok: s.withdraw_amount > 0 && s.leave_window_hours > 0,
      detail: `One-Time Verify Bonus INR ${s.signup_bonus} · Refer INR ${s.refer_bonus} · Withdraw INR ${s.withdraw_amount} · Funds INR ${s.total_funds} · Leave ${s.leave_window_hours}h`,
      durationMs: Date.now() - t0,
    });
  } catch (err) {
    checks.push({ name: 'Dynamic Economy & Live Funds', ok: false, detail: String(err), durationMs: Date.now() - t0 });
  }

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
      detail: 'Inserted, read back, and cleaned up synthetic row',
      durationMs: Date.now() - t0,
    });
  } catch (err) {
    await env.DB.prepare('DELETE FROM giftcodes WHERE code = ?').bind(testCode).run().catch(() => undefined);
    checks.push({ name: 'D1 Write & Safe Rollback', ok: false, detail: String(err), durationMs: Date.now() - t0 });
  }

  t0 = Date.now();
  try {
    const stock = await env.DB.prepare("SELECT COUNT(*) as cnt FROM rc_stock WHERE status = 'unused'").first<{ cnt: number }>();
    const count = stock?.cnt ?? 0;
    checks.push({
      name: 'RC Stock Inventory',
      ok: count > 0,
      detail: count > 0 ? `${count} unused codes ready for instant delivery` : 'Add RC codes in Admin -> RC Stock for instant payouts',
      durationMs: Date.now() - t0,
    });
  } catch (err) {
    checks.push({ name: 'RC Stock Inventory', ok: false, detail: String(err), durationMs: Date.now() - t0 });
  }

  t0 = Date.now();
  try {
    const channels = await getActiveChannels(env.DB);
    let healthy = 0;
    for (const ch of channels) {
      if ((await checkBotAdminInChannel(env, ch)).isAdmin) healthy++;
    }
    checks.push({
      name: 'Force Channel Admin Health',
      ok: healthy === channels.length,
      detail: `${healthy}/${channels.length} active channels verified`,
      durationMs: Date.now() - t0,
    });
  } catch (err) {
    checks.push({ name: 'Force Channel Admin Health', ok: false, detail: String(err), durationMs: Date.now() - t0 });
  }

  t0 = Date.now();
  try {
    const testSecret = env.BOT_TOKEN || 'self-test-ephemeral-token';
    const signed = await signTestInitData({ id: PRIMARY_ADMIN_ID, first_name: 'SelfTest' }, testSecret);
    const verified = await verifyTelegramInitData(signed, testSecret);
    checks.push({
      name: 'initData HMAC-SHA256',
      ok: verified.ok && verified.user?.id === PRIMARY_ADMIN_ID,
      detail: verified.ok ? 'Timing-safe HMAC check passed' : verified.error || 'Failed',
      durationMs: Date.now() - t0,
    });
  } catch (err) {
    checks.push({ name: 'initData HMAC-SHA256', ok: false, detail: String(err), durationMs: Date.now() - t0 });
  }

  t0 = Date.now();
  const miniAppUrl = getMiniAppUrl(env);
  const allowedOrigins = getAllowedOrigins(env);
  let miniAppOk = false;
  try {
    const parsed = new URL(miniAppUrl);
    miniAppOk = allowedOrigins.includes(parsed.origin);
  } catch {
    miniAppOk = false;
  }
  checks.push({
    name: 'Mini App URL & CORS',
    ok: miniAppOk,
    detail: `${miniAppUrl} (${allowedOrigins.length} allowed origins)`,
    durationMs: Date.now() - t0,
  });

  return { ok: checks.every((c) => c.ok), checks };
}

export async function getRecentAuditLogs(db: D1Database, limit = 40): Promise<AuditLogRow[]> {
  const { results } = await db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?').bind(limit).all<AuditLogRow>();
  return results || [];
}
