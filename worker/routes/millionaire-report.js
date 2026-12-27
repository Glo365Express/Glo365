
import { authenticate } from "../middleware/auth.js";
import { requireAdminPermission } from "../middleware/permissions.js";

const REPORT_PATH = "/api/admin/daily-millionaire/report";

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

export async function handleMillionaireReportRoutes(
  request,
  env,
  url
) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (path !== REPORT_PATH) {
    return null;
  }

  if (method !== "GET") {
    return json({
      success: false,
      message: "Method not allowed."
    }, 405);
  }

  if (!env?.DB) {
    return json({
      success: false,
      message: "Database unavailable."
    }, 500);
  }

  // Admin authentication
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
      message: denied.message || "Admin permission required."
    }, denied.status || 403);
  }

  try {
    const limitValue = Number(url.searchParams.get("limit") || 1000);
    const limit = Number.isSafeInteger(limitValue)
      ? Math.min(Math.max(limitValue, 1), 1000)
      : 1000;

    const offsetValue = Number(url.searchParams.get("offset") || 0);
    const offset = Number.isSafeInteger(offsetValue)
      ? Math.min(Math.max(offsetValue, 0), 1000000)
      : 0;

    const drawDate = String(
      url.searchParams.get("draw_date") || ""
    ).trim();

    if (
      drawDate &&
      !/^\d{4}-\d{2}-\d{2}$/.test(drawDate)
    ) {
      return json({
        success: false,
        message: "Invalid draw date."
      }, 400);
    }

    const where = [];
    const params = [];

    if (drawDate) {
      where.push("d.draw_date = ?");
      params.push(drawDate);
    }

    const whereSql = where.length
      ? "WHERE " + where.join(" AND ")
      : "";

    const [rows, count] = await Promise.all([
      env.DB.prepare(`
        SELECT
          b.id,
          b.user_id,
          u.username,
          'millionaire' AS game,
          b.selection AS number,
          b.amount,
          b.status,
          d.draw_date,
          b.created_at
        FROM millionaire_bets b
        INNER JOIN users u
          ON u.id = b.user_id
        INNER JOIN millionaire_draws d
          ON d.id = b.draw_id
        ${whereSql}
        ORDER BY b.id DESC
        LIMIT ? OFFSET ?
      `).bind(
        ...params,
        limit,
        offset
      ).all(),

      env.DB.prepare(`
        SELECT COUNT(*) AS total
        FROM millionaire_bets b
        INNER JOIN users u
          ON u.id = b.user_id
        INNER JOIN millionaire_draws d
          ON d.id = b.draw_id
        ${whereSql}
      `).bind(...params).first()
    ]);

    const reports = (rows.results || []).map(row => ({
      id: Number(row.id),
      user_id: String(row.user_id),
      username: String(row.username || ""),
      game: "millionaire",
      number: String(row.number || ""),
      amount: Number(row.amount || 0),
      status: String(row.status || "pending").toLowerCase(),
      draw_date: String(row.draw_date || ""),
      created_at: row.created_at || ""
    }));

    return json({
      success: true,
      reports,
      pagination: {
        total: Number(count?.total || 0),
        limit,
        offset,
        has_more:
          offset + reports.length < Number(count?.total || 0)
      },
      message: "Daily Millionaire report loaded successfully."
    });

  } catch (error) {
    console.error("Millionaire report error:", error);

    return json({
      success: false,
      message: "Unable to load Daily Millionaire report."
    }, 500);
  }
}
