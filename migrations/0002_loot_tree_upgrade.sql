-- CASH RC 2027 — Idempotent Upgrade Migration (Loot Tree Upgrade)
-- Paste into Cloudflare D1 Console on existing databases created from 0001_init.sql.
-- Safe to run multiple times; preserves all existing users, stock, and channels.

CREATE INDEX IF NOT EXISTS idx_channel_joins_chat_id ON channel_joins(chat_id);
CREATE INDEX IF NOT EXISTS idx_withdrawals_status ON withdrawals(status);

INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES
  ('bonus_amount', '1', strftime('%s', 'now') * 1000),
  ('bonus_cooldown_hours', '24', strftime('%s', 'now') * 1000),
  ('withdraw_amount', '10', strftime('%s', 'now') * 1000),
  ('extra_admin_ids', '', strftime('%s', 'now') * 1000);

-- Align default withdrawal economics to clean ₹10 per withdrawal (editable in Admin Panel)
UPDATE settings SET value = '10', updated_at = strftime('%s', 'now') * 1000 WHERE key = 'min_withdraw' AND value = '15';
UPDATE settings SET value = '0', updated_at = strftime('%s', 'now') * 1000 WHERE key = 'withdraw_fee' AND value = '5';
UPDATE settings SET value = '10', updated_at = strftime('%s', 'now') * 1000 WHERE key = 'net_rc_value';
UPDATE settings SET value = '650', updated_at = strftime('%s', 'now') * 1000 WHERE key = 'total_funds' AND value = '0';
