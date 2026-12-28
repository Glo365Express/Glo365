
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

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

/*
=====================================================
  AUTOMATIC WITHDRAWAL STATUS NOTIFICATION
=====================================================
  Notify the customer after approval or rejection.
  Notification failure must not undo the review.
=====================================================
*/

async function notifyWithdrawalStatus(
  env,
  withdrawal,
  status,
  reason = ""
) {
  try {
    const title = status === "approved"
      ? "Withdrawal Approved"
      : "Withdrawal Rejected";

    const message = status === "approved"
      ? `Your withdrawal request for ${withdrawal.amount} points has been approved.`
      : `Your withdrawal request for ${withdrawal.amount} points was rejected. Reason: ${reason}`;

    await createUserNotification(env, {
      recipientUserId: withdrawal.user_id,
      createdByUserId: null,
      title,
      message,
      type: "withdrawal",
      data: {
        request_id: withdrawal.id,
        amount: Number(withdrawal.amount),
        status,
        rejection_reason: status === "rejected" ? reason : null
      },
      eventKey: `withdrawal-${status}:${withdrawal.id}`
    });
  } catch (error) {
    console.error(
      "Withdrawal status notification error:",
      error
    );
  }
}

export async function handleAdminWithdrawalRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (!path.startsWith("/api/admin/withdrawals")) return null;

  if (!env.DB) {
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

  const denied = requireAdminPermission(auth);

  if (denied) {
    return json({
      success: false,
      message: denied.message
    }, denied.status || 403);
  }

  try {
    // GET: Withdrawal request list and statistics
    if (
      path === "/api/admin/withdrawals" &&
      method === "GET"
    ) {
      const status = String(
        url.searchParams.get("status") || "all"
      ).toLowerCase();

      const search = String(
        url.searchParams.get("search") || ""
      ).trim().slice(0, 80);

      const conditions = [];
      const params = [];

      if (["pending", "approved", "rejected"].includes(status)) {
        conditions.push("w.status = ?");
        params.push(status);
      }

      if (search) {
        const term = `%${search}%`;

        conditions.push(`(
          u.username LIKE ?
          OR w.account LIKE ?
          OR w.method LIKE ?
          OR CAST(w.id AS TEXT) LIKE ?
        )`);

        params.push(term, term, term, term);
      }

      const where = conditions.length
        ? "WHERE " + conditions.join(" AND ")
        : "";

      const [rows, stats] = await Promise.all([
        env.DB.prepare(`
          SELECT
            w.id,
            w.user_id,
            u.username,
            w.amount,
            w.method,
            w.account,
            w.status,
            w.rejection_reason,
            w.points_deducted,
            w.created_at,
            w.reviewed_at,
            reviewer.username AS reviewed_by
          FROM withdrawal_requests w
          JOIN users u ON u.id = w.user_id
          LEFT JOIN users reviewer ON reviewer.id = w.reviewed_by
          ${where}
          ORDER BY w.id DESC
          LIMIT 200
        `).bind(...params).all(),

        env.DB.prepare(`
          SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved,
            SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected
          FROM withdrawal_requests
        `).first()
      ]);

      return json({
        success: true,
        requests: rows.results || [],
        stats: {
          total: Number(stats?.total || 0),
          pending: Number(stats?.pending || 0),
          approved: Number(stats?.approved || 0),
          rejected: Number(stats?.rejected || 0)
        }
      });
    }

    // POST: Approve withdrawal
    const approveMatch = path.match(
      /^\/api\/admin\/withdrawals\/(\d+)\/approve$/
    );

    if (approveMatch && method === "POST") {
      const id = Number(approveMatch[1]);

      if (!Number.isSafeInteger(id) || id <= 0) {
        return json({
          success: false,
          message: "Invalid withdrawal ID."
        }, 400);
      }

      const withdrawal = await env.DB.prepare(`
        SELECT id, user_id, amount, status, points_deducted
        FROM withdrawal_requests
        WHERE id = ?
        LIMIT 1
      `).bind(id).first();

      if (!withdrawal) {
        return json({
          success: false,
          message: "Withdrawal request not found."
        }, 404);
      }

      if (withdrawal.status !== "pending") {
        return json({
          success: false,
          message: "This request has already been reviewed."
        }, 409);
      }

      const amount = Number(withdrawal.amount);

      if (!Number.isFinite(amount) || amount <= 0) {
        return json({
          success: false,
          message: "Invalid withdrawal amount."
        }, 400);
      }

      /*
       * D1 batch executes statements transactionally.
       * Repeated approval cannot deduct points twice.
       */

      const results = await env.DB.batch([
        env.DB.prepare(`
          UPDATE withdrawal_requests
          SET
            status = 'approved',
            points_deducted = amount,
            reviewed_by = ?,
            reviewed_at = CURRENT_TIMESTAMP
          WHERE id = ?
            AND status = 'pending'
            AND points_deducted = 0
            AND amount > 0
            AND EXISTS (
              SELECT 1
              FROM users
              WHERE users.id = withdrawal_requests.user_id
                AND COALESCE(users.balance, 0) >= withdrawal_requests.amount
            )
        `).bind(auth.user.id, id),

        env.DB.prepare(`
          UPDATE users
          SET balance = COALESCE(balance, 0) - ?
          WHERE id = ?
            AND changes() = 1
        `).bind(amount, withdrawal.user_id),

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
            'withdrawal',
            ?,
            'DEMO',
            'Withdrawal approved by Admin',
            'withdrawal:' || ?
          WHERE changes() = 1
        `).bind(withdrawal.user_id, amount, id)
      ]);

      if (!results?.[0]?.meta?.changes) {
        return json({
          success: false,
          message: "Request could not be approved. It may already be reviewed or the user has insufficient balance."
        }, 409);
      }

      await notifyWithdrawalStatus(
        env,
        withdrawal,
        "approved"
      );

      return json({
        success: true,
        message: "Withdrawal approved. Points deducted successfully.",
        deducted_points: amount
      });
    }

    // POST: Reject withdrawal
    const rejectMatch = path.match(
      /^\/api\/admin\/withdrawals\/(\d+)\/reject$/
    );

    if (rejectMatch && method === "POST") {
      const id = Number(rejectMatch[1]);
      const body = await readBody(request);
      const reason = String(
        body?.reason || ""
      ).trim().slice(0, 200);

      if (!Number.isSafeInteger(id) || id <= 0) {
        return json({
          success: false,
          message: "Invalid withdrawal ID."
        }, 400);
      }

      if (!reason) {
        return json({
          success: false,
          message: "Rejection reason is required."
        }, 400);
      }

      const withdrawal = await env.DB.prepare(`
        SELECT id, user_id, amount, status, points_deducted
        FROM withdrawal_requests
        WHERE id = ?
        LIMIT 1
      `).bind(id).first();

      if (!withdrawal || withdrawal.status !== "pending") {
        return json({
          success: false,
          message: "Request not found or already reviewed."
        }, 409);
      }

      const result = await env.DB.prepare(`
        UPDATE withdrawal_requests
        SET
          status = 'rejected',
          rejection_reason = ?,
          reviewed_by = ?,
          reviewed_at = CURRENT_TIMESTAMP
        WHERE id = ?
          AND status = 'pending'
          AND points_deducted = 0
      `).bind(reason, auth.user.id, id).run();

      if (!result.meta?.changes) {
        return json({
          success: false,
          message: "Request not found or already reviewed."
        }, 409);
      }

      await notifyWithdrawalStatus(
        env,
        withdrawal,
        "rejected",
        reason
      );

      return json({
        success: true,
        message: "Withdrawal request rejected. No points were deducted."
      });
    }

    return json({
      success: false,
      message: "Withdrawal admin endpoint not found."
    }, 404);

  } catch (error) {
    console.error("Admin withdrawal error:", error);

    return json({
      success: false,
      message: "Unable to process withdrawal request."
    }, 500);
  }
}
