export interface UserProfile {
  tg_id: number;
  username: string | null;
  first_name: string | null;
  balance: number;
  pending_penalty: number;
  total_earned: number;
  total_withdrawn: number;
  refer_count: number;
  device_verified: boolean;
  survey_completed: boolean;
  joined_at?: number;
  is_admin: boolean;
  refer_link?: string;
}

export interface ForceChannel {
  id: number;
  chat_id: string;
  title: string;
  invite_link: string;
  stage: 'bot_start' | 'app_open';
  is_active: number;
  bot_is_admin: number;
  last_checked_at: number | null;
}

export interface AppConfig {
  signup_bonus: number;
  refer_bonus: number;
  min_withdraw: number;
  leave_penalty: number;
  leave_window_hours: number;
  device_verify_enabled: boolean;
  total_funds: number;
  maintenance_mode: boolean;
}

export interface GateState {
  channels_passed: boolean;
  missing_channels: ForceChannel[];
  device_verify_enabled?: boolean;
  device_verified: boolean;
  device_status?: string;
  device_error?: string;
}

export interface WithdrawalRecord {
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

export interface SurveyData {
  q1: string;
  q2: string;
  q3: string;
  q4: string;
  q5: string;
  completed_at?: number;
}

export interface ReferralMember {
  tg_id: number;
  first_name: string | null;
  username: string | null;
  joined_at: number;
  device_verified: boolean;
}

export interface LeaderboardEntry {
  tg_id: number;
  first_name: string | null;
  username: string | null;
  refer_count: number;
  total_earned: number;
}

export interface AdminOverview {
  settings: {
    signup_bonus: number;
    refer_bonus: number;
    min_withdraw: number;
    withdraw_fee: number;
    net_rc_value: number;
    leave_penalty: number;
    leave_window_hours: number;
    device_verify_enabled: boolean;
    logs_channel_id: string;
    total_funds: number;
    maintenance_mode: boolean;
  };
  metrics: {
    total_users: number;
    verified_users: number;
    banned_users: number;
    stock_unused: number;
    stock_claimed: number;
    total_withdrawals: number;
    total_gross_withdrawn: number;
    flagged_devices: number;
  };
}

export interface RcStockItem {
  id: number;
  code: string;
  denomination: number;
  status: 'unused' | 'claimed' | 'disabled';
  claimed_by: number | null;
  claimed_at: number | null;
}

export interface GiftcodeItem {
  code: string;
  reward_amount: number;
  max_claims: number;
  claimed_count: number;
  expires_at: number | null;
  is_active: number;
}

export interface AdminUserItem {
  tg_id: number;
  username: string | null;
  first_name: string | null;
  balance: number;
  pending_penalty: number;
  refer_count: number;
  device_verified: number;
  device_hash: string | null;
  is_banned: number;
  joined_at: number;
}

export interface BroadcastJobItem {
  id: number;
  created_by: number;
  payload_html: string;
  status: string;
  total_users: number;
  sent_count: number;
  failed_count: number;
  created_at: number;
}

export interface SelfTestCheck {
  name: string;
  ok: boolean;
  detail: string;
  durationMs: number;
}

export interface AuditLogItem {
  id: number;
  event_type: string;
  tg_id: number | null;
  meta_json: string;
  created_at: number;
}

export type AppTab = 'home' | 'refer' | 'withdraw' | 'giftcode' | 'profile' | 'admin';
