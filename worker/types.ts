export const DEFAULT_MINI_APP_URL = 'https://cashrc2027.ai.studio';
export const DEFAULT_WORKER_API_BASE = 'https://cash-rc-2027.rimpirimpi141.workers.dev';
export const PRIMARY_ADMIN_ID = 8838351233;
export const BOT_HANDLE = '@cashrc2027app';
export const REFERRAL_BOT_USERNAME = 'CashRC2027Bot';
export const REFERRAL_LINK_BASE = `https://t.me/${REFERRAL_BOT_USERNAME}`;

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  BOT_TOKEN: string;
  WEBHOOK_SECRET?: string;
  ADMIN_IDS: string;
  BOT_USERNAME?: string;
  MINI_APP_URL?: string;
  TMA_URL?: string;
}

export function getMiniAppUrl(env?: Pick<Env, 'MINI_APP_URL' | 'TMA_URL'>): string {
  const raw = (env?.MINI_APP_URL || env?.TMA_URL || DEFAULT_MINI_APP_URL).trim();
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return raw.replace(/\/+$/, '');
    }
  } catch {
    // Fall back to canonical Mini App URL
  }
  return DEFAULT_MINI_APP_URL;
}

export function getAllowedOrigins(env?: Pick<Env, 'MINI_APP_URL' | 'TMA_URL'>): string[] {
  const origins = new Set<string>([
    'https://cashrc2027.ai.studio',
    DEFAULT_WORKER_API_BASE,
    'https://web.telegram.org',
    'https://telegram.org',
  ]);
  const appUrl = getMiniAppUrl(env);
  try {
    origins.add(new URL(appUrl).origin);
  } catch {
    // Ignore malformed override
  }
  return Array.from(origins);
}

/**
 * Resolves the canonical Telegram bot username used in t.me deep-links.
 * Guards against accidentally setting BOT_USERNAME to "@cashrc2027app" or a full URL.
 */
export function getBotUsername(env?: Pick<Env, 'BOT_USERNAME'>): string {
  const cleaned = (env?.BOT_USERNAME || '')
    .trim()
    .replace(/^https?:\/\/(t\.me|telegram\.me)\//i, '')
    .replace(/^@/, '')
    .replace(/[/?#].*$/, '')
    .trim();

  if (
    cleaned &&
    /^[a-zA-Z0-9_]{5,32}$/.test(cleaned) &&
    cleaned.toLowerCase() !== 'cashrc2027app'
  ) {
    return cleaned;
  }
  return REFERRAL_BOT_USERNAME;
}

export function getBotDeepLink(env?: Pick<Env, 'BOT_USERNAME'>): string {
  return `https://t.me/${getBotUsername(env)}`;
}

export function getReferralLink(tgId: number, env?: Pick<Env, 'BOT_USERNAME'>): string {
  return `${getBotDeepLink(env)}?start=ref_${tgId}`;
}

export interface SettingRow {
  key: string;
  value: string;
  updated_at: number;
}

export interface SettingsMap {
  signup_bonus: number;
  refer_bonus: number;
  bonus_amount: number;
  bonus_cooldown_hours: number;
  min_withdraw: number;
  withdraw_amount: number;
  withdraw_fee: number;
  net_rc_value: number;
  leave_penalty: number;
  leave_window_hours: number;
  device_verify_enabled: boolean;
  device_epoch: number;
  logs_channel_id: string;
  total_funds: number;
  extra_admin_ids: string;
  maintenance_mode: boolean;
}

export interface UserRow {
  tg_id: number;
  username: string | null;
  first_name: string | null;
  referrer_id: number | null;
  balance: number;
  pending_penalty: number;
  total_earned: number;
  total_withdrawn: number;
  refer_count: number;
  device_hash: string | null;
  device_verified: number;
  device_verified_at: number | null;
  survey_completed: number;
  is_banned: number;
  joined_at: number;
  updated_at: number;
}

export interface DeviceBindingRow {
  device_hash: string;
  primary_tg_id: number;
  flagged: number;
  user_agent_hash: string | null;
  created_at: number;
  last_seen_at: number;
}

export type ForceChannelStage = 'bot_start' | 'app_open';

export interface ForceChannelRow {
  id: number;
  chat_id: string;
  title: string;
  invite_link: string;
  stage: ForceChannelStage;
  is_active: number;
  bot_is_admin: number;
  last_checked_at: number | null;
  created_at: number;
  join_count?: number;
  pending_request_count?: number;
}

export interface ChannelJoinRow {
  id: number;
  tg_id: number;
  chat_id: string;
  joined_at: number;
  left_at: number | null;
  penalty_applied: number;
}

export interface RcStockRow {
  id: number;
  code: string;
  denomination: number;
  status: 'unused' | 'claimed' | 'disabled';
  claimed_by: number | null;
  claimed_at: number | null;
}

export interface WithdrawalRow {
  id: number;
  tg_id: number;
  gross_amount: number;
  fee_amount: number;
  net_rc_value: number;
  rc_code: string;
  masked_code: string;
  status: string;
  created_at: number;
}

export interface GiftcodeRow {
  code: string;
  reward_amount: number;
  max_claims: number;
  claimed_count: number;
  expires_at: number | null;
  is_active: number;
}

export interface SurveyResponseRow {
  tg_id: number;
  q1: string | null;
  q2: string | null;
  q3: string | null;
  q4: string | null;
  q5: string | null;
  completed_at: number;
}

export interface BroadcastJobRow {
  id: number;
  created_by: number;
  payload_html: string;
  status: 'queued' | 'running' | 'completed' | 'paused' | 'failed';
  total_users: number;
  sent_count: number;
  failed_count: number;
  cursor_tg_id: number;
  created_at: number;
  updated_at: number;
}

export interface AuditLogRow {
  id: number;
  event_type: string;
  tg_id: number | null;
  meta_json: string | null;
  created_at: number;
}

export interface SelfTestCheck {
  name: string;
  ok: boolean;
  detail: string;
  durationMs: number;
}

export function parseAdminIds(raw: string | undefined): Set<number> {
  const set = new Set<number>([PRIMARY_ADMIN_ID]);
  if (!raw) return set;
  for (const part of raw.split(',')) {
    const num = Number(part.trim());
    if (Number.isSafeInteger(num) && num > 0) set.add(num);
  }
  return set;
}

export function isAdminId(tgId: number, env: Pick<Env, 'ADMIN_IDS'>, extraAdminIdsRaw?: string): boolean {
  if (tgId === PRIMARY_ADMIN_ID) return true;
  if (parseAdminIds(env.ADMIN_IDS).has(tgId)) return true;
  if (extraAdminIdsRaw) {
    for (const part of extraAdminIdsRaw.split(',')) {
      if (Number(part.trim()) === tgId) return true;
    }
  }
  return false;
}
