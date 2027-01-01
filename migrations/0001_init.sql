-- Cashredeem (@LCcodeapp) — Cloudflare D1 Schema (SQLite)
-- Zero-Terminal Setup: Copy and paste into Cloudflare D1 Console (cash_rc_2027_db -> Console).
-- Organized into two clean blocks:
--   BLOCK 1: Tables + Indexes (run first)
--   BLOCK 2: Default Settings Seed (run second, idempotent INSERT OR IGNORE)

-- ============================================================================
-- BLOCK 1: TABLES + INDEXES
-- ============================================================================

-- 1. Key-value runtime settings (dynamic rules, live funds, secondary admins, button-only chat states)
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 2. Telegram users
CREATE TABLE IF NOT EXISTS users (
  tg_id INTEGER PRIMARY KEY,
  username TEXT,
  first_name TEXT,
  referrer_id INTEGER,
  balance INTEGER NOT NULL DEFAULT 0,
  pending_penalty INTEGER NOT NULL DEFAULT 0,
  total_earned INTEGER NOT NULL DEFAULT 0,
  total_withdrawn INTEGER NOT NULL DEFAULT 0,
  refer_count INTEGER NOT NULL DEFAULT 0,
  device_hash TEXT,
  device_verified INTEGER NOT NULL DEFAULT 0,
  device_verified_at INTEGER,
  survey_completed INTEGER NOT NULL DEFAULT 0,
  is_banned INTEGER NOT NULL DEFAULT 0,
  joined_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 3. Strict 1-account-per-device fingerprint bindings (Device Shield)
CREATE TABLE IF NOT EXISTS device_bindings (
  device_hash TEXT PRIMARY KEY,
  primary_tg_id INTEGER NOT NULL,
  flagged INTEGER NOT NULL DEFAULT 0,
  user_agent_hash TEXT,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  FOREIGN KEY (primary_tg_id) REFERENCES users(tg_id) ON DELETE CASCADE
);

-- 4. Dynamic force-join channels split across bot_start and app_open stages
CREATE TABLE IF NOT EXISTS force_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  invite_link TEXT NOT NULL,
  stage TEXT NOT NULL CHECK(stage IN ('bot_start', 'app_open')),
  is_active INTEGER NOT NULL DEFAULT 1,
  bot_is_admin INTEGER NOT NULL DEFAULT 1,
  last_checked_at INTEGER,
  created_at INTEGER NOT NULL
);

-- 5. Tracks channel membership timestamps & per-channel join attribution + 30h leave penalty
CREATE TABLE IF NOT EXISTS channel_joins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_id INTEGER NOT NULL,
  chat_id TEXT NOT NULL,
  joined_at INTEGER NOT NULL,
  left_at INTEGER,
  penalty_applied INTEGER NOT NULL DEFAULT 0,
  UNIQUE(tg_id, chat_id),
  FOREIGN KEY (tg_id) REFERENCES users(tg_id) ON DELETE CASCADE
);

-- 6. Play Store Redeem Code inventory
CREATE TABLE IF NOT EXISTS rc_stock (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  denomination INTEGER NOT NULL DEFAULT 10,
  status TEXT NOT NULL DEFAULT 'unused' CHECK(status IN ('unused', 'claimed', 'disabled')),
  claimed_by INTEGER,
  claimed_at INTEGER,
  FOREIGN KEY (claimed_by) REFERENCES users(tg_id) ON DELETE SET NULL
);

-- 7. Instant stock-backed withdrawals & receipts
CREATE TABLE IF NOT EXISTS withdrawals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_id INTEGER NOT NULL,
  gross_amount INTEGER NOT NULL,
  fee_amount INTEGER NOT NULL,
  net_rc_value INTEGER NOT NULL,
  rc_code TEXT NOT NULL,
  masked_code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed',
  created_at INTEGER NOT NULL,
  FOREIGN KEY (tg_id) REFERENCES users(tg_id) ON DELETE CASCADE
);

-- 8. Promo giftcodes
CREATE TABLE IF NOT EXISTS giftcodes (
  code TEXT PRIMARY KEY,
  reward_amount INTEGER NOT NULL,
  max_claims INTEGER NOT NULL DEFAULT 1,
  claimed_count INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  is_active INTEGER NOT NULL DEFAULT 1
);

-- 9. Per-user giftcode claim records (prevents double-claim)
CREATE TABLE IF NOT EXISTS giftcode_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  tg_id INTEGER NOT NULL,
  claimed_at INTEGER NOT NULL,
  UNIQUE(code, tg_id),
  FOREIGN KEY (code) REFERENCES giftcodes(code) ON DELETE CASCADE,
  FOREIGN KEY (tg_id) REFERENCES users(tg_id) ON DELETE CASCADE
);

-- 10. New Year 2027 5-question survey responses
CREATE TABLE IF NOT EXISTS survey_responses (
  tg_id INTEGER PRIMARY KEY,
  q1 TEXT,
  q2 TEXT,
  q3 TEXT,
  q4 TEXT,
  q5 TEXT,
  completed_at INTEGER NOT NULL,
  FOREIGN KEY (tg_id) REFERENCES users(tg_id) ON DELETE CASCADE
);

-- 11. Cloudflare Cron-safe batched broadcast queue
CREATE TABLE IF NOT EXISTS broadcast_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_by INTEGER NOT NULL,
  payload_html TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued', 'running', 'completed', 'paused', 'failed')),
  total_users INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  cursor_tg_id INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 12. Structured audit log
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  tg_id INTEGER,
  meta_json TEXT,
  created_at INTEGER NOT NULL
);

-- Performance & integrity indexes
CREATE INDEX IF NOT EXISTS idx_users_referrer_id ON users(referrer_id);
CREATE INDEX IF NOT EXISTS idx_users_device_hash ON users(device_hash);
CREATE INDEX IF NOT EXISTS idx_channel_joins_tg_left ON channel_joins(tg_id, left_at);
CREATE INDEX IF NOT EXISTS idx_channel_joins_chat_id ON channel_joins(chat_id);
CREATE INDEX IF NOT EXISTS idx_rc_stock_status ON rc_stock(status);
CREATE INDEX IF NOT EXISTS idx_rc_stock_denom_status ON rc_stock(denomination, status);
CREATE INDEX IF NOT EXISTS idx_withdrawals_tg_id ON withdrawals(tg_id);
CREATE INDEX IF NOT EXISTS idx_withdrawals_status ON withdrawals(status);
CREATE INDEX IF NOT EXISTS idx_broadcast_jobs_status ON broadcast_jobs(status);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_force_channels_stage_active ON force_channels(stage, is_active);

-- ============================================================================
-- BLOCK 2: DEFAULT SETTINGS SEED (Idempotent)
-- ============================================================================

INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES
  ('signup_bonus', '3', strftime('%s', 'now') * 1000),
  ('refer_bonus', '4', strftime('%s', 'now') * 1000),
  ('bonus_amount', '1', strftime('%s', 'now') * 1000),
  ('bonus_cooldown_hours', '24', strftime('%s', 'now') * 1000),
  ('min_withdraw', '10', strftime('%s', 'now') * 1000),
  ('withdraw_amount', '10', strftime('%s', 'now') * 1000),
  ('withdraw_fee', '0', strftime('%s', 'now') * 1000),
  ('net_rc_value', '10', strftime('%s', 'now') * 1000),
  ('leave_penalty', '1', strftime('%s', 'now') * 1000),
  ('leave_window_hours', '30', strftime('%s', 'now') * 1000),
  ('device_verify_enabled', '1', strftime('%s', 'now') * 1000),
  ('device_epoch', '1', strftime('%s', 'now') * 1000),
  ('logs_channel_id', '', strftime('%s', 'now') * 1000),
  ('total_funds', '0', strftime('%s', 'now') * 1000),
  ('extra_admin_ids', '', strftime('%s', 'now') * 1000),
  ('maintenance_mode', '0', strftime('%s', 'now') * 1000);
