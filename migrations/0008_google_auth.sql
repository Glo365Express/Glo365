
-- GLO 365
-- Migration 0008: Google Authentication
-- Additive migration. Existing user data is preserved.

ALTER TABLE users
ADD COLUMN google_sub TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub
ON users(google_sub)
WHERE google_sub IS NOT NULL;

INSERT OR IGNORE INTO schema_migrations(version)
VALUES('0008_google_auth');
