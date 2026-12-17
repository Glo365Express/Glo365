
/**
 * GLO 365
 * Cloudflare Workers Backend
 * Database: Cloudflare D1
 */

const json = (data, status = 200) => {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
};

const corsHeaders = {
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400"
};

async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders
    });
  }

  if (path === "/api/health" || path === "/health") {
    return json({
      success: true,
      service: "GLO 365 API",
      runtime: "Cloudflare Workers",
      database: "D1 configured",
      timestamp: new Date().toISOString()
    });
  }

  if (!env.DB) {
    return json({
      success: false,
      message: "D1 database binding DB is missing"
    }, 500);
  }

  // Verify that the D1 database is reachable.
  if (path === "/api/db-check") {
    try {
      const result = await env.DB.prepare(
        "SELECT 1 AS connected"
      ).first();

      return json({
        success: true,
        database: result?.connected === 1
          ? "connected"
          : "unknown"
      });
    } catch (error) {
      return json({
        success: false,
        message: "Database connection failed"
      }, 500);
    }
  }

  return json({
    success: false,
    message: "API endpoint is not migrated yet",
    path
  }, 501);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/") ||
        url.pathname === "/health") {
      const response = await handleApi(request, env);
      const headers = new Headers(response.headers);

      for (const [key, value] of Object.entries(corsHeaders)) {
        headers.set(key, value);
      }

      return new Response(response.body, {
        status: response.status,
        headers
      });
    }

    // Serve existing frontend files.
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("GLO 365 Worker is running", {
      status: 200
    });
  }
};
