
import { authenticate } from "../middleware/auth.js";
import { requireAdminPermission } from "../middleware/permissions.js";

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

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export async function handleMillionaireAdminRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  const basePath = "/api/admin/daily-millionaire";

  if (!path.startsWith(basePath)) {
    return null;
  }

  if (!env?.DB) {
    return json({
      success: false,
      message: "D1 database is unavailable."
    }, 500);
  }

  if (
    path !== `${basePath}/draws` &&
    path !== `${basePath}/results`
  ) {
    return json({
      success: false,
      message: "Millionaire Admin endpoint not found."
    }, 404);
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
      message: denied.message || "Admin permission required."
    }, denied.status || 403);
  }

  const adminId = String(auth.user.id);

  /* =========================================
     GET DRAW RECORDS
     GET /api/admin/daily-millionaire/draws
  ========================================= */

  if (path === `${basePath}/draws` && method === "GET") {
    try {
      const result = await env.DB.prepare(`
        SELECT
          d.id,
          d.draw_date,
          d.draw_number,
          d.draw_at,
          d.result,
          d.published_at,
          d.updated_at,

          (
            SELECT COUNT(*)
            FROM millionaire_bets b
            WHERE b.draw_id = d.id
          ) AS total_entries,

          (
            SELECT COUNT(*)
            FROM millionaire_bets b
            WHERE b.draw_id = d.id
              AND b.status = 'pending'
          ) AS pending_entries,

          (
            SELECT COUNT(*)
            FROM millionaire_bets b
            WHERE b.draw_id = d.id
              AND b.status = 'win'
          ) AS win_entries,

          (
            SELECT COUNT(*)
            FROM millionaire_bets b
            WHERE b.draw_id = d.id
              AND b.status = 'loss'
          ) AS loss_entries

        FROM millionaire_draws d
        ORDER BY d.draw_at DESC
        LIMIT 100
      `).all();

      const now = Date.now();

      const draws = (result.results || []).map(draw => {
        const drawTime = new Date(draw.draw_at).getTime();
        const closeTime = drawTime - 3600000;

        return {
          ...draw,
          id: Number(draw.id),
          total_entries: Number(draw.total_entries || 0),
          pending_entries: Number(draw.pending_entries || 0),
          win_entries: Number(draw.win_entries || 0),
          loss_entries: Number(draw.loss_entries || 0),
          betting_locked:
            draw.result !== null ||
            !Number.isFinite(drawTime) ||
            now >= closeTime
        };
      });

      return json({
        success: true,
        draws
      });

    } catch (error) {
      console.error("Millionaire Admin draws error:", error);

      return json({
        success: false,
        message: "Unable to load Millionaire draw records."
      }, 500);
    }
  }

  /* =========================================
     PUBLISH RESULT
     POST /api/admin/daily-millionaire/results

     Body:
     {
       "draw_id": 1,
       "result": "123"
     }

     Published result cannot be edited.
     Wallet balances are not changed.
  ========================================= */

  if (path === `${basePath}/results` && method === "POST") {
    const body = await readBody(request);

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({
        success: false,
        message: "Invalid request body."
      }, 400);
    }

    const drawId = Number(body.draw_id);
    const winningNumber = String(body.result ?? "").trim();

    if (!Number.isSafeInteger(drawId) || drawId <= 0) {
      return json({
        success: false,
        message: "Please select a valid draw."
      }, 400);
    }

    if (!/^\d{3}$/.test(winningNumber)) {
      return json({
        success: false,
        message: "Result must contain exactly three digits from 000 to 999."
      }, 400);
    }

    try {
      const draw = await env.DB.prepare(`
        SELECT
          id,
          draw_date,
          draw_number,
          draw_at,
          result,
          published_at
        FROM millionaire_draws
        WHERE id = ?
        LIMIT 1
      `).bind(drawId).first();

      if (!draw) {
        return json({
          success: false,
          message: "Selected draw was not found."
        }, 404);
      }

      if (draw.result !== null) {
        return json({
          success: false,
          message: "This draw result has already been published. Editing is not allowed."
        }, 409);
      }

      /*
       * The unique publication timestamp is used as an operation marker.
       * The second SQL statement can settle entries only if this request
       * successfully published this exact draw.
       */
      const publishedAt = new Date().toISOString();

      const statements = [
        env.DB.prepare(`
          UPDATE millionaire_draws
          SET
            result = ?,
            published_at = ?,
            updated_at = CURRENT_TIMESTAMP,
            updated_by = ?
          WHERE id = ?
            AND result IS NULL
        `).bind(
          winningNumber,
          publishedAt,
          adminId,
          drawId
        ),

        env.DB.prepare(`
          UPDATE millionaire_bets
          SET status = CASE
            WHEN selection = ? THEN 'win'
            ELSE 'loss'
          END
          WHERE draw_id = ?
            AND status = 'pending'
            AND EXISTS (
              SELECT 1
              FROM millionaire_draws
              WHERE id = ?
                AND result = ?
                AND published_at = ?
            )
        `).bind(
          winningNumber,
          drawId,
          drawId,
          winningNumber,
          publishedAt
        )
      ];

      const results = await env.DB.batch(statements);

      const publishedChanges = Number(
        results?.[0]?.meta?.changes || 0
      );

      if (publishedChanges !== 1) {
        return json({
          success: false,
          message: "This draw was already published or could not be updated."
        }, 409);
      }

      const settledEntries = Number(
        results?.[1]?.meta?.changes || 0
      );

      const counts = await env.DB.prepare(`
        SELECT
          COUNT(*) AS total_entries,

          SUM(
            CASE WHEN status = 'win' THEN 1 ELSE 0 END
          ) AS wins,

          SUM(
            CASE WHEN status = 'loss' THEN 1 ELSE 0 END
          ) AS losses,

          SUM(
            CASE WHEN status = 'pending' THEN 1 ELSE 0 END
          ) AS pending

        FROM millionaire_bets
        WHERE draw_id = ?
      `).bind(drawId).first();

      return json({
        success: true,
        message: "Daily Millionaire result published successfully.",
        draw: {
          id: drawId,
          draw_date: draw.draw_date,
          draw_number: draw.draw_number,
          draw_at: draw.draw_at,
          result: winningNumber,
          published_at: publishedAt
        },
        settlement: {
          settled_entries: settledEntries,
          total_entries: Number(counts?.total_entries || 0),
          wins: Number(counts?.wins || 0),
          losses: Number(counts?.losses || 0),
          pending: Number(counts?.pending || 0)
        },
        wallet_changed: false
      });

    } catch (error) {
      console.error("Millionaire Admin publish error:", error);

      return json({
        success: false,
        message: "Unable to publish Millionaire result."
      }, 500);
    }
  }

  return json({
    success: false,
    message: "Method not allowed."
  }, 405);
}
