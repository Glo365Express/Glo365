
PRAGMA foreign_keys = ON;

-- =====================================================
-- GLO 365 | CLOUDFLARE D1 CORE DATABASE
-- SQLite / D1 compatible
-- Games: Thailand Single, 2D, 3UP, 6UP + Daily Millionaire
-- All monetary values are stored as integer minor units.
-- =====================================================

-- =========================
-- 1. USERS AND PROFILES
-- =========================

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user'
        CHECK (role IN ('user','admin','moderator','subadmin','affiliate')),
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active','suspended','blocked')),
    balance INTEGER NOT NULL DEFAULT 10000 CHECK (balance >= 0),
    referred_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    referral_code TEXT UNIQUE,
    commission_rate REAL NOT NULL DEFAULT 0
        CHECK (commission_rate BETWEEN 0 AND 100),
    subadmin_owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    subadmin_invite_code TEXT UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (length(username) BETWEEN 3 AND 30),
    CHECK (length(email) <= 150)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_single_admin
ON users(role) WHERE role = 'admin';

CREATE INDEX IF NOT EXISTS idx_users_username
ON users(username);

CREATE INDEX IF NOT EXISTS idx_users_email
ON users(email);

CREATE INDEX IF NOT EXISTS idx_users_referrer
ON users(referred_by);

CREATE INDEX IF NOT EXISTS idx_users_subadmin_owner
ON users(subadmin_owner_id);

CREATE TABLE IF NOT EXISTS profiles (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    full_name TEXT NOT NULL DEFAULT '',
    avatar TEXT NOT NULL DEFAULT '',
    bio TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =========================
-- 2. AUTH TOKENS / SESSIONS
-- =========================

CREATE TABLE IF NOT EXISTS auth_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user
ON auth_sessions(user_id);

-- =========================
-- 3. THAILAND DRAW SETTINGS
-- =========================

CREATE TABLE IF NOT EXISTS draw_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    draw_number TEXT NOT NULL DEFAULT '',
    draw_at TEXT,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO draw_settings (id, draw_number)
VALUES (1, '');

-- =========================
-- 4. THAILAND DRAW RESULTS
-- =========================

CREATE TABLE IF NOT EXISTS draw_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    draw_date TEXT NOT NULL UNIQUE,
    first_prize TEXT NOT NULL CHECK (
        length(first_prize) = 6 AND first_prize NOT GLOB '*[^0-9]*'
    ),
    last_two TEXT NOT NULL CHECK (
        length(last_two) = 2 AND last_two NOT GLOB '*[^0-9]*'
    ),
    front_three_json TEXT NOT NULL DEFAULT '[]',
    published_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_draw_results_date
ON draw_results(draw_date DESC);

-- =========================
-- 5. THAILAND SINGLE / 2D
-- =========================

CREATE TABLE IF NOT EXISTS demo_bets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game_name TEXT NOT NULL CHECK (
        lower(game_name) IN ('single','thailand single','2d','thailand2d','thailand 2d')
    ),
    selection TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK (amount > 0),
    draw_date TEXT,
    result_id INTEGER REFERENCES draw_results(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','win','loss','cancelled')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_demo_bets_user
ON demo_bets(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_demo_bets_draw
ON demo_bets(draw_date, status);

-- =========================
-- 6. THAILAND 3UP
-- =========================

CREATE TABLE IF NOT EXISTS demo_3up_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    discount_percent REAL NOT NULL DEFAULT 0
        CHECK (discount_percent BETWEEN 0 AND 100),
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO demo_3up_settings (id, discount_percent)
VALUES (1, 0);

CREATE TABLE IF NOT EXISTS demo_3up_bets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    draw_number TEXT NOT NULL DEFAULT '',
    rows_json TEXT NOT NULL,
    total_amount INTEGER NOT NULL CHECK (total_amount > 0),
    discount_percent REAL NOT NULL DEFAULT 0,
    discount_amount INTEGER NOT NULL DEFAULT 0,
    payable_amount INTEGER NOT NULL CHECK (payable_amount > 0),
    draw_date TEXT,
    result_id INTEGER REFERENCES draw_results(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','win','loss','cancelled')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_3up_user
ON demo_3up_bets(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_3up_draw
ON demo_3up_bets(draw_date, status);

-- =========================
-- 7. THAILAND 6UP
-- =========================

CREATE TABLE IF NOT EXISTS demo_6up_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    discount_percent REAL NOT NULL DEFAULT 0
        CHECK (discount_percent BETWEEN 0 AND 100),
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO demo_6up_settings (id, discount_percent)
VALUES (1, 0);

CREATE TABLE IF NOT EXISTS demo_6up_bets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    draw_number TEXT NOT NULL DEFAULT '',
    rows_json TEXT NOT NULL,
    total_amount INTEGER NOT NULL CHECK (total_amount > 0),
    discount_percent REAL NOT NULL DEFAULT 0,
    discount_amount INTEGER NOT NULL DEFAULT 0,
    payable_amount INTEGER NOT NULL CHECK (payable_amount > 0),
    draw_date TEXT,
    result_id INTEGER REFERENCES draw_results(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','win','loss','cancelled')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_6up_user
ON demo_6up_bets(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_6up_draw
ON demo_6up_bets(draw_date, status);

-- =========================
-- 8. DAILY MILLIONAIRE
-- =========================

CREATE TABLE IF NOT EXISTS millionaire_draws (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    draw_date TEXT NOT NULL UNIQUE,
    draw_number TEXT NOT NULL UNIQUE,
    draw_at TEXT NOT NULL,
    result TEXT CHECK (
        result IS NULL OR (
            length(result) = 3 AND result NOT GLOB '*[^0-9]*'
        )
    ),
    published_at TEXT,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_millionaire_draw_date
ON millionaire_draws(draw_date DESC);

CREATE TABLE IF NOT EXISTS millionaire_bets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    draw_id INTEGER NOT NULL REFERENCES millionaire_draws(id) ON DELETE RESTRICT,
    selection TEXT NOT NULL CHECK (
        length(selection) = 3 AND selection NOT GLOB '*[^0-9]*'
    ),
    amount INTEGER NOT NULL CHECK (amount > 0),
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','win','loss','cancelled')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_millionaire_bets_user
ON millionaire_bets(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_millionaire_bets_draw
ON millionaire_bets(draw_id, status);

-- =========================
-- 9. WALLET TRANSACTIONS
-- =========================

CREATE TABLE IF NOT EXISTS wallet_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    amount INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'DEMO',
    description TEXT NOT NULL DEFAULT '',
    reference TEXT UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_wallet_user
ON wallet_transactions(user_id, created_at DESC);

-- =========================
-- 10. PAYMENT METHODS
-- =========================

CREATE TABLE IF NOT EXISTS payment_methods (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    preset TEXT NOT NULL DEFAULT 'Custom',
    name TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    account TEXT NOT NULL DEFAULT '',
    currency TEXT NOT NULL DEFAULT 'BDT',
    instructions TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =========================
-- 11. DEPOSIT REQUESTS
-- =========================

CREATE TABLE IF NOT EXISTS deposit_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    payment_method_id INTEGER REFERENCES payment_methods(id) ON DELETE SET NULL,
    method TEXT NOT NULL,
    payment_account TEXT NOT NULL DEFAULT '',
    currency TEXT NOT NULL DEFAULT 'BDT',
    amount INTEGER NOT NULL CHECK (amount > 0),
    sender_account TEXT NOT NULL DEFAULT '',
    transaction_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','approved','rejected')),
    credited_points INTEGER,
    rejection_reason TEXT NOT NULL DEFAULT '',
    reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_deposit_transaction_unique
ON deposit_requests(transaction_id COLLATE NOCASE);

CREATE INDEX IF NOT EXISTS idx_deposit_status
ON deposit_requests(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_deposit_user
ON deposit_requests(user_id, created_at DESC);

-- =========================
-- 12. WITHDRAWAL REQUESTS
-- =========================

CREATE TABLE IF NOT EXISTS withdrawal_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL CHECK (amount > 0),
    method TEXT NOT NULL,
    account TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','approved','rejected')),
    reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TEXT,
    rejection_reason TEXT NOT NULL DEFAULT '',
    points_deducted INTEGER NOT NULL DEFAULT 0
        CHECK (points_deducted IN (0,1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_withdrawal_status
ON withdrawal_requests(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_withdrawal_user
ON withdrawal_requests(user_id, created_at DESC);

-- =========================
-- 13. USER VERIFICATION
-- Sensitive fields must be encrypted by the Worker.
-- Never store raw NID/passport numbers here.
-- =========================

CREATE TABLE IF NOT EXISTS user_verifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    legal_name_enc TEXT NOT NULL,
    document_type TEXT NOT NULL
        CHECK (document_type IN ('NID','PASSPORT')),
    document_number_enc TEXT NOT NULL,
    phone_enc TEXT NOT NULL,
    email_enc TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','verified','corrected','rejected')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

-- =========================
-- 14. MODERATOR PERMISSIONS
-- =========================

CREATE TABLE IF NOT EXISTS moderator_permissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    permissions_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =========================
-- 15. AFFILIATE COMMISSIONS
-- =========================

CREATE TABLE IF NOT EXISTS affiliate_commissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    affiliate_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    referred_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL DEFAULT 0 CHECK (amount >= 0),
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','approved','rejected','paid')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_affiliate_commissions_user
ON affiliate_commissions(affiliate_id, created_at DESC);

CREATE TABLE IF NOT EXISTS affiliate_loss_commissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    affiliate_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    referred_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source_table TEXT NOT NULL,
    source_bet_id INTEGER NOT NULL,
    loss_points INTEGER NOT NULL CHECK (loss_points > 0),
    commission_rate REAL NOT NULL CHECK (commission_rate BETWEEN 0 AND 100),
    commission_amount INTEGER NOT NULL CHECK (commission_amount >= 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(source_table, source_bet_id)
);

CREATE INDEX IF NOT EXISTS idx_affiliate_loss_user
ON affiliate_loss_commissions(affiliate_id, created_at DESC);

-- =========================
-- 16. SUB-ADMIN TRANSFERS
-- All Sub-Admins use the same users table.
-- No separate database.
-- =========================

CREATE TABLE IF NOT EXISTS subadmin_point_transfers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    main_admin_id INTEGER NOT NULL REFERENCES users(id),
    subadmin_id INTEGER NOT NULL REFERENCES users(id),
    amount INTEGER NOT NULL CHECK (amount > 0),
    reference TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS subadmin_customer_point_transfers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subadmin_id INTEGER NOT NULL REFERENCES users(id),
    customer_id INTEGER NOT NULL REFERENCES users(id),
    amount INTEGER NOT NULL CHECK (amount > 0),
    reference TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =========================
-- 17. AUDIT LOGS
-- =========================

CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    target_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_audit_created
ON audit_logs(created_at DESC);

-- =========================
-- 18. ADMIN ANNOUNCEMENTS
-- =========================

CREATE TABLE IF NOT EXISTS admin_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    text TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =========================
-- 19. ADMIN LIVE EVENTS
-- =========================

CREATE TABLE IF NOT EXISTS admin_live_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    platform TEXT NOT NULL
        CHECK (platform IN ('youtube','facebook')),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =========================
-- 20. SUPPORT
-- =========================

CREATE TABLE IF NOT EXISTS support_conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open','closed')),
    closed_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_support_one_open_per_user
ON support_conversations(user_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS support_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL
        REFERENCES support_conversations(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sender_role TEXT NOT NULL
        CHECK (sender_role IN ('user','admin','moderator','subadmin')),
    message TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 5000),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_support_messages_conversation
ON support_messages(conversation_id, created_at, id);

CREATE INDEX IF NOT EXISTS idx_support_updated
ON support_conversations(updated_at DESC);

-- =========================
-- 21. DATABASE VERSION
-- =========================

CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO schema_migrations(version)
VALUES ('0001_core');
