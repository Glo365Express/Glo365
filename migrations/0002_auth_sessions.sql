
-- GLO 365: Authentication Sessions
-- D1 / SQLite
-- User IDs use TEXT / UUID format.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY NOT NULL,

  user_id TEXT NOT NULL
    REFERENCES users(id) ON DELETE CASCADE,

  token_hash TEXT NOT NULL UNIQUE,

  expires_at TEXT NOT NULL,

  revoked_at TEXT,

  created_at TEXT NOT NULL
    DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user
ON auth_sessions(user_id);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiry
ON auth_sessions(expires_at);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_active
ON auth_sessions(token_hash, revoked_at, expires_at);

INSERT OR IGNORE INTO schema_migrations(version)
VALUES('0002_auth_sessions');
