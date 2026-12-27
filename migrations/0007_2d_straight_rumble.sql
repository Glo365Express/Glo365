
-- GLO 365
-- Migration 0007: 2D Straight and Rumble Details
-- Additive migration. Existing bets are preserved.

ALTER TABLE demo_bets
ADD COLUMN details_json TEXT NOT NULL DEFAULT '[]';

INSERT OR IGNORE INTO schema_migrations(version)
VALUES ('0007_2d_straight_rumble');
