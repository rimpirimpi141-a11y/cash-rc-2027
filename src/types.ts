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
  bonus_amount: number;
  bonus_cooldown_hours: number;
  min_withdraw: number;
  withdraw_amount: number;
  net_rc_value: number;
  leave_penalty: number;
  leave_window_hours: number;
  device_verify_enabled: boolean;
  total_funds: number;
  maintenance_mode: boolean;
  bot_handle?: string;
}

export interface BonusStatus {
  canClaim: boolean;
  amount: number;
  cooldownHours: number;
  nextAvailableAt: number;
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

// NO Admin tab in Mini App UI — Admin lives exclusively inside the protected Telegram Bot panel
export type AppTab = 'home' | 'bonus' | 'refer' | 'withdraw' | 'giftcode' | 'profile';
