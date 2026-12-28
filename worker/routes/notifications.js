
/**
 * GLO 365
 * Notification Routes
 * Cloudflare Workers + D1
 *
 * GET    /api/notifications
 * GET    /api/notifications/unread-count
 * PATCH  /api/notifications/read-all
 * PATCH  /api/notifications/:id/read
 * PATCH  /api/notifications/:id/unread
 * DELETE /api/notifications/:id
 *
 * POST   /api/notifications/devices
 * DELETE /api/notifications/devices/:id
 *
 * Compatible with the notification tables created in D1.
 * User IDs are TEXT / UUID.
 * Users can only access their own notifications and devices.
 */

import { authenticate } from "../middleware/auth.js";

/* ==========================================
   RESPONSE HELPERS
========================================== */

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

function error(message, status = 400) {
  return json({
    success: false,
    message
  }, status);
}

/* ==========================================
   INPUT HELPERS
========================================== */

async function readBody(request) {
  try {
    const body = await request.json();

    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body)
    ) {
      return null;
    }

    return body;
  } catch {
    return null;
  }
}

function cleanText(value, maxLength = 500) {
  if (typeof value !== "string") {
    return "";
  }

  return value.trim().slice(0, maxLength);
}

function validId(value) {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= 100
  );
}

function getLimit(value) {
  const number = Number.parseInt(value || "20", 10);

  if (!Number.isFinite(number)) {
    return 20;
  }

  return Math.min(
    Math.max(number, 1),
    100
  );
}

function getOffset(value) {
  const number = Number.parseInt(value || "0", 10);

  if (
    !Number.isSafeInteger(number) ||
    number < 0
  ) {
    return 0;
  }

  return Math.min(number, 1000000);
}

function validHttpsUrl(value) {
  if (typeof value !== "string") {
    return false;
  }

  try {
    const parsed = new URL(value);

    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function createId() {
  return crypto.randomUUID();
}

/* ==========================================
   AUTHENTICATION
========================================== */

async function getAuthenticatedUser(request, env) {
  let auth;

  try {
    auth = await authenticate(request, env);
  } catch (err) {
    console.error(
      "Notification authentication error:",
      err
    );

    return {
      error: error(
        "Authentication service unavailable.",
        503
      )
    };
  }

  if (!auth?.user) {
    return {
      error: error(
        "Authentication required.",
        401
      )
    };
  }

  const userId = String(
    auth.user.id || ""
  ).trim();

  if (!validId(userId)) {
    return {
      error: error(
        "Invalid user account.",
        401
      )
    };
  }

  return {
    auth,
    userId
  };
}

/* ==========================================
   MAIN ROUTE HANDLER
========================================== */

export async function handleNotificationRoutes(
  request,
  env,
  url
) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  const base = "/api/notifications";
  const deviceBase = `${base}/devices`;

  /* ======================================
     ROUTE DETECTION
  ====================================== */

  const isNotificationRoute =
    path === base ||
    path === `${base}/unread-count` ||
    path === `${base}/read-all` ||
    path === deviceBase ||
    /^\/api\/notifications\/[^/]+\/read$/.test(path) ||
    /^\/api\/notifications\/[^/]+\/unread$/.test(path) ||
    /^\/api\/notifications\/[^/]+$/.test(path) ||
    /^\/api\/notifications\/devices\/[^/]+$/.test(path);

  if (!isNotificationRoute) {
    return null;
  }

  if (!env?.DB) {
    return error(
      "Database unavailable.",
      503
    );
  }

  /* ======================================
     AUTHENTICATE USER
  ====================================== */

  const authenticated = await getAuthenticatedUser(
    request,
    env
  );

  if (authenticated.error) {
    return authenticated.error;
  }

  const userId = authenticated.userId;

  try {

    /* ======================================
       GET NOTIFICATIONS
       GET /api/notifications
    ====================================== */

    if (
      path === base &&
      method === "GET"
    ) {
      const limit = getLimit(
        url.searchParams.get("limit")
      );

      const offset = getOffset(
        url.searchParams.get("offset")
      );

      const [rows, unread, total] = await Promise.all([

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
          ORDER BY created_at DESC, id DESC
          LIMIT ? OFFSET ?
        `).bind(
          userId,
          limit,
          offset
        ).all(),

        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM notifications
          WHERE recipient_user_id = ?
            AND read_at IS NULL
        `).bind(userId).first(),

        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM notifications
          WHERE recipient_user_id = ?
        `).bind(userId).first()

      ]);

      return json({
        success: true,
        notifications: rows.results || [],
        unread_count: Number(unread?.total || 0),
        total_count: Number(total?.total || 0),
        pagination: {
          limit,
          offset
        }
      });
    }

    /* ======================================
       GET UNREAD COUNT
       GET /api/notifications/unread-count
    ====================================== */

    if (
      path === `${base}/unread-count` &&
      method === "GET"
    ) {
      const result = await env.DB.prepare(`
        SELECT COUNT(*) AS total
        FROM notifications
        WHERE recipient_user_id = ?
          AND read_at IS NULL
      `).bind(userId).first();

      return json({
        success: true,
        unread_count: Number(result?.total || 0)
      });
    }

    /* ======================================
       MARK ALL AS READ
       PATCH /api/notifications/read-all
    ====================================== */

    if (
      path === `${base}/read-all` &&
      method === "PATCH"
    ) {
      const result = await env.DB.prepare(`
        UPDATE notifications
        SET read_at = CURRENT_TIMESTAMP
        WHERE recipient_user_id = ?
          AND read_at IS NULL
      `).bind(userId).run();

      return json({
        success: true,
        message: "All notifications marked as read.",
        updated: Number(
          result.meta?.changes || 0
        )
      });
    }

    /* ======================================
       MARK ONE AS READ
       PATCH /api/notifications/:id/read
    ====================================== */

    const readMatch = path.match(
      /^\/api\/notifications\/([^/]+)\/read$/
    );

    if (
      readMatch &&
      method === "PATCH"
    ) {
      let notificationId;

      try {
        notificationId = decodeURIComponent(
          readMatch[1]
        );
      } catch {
        return error(
          "Invalid notification ID.",
          400
        );
      }

      if (!validId(notificationId)) {
        return error(
          "Invalid notification ID.",
          400
        );
      }

      const result = await env.DB.prepare(`
        UPDATE notifications
        SET read_at = COALESCE(
          read_at,
          CURRENT_TIMESTAMP
        )
        WHERE id = ?
          AND recipient_user_id = ?
      `).bind(
        notificationId,
        userId
      ).run();

      if (!result.meta?.changes) {
        return error(
          "Notification not found.",
          404
        );
      }

      return json({
        success: true,
        message: "Notification marked as read."
      });
    }

    /* ======================================
       MARK ONE AS UNREAD
       PATCH /api/notifications/:id/unread
    ====================================== */

    const unreadMatch = path.match(
      /^\/api\/notifications\/([^/]+)\/unread$/
    );

    if (
      unreadMatch &&
      method === "PATCH"
    ) {
      let notificationId;

      try {
        notificationId = decodeURIComponent(
          unreadMatch[1]
        );
      } catch {
        return error(
          "Invalid notification ID.",
          400
        );
      }

      if (!validId(notificationId)) {
        return error(
          "Invalid notification ID.",
          400
        );
      }

      const result = await env.DB.prepare(`
        UPDATE notifications
        SET read_at = NULL
        WHERE id = ?
          AND recipient_user_id = ?
      `).bind(
        notificationId,
        userId
      ).run();

      if (!result.meta?.changes) {
        return error(
          "Notification not found.",
          404
        );
      }

      return json({
        success: true,
        message: "Notification marked as unread."
      });
    }

    /* ======================================
       DELETE ONE NOTIFICATION
       DELETE /api/notifications/:id
    ====================================== */

    const deleteMatch = path.match(
      /^\/api\/notifications\/([^/]+)$/
    );

    if (
      deleteMatch &&
      method === "DELETE"
    ) {
      let notificationId;

      try {
        notificationId = decodeURIComponent(
          deleteMatch[1]
        );
      } catch {
        return error(
          "Invalid notification ID.",
          400
        );
      }

      if (!validId(notificationId)) {
        return error(
          "Invalid notification ID.",
          400
        );
      }

      const result = await env.DB.prepare(`
        DELETE FROM notifications
        WHERE id = ?
          AND recipient_user_id = ?
      `).bind(
        notificationId,
        userId
      ).run();

      if (!result.meta?.changes) {
        return error(
          "Notification not found.",
          404
        );
      }

      return json({
        success: true,
        message: "Notification deleted."
      });
    }

    /* ======================================
       REGISTER DEVICE
       POST /api/notifications/devices

       Supported:
       Web Push:
       platform = web
       provider = webpush

       Firebase:
       platform = android or web
       provider = fcm
    ====================================== */

    if (
      path === deviceBase &&
      method === "POST"
    ) {
      const body = await readBody(request);

      if (!body) {
        return error(
          "Invalid request body.",
          400
        );
      }

      const platform = cleanText(
        body.platform,
        20
      ).toLowerCase();

      const provider = cleanText(
        body.provider,
        20
      ).toLowerCase();

      const pushToken = cleanText(
        body.push_token,
        4096
      );

      const endpoint = cleanText(
        body.endpoint,
        4096
      );

      const p256dh = cleanText(
        body.p256dh,
        500
      );

      const authKey = cleanText(
        body.auth_key,
        500
      );

      if (
        !["web", "android"].includes(platform)
      ) {
        return error(
          "Invalid device platform.",
          400
        );
      }

      if (
        !["fcm", "webpush"].includes(provider)
      ) {
        return error(
          "Invalid push provider.",
          400
        );
      }

      if (
        provider === "webpush" &&
        platform !== "web"
      ) {
        return error(
          "Web Push requires a web device.",
          400
        );
      }

      if (
        provider === "fcm" &&
        !pushToken
      ) {
        return error(
          "FCM push token is required.",
          400
        );
      }

      if (
        provider === "webpush" &&
        (
          !validHttpsUrl(endpoint) ||
          !p256dh ||
          !authKey
        )
      ) {
        return error(
          "Invalid Web Push subscription.",
          400
        );
      }

      /* Find existing token or endpoint. */

      const existing = await env.DB.prepare(`
        SELECT
          id,
          user_id
        FROM notification_devices
        WHERE (
          (? != '' AND push_token = ?)
          OR
          (? != '' AND endpoint = ?)
        )
        LIMIT 1
      `).bind(
        pushToken,
        pushToken,
        endpoint,
        endpoint
      ).first();

      if (
        existing &&
        String(existing.user_id) !== userId
      ) {
        return error(
          "This device is already registered to another account.",
          409
        );
      }

      /* Update existing device. */

      if (existing) {
        await env.DB.prepare(`
          UPDATE notification_devices
          SET
            platform = ?,
            provider = ?,
            push_token = ?,
            endpoint = ?,
            p256dh = ?,
            auth_key = ?,
            enabled = 1,
            last_seen_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
            AND user_id = ?
        `).bind(
          platform,
          provider,
          pushToken || null,
          endpoint || null,
          p256dh || null,
          authKey || null,
          existing.id,
          userId
        ).run();

        return json({
          success: true,
          message: "Device registration updated.",
          device_id: existing.id
        });
      }

      /* Register new device. */

      const deviceId = createId();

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
        VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?,
          1,
          CURRENT_TIMESTAMP,
          CURRENT_TIMESTAMP,
          CURRENT_TIMESTAMP
        )
      `).bind(
        deviceId,
        userId,
        platform,
        provider,
        pushToken || null,
        endpoint || null,
        p256dh || null,
        authKey || null
      ).run();

      return json({
        success: true,
        message: "Device registered successfully.",
        device_id: deviceId
      }, 201);
    }

    /* ======================================
       UNREGISTER DEVICE
       DELETE /api/notifications/devices/:id
    ====================================== */

    const deviceMatch = path.match(
      /^\/api\/notifications\/devices\/([^/]+)$/
    );

    if (
      deviceMatch &&
      method === "DELETE"
    ) {
      let deviceId;

      try {
        deviceId = decodeURIComponent(
          deviceMatch[1]
        );
      } catch {
        return error(
          "Invalid device ID.",
          400
        );
      }

      if (!validId(deviceId)) {
        return error(
          "Invalid device ID.",
          400
        );
      }

      const result = await env.DB.prepare(`
        DELETE FROM notification_devices
        WHERE id = ?
          AND user_id = ?
      `).bind(
        deviceId,
        userId
      ).run();

      if (!result.meta?.changes) {
        return error(
          "Device not found.",
          404
        );
      }

      return json({
        success: true,
        message: "Device unregistered successfully."
      });
    }

    return error(
      "Method not allowed.",
      405
    );

  } catch (err) {
    console.error(
      "Notification route error:",
      err
    );

    return error(
      "Notification service temporarily unavailable.",
      500
    );
  }
}
