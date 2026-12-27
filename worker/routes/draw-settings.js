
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
    return await request.json();
  } catch {
    return null;
  }
}

export async function handleDrawSettingsRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (path !== "/api/admin/draw-settings") return null;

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
    // GET /api/admin/draw-settings
    if (method === "GET") {
      const settings = await env.DB.prepare(`
        SELECT
          id,
          draw_number,
          draw_at,
          updated_at
        FROM draw_settings
        WHERE id = 1
        LIMIT 1
      `).first();

      return json({
        success: true,
        settings: settings || {
          id: 1,
          draw_number: "",
          draw_at: null
        }
      });
    }

    // PUT /api/admin/draw-settings
    if (method === "PUT") {
      const body = await readBody(request);

      if (!body || typeof body !== "object") {
        return json({
          success: false,
          message: "Invalid request body."
        }, 400);
      }

      const drawNumber = String(
        body.draw_number ?? ""
      ).trim().slice(0, 50);

      const drawAt = String(
        body.draw_at ?? ""
      ).trim();

      if (!drawNumber) {
        return json({
          success: false,
          message: "Draw number is required."
        }, 400);
      }

      if (!drawAt) {
        return json({
          success: false,
          message: "Draw date and time are required."
        }, 400);
      }

      const timestamp = Date.parse(drawAt);

      if (!Number.isFinite(timestamp)) {
        return json({
          success: false,
          message: "Invalid draw date or time."
        }, 400);
      }

      if (timestamp <= Date.now()) {
        return json({
          success: false,
          message: "Draw date and time must be in the future."
        }, 400);
      }

      const normalizedDate = new Date(timestamp).toISOString();

      await env.DB.prepare(`
        INSERT INTO draw_settings (
          id,
          draw_number,
          draw_at,
          updated_at
        )
        VALUES (1, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(id) DO UPDATE SET
          draw_number = excluded.draw_number,
          draw_at = excluded.draw_at,
          updated_at = CURRENT_TIMESTAMP
      `).bind(
        drawNumber,
        normalizedDate
      ).run();

      const settings = await env.DB.prepare(`
        SELECT
          id,
          draw_number,
          draw_at,
          updated_at
        FROM draw_settings
        WHERE id = 1
        LIMIT 1
      `).first();

      return json({
        success: true,
        message: "Draw schedule saved successfully.",
        settings
      });
    }

    return json({
      success: false,
      message: "Method not allowed."
    }, 405);

  } catch (error) {
    console.error("Draw settings API error:", error);

    return json({
      success: false,
      message: "Unable to process draw settings."
    }, 500);
  }
}
