
PRAGMA foreign_keys = ON;

-- =====================================
-- GLO 365 CORE DATABASE
-- Cloudflare D1 / SQLite
-- =====================================

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    balance NUMERIC NOT NULL DEFAULT 100.00,
    role TEXT NOT NULL DEFAULT 'user',
    status TEXT NOT NULL DEFAULT 'active',
    referred_by INTEGER,
    referral_code TEXT UNIQUE,
    commission_rate NUMERIC NOT NULL DEFAULT 0,
    subadmin_owner_id INTEGER,
    subadmin_invite_code TEXT UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT,
    FOREIGN KEY (referred_by) REFERENCES users(id),
    FOREIGN KEY (subadmin_owner_id) REFERENCES users(id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_single_admin
ON users(role) WHERE role = 'admin';

CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_subadmin_owner
ON users(subadmin_owner_id);

CREATE TABLE IF NOT EXISTS profiles (
    user_id INTEGER PRIMARY KEY,
    full_name TEXT DEFAULT '',
    avatar TEXT DEFAULT '',
    bio TEXT DEFAULT '',
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS moderator_permissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE,
    permissions TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- =====================================
-- DEMO GAMES
-- =====================================

CREATE TABLE IF NOT EXISTS demo_bets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    game_name TEXT NOT NULL,
    selection TEXT NOT NULL,
    amount NUMERIC NOT NULL CHECK(amount > 0),
    status TEXT NOT NULL DEFAULT 'pending',
    draw_date TEXT,
    result_id INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS demo_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_name TEXT NOT NULL,
    result TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS draw_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    draw_date TEXT NOT NULL UNIQUE,
    first_prize TEXT NOT NULL,
    last_two TEXT NOT NULL,
    front_three TEXT NOT NULL DEFAULT '[]',
    published_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by INTEGER,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS draw_settings (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    draw_number TEXT NOT NULL DEFAULT '',
    draw_at TEXT,
    updated_by INTEGER,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

INSERT OR IGNORE INTO draw_settings (id, draw_number)
VALUES (1, '');

CREATE TABLE IF NOT EXISTS demo_3up_bets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    draw_number TEXT NOT NULL DEFAULT '',
    rows TEXT NOT NULL,
    total_amount NUMERIC NOT NULL CHECK(total_amount > 0),
    discount_percent NUMERIC NOT NULL DEFAULT 0,
    discount_amount NUMERIC NOT NULL DEFAULT 0,
    payable_amount NUMERIC NOT NULL CHECK(payable_amount > 0),
    status TEXT NOT NULL DEFAULT 'pending',
    draw_date TEXT,
    result_id INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS demo_3up_settings (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    discount_percent NUMERIC NOT NULL DEFAULT 0,
    updated_by INTEGER,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

INSERT OR IGNORE INTO demo_3up_settings (id, discount_percent)
VALUES (1, 0);

CREATE TABLE IF NOT EXISTS demo_6up_bets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    draw_number TEXT NOT NULL DEFAULT '',
    rows TEXT NOT NULL,
    total_amount NUMERIC NOT NULL CHECK(total_amount > 0),
    discount_percent NUMERIC NOT NULL DEFAULT 0,
    discount_amount NUMERIC NOT NULL DEFAULT 0,
    payable_amount NUMERIC NOT NULL CHECK(payable_amount > 0),
    status TEXT NOT NULL DEFAULT 'pending',
    draw_date TEXT,
    result_id INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS demo_6up_settings (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    discount_percent NUMERIC NOT NULL DEFAULT 0,
    updated_by INTEGER,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

INSERT OR IGNORE INTO demo_6up_settings (id, discount_percent)
VALUES (1, 0);

CREATE TABLE IF NOT EXISTS millionaire_draws (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    draw_date TEXT NOT NULL UNIQUE,
    draw_number TEXT NOT NULL UNIQUE,
    draw_at TEXT NOT NULL,
    result TEXT,
    published_at TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by INTEGER,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS millionaire_bets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    draw_id INTEGER NOT NULL,
    selection TEXT NOT NULL,
    amount NUMERIC NOT NULL CHECK(amount > 0),
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (draw_id) REFERENCES millionaire_draws(id) ON DELETE RESTRICT
);

-- =====================================
-- WALLET AND PAYMENTS
-- =====================================

CREATE TABLE IF NOT EXISTS wallet_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    type TEXT NOT NULL,
    amount NUMERIC NOT NULL,
    currency TEXT NOT NULL DEFAULT 'DEMO',
    description TEXT DEFAULT '',
    reference TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS payment_methods (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    preset TEXT NOT NULL DEFAULT 'Custom',
    name TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    account TEXT NOT NULL DEFAULT '',
    currency TEXT NOT NULL DEFAULT 'BDT',
    instructions TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_by INTEGER,
    updated_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS deposit_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    payment_method_id INTEGER,
    method TEXT NOT NULL,
    payment_account TEXT NOT NULL DEFAULT '',
    currency TEXT NOT NULL DEFAULT 'BDT',
    amount NUMERIC NOT NULL CHECK(amount > 0),
    sender_account TEXT NOT NULL DEFAULT '',
    transaction_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    credited_points NUMERIC,
    rejection_reason TEXT NOT NULL DEFAULT '',
    reviewed_by INTEGER,
    reviewed_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (payment_method_id) REFERENCES payment_methods(id) ON DELETE SET NULL,
    FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_deposit_transaction_unique
ON deposit_requests(transaction_id COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS withdrawal_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    amount NUMERIC NOT NULL CHECK(amount > 0),
    method TEXT NOT NULL,
    account TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    reviewed_by INTEGER,
    reviewed_at TEXT,
    rejection_reason TEXT NOT NULL DEFAULT '',
    points_deducted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
);

-- =====================================
-- AFFILIATE SYSTEM
-- =====================================

CREATE TABLE IF NOT EXISTS affiliate_commissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    affiliate_id INTEGER NOT NULL,
    referred_user_id INTEGER NOT NULL,
    amount NUMERIC NOT NULL DEFAULT 0,
    description TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (affiliate_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (referred_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS affiliate_loss_commissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    affiliate_id INTEGER NOT NULL,
    referred_user_id INTEGER NOT NULL,
    source_table TEXT NOT NULL,
    source_bet_id INTEGER NOT NULL,
    loss_points NUMERIC NOT NULL,
    commission_rate NUMERIC NOT NULL,
    commission_amount NUMERIC NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(source_table, source_bet_id),
    FOREIGN KEY (affiliate_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (referred_user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- =====================================
-- SUBADMIN SYSTEM - SAME DATABASE
-- =====================================

CREATE TABLE IF NOT EXISTS subadmin_point_transfers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    main_admin_id INTEGER NOT NULL,
    subadmin_id INTEGER NOT NULL,
    amount NUMERIC NOT NULL CHECK(amount > 0),
    reference TEXT NOT NULL UNIQUE,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (main_admin_id) REFERENCES users(id),
    FOREIGN KEY (subadmin_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS subadmin_customer_point_transfers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subadmin_id INTEGER NOT NULL,
    customer_id INTEGER NOT NULL,
    amount NUMERIC NOT NULL CHECK(amount > 0),
    reference TEXT NOT NULL UNIQUE,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (subadmin_id) REFERENCES users(id),
    FOREIGN KEY (customer_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS subadmin_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    main_server_id TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL UNIQUE,
    email TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    invite_code TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS subadmin_point_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    transfer_id TEXT NOT NULL UNIQUE,
    subadmin_id INTEGER NOT NULL,
    amount NUMERIC NOT NULL CHECK(amount > 0),
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    sent_at TEXT,
    FOREIGN KEY (subadmin_id) REFERENCES subadmin_accounts(id)
);

-- =====================================
-- VERIFICATION AND AUDIT
-- =====================================

CREATE TABLE IF NOT EXISTS user_verifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE,
    legal_name_enc TEXT NOT NULL,
    document_type TEXT NOT NULL,
    document_number_enc TEXT NOT NULL,
    phone_enc TEXT NOT NULL,
    email_enc TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'verified',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by INTEGER,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id INTEGER,
    action TEXT NOT NULL,
    target_user_id INTEGER,
    details TEXT DEFAULT '{}',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (target_user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- =====================================
-- ADMIN CONTENT
-- =====================================

CREATE TABLE IF NOT EXISTS admin_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    text TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    updated_by INTEGER,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS admin_live_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    platform TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    updated_by INTEGER,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

-- =====================================
-- LIVE SUPPORT
-- =====================================

CREATE TABLE IF NOT EXISTS support_conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    closed_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_support_one_open_conversation_per_user
ON support_conversations(user_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS support_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL,
    sender_id INTEGER NOT NULL,
    sender_role TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (conversation_id) REFERENCES support_conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE
);

-- =====================================
-- INDEXES
-- =====================================

CREATE INDEX IF NOT EXISTS idx_demo_bets_user
ON demo_bets(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_demo_3up_user
ON demo_3up_bets(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_demo_6up_user
ON demo_6up_bets(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_wallet_user
ON wallet_transactions(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created
ON audit_logs(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_support_messages_conversation
ON support_messages(conversation_id, created_at, id);

CREATE INDEX IF NOT EXISTS idx_support_conversations_updated
ON support_conversations(updated_at DESC);
