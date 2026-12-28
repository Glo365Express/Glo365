
import { authenticate, requirePrimaryAdmin } from "../middleware/auth.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });

const readBody = async request => {
  try {
    return await request.json();
  } catch {
    return null;
  }
};

const makeId = () => crypto.randomUUID();

const getLimit = value => {
  const n = Number.parseInt(value || "30", 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), 100) : 30;
};

const validTypes = [
  "general",
  "announcement",
  "deposit",
  "withdrawal",
  "result",
  "win",
  "account"
];

/*
=====================================================
  CREATE NOTIFICATION
=====================================================
  Internal helper for automatic system notifications.
  This helper does not grant notification-sending
  permission to Sub-Admins or Affiliates.
=====================================================
*/

export async function createUserNotification(
  env,
  {
    recipientUserId,
    createdByUserId = null,
    title,
    message,
    type = "general",
    data = {},
    eventKey = null
  }
) {
  if (!env?.DB) {
    throw new Error("Notification database unavailable.");
  }

  const recipient = String(recipientUserId || "").trim();
  const safeTitle = String(title || "").trim().slice(0, 150);
  const safeMessage = String(message || "").trim().slice(0, 2000);
  const safeType = validTypes.includes(type) ? type : "general";

  if (!recipient || !safeTitle || !safeMessage) {
    throw new Error("Invalid notification data.");
  }

  const id = makeId();

  const result = await env.DB.prepare(`
    INSERT OR IGNORE INTO notifications (
      id,
      recipient_user_id,
      created_by_user_id,
      title,
      message,
      type,
      data_json,
      event_key,
      created_at
    )
    SELECT
      ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP
    WHERE EXISTS (
      SELECT 1 FROM users WHERE id = ?
    )
  `).bind(
    id,
    recipient,
    createdByUserId,
    safeTitle,
    safeMessage,
    safeType,
    JSON.stringify(data && typeof data === "object" ? data : {}),
    eventKey ? String(eventKey).slice(0, 190) : null,
    recipient
  ).run();

  return {
    created: Number(result.meta?.changes || 0) === 1,
    id
  };
}

/*
=====================================================
  BROADCAST NOTIFICATION
=====================================================
  Only the primary Super Admin can broadcast.
=====================================================
*/

async function sendBroadcast(request, env, auth) {
  const denied = requirePrimaryAdmin(auth);

  if (denied) {
    return json({
      success: false,
      message: "Only Super Admin can send notifications."
    }, denied.status || 403);
  }

  const body = await readBody(request);

  if (!body) {
    return json({
      success: false,
      message: "Invalid request body."
    }, 400);
  }

  const title = String(body.title || "").trim().slice(0, 150);
  const message = String(body.message || "").trim().slice(0, 2000);
  const type = String(body.type || "announcement").trim().toLowerCase();

  if (!title || !message) {
    return json({
      success: false,
      message: "Title and message are required."
    }, 400);
  }

  if (!validTypes.includes(type)) {
    return json({
      success: false,
      message: "Invalid notification type."
    }, 400);
  }

  const data = body.data && typeof body.data === "object"
    ? JSON.stringify(body.data)
    : "{}";

  const id = makeId();

  try {
    const result = await env.DB.prepare(`
      INSERT INTO notifications (
        id,
        recipient_user_id,
        created_by_user_id,
        title,
        message,
        type,
        data_json,
        event_key,
        created_at
      )
      SELECT
        lower(hex(randomblob(16))),
        users.id,
        ?,
        ?,
        ?,
        ?,
        ?,
        NULL,
        CURRENT_TIMESTAMP
      FROM users
      WHERE users.status = 'active'
    `).bind(
      auth.user.id,
      title,
      message,
      type,
      data
    ).run();

    return json({
      success: true,
      message: "Notification sent to active users.",
      notification_id: id,
      recipient_count: Number(result.meta?.changes || 0)
    }, 201);

  } catch (error) {
    console.error("Notification broadcast error:", error);

    return json({
      success: false,
      message: "Unable to send notification."
    }, 500);
  }
}

/*
=====================================================
  LIST USER NOTIFICATIONS
=====================================================
*/

async function listNotifications(env, userId, url) {
  const limit = getLimit(url.searchParams.get("limit"));
  const offset = Math.max(
    0,
    Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
  );

  const [rows, counts] = await Promise.all([
    env.DB.prepare(`
      SELECT
        id,
        title,
        message,
        type,
        data_json,
        read_at,
        created_at
      FROM notifications
      WHERE recipient_user_id = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT ? OFFSET ?
    `).bind(userId, limit, offset).all(),

    env.DB.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN read_at IS NULL THEN 1 ELSE 0 END) AS unread
      FROM notifications
      WHERE recipient_user_id = ?
    `).bind(userId).first()
  ]);

  return json({
    success: true,
    notifications: (rows.results || []).map(row => ({
      ...row,
      data: (() => {
        try {
          return JSON.parse(row.data_json || "{}");
        } catch {
          return {};
        }
      })()
    })),
    pagination: {
      limit,
      offset,
      total: Number(counts?.total || 0)
    },
    unread_count: Number(counts?.unread || 0)
  });
}

/*
=====================================================
  UNREAD COUNT
=====================================================
*/

async function unreadCount(env, userId) {
  const row = await env.DB.prepare(`
    SELECT COUNT(*) AS unread
    FROM notifications
    WHERE recipient_user_id = ?
      AND read_at IS NULL
  `).bind(userId).first();

  return json({
    success: true,
    unread_count: Number(row?.unread || 0)
  });
}

/*
=====================================================
  READ ALL
=====================================================
*/

async function markAllRead(env, userId) {
  const result = await env.DB.prepare(`
    UPDATE notifications
    SET read_at = CURRENT_TIMESTAMP
    WHERE recipient_user_id = ?
      AND read_at IS NULL
  `).bind(userId).run();

  return json({
    success: true,
    updated: Number(result.meta?.changes || 0)
  });
}

/*
=====================================================
  READ / UNREAD ONE
=====================================================
*/

async function updateReadStatus(env, userId, id, read) {
  const result = await env.DB.prepare(`
    UPDATE notifications
    SET read_at = ?
    WHERE id = ?
      AND recipient_user_id = ?
  `).bind(
    read ? new Date().toISOString() : null,
    id,
    userId
  ).run();

  if (!result.meta?.changes) {
    const existing = await env.DB.prepare(`
      SELECT id
      FROM notifications
      WHERE id = ?
        AND recipient_user_id = ?
      LIMIT 1
    `).bind(id, userId).first();

    if (!existing) {
      return json({
        success: false,
        message: "Notification not found."
      }, 404);
    }
  }

  return json({
    success: true,
    read
  });
}

/*
=====================================================
  DELETE ONE
=====================================================
*/

async function deleteNotification(env, userId, id) {
  const result = await env.DB.prepare(`
    DELETE FROM notifications
    WHERE id = ?
      AND recipient_user_id = ?
  `).bind(id, userId).run();

  if (!result.meta?.changes) {
    return json({
      success: false,
      message: "Notification not found."
    }, 404);
  }

  return json({
    success: true,
    message: "Notification deleted."
  });
}

/*
=====================================================
  REGISTER DEVICE
=====================================================
  Supported:
  - PWA Web Push
  - Android FCM
=====================================================
*/

async function registerDevice(request, env, userId) {
  const body = await readBody(request);

  if (!body) {
    return json({
      success: false,
      message: "Invalid request body."
    }, 400);
  }

  const platform = String(body.platform || "").toLowerCase();
  const provider = String(body.provider || "").toLowerCase();

  if (!["web", "android"].includes(platform)) {
    return json({
      success: false,
      message: "Invalid device platform."
    }, 400);
  }

  if (!["fcm", "webpush"].includes(provider)) {
    return json({
      success: false,
      message: "Invalid push provider."
    }, 400);
  }

  if (provider === "webpush" && platform !== "web") {
    return json({
      success: false,
      message: "Web Push is only supported on web devices."
    }, 400);
  }

  const pushToken = String(body.push_token || "").trim();
  const endpoint = String(body.endpoint || "").trim();
  const p256dh = String(body.p256dh || "").trim();
  const authKey = String(body.auth_key || "").trim();

  if (provider === "fcm" && !pushToken) {
    return json({
      success: false,
      message: "FCM push token is required."
    }, 400);
  }

  if (
    provider === "webpush" &&
    (!endpoint || !p256dh || !authKey)
  ) {
    return json({
      success: false,
      message: "Web Push subscription data is incomplete."
    }, 400);
  }

  const id = makeId();

  try {
    if (provider === "fcm") {
      await env.DB.prepare(`
        INSERT INTO notification_devices (
          id,
          user_id,
          platform,
          provider,
          push_token,
          endpoint,
          p256dh,
          auth_key,
          enabled,
          last_seen_at,
          created_at,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        ON CONFLICT(push_token)
        DO UPDATE SET
          user_id = excluded.user_id,
          platform = excluded.platform,
          provider = excluded.provider,
          enabled = 1,
          last_seen_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      `).bind(
        id,
        userId,
        platform,
        provider,
        pushToken
      ).run();

    } else {
      await env.DB.prepare(`
        INSERT INTO notification_devices (
          id,
          user_id,
          platform,
          provider,
          push_token,
          endpoint,
          p256dh,
          auth_key,
          enabled,
          last_seen_at,
          created_at,
          updated_at
        )
        VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        ON CONFLICT(endpoint)
        DO UPDATE SET
          user_id = excluded.user_id,
          platform = excluded.platform,
          provider = excluded.provider,
          p256dh = excluded.p256dh,
          auth_key = excluded.auth_key,
          enabled = 1,
          last_seen_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      `).bind(
        id,
        userId,
        platform,
        provider,
        endpoint,
        p256dh,
        authKey
      ).run();
    }

    return json({
      success: true,
      message: "Device registered successfully."
    }, 201);

  } catch (error) {
    console.error("Notification device registration error:", error);

    return json({
      success: false,
      message: "Unable to register device."
    }, 500);
  }
}

/*
=====================================================
  REMOVE DEVICE
=====================================================
*/

async function removeDevice(env, userId, id) {
  const result = await env.DB.prepare(`
    DELETE FROM notification_devices
    WHERE id = ?
      AND user_id = ?
  `).bind(id, userId).run();

  if (!result.meta?.changes) {
    return json({
      success: false,
      message: "Device not found."
    }, 404);
  }

  return json({
    success: true,
    message: "Device removed."
  });
}

/*
=====================================================
  MAIN ROUTER
=====================================================
*/

export async function handleNotificationRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  const isNotificationRoute =
    path === "/api/notifications" ||
    path.startsWith("/api/notifications/") ||
    path === "/api/admin/notifications" ||
    path.startsWith("/api/admin/notifications/");

  if (!isNotificationRoute) return null;

  if (!env?.DB) {
    return json({
      success: false,
      message: "Database unavailable."
    }, 500);
  }

  const auth = await authenticate(request, env);

  if (!auth?.user) {
    return json({
      success: false,
      message: "Authentication required."
    }, 401);
  }

  const userId = String(auth.user.id);

  try {
    // Super Admin only: send notification to all active users.
    if (
      path === "/api/admin/notifications/broadcast" &&
      method === "POST"
    ) {
      return await sendBroadcast(request, env, auth);
    }

    // User inbox.
    if (path === "/api/notifications" && method === "GET") {
      return await listNotifications(env, userId, url);
    }

    if (
      path === "/api/notifications/unread-count" &&
      method === "GET"
    ) {
      return await unreadCount(env, userId);
    }

    if (
      path === "/api/notifications/read-all" &&
      method === "PATCH"
    ) {
      return await markAllRead(env, userId);
    }

    // Register current user's PWA / Android device.
    if (
      path === "/api/notifications/devices" &&
      method === "POST"
    ) {
      return await registerDevice(request, env, userId);
    }

    const deviceMatch = path.match(
      /^\/api\/notifications\/devices\/([A-Za-z0-9-]+)$/
    );

    if (deviceMatch && method === "DELETE") {
      return await removeDevice(env, userId, deviceMatch[1]);
    }

    const readMatch = path.match(
      /^\/api\/notifications\/([A-Za-z0-9-]+)\/(read|unread)$/
    );

    if (readMatch && method === "PATCH") {
      return await updateReadStatus(
        env,
        userId,
        readMatch[1],
        readMatch[2] === "read"
      );
    }

    const itemMatch = path.match(
      /^\/api\/notifications\/([A-Za-z0-9-]+)$/
    );

    if (itemMatch && method === "DELETE") {
      return await deleteNotification(
        env,
        userId,
        itemMatch[1]
      );
    }

    return json({
      success: false,
      message: "Notification endpoint not found."
    }, 404);

  } catch (error) {
    console.error("Notification API error:", error);

    return json({
      success: false,
      message: "Unable to process notification request."
    }, 500);
  }
}
