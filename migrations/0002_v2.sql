-- Migration for existing v1 Alfredo Bot databases

ALTER TABLE groups ADD COLUMN chat_type TEXT NOT NULL DEFAULT 'supergroup';
ALTER TABLE groups ADD COLUMN username TEXT;

ALTER TABLE settings ADD COLUMN anti_duplicate INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN anti_treason_promote INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN treason_edit_limit INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN lock_all INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN lock_text INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN lock_voice INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN lock_audio INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN lock_poll INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN lock_warn INTEGER NOT NULL DEFAULT 1;
ALTER TABLE settings ADD COLUMN saved_permissions TEXT;
ALTER TABLE settings ADD COLUMN night_start TEXT;
ALTER TABLE settings ADD COLUMN night_end TEXT;
ALTER TABLE settings ADD COLUMN night_active INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN tz_offset_minutes INTEGER NOT NULL DEFAULT 210;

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
