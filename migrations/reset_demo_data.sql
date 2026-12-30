-- CASH RC 2027 — Safe Demo Data Wipe / Hard Reset SQL
-- Clears demo/test balances (e.g., ₹27), test withdrawals, referrals, claims, and logs
-- WITHOUT dropping any of the 12 schema tables or force channel configs.
-- Paste in Cloudflare D1 Console ONLY when ready to launch fresh.

DELETE FROM giftcode_claims;
DELETE FROM withdrawals;
DELETE FROM survey_responses;
DELETE FROM channel_joins;
DELETE FROM device_bindings;
DELETE FROM broadcast_jobs;
DELETE FROM audit_logs;

-- Reset demo user balances & referral counters (keep schema clean)
UPDATE users SET
  balance = 0,
  pending_penalty = 0,
  total_earned = 0,
  total_withdrawn = 0,
  refer_count = 0,
  referrer_id = NULL,
  device_hash = NULL,
  device_verified = 0,
  device_verified_at = NULL,
  survey_completed = 0,
  updated_at = strftime('%s', 'now') * 1000;

-- Reset claimed RC stock back to unused only if it was test stock, or delete test rows manually:
-- DELETE FROM rc_stock WHERE claimed_by IS NOT NULL;

-- Reset giftcode claim counts
UPDATE giftcodes SET claimed_count = 0;

-- Reset live funds pool to clean default (₹650) or update in Admin Panel
UPDATE settings SET value = '650', updated_at = strftime('%s', 'now') * 1000 WHERE key = 'total_funds';
DELETE FROM settings WHERE key LIKE 'chat_state:%' OR key LIKE 'bonus_last:%';
