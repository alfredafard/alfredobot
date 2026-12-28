-- Migration v4: configurable AI output language for STT & summaries (default: Persian 'fa')

ALTER TABLE settings ADD COLUMN ai_language TEXT NOT NULL DEFAULT 'fa';
