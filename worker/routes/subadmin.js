
import { authenticate } from "../middleware/auth.js";
import { requireSubAdmin } from "../middleware/permissions.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });

function getLimit(value) {
  const n = Number.parseInt(value || "20", 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), 100) : 20;
}

export async function handleSubAdminRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (!path.startsWith("/api/subadmin")) return null;

  if (method !== "GET") {
    return json({
      success: false,
      message: "This Sub-Admin API is currently read-only."
    }, 405);
  }

  const auth = await authenticate(request, env);

  if (!auth?.user) {
    return json({
      success: false,
      message: "Authentication required."
    }, 401);
  }

  const denied = requireSubAdmin(auth);

  if (denied) {
    return json({
      success: false,
      message: denied.message
    }, denied.status || 403);
  }

  const subadminId = auth.user.id;

  try {
    // GET /api/subadmin/dashboard
    if (path === "/api/subadmin/dashboard") {
      const [
        customers,
        wallet,
        deposits,
        withdrawals,
        transfers
      ] = await Promise.all([
        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM subadmin_customer_accounts
          WHERE subadmin_id = ?
        `).bind(subadminId).first(),

        env.DB.prepare(`
          SELECT balance
          FROM users
          WHERE id = ?
        `).bind(subadminId).first(),

        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM subadmin_deposits
          WHERE subadmin_id = ?
            AND status = 'pending'
        `).bind(subadminId).first(),

        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM subadmin_withdrawals
          WHERE subadmin_id = ?
            AND status = 'pending'
        `).bind(subadminId).first(),

        env.DB.prepare(`
          SELECT
            COUNT(*) AS total,
            COALESCE(SUM(amount), 0) AS total_points
          FROM subadmin_point_transfers
          WHERE subadmin_id = ?
        `).bind(subadminId).first()
      ]);

      return json({
        success: true,
        dashboard: {
          totalCustomers: customers?.total || 0,
          balance: wallet?.balance || 0,
          pendingDeposits: deposits?.total || 0,
          pendingWithdrawals: withdrawals?.total || 0,
          transfers: {
            total: transfers?.total || 0,
            totalPoints: transfers?.total_points || 0
          }
        }
      });
    }

    // GET /api/subadmin/customers
    if (path === "/api/subadmin/customers") {
      const limit = getLimit(url.searchParams.get("limit"));
      const offset = Math.max(
        0,
        Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
      );

      const [result, count] = await Promise.all([
        env.DB.prepare(`
          SELECT
            u.id,
            u.username,
            u.status,
            u.balance,
            u.created_at
          FROM subadmin_customer_accounts sc
          INNER JOIN users u ON u.id = sc.customer_id
          WHERE sc.subadmin_id = ?
          ORDER BY sc.id DESC
          LIMIT ? OFFSET ?
        `).bind(subadminId, limit, offset).all(),

        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM subadmin_customer_accounts
          WHERE subadmin_id = ?
        `).bind(subadminId).first()
      ]);

      return json({
        success: true,
        customers: result.results || [],
        pagination: {
          total: count?.total || 0,
          limit,
          offset
        }
      });
    }

    // GET /api/subadmin/transactions
    if (path === "/api/subadmin/transactions") {
      const limit = getLimit(url.searchParams.get("limit"));
      const offset = Math.max(
        0,
        Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
      );

      const result = await env.DB.prepare(`
        SELECT
          id,
          type,
          amount,
          reference,
          description,
          created_at
        FROM subadmin_wallet_transactions
        WHERE subadmin_id = ?
        ORDER BY id DESC
        LIMIT ? OFFSET ?
      `).bind(subadminId, limit, offset).all();

      return json({
        success: true,
        transactions: result.results || [],
        pagination: { limit, offset }
      });
    }

    // GET /api/subadmin/payment-methods
    if (path === "/api/subadmin/payment-methods") {
      const result = await env.DB.prepare(`
        SELECT
          id,
          name,
          label,
          account,
          currency,
          instructions,
          active,
          created_at
        FROM subadmin_payment_methods
        WHERE subadmin_id = ?
        ORDER BY id DESC
      `).bind(subadminId).all();

      return json({
        success: true,
        paymentMethods: result.results || []
      });
    }

    // GET /api/subadmin/deposits
    if (path === "/api/subadmin/deposits") {
      const limit = getLimit(url.searchParams.get("limit"));
      const offset = Math.max(
        0,
        Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
      );

      const result = await env.DB.prepare(`
        SELECT
          d.id,
          d.user_id,
          u.username,
          d.amount,
          d.transaction_ref,
          d.status,
          d.admin_note,
          d.created_at,
          d.reviewed_at
        FROM subadmin_deposits d
        INNER JOIN users u ON u.id = d.user_id
        WHERE d.subadmin_id = ?
        ORDER BY d.id DESC
        LIMIT ? OFFSET ?
      `).bind(subadminId, limit, offset).all();

      return json({
        success: true,
        deposits: result.results || [],
        pagination: { limit, offset }
      });
    }

    // GET /api/subadmin/withdrawals
    if (path === "/api/subadmin/withdrawals") {
      const limit = getLimit(url.searchParams.get("limit"));
      const offset = Math.max(
        0,
        Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
      );

      const result = await env.DB.prepare(`
        SELECT
          w.id,
          w.user_id,
          u.username,
          w.amount,
          w.payout_method,
          w.status,
          w.admin_note,
          w.created_at,
          w.reviewed_at
        FROM subadmin_withdrawals w
        INNER JOIN users u ON u.id = w.user_id
        WHERE w.subadmin_id = ?
        ORDER BY w.id DESC
        LIMIT ? OFFSET ?
      `).bind(subadminId, limit, offset).all();

      return json({
        success: true,
        withdrawals: result.results || [],
        pagination: { limit, offset }
      });
    }

    return json({
      success: false,
      message: "Sub-Admin route not found."
    }, 404);

  } catch {
    return json({
      success: false,
      message: "Unable to load Sub-Admin information."
    }, 500);
  }
}
