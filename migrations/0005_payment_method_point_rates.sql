
-- GLO 365 Payment Method Point Rates

ALTER TABLE payment_methods
ADD COLUMN rate_amount REAL NOT NULL DEFAULT 1;

ALTER TABLE payment_methods
ADD COLUMN rate_points REAL NOT NULL DEFAULT 1;

ALTER TABLE deposit_requests
ADD COLUMN rate_amount REAL NOT NULL DEFAULT 1;

ALTER TABLE deposit_requests
ADD COLUMN rate_points REAL NOT NULL DEFAULT 1;

-- Prevent duplicate wallet credits for the same deposit.
CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_transactions_reference_unique
ON wallet_transactions(reference)
WHERE reference IS NOT NULL;
