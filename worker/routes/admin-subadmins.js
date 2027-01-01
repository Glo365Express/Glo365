
/**
 * GLO 365
 * Primary Super Admin - Sub-Admin Management
 * Cloudflare Workers + D1
 *
 * Routes:
 * GET    /api/admin/subadmins
 * POST   /api/admin/subadmins
 * POST   /api/admin/subadmins/:id/allocate
 * PATCH  /api/admin/subadmins/:id/status
 * GET    /api/admin/subadmin-transfers
 *
 * Primary Super Admin: chawdree
 * User IDs: TEXT / UUID
 */

import bcrypt from "bcryptjs";
import { authenticate } from "../middleware/auth.js";
import {
  requirePrimaryAdminPermission
} from "../middleware/permissions.js";

/* ==========================================
   HELPERS
========================================== */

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

const cleanText = (value, max = 100) =>
  String(value ?? "").trim().slice(0, max);

const validUsername = value =>
  /^[a-zA-Z0-9_]{3,30}$/.test(value);

const validAmount = value => {
  const n = Number(value);

  return (
    Number.isFinite(n) &&
    n > 0 &&
    n <= 1000000000 &&
    Math.round(n * 100) === n * 100
  );
};

function generateInviteCode() {
  return (
    "SUB" +
    crypto.randomUUID()
      .replace(/-/g, "")
      .slice(0, 16)
      .toUpperCase()
  );
}

function generateReferralCode() {
  return (
    "GLO" +
    crypto.randomUUID()
      .replace(/-/g, "")
      .slice(0, 12)
      .toUpperCase()
  );
}

function generateReference() {
  return (
    "SUBADMIN-" +
    crypto.randomUUID()
      .replace(/-/g, "")
      .toUpperCase()
  );
}

/* ==========================================
   AUTHORIZATION
========================================== */

async function authorizePrimaryAdmin(request, env) {
  const auth = await authenticate(request, env);

  if (!auth?.user) {
    return {
      error: json({
        success: false,
        message: "Authentication required."
      }, 401)
    };
  }

  const denied = requirePrimaryAdminPermission(auth);

  if (denied) {
    return {
      error: json({
        success: false,
        message: denied.message ||
          "Primary Super Admin permission required."
      }, denied.status || 403)
    };
  }

  return {
    auth,
    adminId: String(auth.user.id)
  };
}

/* ==========================================
   GET SUB-ADMIN ACCOUNTS
========================================== */

async function listSubAdmins(env) {
  const result = await env.DB.prepare(`
    SELECT
      id,
      username,
      email,
      role,
      status,
      balance,
      subadmin_invite_code,
      created_at
    FROM users
    WHERE role = 'subadmin'
    ORDER BY created_at DESC
  `).all();

  return json({
    success: true,
    subadmins: result.results || [],
    total: (result.results || []).length
  });
}

/* ==========================================
   CREATE SUB-ADMIN
========================================== */

async function createSubAdmin(
  request,
  env,
  adminId
) {
  const body = await readBody(request);

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  ) {
    return json({
      success: false,
      message: "Invalid request body."
    }, 400);
  }

  const username = cleanText(
    body.username,
    30
  ).toLowerCase();

  const password = String(body.password || "");

  if (!validUsername(username)) {
    return json({
      success: false,
      message:
        "Username must contain 3-30 letters, numbers or underscore."
    }, 400);
  }

  if (
    password.length < 6 ||
    password.length > 16
  ) {
    return json({
      success: false,
      message: "Password must be 6-16 characters."
    }, 400);
  }

  try {
    const existing = await env.DB.prepare(`
      SELECT id
      FROM users
      WHERE username = ? COLLATE NOCASE
      LIMIT 1
    `).bind(username).first();

    if (existing) {
      return json({
        success: false,
        message: "This username is already registered."
      }, 409);
    }

    const passwordHash = await bcrypt.hash(
      password,
      12
    );

    const userId = crypto.randomUUID();
    const referralCode = generateReferralCode();
    const inviteCode = generateInviteCode();

    /*
     * New Sub-Admin starts with zero points.
     * referred_by is the actual users table column.
     */

    await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO users (
          id,
          username,
          email,
          password_hash,
          balance,
          role,
          status,
          referral_code,
          referred_by,
          subadmin_owner_id,
          subadmin_invite_code
        )
        VALUES (
          ?,
          ?,
          NULL,
          ?,
          0,
          'subadmin',
          'active',
          ?,
          ?,
          NULL,
          ?
        )
      `).bind(
        userId,
        username,
        passwordHash,
        referralCode,
        adminId,
        inviteCode
      ),

      env.DB.prepare(`
        INSERT INTO profiles (user_id)
        VALUES (?)
      `).bind(userId),

      env.DB.prepare(`
        INSERT INTO audit_logs (
          actor_id,
          action,
          target_user_id,
          details
        )
        VALUES (?, ?, ?, ?)
      `).bind(
        adminId,
        "subadmin_created",
        userId,
        JSON.stringify({
          username,
          initial_balance: 0
        })
      )
    ]);

    const created = await env.DB.prepare(`
      SELECT
        id,
        username,
        role,
        status,
        balance,
        subadmin_invite_code,
        created_at
      FROM users
      WHERE id = ?
      LIMIT 1
    `).bind(userId).first();

    if (!created) {
      throw new Error(
        "Sub-Admin creation could not be verified."
      );
    }

    return json({
      success: true,
      message: "Sub-Admin account created successfully.",
      subadmin: created,
      invite_code: inviteCode
    }, 201);

  } catch (error) {
    console.error(
      "Create Sub-Admin error:",
      error
    );

    const message = String(
      error?.message || ""
    ).toLowerCase();

    if (
      message.includes("unique") ||
      message.includes("constraint")
    ) {
      return json({
        success: false,
        message:
          "Username or invitation code already exists. Please try again."
      }, 409);
    }

    return json({
      success: false,
      message: "Unable to create Sub-Admin account."
    }, 500);
  }
}

/* ==========================================
   ALLOCATE POINTS
========================================== */

async function allocatePoints(
  env,
  adminId,
  subadminId,
  amount
) {
  if (!validAmount(amount)) {
    return json({
      success: false,
      message: "Enter a valid point amount."
    }, 400);
  }

  const subadmin = await env.DB.prepare(`
    SELECT id, username, balance, role, status
    FROM users
    WHERE id = ?
      AND role = 'subadmin'
    LIMIT 1
  `).bind(subadminId).first();

  if (!subadmin) {
    return json({
      success: false,
      message: "Sub-Admin account not found."
    }, 404);
  }

  if (subadmin.status !== "active") {
    return json({
      success: false,
      message: "This Sub-Admin account is suspended."
    }, 403);
  }

  const reference = generateReference();

  try {
    /*
     * All statements execute in one D1 batch.
     *
     * First statement:
     * Deduct from Main Admin only when:
     * - Main Admin is active.
     * - Main Admin has sufficient balance.
     * - Target Sub-Admin still exists and is active.
     *
     * Following statements execute only when
     * the preceding required update succeeded.
     */

    const results = await env.DB.batch([

      /* 1. Deduct Main Admin balance */

      env.DB.prepare(`
        UPDATE users
        SET
          balance = COALESCE(balance, 0) - ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
          AND role = 'admin'
          AND status = 'active'
          AND COALESCE(balance, 0) >= ?
          AND EXISTS (
            SELECT 1
            FROM users
            WHERE id = ?
              AND role = 'subadmin'
              AND status = 'active'
          )
      `).bind(
        amount,
        adminId,
        amount,
        subadminId
      ),

      /* 2. Credit Sub-Admin balance */

      env.DB.prepare(`
        UPDATE users
        SET
          balance = COALESCE(balance, 0) + ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
          AND role = 'subadmin'
          AND status = 'active'
          AND changes() = 1
      `).bind(
        amount,
        subadminId
      ),

      /* 3. Save allocation history */

      env.DB.prepare(`
        INSERT INTO subadmin_point_transfers (
          main_admin_id,
          subadmin_id,
          amount,
          reference
        )
        SELECT
          ?,
          ?,
          ?,
          ?
        WHERE changes() = 1
      `).bind(
        adminId,
        subadminId,
        amount,
        reference
      ),

      /* 4. Main Admin wallet ledger */

      env.DB.prepare(`
        INSERT INTO wallet_transactions (
          user_id,
          type,
          amount,
          currency,
          description,
          reference
        )
        SELECT
          ?,
          'subadmin_allocation',
          ?,
          'DEMO',
          ?,
          ?
        WHERE changes() = 1
      `).bind(
        adminId,
        -amount,
        "Points allocated to Sub-Admin: " +
          subadmin.username,
        reference + "-MAIN"
      ),

      /* 5. Sub-Admin wallet ledger */

      env.DB.prepare(`
        INSERT INTO subadmin_wallet_transactions (
          subadmin_id,
          type,
          amount,
          reference,
          description
        )
        SELECT
          ?,
          'allocation',
          ?,
          ?,
          ?
        WHERE changes() = 1
      `).bind(
        subadminId,
        amount,
        reference,
        "Points received from Main Admin"
      ),

      /* 6. Sub-Admin wallet transaction */

      env.DB.prepare(`
        INSERT INTO wallet_transactions (
          user_id,
          type,
          amount,
          currency,
          description,
          reference
        )
        SELECT
          ?,
          'allocation',
          ?,
          'DEMO',
          'Points received from Main Admin',
          ?
        WHERE changes() = 1
      `).bind(
        subadminId,
        amount,
        reference + "-SUB"
      ),

      /* 7. Audit log */

      env.DB.prepare(`
        INSERT INTO audit_logs (
          actor_id,
          action,
          target_user_id,
          details
        )
        SELECT
          ?,
          'subadmin_points_allocated',
          ?,
          ?
        WHERE changes() = 1
      `).bind(
        adminId,
        subadminId,
        JSON.stringify({
          amount,
          reference
        })
      )
    ]);

    if (!results?.[0]?.meta?.changes) {
      return json({
        success: false,
        message:
          "Allocation failed. Main Admin balance may be insufficient or an account is inactive."
      }, 409);
    }

    if (!results?.[1]?.meta?.changes) {
      throw new Error(
        "Sub-Admin balance credit failed."
      );
    }

    const updated = await env.DB.prepare(`
      SELECT balance
      FROM users
      WHERE id = ?
        AND role = 'subadmin'
      LIMIT 1
    `).bind(subadminId).first();

    return json({
      success: true,
      message: "Points allocated successfully.",
      amount,
      reference,
      subadmin_balance: Number(
        updated?.balance || 0
      )
    });

  } catch (error) {
    console.error(
      "Sub-Admin allocation error:",
      error
    );

    return json({
      success: false,
      message: "Point allocation could not be completed."
    }, 500);
  }
}

/* ==========================================
   CHANGE SUB-ADMIN STATUS
========================================== */

async function changeStatus(
  env,
  adminId,
  subadminId,
  status
) {
  if (!["active", "suspended"].includes(status)) {
    return json({
      success: false,
      message: "Invalid account status."
    }, 400);
  }

  const subadmin = await env.DB.prepare(`
    SELECT id, username, status
    FROM users
    WHERE id = ?
      AND role = 'subadmin'
    LIMIT 1
  `).bind(subadminId).first();

  if (!subadmin) {
    return json({
      success: false,
      message: "Sub-Admin account not found."
    }, 404);
  }

  if (subadmin.status === status) {
    return json({
      success: true,
      message: "Account is already " + status + "."
    });
  }

  const results = await env.DB.batch([
    env.DB.prepare(`
      UPDATE users
      SET
        status = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND role = 'subadmin'
    `).bind(status, subadminId),

    env.DB.prepare(`
      INSERT INTO audit_logs (
        actor_id,
        action,
        target_user_id,
        details
      )
      SELECT
        ?,
        'subadmin_status_changed',
        ?,
        ?
      WHERE changes() = 1
    `).bind(
      adminId,
      subadminId,
      JSON.stringify({
        old_status: subadmin.status,
        new_status: status
      })
    )
  ]);

  if (!results?.[0]?.meta?.changes) {
    return json({
      success: false,
      message: "Sub-Admin status could not be updated."
    }, 409);
  }

  return json({
    success: true,
    message:
      "Sub-Admin account " +
      status +
      " successfully."
  });
}

/* ==========================================
   ALLOCATION HISTORY
========================================== */

async function allocationHistory(env, url) {
  const rawLimit = Number.parseInt(
    url.searchParams.get("limit") || "50",
    10
  );

  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(rawLimit, 1), 100)
    : 50;

  const rawOffset = Number.parseInt(
    url.searchParams.get("offset") || "0",
    10
  );

  const offset = Number.isFinite(rawOffset)
    ? Math.max(rawOffset, 0)
    : 0;

  const result = await env.DB.prepare(`
    SELECT
      t.id,
      t.main_admin_id,
      t.subadmin_id,
      t.amount,
      t.reference,
      t.created_at,
      u.username AS subadmin_username
    FROM subadmin_point_transfers t
    INNER JOIN users u
      ON u.id = t.subadmin_id
    ORDER BY t.id DESC
    LIMIT ? OFFSET ?
  `).bind(limit, offset).all();

  return json({
    success: true,
    transfers: result.results || [],
    pagination: {
      limit,
      offset
    }
  });
}

/* ==========================================
   MAIN ROUTER
========================================== */

export async function handleAdminSubAdminRoutes(
  request,
  env,
  url
) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (!path.startsWith("/api/admin/subadmin")) {
    return null;
  }

  if (!env?.DB) {
    return json({
      success: false,
      message: "Database unavailable."
    }, 500);
  }

  try {
    const access = await authorizePrimaryAdmin(
      request,
      env
    );

    if (access.error) {
      return access.error;
    }

    const adminId = access.adminId;

    if (
      path === "/api/admin/subadmins" &&
      method === "GET"
    ) {
      return await listSubAdmins(env);
    }

    if (
      path === "/api/admin/subadmins" &&
      method === "POST"
    ) {
      return await createSubAdmin(
        request,
        env,
        adminId
      );
    }

    if (
      path === "/api/admin/subadmin-transfers" &&
      method === "GET"
    ) {
      return await allocationHistory(env, url);
    }

    const allocateMatch = path.match(
      /^\/api\/admin\/subadmins\/([^/]+)\/allocate$/
    );

    if (allocateMatch && method === "POST") {
      const subadminId = decodeURIComponent(
        allocateMatch[1]
      );

      if (
        !subadminId ||
        subadminId.length > 100
      ) {
        return json({
          success: false,
          message: "Invalid Sub-Admin ID."
        }, 400);
      }

      const body = await readBody(request);

      return await allocatePoints(
        env,
        adminId,
        subadminId,
        Number(body?.amount)
      );
    }

    const statusMatch = path.match(
      /^\/api\/admin\/subadmins\/([^/]+)\/status$/
    );

    if (statusMatch && method === "PATCH") {
      const subadminId = decodeURIComponent(
        statusMatch[1]
      );

      if (
        !subadminId ||
        subadminId.length > 100
      ) {
        return json({
          success: false,
          message: "Invalid Sub-Admin ID."
        }, 400);
      }

      const body = await readBody(request);

      return await changeStatus(
        env,
        adminId,
        subadminId,
        cleanText(body?.status, 20).toLowerCase()
      );
    }

    return json({
      success: false,
      message: "Sub-Admin management route not found."
    }, 404);

  } catch (error) {
    console.error(
      "Admin Sub-Admin route error:",
      error
    );

    return json({
      success: false,
      message: "Unable to process Sub-Admin management request."
    }, 500);
  }
}
