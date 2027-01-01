-- Cashredeem (@LCcodeapp) — Full Clean Wipe / Hard Reset SQL
-- Clears ALL demo/test users, balances, referrals, withdrawals, claims,
-- force channels, RC stock, giftcodes, device bindings, and logs.
-- Keeps all 12 schema tables intact and resets Live Funds Pool to 0.
-- Paste in Cloudflare D1 Console ONLY when ready to launch completely fresh.

DELETE FROM giftcode_claims;
DELETE FROM giftcodes;
DELETE FROM withdrawals;
DELETE FROM rc_stock;
DELETE FROM survey_responses;
DELETE FROM channel_joins;
DELETE FROM force_channels;
DELETE FROM device_bindings;
DELETE FROM broadcast_jobs;
DELETE FROM audit_logs;
DELETE FROM users;

DELETE FROM settings WHERE key LIKE 'chat_state:%' OR key LIKE 'bonus_last:%' OR key LIKE 'onetime_verify_bonus:%' OR key LIKE 'onetime_ref_bonus:%' OR key LIKE 'idem_wd:%' OR key LIKE 'device_epoch:%' OR key LIKE 'verify_msg_id:%';
UPDATE settings SET value = '0', updated_at = strftime('%s', 'now') * 1000 WHERE key = 'total_funds';
UPDATE settings SET value = '1', updated_at = strftime('%s', 'now') * 1000 WHERE key = 'device_epoch';
