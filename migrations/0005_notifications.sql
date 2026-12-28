
-- =====================================================
-- GLO 365
-- Migration: 0005_notifications
-- Cloudflare D1 / SQLite
-- Additive only - existing data is preserved
-- =====================================================

PRAGMA foreign_keys = ON;

-- 1. USER NOTIFICATIONS
CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    recipient_user_id TEXT NOT NULL,
    created_by_user_id TEXT,

    title TEXT NOT NULL,
    message TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'general',

    data_json TEXT NOT NULL DEFAULT '{}',
    event_key TEXT,

    read_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY (recipient_user_id)
        REFERENCES users(id) ON DELETE CASCADE,

    FOREIGN KEY (created_by_user_id)
        REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient
ON notifications(recipient_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_unread
ON notifications(recipient_user_id, read_at, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_type
ON notifications(recipient_user_id, type, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_event_key
ON notifications(recipient_user_id, event_key)
WHERE event_key IS NOT NULL;


-- 2. REGISTERED DEVICES
CREATE TABLE IF NOT EXISTS notification_devices (
    id TEXT PRIMARY KEY,

    user_id TEXT NOT NULL,

    platform TEXT NOT NULL
        CHECK(platform IN ('web', 'android')),

    provider TEXT NOT NULL
        CHECK(provider IN ('fcm', 'webpush')),

    push_token TEXT,
    endpoint TEXT,

    p256dh TEXT,
    auth_key TEXT,

    device_name TEXT NOT NULL DEFAULT '',

    enabled INTEGER NOT NULL DEFAULT 1
        CHECK(enabled IN (0, 1)),

    last_seen_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY (user_id)
        REFERENCES users(id) ON DELETE CASCADE,

    CHECK (
        provider != 'webpush'
        OR platform = 'web'
    ),

    CHECK (
        (
            provider = 'fcm'
            AND push_token IS NOT NULL
            AND length(push_token) > 0
        )
        OR
        (
            provider = 'webpush'
            AND endpoint IS NOT NULL
            AND length(endpoint) > 0
            AND p256dh IS NOT NULL
            AND auth_key IS NOT NULL
        )
    )
);

CREATE INDEX IF NOT EXISTS idx_notification_devices_user
ON notification_devices(user_id, enabled);

CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_devices_token
ON notification_devices(push_token)
WHERE push_token IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_devices_endpoint
ON notification_devices(endpoint)
WHERE endpoint IS NOT NULL;


-- 3. PUSH DELIVERY TRACKING
CREATE TABLE IF NOT EXISTS notification_deliveries (
    id TEXT PRIMARY KEY,

    notification_id TEXT NOT NULL,
    device_id TEXT NOT NULL,

    status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'sent', 'failed')),

    attempts INTEGER NOT NULL DEFAULT 0,

    provider_message_id TEXT,
    error_message TEXT,

    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    sent_at TEXT,

    FOREIGN KEY (notification_id)
        REFERENCES notifications(id) ON DELETE CASCADE,

    FOREIGN KEY (device_id)
        REFERENCES notification_devices(id) ON DELETE CASCADE,

    UNIQUE(notification_id, device_id)
);

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_status
ON notification_deliveries(status, created_at);


-- 4. REGISTER MIGRATION
INSERT OR IGNORE INTO schema_migrations(version)
VALUES ('0005_notifications');
