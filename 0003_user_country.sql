
-- GLO 365
-- Migration 0003: User Country Information

ALTER TABLE users
ADD COLUMN country TEXT NOT NULL DEFAULT '';

ALTER TABLE users
ADD COLUMN country_code TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_users_country_code
ON users(country_code);

INSERT OR IGNORE INTO schema_migrations(version)
VALUES('0003_user_country');
