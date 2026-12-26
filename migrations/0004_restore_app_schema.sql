
-- GLO 365 - Additive schema migration
-- Existing TEXT user IDs and records are preserved.
PRAGMA foreign_keys = ON;

-- =========================================================
-- 1. EXTEND USERS TABLE
-- =========================================================

ALTER TABLE users ADD COLUMN commission_rate INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN subadmin_owner_id TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN subadmin_invite_code TEXT;

CREATE INDEX IF NOT EXISTS idx_users_subadmin_owner
ON users(subadmin_owner_id);

CREATE INDEX IF NOT EXISTS idx_users_referred_by_user_id
ON users(referred_by_user_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_subadmin_invite_code
ON users(subadmin_invite_code)
WHERE subadmin_invite_code IS NOT NULL;

-- =========================================================
-- 2. PROFILES
-- =========================================================

CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL DEFAULT '',
  avatar TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =========================================================
-- 3. WALLET
-- =========================================================

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'DEMO',
  description TEXT NOT NULL DEFAULT '',
  reference TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_wallet_transactions_user
ON wallet_transactions(user_id, created_at DESC);

-- =========================================================
-- 4. PAYMENT METHODS
-- =========================================================

CREATE TABLE IF NOT EXISTS payment_methods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  preset TEXT NOT NULL DEFAULT 'Custom',
  name TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  account TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'BDT',
  instructions TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =========================================================
-- 5. DEPOSITS
-- =========================================================

CREATE TABLE IF NOT EXISTS deposit_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payment_method_id INTEGER REFERENCES payment_methods(id) ON DELETE SET NULL,
  method TEXT NOT NULL,
  payment_account TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'BDT',
  amount REAL NOT NULL CHECK(amount > 0),
  sender_account TEXT NOT NULL DEFAULT '',
  transaction_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','approved','rejected')),
  credited_points REAL,
  rejection_reason TEXT NOT NULL DEFAULT '',
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_deposit_transaction_id
ON deposit_requests(transaction_id COLLATE NOCASE);

CREATE INDEX IF NOT EXISTS idx_deposit_user_status
ON deposit_requests(user_id, status, created_at DESC);

-- =========================================================
-- 6. WITHDRAWALS
-- =========================================================

CREATE TABLE IF NOT EXISTS withdrawal_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount REAL NOT NULL CHECK(amount > 0),
  method TEXT NOT NULL,
  account TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','approved','rejected')),
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  rejection_reason TEXT NOT NULL DEFAULT '',
  points_deducted REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_withdrawal_user_status
ON withdrawal_requests(user_id, status, created_at DESC);

-- =========================================================
-- 7. RESULTS AND DRAW SETTINGS
-- =========================================================

CREATE TABLE IF NOT EXISTS demo_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_name TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS draw_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  draw_date TEXT NOT NULL UNIQUE,
  first_prize TEXT NOT NULL,
  last_two TEXT NOT NULL,
  front_three TEXT NOT NULL DEFAULT '[]',
  published_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS draw_settings (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  draw_number TEXT NOT NULL DEFAULT '',
  draw_at TEXT,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO draw_settings(id, draw_number)
VALUES(1, '');

-- =========================================================
-- 8. DEMO BETS
-- =========================================================

CREATE TABLE IF NOT EXISTS demo_bets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_name TEXT NOT NULL,
  selection TEXT NOT NULL,
  amount REAL NOT NULL CHECK(amount > 0),
  status TEXT NOT NULL DEFAULT 'pending',
  draw_date TEXT,
  result_id INTEGER REFERENCES draw_results(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_demo_bets_user
ON demo_bets(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_demo_bets_draw
ON demo_bets(draw_date, status);

-- =========================================================
-- 9. 3 UP
-- =========================================================

CREATE TABLE IF NOT EXISTS demo_3up_settings (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  discount_percent INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO demo_3up_settings(id, discount_percent)
VALUES(1, 0);

CREATE TABLE IF NOT EXISTS demo_3up_bets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  draw_number TEXT NOT NULL DEFAULT '',
  rows_json TEXT NOT NULL,
  total_amount REAL NOT NULL CHECK(total_amount > 0),
  discount_percent INTEGER NOT NULL DEFAULT 0,
  discount_amount REAL NOT NULL DEFAULT 0,
  payable_amount REAL NOT NULL CHECK(payable_amount > 0),
  status TEXT NOT NULL DEFAULT 'pending',
  draw_date TEXT,
  result_id INTEGER REFERENCES draw_results(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_3up_user
ON demo_3up_bets(user_id, created_at DESC);

-- =========================================================
-- 10. 6 UP
-- =========================================================

CREATE TABLE IF NOT EXISTS demo_6up_settings (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  discount_percent INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO demo_6up_settings(id, discount_percent)
VALUES(1, 0);

CREATE TABLE IF NOT EXISTS demo_6up_bets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  draw_number TEXT NOT NULL DEFAULT '',
  rows_json TEXT NOT NULL,
  total_amount REAL NOT NULL CHECK(total_amount > 0),
  discount_percent INTEGER NOT NULL DEFAULT 0,
  discount_amount REAL NOT NULL DEFAULT 0,
  payable_amount REAL NOT NULL CHECK(payable_amount > 0),
  status TEXT NOT NULL DEFAULT 'pending',
  draw_date TEXT,
  result_id INTEGER REFERENCES draw_results(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_6up_user
ON demo_6up_bets(user_id, created_at DESC);

-- =========================================================
-- 11. MILLIONAIRE
-- =========================================================

CREATE TABLE IF NOT EXISTS millionaire_draws (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  draw_date TEXT NOT NULL UNIQUE,
  draw_number TEXT NOT NULL UNIQUE,
  draw_at TEXT NOT NULL,
  result TEXT,
  published_at TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS millionaire_bets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  draw_id INTEGER NOT NULL REFERENCES millionaire_draws(id) ON DELETE RESTRICT,
  selection TEXT NOT NULL,
  amount REAL NOT NULL CHECK(amount > 0),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','win','loss')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_millionaire_user
ON millionaire_bets(user_id, created_at DESC);

-- =========================================================
-- 12. VERIFICATION
-- =========================================================

CREATE TABLE IF NOT EXISTS user_verifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  legal_name_enc TEXT NOT NULL,
  document_type TEXT NOT NULL CHECK(document_type IN ('NID','PASSPORT')),
  document_number_enc TEXT NOT NULL,
  phone_enc TEXT NOT NULL,
  email_enc TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','verified','corrected','rejected')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS moderator_permissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  permissions TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =========================================================
-- 13. AFFILIATE
-- =========================================================

CREATE TABLE IF NOT EXISTS affiliate_commissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  affiliate_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  referred_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount REAL NOT NULL DEFAULT 0 CHECK(amount >= 0),
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS affiliate_loss_commissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  affiliate_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  referred_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_table TEXT NOT NULL,
  source_bet_id INTEGER NOT NULL,
  loss_points REAL NOT NULL CHECK(loss_points > 0),
  commission_rate INTEGER NOT NULL,
  commission_amount REAL NOT NULL CHECK(commission_amount >= 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(source_table, source_bet_id)
);

-- =========================================================
-- 14. AUDIT LOGS
-- =========================================================

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  details TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created
ON audit_logs(created_at DESC);

-- =========================================================
-- 15. SUPPORT
-- =========================================================

CREATE TABLE IF NOT EXISTS support_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK(status IN ('open','closed')),
  closed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_support_one_open
ON support_conversations(user_id)
WHERE status = 'open';

CREATE TABLE IF NOT EXISTS support_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES support_conversations(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender_role TEXT NOT NULL CHECK(sender_role IN ('user','admin')),
  message TEXT NOT NULL CHECK(length(message) BETWEEN 1 AND 5000),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_support_messages
ON support_messages(conversation_id, created_at, id);

-- =========================================================
-- 16. SUB-ADMIN ACCOUNTS AND LEDGERS
-- =========================================================

CREATE TABLE IF NOT EXISTS subadmin_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  main_server_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  invite_code TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS subadmin_customer_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subadmin_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS subadmin_point_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  main_admin_id TEXT NOT NULL REFERENCES users(id),
  subadmin_id TEXT NOT NULL REFERENCES users(id),
  amount REAL NOT NULL CHECK(amount > 0),
  reference TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS subadmin_customer_point_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subadmin_id TEXT NOT NULL REFERENCES users(id),
  customer_id TEXT NOT NULL REFERENCES users(id),
  amount REAL NOT NULL CHECK(amount > 0),
  reference TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS subadmin_wallet_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subadmin_id TEXT NOT NULL REFERENCES users(id),
  type TEXT NOT NULL,
  amount REAL NOT NULL,
  reference TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS subadmin_user_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subadmin_id TEXT NOT NULL REFERENCES users(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  type TEXT NOT NULL,
  amount REAL NOT NULL,
  reference TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS subadmin_payment_methods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subadmin_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  label TEXT,
  account TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'BDT',
  instructions TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS subadmin_deposits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subadmin_id TEXT NOT NULL REFERENCES users(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  payment_method_id INTEGER REFERENCES subadmin_payment_methods(id),
  amount REAL NOT NULL CHECK(amount > 0),
  transaction_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','approved','rejected')),
  admin_note TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_at TEXT,
  UNIQUE(subadmin_id, transaction_ref)
);

CREATE TABLE IF NOT EXISTS subadmin_withdrawals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subadmin_id TEXT NOT NULL REFERENCES users(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  amount REAL NOT NULL CHECK(amount > 0),
  payout_method TEXT NOT NULL,
  payout_account TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','approved','rejected')),
  admin_note TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_at TEXT
);

CREATE TABLE IF NOT EXISTS subadmin_support_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subadmin_id TEXT NOT NULL REFERENCES users(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'open'
    CHECK(status IN ('open','closed')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS subadmin_support_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES subadmin_support_conversations(id) ON DELETE CASCADE,
  sender_role TEXT NOT NULL CHECK(sender_role IN ('customer','subadmin')),
  sender_id TEXT NOT NULL REFERENCES users(id),
  message TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =========================================================
-- 17. ADMIN MESSAGES AND LIVE EVENTS
-- =========================================================

CREATE TABLE IF NOT EXISTS admin_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_live_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  platform TEXT NOT NULL CHECK(platform IN ('youtube','facebook')),
  active INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =========================================================
-- 18. SUB-ADMIN OWNERSHIP INDEXES
-- =========================================================

CREATE INDEX IF NOT EXISTS idx_subadmin_customer_owner
ON subadmin_customer_accounts(subadmin_id, customer_id);

CREATE INDEX IF NOT EXISTS idx_subadmin_deposits_owner
ON subadmin_deposits(subadmin_id, user_id, status);

CREATE INDEX IF NOT EXISTS idx_subadmin_withdrawals_owner
ON subadmin_withdrawals(subadmin_id, user_id, status);

CREATE INDEX IF NOT EXISTS idx_subadmin_user_transactions_owner
ON subadmin_user_transactions(subadmin_id, user_id);

CREATE INDEX IF NOT EXISTS idx_subadmin_support_owner
ON subadmin_support_conversations(subadmin_id, user_id);

-- =========================================================
-- 19. CUSTOMER ACCOUNT OWNERSHIP TRIGGERS
-- =========================================================

CREATE TRIGGER IF NOT EXISTS trg_subadmin_customer_insert
BEFORE INSERT ON subadmin_customer_accounts
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.subadmin_id AND role = 'subadmin'
    )
    THEN RAISE(ABORT, 'Invalid Sub-Admin account')
  END;

  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.customer_id
        AND role = 'user'
        AND subadmin_owner_id = NEW.subadmin_id
    )
    THEN RAISE(ABORT, 'Customer does not belong to this Sub-Admin')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_subadmin_customer_update
BEFORE UPDATE ON subadmin_customer_accounts
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.subadmin_id AND role = 'subadmin'
    )
    THEN RAISE(ABORT, 'Invalid Sub-Admin account')
  END;

  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.customer_id
        AND role = 'user'
        AND subadmin_owner_id = NEW.subadmin_id
    )
    THEN RAISE(ABORT, 'Customer does not belong to this Sub-Admin')
  END;
END;

-- =========================================================
-- 20. PAYMENT METHOD OWNERSHIP
-- =========================================================

CREATE TRIGGER IF NOT EXISTS trg_subadmin_payment_method_insert
BEFORE INSERT ON subadmin_payment_methods
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.subadmin_id AND role = 'subadmin'
    )
    THEN RAISE(ABORT, 'Invalid Sub-Admin payment method owner')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_subadmin_payment_method_update
BEFORE UPDATE ON subadmin_payment_methods
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.subadmin_id AND role = 'subadmin'
    )
    THEN RAISE(ABORT, 'Invalid Sub-Admin payment method owner')
  END;
END;

-- =========================================================
-- 21. DEPOSIT OWNERSHIP
-- =========================================================

CREATE TRIGGER IF NOT EXISTS trg_subadmin_deposit_insert
BEFORE INSERT ON subadmin_deposits
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.subadmin_id AND role = 'subadmin'
    )
    THEN RAISE(ABORT, 'Invalid Sub-Admin')
  END;

  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.user_id
        AND role = 'user'
        AND subadmin_owner_id = NEW.subadmin_id
    )
    THEN RAISE(ABORT, 'Customer ownership mismatch')
  END;

  SELECT CASE
    WHEN NEW.payment_method_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM subadmin_payment_methods
        WHERE id = NEW.payment_method_id
          AND subadmin_id = NEW.subadmin_id
      )
    THEN RAISE(ABORT, 'Payment method belongs to another Sub-Admin')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_subadmin_deposit_update
BEFORE UPDATE ON subadmin_deposits
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.subadmin_id AND role = 'subadmin'
    )
    THEN RAISE(ABORT, 'Invalid Sub-Admin')
  END;

  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.user_id
        AND role = 'user'
        AND subadmin_owner_id = NEW.subadmin_id
    )
    THEN RAISE(ABORT, 'Customer ownership mismatch')
  END;

  SELECT CASE
    WHEN NEW.payment_method_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM subadmin_payment_methods
        WHERE id = NEW.payment_method_id
          AND subadmin_id = NEW.subadmin_id
      )
    THEN RAISE(ABORT, 'Payment method belongs to another Sub-Admin')
  END;
END;

-- =========================================================
-- 22. WITHDRAWAL OWNERSHIP
-- =========================================================

CREATE TRIGGER IF NOT EXISTS trg_subadmin_withdrawal_insert
BEFORE INSERT ON subadmin_withdrawals
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.subadmin_id AND role = 'subadmin'
    )
    THEN RAISE(ABORT, 'Invalid Sub-Admin')
  END;

  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.user_id
        AND role = 'user'
        AND subadmin_owner_id = NEW.subadmin_id
    )
    THEN RAISE(ABORT, 'Customer ownership mismatch')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_subadmin_withdrawal_update
BEFORE UPDATE ON subadmin_withdrawals
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.subadmin_id AND role = 'subadmin'
    )
    THEN RAISE(ABORT, 'Invalid Sub-Admin')
  END;

  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.user_id
        AND role = 'user'
        AND subadmin_owner_id = NEW.subadmin_id
    )
    THEN RAISE(ABORT, 'Customer ownership mismatch')
  END;
END;

-- =========================================================
-- 23. CUSTOMER POINT TRANSFER OWNERSHIP
-- =========================================================

CREATE TRIGGER IF NOT EXISTS trg_subadmin_customer_transfer_insert
BEFORE INSERT ON subadmin_customer_point_transfers
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.subadmin_id AND role = 'subadmin'
    )
    THEN RAISE(ABORT, 'Invalid Sub-Admin')
  END;

  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.customer_id
        AND role = 'user'
        AND subadmin_owner_id = NEW.subadmin_id
    )
    THEN RAISE(ABORT, 'Customer ownership mismatch')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_subadmin_customer_transfer_update
BEFORE UPDATE ON subadmin_customer_point_transfers
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.subadmin_id AND role = 'subadmin'
    )
    THEN RAISE(ABORT, 'Invalid Sub-Admin')
  END;

  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.customer_id
        AND role = 'user'
        AND subadmin_owner_id = NEW.subadmin_id
    )
    THEN RAISE(ABORT, 'Customer ownership mismatch')
  END;
END;

-- =========================================================
-- 24. USER TRANSACTION OWNERSHIP
-- =========================================================

CREATE TRIGGER IF NOT EXISTS trg_subadmin_user_transaction_insert
BEFORE INSERT ON subadmin_user_transactions
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.subadmin_id AND role = 'subadmin'
    )
    THEN RAISE(ABORT, 'Invalid Sub-Admin')
  END;

  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.user_id
        AND role = 'user'
        AND subadmin_owner_id = NEW.subadmin_id
    )
    THEN RAISE(ABORT, 'Customer ownership mismatch')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_subadmin_user_transaction_update
BEFORE UPDATE ON subadmin_user_transactions
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.subadmin_id AND role = 'subadmin'
    )
    THEN RAISE(ABORT, 'Invalid Sub-Admin')
  END;

  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.user_id
        AND role = 'user'
        AND subadmin_owner_id = NEW.subadmin_id
    )
    THEN RAISE(ABORT, 'Customer ownership mismatch')
  END;
END;

-- =========================================================
-- 25. SUB-ADMIN SUPPORT CONVERSATION OWNERSHIP
-- =========================================================

CREATE TRIGGER IF NOT EXISTS trg_subadmin_support_insert
BEFORE INSERT ON subadmin_support_conversations
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.subadmin_id AND role = 'subadmin'
    )
    THEN RAISE(ABORT, 'Invalid Sub-Admin')
  END;

  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.user_id
        AND role = 'user'
        AND subadmin_owner_id = NEW.subadmin_id
    )
    THEN RAISE(ABORT, 'Customer ownership mismatch')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_subadmin_support_update
BEFORE UPDATE ON subadmin_support_conversations
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.subadmin_id AND role = 'subadmin'
    )
    THEN RAISE(ABORT, 'Invalid Sub-Admin')
  END;

  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE id = NEW.user_id
        AND role = 'user'
        AND subadmin_owner_id = NEW.subadmin_id
    )
    THEN RAISE(ABORT, 'Customer ownership mismatch')
  END;
END;

-- =========================================================
-- 26. SUB-ADMIN SUPPORT MESSAGE OWNERSHIP
-- =========================================================

CREATE TRIGGER IF NOT EXISTS trg_subadmin_support_message_insert
BEFORE INSERT ON subadmin_support_messages
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1
      FROM subadmin_support_conversations c
      JOIN users u ON u.id = c.user_id
      JOIN users s ON s.id = c.subadmin_id
      WHERE c.id = NEW.conversation_id
        AND s.role = 'subadmin'
        AND u.role = 'user'
        AND u.subadmin_owner_id = c.subadmin_id
        AND (
          (NEW.sender_role = 'customer' AND NEW.sender_id = c.user_id)
          OR
          (NEW.sender_role = 'subadmin' AND NEW.sender_id = c.subadmin_id)
        )
    )
    THEN RAISE(ABORT, 'Invalid support message ownership')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_subadmin_support_message_update
BEFORE UPDATE ON subadmin_support_messages
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1
      FROM subadmin_support_conversations c
      JOIN users u ON u.id = c.user_id
      JOIN users s ON s.id = c.subadmin_id
      WHERE c.id = NEW.conversation_id
        AND s.role = 'subadmin'
        AND u.role = 'user'
        AND u.subadmin_owner_id = c.subadmin_id
        AND (
          (NEW.sender_role = 'customer' AND NEW.sender_id = c.user_id)
          OR
          (NEW.sender_role = 'subadmin' AND NEW.sender_id = c.subadmin_id)
        )
    )
    THEN RAISE(ABORT, 'Invalid support message ownership')
  END;
END;

-- =========================================================
-- 27. PREVENT CUSTOMER OWNER CHANGES WITH LINKED RECORDS
-- =========================================================

CREATE TRIGGER IF NOT EXISTS trg_prevent_customer_owner_change
BEFORE UPDATE OF subadmin_owner_id ON users
WHEN OLD.subadmin_owner_id IS NOT NEW.subadmin_owner_id
BEGIN
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM subadmin_customer_accounts
      WHERE customer_id = OLD.id
    )
    THEN RAISE(ABORT, 'Remove customer account link before changing owner')
  END;
END;

-- =========================================================
-- 28. MARK MIGRATION COMPLETE
-- =========================================================

INSERT INTO schema_migrations(version)
VALUES ('0004_restore_app_schema');
