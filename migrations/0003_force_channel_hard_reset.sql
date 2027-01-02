-- Cashredeem (@LCcodeapp) — Force-Channel Hard Repair & Reset SQL
-- Zero-Terminal Setup: Copy and paste into Cloudflare D1 Console (cash_rc_2027_db -> Console).
-- Safe to run multiple times (idempotent).

-- ============================================================================
-- BLOCK 1: ENSURE TABLES & INDEXES EXIST
-- ============================================================================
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

CREATE INDEX IF NOT EXISTS idx_force_channels_stage_active ON force_channels(stage, is_active);
CREATE INDEX IF NOT EXISTS idx_channel_joins_tg_left ON channel_joins(tg_id, left_at);
CREATE INDEX IF NOT EXISTS idx_channel_joins_chat_id ON channel_joins(chat_id);

-- ============================================================================
-- BLOCK 2: NORMALIZE CORRUPTED FORCE_CHANNEL IDS & INVITE LINKS
-- ============================================================================

-- Trim whitespace on chat_id, title, and invite_link
UPDATE force_channels
SET chat_id = TRIM(chat_id),
    title = COALESCE(NULLIF(TRIM(title), ''), TRIM(chat_id)),
    invite_link = TRIM(COALESCE(invite_link, ''));

-- Convert bare positive 9-14 digit numeric channel IDs into -100<id>
UPDATE OR IGNORE force_channels
SET chat_id = '-100' || chat_id
WHERE chat_id GLOB '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]*'
  AND LENGTH(chat_id) BETWEEN 9 AND 14;

-- Prefix bare t.me/... or telegram.me/... invite links with https://
UPDATE force_channels
SET invite_link = 'https://' || invite_link
WHERE invite_link LIKE 't.me/%'
   OR invite_link LIKE 'telegram.me/%';

-- Fill missing invite_link for public @username channels
UPDATE force_channels
SET invite_link = 'https://t.me/' || SUBSTR(chat_id, 2)
WHERE (invite_link = '' OR (invite_link NOT LIKE 'https://%' AND invite_link NOT LIKE 'http://%' AND invite_link NOT LIKE 'tg://%'))
  AND chat_id LIKE '@%'
  AND LENGTH(chat_id) >= 5;

-- Purge corrupted/unusable rows with empty chat_id or no valid clickable URL and non-@username chat_id
DELETE FROM force_channels
WHERE chat_id = ''
   OR stage NOT IN ('bot_start', 'app_open')
   OR (
     invite_link NOT LIKE 'https://%'
     AND invite_link NOT LIKE 'http://%'
     AND invite_link NOT LIKE 'tg://%'
     AND chat_id NOT LIKE '@%'
   );

-- Remove duplicate rows colliding on lowercased chat_id (keeps newest active row)
DELETE FROM force_channels
WHERE id NOT IN (
  SELECT id FROM (
    SELECT id,
           ROW_NUMBER() OVER (
             PARTITION BY LOWER(chat_id)
             ORDER BY is_active DESC, bot_is_admin DESC, id DESC
           ) AS rn
    FROM force_channels
  )
  WHERE rn = 1
);

-- Normalize channel_joins bare numeric IDs to -100<id> (ignore conflicts if normalized row already exists)
UPDATE OR IGNORE channel_joins
SET chat_id = '-100' || TRIM(chat_id)
WHERE TRIM(chat_id) GLOB '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]*'
  AND LENGTH(TRIM(chat_id)) BETWEEN 9 AND 14;

-- Purge stale/orphaned channel_joins rows whose channel no longer exists
DELETE FROM channel_joins
WHERE LOWER(TRIM(chat_id)) NOT IN (SELECT LOWER(TRIM(chat_id)) FROM force_channels);

-- ============================================================================
-- BLOCK 3: INSPECT CLEANED STATE (READ-ONLY CHECK)
-- ============================================================================
SELECT id, chat_id, title, invite_link, stage, is_active, bot_is_admin
FROM force_channels
ORDER BY stage ASC, id ASC;

-- ============================================================================
-- BLOCK 4: OPTIONAL FULL HARD WIPE (UNCOMMENT ONLY IF YOU WANT ZERO CHANNELS)
-- ============================================================================
-- DELETE FROM channel_joins;
-- DELETE FROM force_channels;
-- DELETE FROM sqlite_sequence WHERE name IN ('force_channels', 'channel_joins');
