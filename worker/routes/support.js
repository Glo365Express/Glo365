
/**
 * GLO 365 - Support Routes
 * Cloudflare Workers + D1
 *
 * User:
 * GET  /api/support/conversations
 * POST /api/support/conversations
 * GET  /api/support/conversations/:id
 * POST /api/support/conversations/:id/messages
 *
 * Admin:
 * GET   /api/admin/support/conversations
 * GET   /api/admin/support/conversations/:id
 * POST  /api/admin/support/conversations/:id/messages
 * PATCH /api/admin/support/conversations/:id
 *
 * IMPORTANT:
 * users.id is TEXT / UUID.
 * support_conversations.id is INTEGER.
 * support_messages.sender_id is TEXT.
 */

import { authenticate, requireAdmin } from "../middleware/auth.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function cleanMessage(value) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, 5000);
}

function validId(value) {
  const id = Number(value);

  return Number.isSafeInteger(id) && id > 0
    ? id
    : null;
}

function getLimit(value, fallback = 30) {
  const number = Number.parseInt(value, 10);

  if (!Number.isFinite(number)) return fallback;

  return Math.min(Math.max(number, 1), 100);
}

async function getConversation(env, conversationId) {
  return env.DB.prepare(`
    SELECT
      c.id,
      c.user_id,
      u.username,
      c.status,
      c.closed_at,
      c.created_at,
      c.updated_at
    FROM support_conversations c
    JOIN users u ON u.id = c.user_id
    WHERE c.id = ?
    LIMIT 1
  `).bind(conversationId).first();
}

async function getMessages(env, conversationId, limit = 100) {
  const result = await env.DB.prepare(`
    SELECT
      id,
      conversation_id,
      sender_id,
      sender_role,
      message,
      created_at
    FROM support_messages
    WHERE conversation_id = ?
    ORDER BY created_at ASC, id ASC
    LIMIT ?
  `).bind(conversationId, limit).all();

  return result.results || [];
}

async function addMessage(
  env,
  conversationId,
  senderId,
  senderRole,
  message
) {
  const result = await env.DB.prepare(`
    INSERT INTO support_messages(
      conversation_id,
      sender_id,
      sender_role,
      message
    )
    VALUES(?,?,?,?)
  `).bind(
    conversationId,
    String(senderId),
    senderRole,
    message
  ).run();

  await env.DB.prepare(`
    UPDATE support_conversations
    SET updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).bind(conversationId).run();

  return result;
}

export async function handleSupportRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  const userBase = "/api/support/conversations";
  const adminBase = "/api/admin/support/conversations";

  const isUserRoute =
    path === userBase ||
    /^\/api\/support\/conversations\/\d+$/.test(path) ||
    /^\/api\/support\/conversations\/\d+\/messages$/.test(path);

  const isAdminRoute =
    path === adminBase ||
    /^\/api\/admin\/support\/conversations\/\d+$/.test(path) ||
    /^\/api\/admin\/support\/conversations\/\d+\/messages$/.test(path);

  if (!isUserRoute && !isAdminRoute) {
    return null;
  }

  if (!env?.DB) {
    return json({
      success: false,
      message: "Database is unavailable."
    }, 503);
  }

  let auth;

  try {
    auth = await authenticate(request, env);
  } catch {
    return json({
      success: false,
      message: "Authentication service unavailable."
    }, 503);
  }

  if (!auth?.user) {
    return json({
      success: false,
      message: "Authentication required."
    }, 401);
  }

  // User IDs are TEXT / UUID. Never convert them to Number.
  const userId = String(auth.user.id || "").trim();

  if (!userId || userId.length > 100) {
    return json({
      success: false,
      message: "Invalid authenticated user ID."
    }, 401);
  }

  if (isAdminRoute) {
    const denied = requireAdmin(auth);

    if (denied) {
      return json({
        success: false,
        message: denied.message
      }, denied.status || 403);
    }
  }

  try {
    // =========================================
    // USER: LIST OWN CONVERSATIONS
    // GET /api/support/conversations
    // =========================================

    if (path === userBase && method === "GET") {
      const limit = getLimit(
        url.searchParams.get("limit"),
        30
      );

      const result = await env.DB.prepare(`
        SELECT
          id,
          user_id,
          status,
          closed_at,
          created_at,
          updated_at
        FROM support_conversations
        WHERE user_id = ?
        ORDER BY updated_at DESC, id DESC
        LIMIT ?
      `).bind(userId, limit).all();

      return json({
        success: true,
        conversations: result.results || []
      });
    }

    // =========================================
    // USER: CREATE CONVERSATION
    // POST /api/support/conversations
    // =========================================

    if (path === userBase && method === "POST") {
      const body = await readBody(request);
      const message = cleanMessage(body?.message);

      if (!message) {
        return json({
          success: false,
          message: "Message is required."
        }, 400);
      }

      const existing = await env.DB.prepare(`
        SELECT id
        FROM support_conversations
        WHERE user_id = ?
          AND status = 'open'
        LIMIT 1
      `).bind(userId).first();

      if (existing) {
        return json({
          success: false,
          message: "You already have an open support conversation.",
          conversation_id: existing.id
        }, 409);
      }

      const created = await env.DB.prepare(`
        INSERT INTO support_conversations(user_id, status)
        VALUES(?, 'open')
      `).bind(userId).run();

      const conversationId = Number(
        created.meta?.last_row_id
      );

      if (
        !Number.isSafeInteger(conversationId) ||
        conversationId <= 0
      ) {
        return json({
          success: false,
          message: "Could not create support conversation."
        }, 500);
      }

      await addMessage(
        env,
        conversationId,
        userId,
        "user",
        message
      );

      return json({
        success: true,
        message: "Support conversation created.",
        conversation_id: conversationId,
        status: "open"
      }, 201);
    }

    // =========================================
    // USER: VIEW OWN CONVERSATION
    // GET /api/support/conversations/:id
    // =========================================

    const userConversationMatch = path.match(
      /^\/api\/support\/conversations\/(\d+)$/
    );

    if (userConversationMatch && method === "GET") {
      const conversationId = validId(
        userConversationMatch[1]
      );

      if (!conversationId) {
        return json({
          success: false,
          message: "Invalid conversation ID."
        }, 400);
      }

      const conversation = await getConversation(
        env,
        conversationId
      );

      if (
        !conversation ||
        String(conversation.user_id) !== userId
      ) {
        return json({
          success: false,
          message: "Conversation not found."
        }, 404);
      }

      const messages = await getMessages(
        env,
        conversationId
      );

      return json({
        success: true,
        conversation,
        messages
      });
    }

    // =========================================
    // USER: SEND MESSAGE
    // POST /api/support/conversations/:id/messages
    // =========================================

    const userMessageMatch = path.match(
      /^\/api\/support\/conversations\/(\d+)\/messages$/
    );

    if (userMessageMatch && method === "POST") {
      const conversationId = validId(
        userMessageMatch[1]
      );

      if (!conversationId) {
        return json({
          success: false,
          message: "Invalid conversation ID."
        }, 400);
      }

      const conversation = await getConversation(
        env,
        conversationId
      );

      if (
        !conversation ||
        String(conversation.user_id) !== userId
      ) {
        return json({
          success: false,
          message: "Conversation not found."
        }, 404);
      }

      if (conversation.status !== "open") {
        return json({
          success: false,
          message: "This conversation is closed."
        }, 403);
      }

      const body = await readBody(request);
      const message = cleanMessage(body?.message);

      if (!message) {
        return json({
          success: false,
          message: "Message is required."
        }, 400);
      }

      await addMessage(
        env,
        conversationId,
        userId,
        "user",
        message
      );

      return json({
        success: true,
        message: "Message sent."
      }, 201);
    }

    // =========================================
    // ADMIN: LIST CONVERSATIONS
    // GET /api/admin/support/conversations
    // =========================================

    if (path === adminBase && method === "GET") {
      const status = cleanMessage(
        url.searchParams.get("status") || ""
      ).toLowerCase();

      if (
        status &&
        !["open", "closed"].includes(status)
      ) {
        return json({
          success: false,
          message: "Invalid conversation status."
        }, 400);
      }

      const limit = getLimit(
        url.searchParams.get("limit"),
        50
      );

      const result = await env.DB.prepare(`
        SELECT
          c.id,
          c.user_id,
          u.username,
          c.status,
          c.closed_at,
          c.created_at,
          c.updated_at,
          (
            SELECT message
            FROM support_messages m
            WHERE m.conversation_id = c.id
            ORDER BY m.created_at DESC, m.id DESC
            LIMIT 1
          ) AS last_message
        FROM support_conversations c
        JOIN users u ON u.id = c.user_id
        WHERE (? = '' OR c.status = ?)
        ORDER BY
          CASE WHEN c.status = 'open' THEN 0 ELSE 1 END,
          c.updated_at DESC
        LIMIT ?
      `).bind(status, status, limit).all();

      return json({
        success: true,
        conversations: result.results || []
      });
    }

    // =========================================
    // ADMIN: VIEW CONVERSATION
    // GET /api/admin/support/conversations/:id
    // =========================================

    const adminConversationMatch = path.match(
      /^\/api\/admin\/support\/conversations\/(\d+)$/
    );

    if (adminConversationMatch && method === "GET") {
      const conversationId = validId(
        adminConversationMatch[1]
      );

      if (!conversationId) {
        return json({
          success: false,
          message: "Invalid conversation ID."
        }, 400);
      }

      const conversation = await getConversation(
        env,
        conversationId
      );

      if (!conversation) {
        return json({
          success: false,
          message: "Conversation not found."
        }, 404);
      }

      const messages = await getMessages(
        env,
        conversationId
      );

      return json({
        success: true,
        conversation,
        messages
      });
    }

    // =========================================
    // ADMIN: REPLY
    // POST /api/admin/support/conversations/:id/messages
    // =========================================

    const adminMessageMatch = path.match(
      /^\/api\/admin\/support\/conversations\/(\d+)\/messages$/
    );

    if (adminMessageMatch && method === "POST") {
      const conversationId = validId(
        adminMessageMatch[1]
      );

      if (!conversationId) {
        return json({
          success: false,
          message: "Invalid conversation ID."
        }, 400);
      }

      const conversation = await getConversation(
        env,
        conversationId
      );

      if (!conversation) {
        return json({
          success: false,
          message: "Conversation not found."
        }, 404);
      }

      if (conversation.status !== "open") {
        return json({
          success: false,
          message: "This conversation is closed."
        }, 403);
      }

      const body = await readBody(request);
      const message = cleanMessage(body?.message);

      if (!message) {
        return json({
          success: false,
          message: "Message is required."
        }, 400);
      }

      await addMessage(
        env,
        conversationId,
        userId,
        "admin",
        message
      );

      return json({
        success: true,
        message: "Admin reply sent."
      }, 201);
    }

    // =========================================
    // ADMIN: CLOSE CONVERSATION
    // PATCH /api/admin/support/conversations/:id
    // Body: { "status": "closed" }
    // =========================================

    if (adminConversationMatch && method === "PATCH") {
      const conversationId = validId(
        adminConversationMatch[1]
      );

      const body = await readBody(request);

      if (
        !conversationId ||
        body?.status !== "closed"
      ) {
        return json({
          success: false,
          message: "Invalid conversation close request."
        }, 400);
      }

      const conversation = await getConversation(
        env,
        conversationId
      );

      if (!conversation) {
        return json({
          success: false,
          message: "Conversation not found."
        }, 404);
      }

      if (conversation.status === "closed") {
        return json({
          success: true,
          message: "Conversation is already closed."
        });
      }

      await env.DB.prepare(`
        UPDATE support_conversations
        SET
          status = 'closed',
          closed_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
          AND status = 'open'
      `).bind(conversationId).run();

      return json({
        success: true,
        message: "Support conversation closed."
      });
    }

    return json({
      success: false,
      message: "Method not allowed."
    }, 405);

  } catch (error) {
    console.error("GLO365 Support route error:", error);

    return json({
      success: false,
      message: "Support request failed."
    }, 500);
  }
}
