-- Alfredo Bot database schema (Cloudflare D1 / SQLite)

CREATE TABLE IF NOT EXISTS groups (
  chat_id INTEGER PRIMARY KEY,
  title TEXT,
  chat_type TEXT NOT NULL DEFAULT 'supergroup',
  username TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  chat_id INTEGER PRIMARY KEY,
  welcome_enabled INTEGER NOT NULL DEFAULT 1,
  welcome_text TEXT,
  goodbye_enabled INTEGER NOT NULL DEFAULT 1,
  goodbye_text TEXT,
  rules_text TEXT,
  anti_link INTEGER NOT NULL DEFAULT 1,
  anti_forward INTEGER NOT NULL DEFAULT 0,
  anti_bot INTEGER NOT NULL DEFAULT 1,
  anti_flood INTEGER NOT NULL DEFAULT 1,
  anti_duplicate INTEGER NOT NULL DEFAULT 0,
  flood_limit INTEGER NOT NULL DEFAULT 5,
  flood_window INTEGER NOT NULL DEFAULT 10,
  warn_limit INTEGER NOT NULL DEFAULT 3,
  warn_action TEXT NOT NULL DEFAULT 'mute',
  warn_mute_seconds INTEGER NOT NULL DEFAULT 3600,
  anti_treason_enabled INTEGER NOT NULL DEFAULT 1,
  anti_treason_promote INTEGER NOT NULL DEFAULT 0,
  treason_limit INTEGER NOT NULL DEFAULT 3,
  treason_window INTEGER NOT NULL DEFAULT 300,
  treason_edit_limit INTEGER NOT NULL DEFAULT 0,
  lock_all INTEGER NOT NULL DEFAULT 0,
  lock_text INTEGER NOT NULL DEFAULT 0,
  lock_photo INTEGER NOT NULL DEFAULT 0,
  lock_video INTEGER NOT NULL DEFAULT 0,
  lock_document INTEGER NOT NULL DEFAULT 0,
  lock_sticker INTEGER NOT NULL DEFAULT 0,
  lock_gif INTEGER NOT NULL DEFAULT 0,
  lock_voice INTEGER NOT NULL DEFAULT 0,
  lock_audio INTEGER NOT NULL DEFAULT 0,
  lock_poll INTEGER NOT NULL DEFAULT 0,
  lock_warn INTEGER NOT NULL DEFAULT 1,
  saved_permissions TEXT,
  night_start TEXT,
  night_end TEXT,
  night_active INTEGER NOT NULL DEFAULT 0,
  tz_offset_minutes INTEGER NOT NULL DEFAULT 210,
  service_messages_delete INTEGER NOT NULL DEFAULT 0,
  ai_stt_enabled INTEGER NOT NULL DEFAULT 1,
  ai_summary_enabled INTEGER NOT NULL DEFAULT 1,
  ai_stt_auto INTEGER NOT NULL DEFAULT 0,
  ai_allowed_mode TEXT NOT NULL DEFAULT 'allowlist',
  ai_language TEXT NOT NULL DEFAULT 'fa'
);

CREATE TABLE IF NOT EXISTS allowed_groups (
  chat_id INTEGER PRIMARY KEY,
  title TEXT,
  added_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bot_admins (
  chat_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'moderator',
  added_by INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);

CREATE TABLE IF NOT EXISTS actions_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  actor_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  target_id INTEGER,
  reason TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_actions_chat_actor_action_time
  ON actions_log (chat_id, actor_id, action, created_at);

CREATE TABLE IF NOT EXISTS warns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  reason TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_warns_chat_user ON warns (chat_id, user_id);

CREATE TABLE IF NOT EXISTS mutes (
  chat_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  until INTEGER NOT NULL,
  reason TEXT,
  PRIMARY KEY (chat_id, user_id)
);

CREATE TABLE IF NOT EXISTS filters (
  chat_id INTEGER NOT NULL,
  word TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, word)
);

CREATE TABLE IF NOT EXISTS auto_replies (
  chat_id INTEGER NOT NULL,
  keyword TEXT NOT NULL,
  response TEXT NOT NULL,
  PRIMARY KEY (chat_id, keyword)
);

CREATE TABLE IF NOT EXISTS stats (
  chat_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  messages INTEGER NOT NULL DEFAULT 0,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_stats_chat_messages ON stats (chat_id, messages DESC);

CREATE TABLE IF NOT EXISTS flood_tracker (
  chat_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);

CREATE TABLE IF NOT EXISTS duplicate_tracker (
  chat_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  last_text TEXT NOT NULL,
  streak INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);

CREATE TABLE IF NOT EXISTS timed_locks (
  chat_id INTEGER NOT NULL,
  lock_key TEXT NOT NULL,
  unlock_at INTEGER NOT NULL,
  created_by INTEGER,
  PRIMARY KEY (chat_id, lock_key)
);

CREATE INDEX IF NOT EXISTS idx_timed_locks_unlock_at ON timed_locks (unlock_at);

CREATE TABLE IF NOT EXISTS admin_drafts (
  id TEXT PRIMARY KEY,
  chat_id INTEGER NOT NULL,
  target_id INTEGER NOT NULL,
  target_name TEXT,
  owner_id INTEGER NOT NULL,
  rights_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS scheduled_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  text TEXT NOT NULL,
  send_at INTEGER NOT NULL,
  repeat_seconds INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scheduled_send_at ON scheduled_messages (send_at);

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
