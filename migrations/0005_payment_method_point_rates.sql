
-- Payment method specific point rates
ALTER TABLE payment_methods
ADD COLUMN rate_amount REAL NOT NULL DEFAULT 1;

ALTER TABLE payment_methods
ADD COLUMN rate_points REAL NOT NULL DEFAULT 1;

-- Keep the rate used at the time of each deposit request
ALTER TABLE deposit_requests
ADD COLUMN rate_amount REAL NOT NULL DEFAULT 1;

ALTER TABLE deposit_requests
ADD COLUMN rate_points REAL NOT NULL DEFAULT 1;
