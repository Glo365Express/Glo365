-- ============================================
-- GLO 365
-- Migration 0009:
-- Sub-Admin Payment Rates
-- ============================================
--
-- Additive migration only.
-- Existing payment methods and deposit records
-- are preserved.
--
-- Rate calculation:
-- credited_points =
-- (deposit_amount / rate_amount) * rate_points
-- ============================================

-- 1. Add rate configuration to Sub-Admin
-- payment methods.

ALTER TABLE subadmin_payment_methods
ADD COLUMN rate_amount REAL NOT NULL DEFAULT 1;

ALTER TABLE subadmin_payment_methods
ADD COLUMN rate_points REAL NOT NULL DEFAULT 1;

-- 2. Store rate snapshots with each deposit.
-- This prevents future rate changes from
-- changing the calculation of old requests.

ALTER TABLE subadmin_deposits
ADD COLUMN rate_amount REAL;

ALTER TABLE subadmin_deposits
ADD COLUMN rate_points REAL;

ALTER TABLE subadmin_deposits
ADD COLUMN credited_points REAL;

-- 3. Record who reviewed the deposit.

ALTER TABLE subadmin_deposits
ADD COLUMN reviewed_by TEXT REFERENCES users(id)
ON DELETE SET NULL;

-- 4. Record the migration.

INSERT OR IGNORE INTO schema_migrations(version)
VALUES ('0009_subadmin_payment_rates');
