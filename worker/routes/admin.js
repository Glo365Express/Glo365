/**
 * GLO 365
 * Daily Millionaire Admin API
 * Cloudflare Workers + D1
 *
 * Admin-only:
 * GET  /api/admin/daily-millionaire/draws
 * POST /api/admin/daily-millionaire/results
 *
 * Published results cannot be edited or republished.
 */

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

function validResult(value) {
  return /^\d{3}$/.test(String(value ?? "").trim());
}

export async function handleMillionaireAdminRoutes(
  request,
  env,
  url
) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  const drawsPath = "/api/admin/daily-millionaire/draws";
  const resultsPath = "/api/admin/daily-millionaire/results";

  if (
    path !== drawsPath &&
    path !== resultsPath
  ) {
    return null;
  }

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
      message: denied.message || "Admin permission required."
    }, denied.status || 403);
  }

  // =========================================
  // GET: LOAD DRAW LIST
  // =========================================

  if (path === drawsPath && method === "GET") {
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
          COUNT(b.id) AS total_entries,
          SUM(
            CASE WHEN b.status = 'pending'
            THEN 1 ELSE 0 END
          ) AS pending_entries,
          SUM(
            CASE WHEN b.status = 'win'
            THEN 1 ELSE 0 END
          ) AS win_entries,
          SUM(
            CASE WHEN b.status = 'loss'
            THEN 1 ELSE 0 END
          ) AS loss_entries
        FROM millionaire_draws d
        LEFT JOIN millionaire_bets b
          ON b.draw_id = d.id
        GROUP BY d.id
        ORDER BY d.draw_at DESC
        LIMIT 200
      `).all();

      return json({
        success: true,
        draws: (result.results || []).map(draw => ({
          ...draw,
          total_entries: Number(draw.total_entries || 0),
          pending_entries: Number(draw.pending_entries || 0),
          win_entries: Number(draw.win_entries || 0),
          loss_entries: Number(draw.loss_entries || 0),
          result_status: draw.result === null
            ? "pending"
            : "published"
        }))
      });

    } catch (error) {
      console.error(
        "Millionaire admin draw list error:",
        error
      );

      return json({
        success: false,
        message: "Unable to load Millionaire draws."
      }, 500);
    }
  }

  // =========================================
  // POST: PUBLISH RESULT
  // =========================================

  if (path === resultsPath && method === "POST") {
    const body = await readBody(request);

    if (!body) {
      return json({
        success: false,
        message: "Invalid request body."
      }, 400);
    }

    const resultNumber = String(
      body.result ?? ""
    ).trim();

    if (!validResult(resultNumber)) {
      return json({
        success: false,
        message: "Result must contain exactly 3 digits."
      }, 400);
    }

    let drawId = null;

    if (
      body.draw_id !== undefined &&
      body.draw_id !== null &&
      String(body.draw_id).trim() !== ""
    ) {
      drawId = Number(body.draw_id);

      if (
        !Number.isSafeInteger(drawId) ||
        drawId <= 0
      ) {
        return json({
          success: false,
          message: "Invalid draw ID."
        }, 400);
      }
    }

    const drawDate = String(
      body.draw_date ?? ""
    ).trim();

    if (
      drawId === null &&
      !/^\d{4}-\d{2}-\d{2}$/.test(drawDate)
    ) {
      return json({
        success: false,
        message: "Select a valid draw."
      }, 400);
    }

    try {
      const draw = drawId !== null
        ? await env.DB.prepare(`
            SELECT
              id,
              draw_date,
              draw_number,
              result
            FROM millionaire_draws
            WHERE id = ?
            LIMIT 1
          `).bind(drawId).first()
        : await env.DB.prepare(`
            SELECT
              id,
              draw_date,
              draw_number,
              result
            FROM millionaire_draws
            WHERE draw_date = ?
            LIMIT 1
          `).bind(drawDate).first();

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
       * First statement publishes the result.
       *
       * Second statement settles pending entries only
       * if the first statement successfully published it.
       *
       * D1 batch executes these statements atomically.
       */

      const statements = [
        env.DB.prepare(`
          UPDATE millionaire_draws
          SET
            result = ?,
            published_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP,
            updated_by = ?
          WHERE id = ?
            AND result IS NULL
        `).bind(
          resultNumber,
          String(auth.user.id),
          draw.id
        ),

        env.DB.prepare(`
          UPDATE millionaire_bets
          SET status = CASE
            WHEN selection = ? THEN 'win'
            ELSE 'loss'
          END
          WHERE draw_id = ?
            AND status = 'pending'
            AND changes() = 1
        `).bind(
          resultNumber,
          draw.id
        )
      ];

      const batchResults = await env.DB.batch(statements);

      const published = Number(
        batchResults?.[0]?.meta?.changes || 0
      );

      const settled = Number(
        batchResults?.[1]?.meta?.changes || 0
      );

      if (published !== 1) {
        return json({
          success: false,
          message: "Result was already published or the draw changed. Refresh and try again."
        }, 409);
      }

      const counts = await env.DB.prepare(`
        SELECT
          COUNT(*) AS total,
          SUM(
            CASE WHEN status = 'win'
            THEN 1 ELSE 0 END
          ) AS wins,
          SUM(
            CASE WHEN status = 'loss'
            THEN 1 ELSE 0 END
          ) AS losses,
          SUM(
            CASE WHEN status = 'pending'
            THEN 1 ELSE 0 END
          ) AS pending
        FROM millionaire_bets
        WHERE draw_id = ?
      `).bind(draw.id).first();

      return json({
        success: true,
        message: "Daily Millionaire result published successfully.",
        draw: {
          id: draw.id,
          draw_date: draw.draw_date,
          draw_number: draw.draw_number,
          result: resultNumber,
          published_at: new Date().toISOString()
        },
        settlement: {
          settled_entries: settled,
          total_entries: Number(counts?.total || 0),
          wins: Number(counts?.wins || 0),
          losses: Number(counts?.losses || 0),
          pending: Number(counts?.pending || 0)
        }
      }, 201);

    } catch (error) {
      console.error(
        "Millionaire result publication error:",
        error
      );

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
