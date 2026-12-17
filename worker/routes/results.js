
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });

function getLimit(value, fallback = 20) {
  const n = Number.parseInt(value || String(fallback), 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), 100) : fallback;
}

export async function handleResultsRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (!path.startsWith("/api/results")) {
    return null;
  }

  if (method !== "GET") {
    return json({
      success: false,
      message: "Only GET requests are allowed."
    }, 405);
  }

  try {
    // GET /api/results
    // Latest published draw results
    if (path === "/api/results") {
      const limit = getLimit(url.searchParams.get("limit"), 20);
      const offset = Math.max(
        0,
        Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
      );

      const result = await env.DB.prepare(`
        SELECT
          id,
          draw_date,
          first_prize,
          last_two,
          front_three,
          published_at,
          updated_at
        FROM draw_results
        ORDER BY draw_date DESC, id DESC
        LIMIT ? OFFSET ?
      `).bind(limit, offset).all();

      return json({
        success: true,
        results: result.results || [],
        pagination: { limit, offset }
      });
    }

    // GET /api/results/latest
    if (path === "/api/results/latest") {
      const result = await env.DB.prepare(`
        SELECT
          id,
          draw_date,
          first_prize,
          last_two,
          front_three,
          published_at,
          updated_at
        FROM draw_results
        ORDER BY draw_date DESC, id DESC
        LIMIT 1
      `).first();

      return json({
        success: true,
        result: result || null
      });
    }

    // GET /api/results/date/YYYY-MM-DD
    const dateMatch = path.match(/^\/api\/results\/date\/(\d{4}-\d{2}-\d{2})$/);

    if (dateMatch) {
      const drawDate = dateMatch[1];

      const result = await env.DB.prepare(`
        SELECT
          id,
          draw_date,
          first_prize,
          last_two,
          front_three,
          published_at,
          updated_at
        FROM draw_results
        WHERE draw_date = ?
        LIMIT 1
      `).bind(drawDate).first();

      return json({
        success: true,
        result: result || null
      });
    }

    // GET /api/results/demo
    if (path === "/api/results/demo") {
      const limit = getLimit(url.searchParams.get("limit"), 20);

      const result = await env.DB.prepare(`
        SELECT
          id,
          game_name,
          result,
          created_at
        FROM demo_results
        ORDER BY id DESC
        LIMIT ?
      `).bind(limit).all();

      return json({
        success: true,
        results: result.results || []
      });
    }

    // GET /api/results/settings
    if (path === "/api/results/settings") {
      const settings = await env.DB.prepare(`
        SELECT
          draw_number,
          draw_at,
          updated_at
        FROM draw_settings
        WHERE id = 1
        LIMIT 1
      `).first();

      return json({
        success: true,
        settings: settings || null
      });
    }

    return json({
      success: false,
      message: "Results route not found."
    }, 404);

  } catch (error) {
    return json({
      success: false,
      message: "Unable to load results."
    }, 500);
  }
}
