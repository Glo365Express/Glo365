-- ============================================
-- GLO 365
-- Migration 0006: Thai Lottery Full Prizes
-- ============================================
--
-- The required prize columns already exist
-- in the live D1 database.
--
-- Migration 0005 already added these columns.
-- Do not add the columns again.
--
-- This migration only records completion.
-- Existing lottery results remain unchanged.
--

INSERT OR IGNORE INTO schema_migrations(version)
VALUES ('0006_thai_lottery_full_prizes');
