
import { authenticate } from "../middleware/auth.js";
import { requireAdminPermission } from "../middleware/permissions.js";
import { createUserNotification } from "./notifications.js";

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

const getLimit = value => {
  const n = Number.parseInt(value || "20", 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), 100) : 20;
};

const validRate = value => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 && n <= 1000000000;
};

const validPoints = value => {
  const n = Number(value);
  return Number.isFinite(n) &&
    n > 0 &&
    n <= 1000000000 &&
    Math.round(n * 100) === n * 100;
};

const isCardMethod = value =>
  /card|visa|mastercard|amex|credit|debit/i.test(String(value || ""));

const validCurrency = value =>
  ["THB", "BDT", "INR", "SAR", "USD", "USDT", "AED", "PKR", "MYR", "GBP", "EUR"]
    .includes(String(value || "").toUpperCase());

/*
=====================================================
  SAFE USER NOTIFICATION
=====================================================
  Notification failure must never interrupt
  deposit approval or rejection.
=====================================================
*/

async function notifyDepositUser(env, {
  userId,
  depositId,
  status,
  points = 0,
  reason = ""
}) {
  try {
    const approved = status === "approved";

    const title = approved
      ? "Deposit Approved"
      : "Deposit Rejected";

    const message = approved
      ? `Your deposit request has been approved. ${Number(points).toLocaleString("en-US")} points have been credited to your wallet.`
      : `Your deposit request was rejected. Reason: ${reason}`;

    await createUserNotification(env, {
      recipientUserId: userId,
      title,
      message,
      type: "deposit",
      data: {
        deposit_id: String(depositId),
        status,
        credited_points: approved ? Number(points) : 0,
        rejection_reason: approved ? "" : reason
      },
      eventKey: `deposit-${status}:${depositId}`
    });

  } catch (error) {
    console.error("Deposit user notification error:", error);
  }
}

async function handlePaymentMethods(request, env, url, auth) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  const itemMatch = path.match(
    /^\/api\/admin\/payment-methods\/(\d+)(?:\/status)?$/
  );

  // Search methods
  if (path === "/api/admin/payment-methods" && method === "GET") {
    const q = String(url.searchParams.get("q") || "").trim().slice(0, 80);

    if (!q) {
      return json({ success: true, methods: [] });
    }

    const term = `%${q}%`;

    const result = await env.DB.prepare(`
      SELECT
        id, preset, name, label, account, currency,
        instructions, active, rate_amount, rate_points
      FROM payment_methods
      WHERE name LIKE ?
         OR label LIKE ?
         OR account LIKE ?
         OR currency LIKE ?
      ORDER BY id DESC
      LIMIT 100
    `).bind(term, term, term, term).all();

    return json({
      success: true,
      methods: result.results || []
    });
  }

  // Add method
  if (path === "/api/admin/payment-methods" && method === "POST") {
    const body = await readBody(request);

    if (!body) {
      return json({ success: false, message: "Invalid request body." }, 400);
    }

    const preset = String(body.preset || "Custom").trim().slice(0, 60);
    const name = String(body.name || "").trim().slice(0, 60);
    const currency = String(body.currency || "").trim().toUpperCase();
    const rateAmount = Number(body.rateAmount);
    const ratePoints = Number(body.ratePoints);

    if (!name || !validCurrency(currency)) {
      return json({
        success: false,
        message: "Enter a valid method name and currency."
      }, 400);
    }

    if (isCardMethod(name) || isCardMethod(preset)) {
      return json({
        success: false,
        message: "Card payments are not supported."
      }, 400);
    }

    if (!validRate(rateAmount) || !validRate(ratePoints)) {
      return json({
        success: false,
        message: "Enter a valid point rate."
      }, 400);
    }

    const result = await env.DB.prepare(`
      INSERT INTO payment_methods (
        preset, name, label, account, currency,
        instructions, active, rate_amount, rate_points,
        created_by, updated_by
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      preset,
      name,
      String(body.label || "").trim().slice(0, 60),
      String(body.account || "").trim().slice(0, 150),
      currency,
      String(body.instructions || "").trim().slice(0, 1000),
      body.active === false ? 0 : 1,
      rateAmount,
      ratePoints,
      auth.user.id,
      auth.user.id
    ).run();

    return json({
      success: true,
      id: result.meta?.last_row_id || null,
      message: "Payment method created."
    }, 201);
  }

  if (!itemMatch) return null;

  const id = Number(itemMatch[1]);

  // Update method
  if (method === "PUT" && !path.endsWith("/status")) {
    const body = await readBody(request);

    if (!body) {
      return json({ success: false, message: "Invalid request body." }, 400);
    }

    const preset = String(body.preset || "Custom").trim().slice(0, 60);
    const name = String(body.name || "").trim().slice(0, 60);
    const currency = String(body.currency || "").trim().toUpperCase();
    const rateAmount = Number(body.rateAmount);
    const ratePoints = Number(body.ratePoints);

    if (!name || !validCurrency(currency)) {
      return json({
        success: false,
        message: "Enter a valid method name and currency."
      }, 400);
    }

    if (isCardMethod(name) || isCardMethod(preset)) {
      return json({
        success: false,
        message: "Card payments are not supported."
      }, 400);
    }

    if (!validRate(rateAmount) || !validRate(ratePoints)) {
      return json({
        success: false,
        message: "Enter a valid point rate."
      }, 400);
    }

    const result = await env.DB.prepare(`
      UPDATE payment_methods
      SET
        preset = ?,
        name = ?,
        label = ?,
        account = ?,
        currency = ?,
        instructions = ?,
        active = ?,
        rate_amount = ?,
        rate_points = ?,
        updated_by = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).bind(
      preset,
      name,
      String(body.label || "").trim().slice(0, 60),
      String(body.account || "").trim().slice(0, 150),
      currency,
      String(body.instructions || "").trim().slice(0, 1000),
      body.active === false ? 0 : 1,
      rateAmount,
      ratePoints,
      auth.user.id,
      id
    ).run();

    if (!result.meta?.changes) {
      return json({ success: false, message: "Payment method not found." }, 404);
    }

    return json({ success: true, message: "Payment method updated." });
  }

  // Activate / deactivate
  if (method === "PATCH" && path.endsWith("/status")) {
    const body = await readBody(request);

    if (typeof body?.active !== "boolean") {
      return json({ success: false, message: "Invalid status." }, 400);
    }

    const result = await env.DB.prepare(`
      UPDATE payment_methods
      SET active = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).bind(body.active ? 1 : 0, auth.user.id, id).run();

    if (!result.meta?.changes) {
      return json({ success: false, message: "Payment method not found." }, 404);
    }

    return json({ success: true });
  }

  // Delete
  if (method === "DELETE" && !path.endsWith("/status")) {
    const result = await env.DB.prepare(`
      DELETE FROM payment_methods WHERE id = ?
    `).bind(id).run();

    if (!result.meta?.changes) {
      return json({ success: false, message: "Payment method not found." }, 404);
    }

    return json({ success: true });
  }

  return json({ success: false, message: "Method endpoint not found." }, 404);
}

async function handleDepositAdmin(request, env, url, auth) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  // Deposit list
  if (path === "/api/admin/deposits" && method === "GET") {
    const status = String(url.searchParams.get("status") || "all").toLowerCase();
    const search = String(url.searchParams.get("search") || "").trim().slice(0, 80);

    const where = [];
    const params = [];

    if (["pending", "approved", "rejected"].includes(status)) {
      where.push("d.status = ?");
      params.push(status);
    }

    if (search) {
      const term = `%${search}%`;
      where.push(`
        (
          u.username LIKE ?
          OR CAST(d.id AS TEXT) LIKE ?
          OR d.transaction_id LIKE ?
          OR d.method LIKE ?
        )
      `);
      params.push(term, term, term, term);
    }

    const clause = where.length ? "WHERE " + where.join(" AND ") : "";

    const [rows, totals] = await Promise.all([
      env.DB.prepare(`
        SELECT
          d.id,
          d.user_id,
          u.username,
          d.method,
          d.payment_account,
          d.currency,
          d.amount,
          d.sender_account,
          d.transaction_id,
          d.status,
          d.rate_amount,
          d.rate_points,
          CASE
            WHEN d.rate_amount > 0
            THEN ROUND((d.amount / d.rate_amount) * d.rate_points, 2)
            ELSE 0
          END AS suggested_points,
          d.credited_points,
          d.rejection_reason,
          d.created_at,
          d.reviewed_at,
          reviewer.username AS reviewed_by
        FROM deposit_requests d
        JOIN users u ON u.id = d.user_id
        LEFT JOIN users reviewer ON reviewer.id = d.reviewed_by
        ${clause}
        ORDER BY d.id DESC
        LIMIT 200
      `).bind(...params).all(),

      env.DB.prepare(`
        SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
          SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved,
          SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected
        FROM deposit_requests
      `).first()
    ]);

    return json({
      success: true,
      requests: rows.results || [],
      stats: {
        total: Number(totals?.total || 0),
        pending: Number(totals?.pending || 0),
        approved: Number(totals?.approved || 0),
        rejected: Number(totals?.rejected || 0)
      }
    });
  }

  // Approve deposit
  const approve = path.match(/^\/api\/admin\/deposits\/(\d+)\/approve$/);

  if (approve && method === "POST") {
    const id = Number(approve[1]);
    const body = await readBody(request);
    const points = Number(body?.points);

    if (!Number.isSafeInteger(id) || id <= 0) {
      return json({
        success: false,
        message: "Invalid deposit ID."
      }, 400);
    }

    if (!validPoints(points)) {
      return json({
        success: false,
        message: "Points must be positive and have at most 2 decimal places."
      }, 400);
    }

    const deposit = await env.DB.prepare(`
      SELECT id, user_id, status
      FROM deposit_requests
      WHERE id = ?
      LIMIT 1
    `).bind(id).first();

    if (!deposit) {
      return json({ success: false, message: "Deposit not found." }, 404);
    }

    if (deposit.status !== "pending") {
      return json({
        success: false,
        message: "This deposit has already been reviewed."
      }, 409);
    }

    /*
      The batch is atomic in D1.
      The first update only credits while the deposit is pending.
      The unique wallet reference prevents duplicate ledger entries.
    */
    const results = await env.DB.batch([
      env.DB.prepare(`
        UPDATE users
        SET balance = COALESCE(balance, 0) + ?
        WHERE id = ?
          AND EXISTS (
            SELECT 1
            FROM deposit_requests
            WHERE id = ? AND status = 'pending'
          )
      `).bind(points, deposit.user_id, id),

      env.DB.prepare(`
        UPDATE deposit_requests
        SET
          status = 'approved',
          credited_points = ?,
          reviewed_by = ?,
          reviewed_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'pending'
      `).bind(points, auth.user.id, id),

      env.DB.prepare(`
        INSERT OR IGNORE INTO wallet_transactions (
          user_id,
          type,
          amount,
          currency,
          description,
          reference
        )
        SELECT
          user_id,
          'deposit',
          ?,
          'DEMO',
          'Deposit approved by Admin',
          'deposit:' || id
        FROM deposit_requests
        WHERE id = ?
          AND status = 'approved'
          AND credited_points = ?
          AND reviewed_by = ?
      `).bind(points, id, points, auth.user.id)
    ]);

    if (!results?.[0]?.meta?.changes) {
      return json({
        success: false,
        message: "Request is no longer pending. No points were credited."
      }, 409);
    }

    // Notify the customer after successful approval.
    await notifyDepositUser(env, {
      userId: deposit.user_id,
      depositId: id,
      status: "approved",
      points
    });

    return json({
      success: true,
      message: "Deposit approved.",
      credited_points: points
    });
  }

  // Reject deposit
  const reject = path.match(/^\/api\/admin\/deposits\/(\d+)\/reject$/);

  if (reject && method === "POST") {
    const id = Number(reject[1]);
    const body = await readBody(request);
    const reason = String(body?.reason || "").trim().slice(0, 200);

    if (!Number.isSafeInteger(id) || id <= 0) {
      return json({
        success: false,
        message: "Invalid deposit ID."
      }, 400);
    }

    if (!reason) {
      return json({
        success: false,
        message: "Rejection reason is required."
      }, 400);
    }

    const deposit = await env.DB.prepare(`
      SELECT id, user_id, status
      FROM deposit_requests
      WHERE id = ?
      LIMIT 1
    `).bind(id).first();

    if (!deposit) {
      return json({
        success: false,
        message: "Deposit not found."
      }, 404);
    }

    const result = await env.DB.prepare(`
      UPDATE deposit_requests
      SET
        status = 'rejected',
        rejection_reason = ?,
        reviewed_by = ?,
        reviewed_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'pending'
    `).bind(reason, auth.user.id, id).run();

    if (!result.meta?.changes) {
      return json({
        success: false,
        message: "Request not found or already reviewed."
      }, 409);
    }

    // Notify the customer after successful rejection.
    await notifyDepositUser(env, {
      userId: deposit.user_id,
      depositId: id,
      status: "rejected",
      reason
    });

    return json({
      success: true,
      message: "Deposit rejected."
    });
  }

  return null;
}

export async function handleAdminRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (!path.startsWith("/api/admin")) return null;

  if (!env.DB) {
    return json({ success: false, message: "Database unavailable." }, 500);
  }

  const auth = await authenticate(request, env);

  if (!auth?.user) {
    return json({ success: false, message: "Authentication required." }, 401);
  }

  const denied = requireAdminPermission(auth);

  if (denied) {
    return json({
      success: false,
      message: denied.message
    }, denied.status || 403);
  }

  try {
    const methodResponse = await handlePaymentMethods(request, env, url, auth);
    if (methodResponse) return methodResponse;

    const depositResponse = await handleDepositAdmin(request, env, url, auth);
    if (depositResponse) return depositResponse;

    // Dashboard
    if (path === "/api/admin/dashboard" && method === "GET") {
      const [
        users,
        activeUsers,
        suspendedUsers,
        demoBets,
        pendingDeposits,
        pendingWithdrawals,
        totalDemoPoints
      ] = await Promise.all([
        env.DB.prepare("SELECT COUNT(*) AS total FROM users").first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM users WHERE status = 'active'").first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM users WHERE status IN ('suspended','blocked')").first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM demo_bets").first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM deposit_requests WHERE status = 'pending'").first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM withdrawal_requests WHERE status = 'pending'").first(),
        env.DB.prepare("SELECT COALESCE(SUM(balance),0) AS total FROM users").first()
      ]);

      return json({
        success: true,
        dashboard: {
          totalUsers: users?.total || 0,
          activeUsers: activeUsers?.total || 0,
          suspendedUsers: suspendedUsers?.total || 0,
          totalDemoBets: demoBets?.total || 0,
          pendingDeposits: pendingDeposits?.total || 0,
          pendingWithdrawals: pendingWithdrawals?.total || 0,
          totalDemoPoints: totalDemoPoints?.total || 0
        }
      });
    }

    // Users list
    if (path === "/api/admin/users" && method === "GET") {
      const limit = getLimit(url.searchParams.get("limit"));
      const offset = Math.max(
        0,
        Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
      );
      const search = String(url.searchParams.get("search") || "").trim().slice(0, 60);

      let query = `
        SELECT
          u.id, u.username, u.email, u.role, u.status, u.balance,
          u.referral_code, u.referred_by_user_id, u.created_at,
          p.full_name, p.avatar
        FROM users u
        LEFT JOIN profiles p ON p.user_id = u.id
      `;

      const params = [];

      if (search) {
        query += `
          WHERE u.username LIKE ?
             OR u.email LIKE ?
             OR p.full_name LIKE ?
        `;
        const term = `%${search}%`;
        params.push(term, term, term);
      }

      query += " ORDER BY u.created_at DESC LIMIT ? OFFSET ?";
      params.push(limit, offset);

      const [result, count] = await Promise.all([
        env.DB.prepare(query).bind(...params).all(),
        search
          ? env.DB.prepare(`
              SELECT COUNT(*) AS total
              FROM users u
              LEFT JOIN profiles p ON p.user_id = u.id
              WHERE u.username LIKE ?
                 OR u.email LIKE ?
                 OR p.full_name LIKE ?
            `).bind(`%${search}%`, `%${search}%`, `%${search}%`).first()
          : env.DB.prepare("SELECT COUNT(*) AS total FROM users").first()
      ]);

      return json({
        success: true,
        users: result.results || [],
        pagination: {
          total: count?.total || 0,
          limit,
          offset
        }
      });
    }

    // User details
    const userMatch = path.match(/^\/api\/admin\/users\/([^/]+)$/);

    if (userMatch && method === "GET") {
      const targetId = decodeURIComponent(userMatch[1]);

      if (!targetId || targetId.length > 128) {
        return json({ success: false, message: "Invalid user ID." }, 400);
      }

      const user = await env.DB.prepare(`
        SELECT
          u.id, u.username, u.email, u.role, u.status, u.balance,
          u.referral_code, u.referred_by_user_id,
          u.commission_rate, u.subadmin_owner_id,
          u.created_at, u.updated_at,
          p.full_name, p.avatar, p.bio
        FROM users u
        LEFT JOIN profiles p ON p.user_id = u.id
        WHERE u.id = ?
        LIMIT 1
      `).bind(targetId).first();

      if (!user) {
        return json({ success: false, message: "User not found." }, 404);
      }

      const [betCount, depositCount, withdrawalCount] = await Promise.all([
        env.DB.prepare("SELECT COUNT(*) AS total FROM demo_bets WHERE user_id = ?").bind(targetId).first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM deposit_requests WHERE user_id = ?").bind(targetId).first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM withdrawal_requests WHERE user_id = ?").bind(targetId).first()
      ]);

      return json({
        success: true,
        user,
        activity: {
          totalDemoBets: betCount?.total || 0,
          totalDepositRequests: depositCount?.total || 0,
          totalWithdrawalRequests: withdrawalCount?.total || 0
        },
        protected: user.role === "admin" &&
          String(user.username).toLowerCase() === "chawdree"
      });
    }

    return json({
      success: false,
      message: "Admin route not found."
    }, 404);

  } catch (error) {
    console.error("Admin route error:", error);

    return json({
      success: false,
      message: "Unable to process Admin request."
    }, 500);
  }
}
