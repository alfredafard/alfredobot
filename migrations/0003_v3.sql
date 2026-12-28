-- Migration v3: known users (@username lookup), AI allowlist, recent messages buffer, interactive owner prompts

ALTER TABLE settings ADD COLUMN ai_stt_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE settings ADD COLUMN ai_summary_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE settings ADD COLUMN ai_stt_auto INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN ai_allowed_mode TEXT NOT NULL DEFAULT 'allowlist';

CREATE TABLE IF NOT EXISTS known_users (
  user_id INTEGER PRIMARY KEY,
  username TEXT,
  first_name TEXT,
  last_seen INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_known_users_username ON known_users (username);

CREATE TABLE IF NOT EXISTS ai_allowed_users (
  user_id INTEGER PRIMARY KEY,
  username TEXT,
  added_by INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS recent_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  sender_name TEXT,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_recent_messages_chat_id ON recent_messages (chat_id, id DESC);

CREATE TABLE IF NOT EXISTS owner_prompts (
  owner_id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  chat_id INTEGER,
  updated_at INTEGER NOT NULL
);
