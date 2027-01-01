
/**
 * GLO 365
 * Cloudflare Workers + D1
 * Modular API Router
 */

import { handleAuthRoutes } from "./routes/auth.js";
import { handleProfileRoutes } from "./routes/profile.js";
import { handleWalletRoutes } from "./routes/wallet.js";
import { handleDepositRoutes } from "./routes/deposit.js";
import { handleWithdrawalRoutes } from "./routes/withdrawal.js";
import { handleBettingRoutes } from "./routes/betting.js";
import { handleResultsRoutes } from "./routes/results.js";
import { handleMillionaireRoutes } from "./routes/millionaire.js";
import { handleMillionaireAdminRoutes } from "./routes/millionaire-admin.js";
import { handleMillionaireReportRoutes } from "./routes/millionaire-report.js";
import { handleAdminRoutes } from "./routes/admin.js";
import { handleAdminWithdrawalRoutes } from "./routes/admin-withdrawals.js";
import { handleDrawSettingsRoutes } from "./routes/draw-settings.js";

// Affiliate and Sub-Admin are separate modules and roles.
import { handleAdminAffiliateRoutes } from "./routes/affiliate.js";
import { handleSubAdminRoutes } from "./routes/subadmin.js";

// Primary Super Admin - Sub-Admin Management
import { handleAdminSubAdminRoutes } from "./routes/admin-subadmins.js";

import { handleVerificationRoutes } from "./routes/verification.js";
import { handleSupportRoutes } from "./routes/support.js";
import { handleThreeUpRoutes } from "./routes/threeup.js";
import { handleSixUpRoutes } from "./routes/sixup.js";

// Notifications
import { handleNotificationRoutes } from "./routes/notifications.js";

import { authenticate } from "./middleware/auth.js";

import {
  requireAdminPermission,
  protectPrimaryAdmin,
  validateRoleChange,
  validateStatusChange
} from "./middleware/permissions.js";

import {
  apiError,
  jsonResponse,
  readJson
} from "./utils/helpers.js";

/* ==========================================
   CORS
========================================== */

const ALLOWED_ORIGINS = new Set([
  "https://glo365.online",
  "https://www.glo365.online"
]);

function corsHeaders(origin) {
  const headers = {
    "Access-Control-Allow-Methods":
      "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };

  if (ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Credentials"] = "true";
  }

  return headers;
}

/* ==========================================
   RESPONSE NORMALIZER
========================================== */

function normalizeResponse(result, headers = {}) {
  if (result instanceof Response) {
    const responseHeaders = new Headers(result.headers);

    for (const [key, value] of Object.entries(headers)) {
      responseHeaders.set(key, value);
    }

    responseHeaders.set("Cache-Control", "no-store");
    responseHeaders.set("X-Content-Type-Options", "nosniff");

    return new Response(result.body, {
      status: result.status,
      statusText: result.statusText,
      headers: responseHeaders
    });
  }

  const status = Number(result?.status) || 200;

  return jsonResponse(
    result ?? apiError("Empty API response.", 500),
    status,
    headers
  );
}

/* ==========================================
   AUDIT LOG
========================================== */

async function auditLog(
  env,
  actorId,
  action,
  targetId,
  details = {}
) {
  await env.DB.prepare(`
    INSERT INTO audit_logs (
      actor_id,
      action,
      target_user_id,
      details
    )
    VALUES (?, ?, ?, ?)
  `).bind(
    String(actorId),
    action,
    targetId == null ? null : String(targetId),
    JSON.stringify(details)
  ).run();
}

/* ==========================================
   LEGACY PROFILE COMPATIBILITY
   GET /api/profile
========================================== */

async function handleLegacyProfile(request, env) {
  const url = new URL(request.url);
  url.pathname = "/api/profile/me";

  return handleProfileRoutes(
    request,
    env,
    url
  );
}

/* ==========================================
   LEGACY ADMIN USER MANAGEMENT
   PATCH status / role

   D1 user IDs are TEXT / UUID.
========================================== */

async function handleAdminUserMutation(
  request,
  env,
  url
) {
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (method !== "PATCH") {
    return null;
  }

  const statusMatch = path.match(
    /^\/api\/admin\/users\/([^/]+)\/status$/
  );

  const roleMatch = path.match(
    /^\/api\/admin\/users\/([^/]+)\/role$/
  );

  if (!statusMatch && !roleMatch) {
    return null;
  }

  // Keep D1 TEXT IDs as strings.
  const targetId = decodeURIComponent(
    (statusMatch || roleMatch)[1]
  );

  if (
    !targetId ||
    targetId.length > 100 ||
    !/^[a-zA-Z0-9_-]+$/.test(targetId)
  ) {
    return apiError("Invalid user ID.", 400);
  }

  const auth = await authenticate(request, env);

  if (!auth) {
    return apiError("Authentication required.", 401);
  }

  const denied = requireAdminPermission(auth);

  if (denied) {
    return denied;
  }

  const body = await readJson(request);

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  ) {
    return apiError("Invalid request body.", 400);
  }

  const target = await env.DB.prepare(`
    SELECT id, username, role, status
    FROM users
    WHERE id = ?
    LIMIT 1
  `).bind(targetId).first();

  if (!target) {
    return apiError("User not found.", 404);
  }

  const protectedAccount = protectPrimaryAdmin(target);

  if (protectedAccount) {
    return protectedAccount;
  }

  /* ======================================
     CHANGE USER STATUS
  ====================================== */

  if (statusMatch) {
    const validation = validateStatusChange(
      auth.user,
      target,
      body.status
    );

    if (validation) {
      return validation;
    }

    await env.DB.prepare(`
      UPDATE users
      SET
        status = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).bind(
      body.status,
      targetId
    ).run();

    await auditLog(
      env,
      auth.user.id,
      "user_status_changed",
      targetId,
      {
        old_status: target.status,
        new_status: body.status
      }
    );

    return {
      success: true,
      message: "User status updated successfully."
    };
  }

  /* ======================================
     CHANGE USER ROLE
  ====================================== */

  if (roleMatch) {
    const validation = validateRoleChange(
      auth.user,
      target,
      body.role
    );

    if (validation) {
      return validation;
    }

    const statements = [
      env.DB.prepare(`
        UPDATE users
        SET
          role = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).bind(
        body.role,
        targetId
      )
    ];

    if (body.role === "moderator") {
      statements.push(
        env.DB.prepare(`
          INSERT INTO moderator_permissions (
            user_id,
            permissions
          )
          VALUES (?, '{}')
          ON CONFLICT(user_id) DO NOTHING
        `).bind(targetId)
      );
    } else {
      statements.push(
        env.DB.prepare(`
          DELETE FROM moderator_permissions
          WHERE user_id = ?
        `).bind(targetId)
      );
    }

    await env.DB.batch(statements);

    await auditLog(
      env,
      auth.user.id,
      "user_role_changed",
      targetId,
      {
        old_role: target.role,
        new_role: body.role
      }
    );

    return {
      success: true,
      message: "User role updated successfully."
    };
  }

  return null;
}

/* ==========================================
   API HEALTH
========================================== */

async function handleHealth(env) {
  if (!env.DB) {
    return apiError(
      "D1 database binding DB is missing.",
      500
    );
  }

  await env.DB.prepare("SELECT 1").first();

  return {
    success: true,
    service: "GLO 365 API",
    runtime: "Cloudflare Workers",
    database: "connected",
    architecture: "Modular Worker",
    timestamp: new Date().toISOString()
  };
}

/* ==========================================
   API ROUTER
========================================== */

async function handleApi(request, env, url) {
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (!env.DB) {
    return apiError(
      "D1 database binding DB is missing.",
      500
    );
  }

  if (
    (path === "/api/health" || path === "/health") &&
    method === "GET"
  ) {
    return handleHealth(env);
  }

  if (
    path === "/api/db-check" &&
    method === "GET"
  ) {
    const result = await env.DB.prepare(
      "SELECT 1 AS connected"
    ).first();

    return {
      success: true,
      database: result?.connected === 1
        ? "connected"
        : "unknown"
    };
  }

  /* ======================================
     AUTHENTICATION
  ====================================== */

  let result = await handleAuthRoutes(
    request,
    env,
    url
  );

  if (result !== null) return result;

  /* ======================================
     NOTIFICATIONS
  ====================================== */

  result = await handleNotificationRoutes(
    request,
    env,
    url
  );

  if (result !== null) return result;

  /* ======================================
     PROFILE
  ====================================== */

  if (
    path === "/api/profile" &&
    method === "GET"
  ) {
    return handleLegacyProfile(request, env);
  }

  result = await handleProfileRoutes(request, env, url);
  if (result !== null) return result;

  /* ======================================
     WALLET
  ====================================== */

  result = await handleWalletRoutes(request, env, url);
  if (result !== null) return result;

  /* ======================================
     DEPOSIT
  ====================================== */

  result = await handleDepositRoutes(request, env, url);
  if (result !== null) return result;

  /* ======================================
     WITHDRAWAL
  ====================================== */

  result = await handleWithdrawalRoutes(request, env, url);
  if (result !== null) return result;

  /* ======================================
     BETTING
  ====================================== */

  result = await handleBettingRoutes(request, env, url);
  if (result !== null) return result;

  /* ======================================
     RESULTS
  ====================================== */

  result = await handleResultsRoutes(request, env, url);
  if (result !== null) return result;

  /* ======================================
     MILLIONAIRE REPORT
     Must run before Millionaire Admin.
  ====================================== */

  result = await handleMillionaireReportRoutes(
    request,
    env,
    url
  );

  if (result !== null) return result;

  /* ======================================
     MILLIONAIRE ADMIN
  ====================================== */

  result = await handleMillionaireAdminRoutes(
    request,
    env,
    url
  );

  if (result !== null) return result;

  /* ======================================
     MILLIONAIRE
  ====================================== */

  result = await handleMillionaireRoutes(request, env, url);
  if (result !== null) return result;

  /* ======================================
     3 UP
  ====================================== */

  result = await handleThreeUpRoutes(request, env, url);
  if (result !== null) return result;

  /* ======================================
     6 UP
  ====================================== */

  result = await handleSixUpRoutes(request, env, url);
  if (result !== null) return result;

  /* ======================================
     VERIFICATION
  ====================================== */

  result = await handleVerificationRoutes(request, env, url);
  if (result !== null) return result;

  /* ======================================
     SUPPORT
  ====================================== */

  result = await handleSupportRoutes(request, env, url);
  if (result !== null) return result;

  /* ======================================
     ADMIN USER MUTATIONS
  ====================================== */

  result = await handleAdminUserMutation(
    request,
    env,
    url
  );

  if (result !== null) return result;

  /* ======================================
     ADMIN WITHDRAWAL MANAGEMENT
  ====================================== */

  result = await handleAdminWithdrawalRoutes(
    request,
    env,
    url
  );

  if (result !== null) return result;

  /* ======================================
     ADMIN DRAW TIMER SETTINGS
  ====================================== */

  result = await handleDrawSettingsRoutes(
    request,
    env,
    url
  );

  if (result !== null) return result;

  /* ======================================
     PRIMARY ADMIN - SUB-ADMIN MANAGEMENT

     Must run before general Admin routes.
     Only Primary Super Admin can access.
  ====================================== */

  result = await handleAdminSubAdminRoutes(
    request,
    env,
    url
  );

  if (result !== null) return result;

  /* ======================================
     ADMIN READ-ONLY ROUTES
  ====================================== */

  result = await handleAdminRoutes(request, env, url);
  if (result !== null) return result;

  /* ======================================
     ADMIN AFFILIATE MANAGEMENT

     Affiliate is NOT Sub-Admin.
     Affiliate earns commission from
     referred users' loss points.
  ====================================== */

  result = await handleAdminAffiliateRoutes(
    request,
    env,
    url
  );

  if (result !== null) return result;

  /* ======================================
     SUB-ADMIN
     Separate role and separate module.
  ====================================== */

  result = await handleSubAdminRoutes(
    request,
    env,
    url
  );

  if (result !== null) return result;

  return apiError(
    "API endpoint not found.",
    404
  );
}

/* ==========================================
   WORKER ENTRY
========================================== */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";

    const cors = corsHeaders(origin);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: cors
      });
    }

    if (
      url.pathname.startsWith("/api/") ||
      url.pathname === "/health"
    ) {
      try {
        const result = await handleApi(
          request,
          env,
          url
        );

        return normalizeResponse(result, cors);

      } catch (err) {
        console.error(
          "GLO365 Worker API error:",
          err
        );

        return normalizeResponse(
          apiError(
            "Internal server error.",
            500
          ),
          cors
        );
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response(
      "GLO 365 Worker is running.",
      {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          ...cors
        }
      }
    );
  }
};
