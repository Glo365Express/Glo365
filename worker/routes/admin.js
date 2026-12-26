
import { authenticate } from "../middleware/auth.js";
import { requireAdminPermission } from "../middleware/permissions.js";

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

export async function handleAdminRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (!path.startsWith("/api/admin")) return null;

  if (method !== "GET") {
    return json({
      success: false,
      message: "This Admin endpoint is currently read-only."
    }, 405);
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
    // GET /api/admin/dashboard
    if (path === "/api/admin/dashboard") {
      const [
        users,
        activeUsers,
        suspendedUsers,
        demoBets,
        pendingDeposits,
        pendingWithdrawals,
        totalDemoPoints
      ] = await Promise.all([
        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM users
        `).first(),

        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM users
          WHERE status = 'active'
        `).first(),

        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM users
          WHERE status IN ('suspended', 'blocked')
        `).first(),

        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM demo_bets
        `).first(),

        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM deposit_requests
          WHERE status = 'pending'
        `).first(),

        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM withdrawal_requests
          WHERE status = 'pending'
        `).first(),

        env.DB.prepare(`
          SELECT COALESCE(SUM(balance), 0) AS total
          FROM users
        `).first()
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

    // GET /api/admin/users
    if (path === "/api/admin/users") {
      const limit = getLimit(url.searchParams.get("limit"));

      const offset = Math.max(
        0,
        Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
      );

      const search = String(
        url.searchParams.get("search") || ""
      ).trim().slice(0, 60);

      let query = `
        SELECT
          u.id,
          u.username,
          u.email,
          u.role,
          u.status,
          u.balance,
          u.referral_code,
          u.referred_by_user_id,
          u.created_at,
          p.full_name,
          p.avatar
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

      query += `
        ORDER BY u.created_at DESC
        LIMIT ? OFFSET ?
      `;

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
            `).bind(
              `%${search}%`,
              `%${search}%`,
              `%${search}%`
            ).first()
          : env.DB.prepare(`
              SELECT COUNT(*) AS total
              FROM users
            `).first()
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

    // GET /api/admin/users/:id
    // Supports TEXT and UUID user IDs.
    const userMatch = path.match(/^\/api\/admin\/users\/([^/]+)$/);

    if (userMatch) {
      const targetId = decodeURIComponent(userMatch[1]);

      if (!targetId || targetId.length > 128) {
        return json({
          success: false,
          message: "Invalid user ID."
        }, 400);
      }

      const user = await env.DB.prepare(`
        SELECT
          u.id,
          u.username,
          u.email,
          u.role,
          u.status,
          u.balance,
          u.referral_code,
          u.referred_by_user_id,
          u.commission_rate,
          u.subadmin_owner_id,
          u.created_at,
          u.updated_at,
          p.full_name,
          p.avatar,
          p.bio
        FROM users u
        LEFT JOIN profiles p ON p.user_id = u.id
        WHERE u.id = ?
        LIMIT 1
      `).bind(targetId).first();

      if (!user) {
        return json({
          success: false,
          message: "User not found."
        }, 404);
      }

      const [betCount, depositCount, withdrawalCount] =
        await Promise.all([
          env.DB.prepare(`
            SELECT COUNT(*) AS total
            FROM demo_bets
            WHERE user_id = ?
          `).bind(targetId).first(),

          env.DB.prepare(`
            SELECT COUNT(*) AS total
            FROM deposit_requests
            WHERE user_id = ?
          `).bind(targetId).first(),

          env.DB.prepare(`
            SELECT COUNT(*) AS total
            FROM withdrawal_requests
            WHERE user_id = ?
          `).bind(targetId).first()
        ]);

      return json({
        success: true,
        user,
        activity: {
          totalDemoBets: betCount?.total || 0,
          totalDepositRequests: depositCount?.total || 0,
          totalWithdrawalRequests: withdrawalCount?.total || 0
        },
        protected: (
          user.role === "admin" &&
          String(user.username).toLowerCase() === "chawdree"
        )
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
      message: "Unable to load Admin information."
    }, 500);
  }
}
