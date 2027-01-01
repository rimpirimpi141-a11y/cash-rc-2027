-- Cashredeem (@LCcodeapp) — Idempotent Upgrade Migration (Instant Stock + Live Sync)
-- Paste into Cloudflare D1 Console on existing databases created from 0001_init.sql.
-- Safe to run multiple times; preserves existing schema and settings.

CREATE INDEX IF NOT EXISTS idx_channel_joins_chat_id ON channel_joins(chat_id);
CREATE INDEX IF NOT EXISTS idx_withdrawals_status ON withdrawals(status);
CREATE INDEX IF NOT EXISTS idx_rc_stock_denom_status ON rc_stock(denomination, status);

INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES
  ('bonus_amount', '1', strftime('%s', 'now') * 1000),
  ('bonus_cooldown_hours', '24', strftime('%s', 'now') * 1000),
  ('withdraw_amount', '10', strftime('%s', 'now') * 1000),
  ('device_epoch', '1', strftime('%s', 'now') * 1000),
  ('extra_admin_ids', '', strftime('%s', 'now') * 1000);

-- Align default withdrawal economics to clean ₹10 per withdrawal (no fake starting funds pool)
UPDATE settings SET value = '10', updated_at = strftime('%s', 'now') * 1000 WHERE key = 'min_withdraw' AND value = '15';
UPDATE settings SET value = '0', updated_at = strftime('%s', 'now') * 1000 WHERE key = 'withdraw_fee' AND value = '5';
UPDATE settings SET value = '10', updated_at = strftime('%s', 'now') * 1000 WHERE key = 'net_rc_value' AND value IN ('0', '');
