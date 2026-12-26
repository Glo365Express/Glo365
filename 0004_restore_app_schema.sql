
-- GLO 365 - Additive schema migration
-- Existing TEXT user IDs and records are preserved.
PRAGMA foreign_keys = ON;

-- Extend existing users table.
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

-- Profiles
CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL DEFAULT '',
  avatar TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Wallet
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

-- Payment methods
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

-- Deposits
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

-- Withdrawals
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

-- Results and draw settings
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

-- Demo bets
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

-- 3 UP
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

-- 6 UP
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

-- Millionaire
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

-- Verification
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

-- Affiliate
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

-- Audit logs used by Worker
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

-- Support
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

-- Sub-Admin accounts and ledgers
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

-- Admin messages and live events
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

-- Mark complete after successful execution.
INSERT INTO schema_migrations(version)
VALUES ('0004_restore_app_schema');
