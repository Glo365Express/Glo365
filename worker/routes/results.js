
/**
 * GLO 365
 * Thai Government Lottery Results API
 * Cloudflare Workers + D1
 */

import { authenticate } from "../middleware/auth.js";
import { requireAdminPermission } from "../middleware/permissions.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });

const MAX_LIMIT = 100;

function limitOf(value, fallback = 100) {
  const n = Number.parseInt(value || fallback, 10);
  return Number.isFinite(n)
    ? Math.min(Math.max(n, 1), MAX_LIMIT)
    : fallback;
}

function text(value, max = 100) {
  return typeof value === "string"
    ? value.trim().slice(0, max)
    : "";
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) {
    return false;
  }

  const d = new Date(value + "T00:00:00Z");

  return !Number.isNaN(d.getTime()) &&
    d.toISOString().slice(0, 10) === value;
}

function first(...values) {
  return values.find(v =>
    v !== undefined && v !== null && v !== ""
  ) ?? "";
}

function parseList(value, digits, label, max = 100) {
  if (value === undefined || value === null || value === "") {
    return [];
  }

  let values = value;

  if (typeof values === "string") {
    const raw = values.trim();

    if (raw.startsWith("[")) {
      try {
        values = JSON.parse(raw);
      } catch {
        throw new Error(label + " has invalid JSON.");
      }
    } else {
      values = raw.split(/[,;\s]+/);
    }
  }

  if (!Array.isArray(values)) {
    values = [values];
  }

  if (values.length > max) {
    throw new Error(label + " contains too many numbers.");
  }

  const numbers = values.map(v => String(v).trim());

  if (
    numbers.some(v =>
      !new RegExp("^\\d{" + digits + "}$").test(v)
    )
  ) {
    throw new Error(
      label + " must contain " + digits + " digit numbers."
    );
  }

  return numbers;
}

function parseSingle(value, digits, label) {
  const number = String(value ?? "").trim();

  if (!new RegExp("^\\d{" + digits + "}$").test(number)) {
    throw new Error(
      label + " must contain exactly " + digits + " digits."
    );
  }

  return number;
}

async function readBody(request) {
  try {
    const body = await request.json();

    return body &&
      typeof body === "object" &&
      !Array.isArray(body)
      ? body
      : null;

  } catch {
    return null;
  }
}

function safeArray(value) {
  if (Array.isArray(value)) return value;

  if (typeof value !== "string") return [];

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/* DATABASE RESULT FORMAT */

const COLUMNS = `
  id,
  draw_number,
  draw_date,
  first_prize,
  last_two,
  front_three,
  near_first,
  adjacent_first,
  last_three,
  up_three,
  triple_prize,
  special_prize,
  second_prize,
  third_prize,
  fourth_prize,
  fifth_prize,
  published_at,
  updated_at
`;

function formatResult(row) {
  if (!row) return null;

  const firstThree = safeArray(row.front_three);
  const near = safeArray(row.near_first);

  return {
    id: row.id,
    country: "THAI",

    drawNumber: row.draw_number || "",
    draw_number: row.draw_number || "",

    drawDate: row.draw_date,
    draw_date: row.draw_date,
    date: row.draw_date,

    firstPrize: row.first_prize,
    first_prize: row.first_prize,

    lastTwo: row.last_two,
    last_two: row.last_two,

    firstThree,
    first_three: firstThree,
    frontThree: firstThree,
    front_three: firstThree,

    nearFirst: near,
    near_first: near,

    adjacent_first: safeArray(row.adjacent_first),

    lastThree: safeArray(row.last_three),
    last_three: safeArray(row.last_three),

    upThree: safeArray(row.up_three),
    up_three: safeArray(row.up_three),

    triplePrize: safeArray(row.triple_prize),
    triple_prize: safeArray(row.triple_prize),

    specialPrize: row.special_prize || "",
    special_prize: row.special_prize || "",

    secondPrize: safeArray(row.second_prize),
    second_prize: safeArray(row.second_prize),

    thirdPrize: safeArray(row.third_prize),
    third_prize: safeArray(row.third_prize),

    fourthPrize: safeArray(row.fourth_prize),
    fourth_prize: safeArray(row.fourth_prize),

    fifthPrize: safeArray(row.fifth_prize),
    fifth_prize: safeArray(row.fifth_prize),

    publishedAt: row.published_at,
    published_at: row.published_at,

    updatedAt: row.updated_at,
    updated_at: row.updated_at
  };
}

/* VALIDATE ADMIN INPUT */

function buildPayload(body) {
  const drawDate = text(
    first(body.drawDate, body.draw_date, body.date),
    10
  );

  if (!validDate(drawDate)) {
    throw new Error("Valid Draw Date is required.");
  }

  const firstPrize = parseSingle(
    first(body.firstPrize, body.first_prize, body.first),
    6,
    "First Prize"
  );

  const lastTwo = parseSingle(
    first(body.lastTwo, body.last_two),
    2,
    "Last 2 Digits"
  );

  const firstThree = parseList(
    first(body.firstThree, body.first_three,
          body.frontThree, body.front_three),
    3, "First 3 Digits", 20
  );

  const nearFirst = parseList(
    first(body.nearFirst, body.near_first,
          body.adjacent_first),
    6, "Near First Prize", 10
  );

  const lastThree = parseList(
    first(body.lastThree, body.last_three),
    3, "Last 3 Digits", 20
  );

  const upThree = parseList(
    first(body.upThree, body.up_three,
          body.threeUp, body.three_up),
    3, "3 UP Digits", 20
  );

  const triple = parseList(
    first(body.triplePrize, body.triple_prize,
          body.triple),
    3, "Triple Digit Prize", 100
  );

  const second = parseList(
    first(body.secondPrize, body.second_prize, body.second),
    6, "2nd Prize", 100
  );

  const third = parseList(
    first(body.thirdPrize, body.third_prize, body.third),
    6, "3rd Prize", 100
  );

  const fourth = parseList(
    first(body.fourthPrize, body.fourth_prize, body.fourth),
    6, "4th Prize", 100
  );

  const fifth = parseList(
    first(body.fifthPrize, body.fifth_prize, body.fifth),
    6, "5th Prize", 100
  );

  const specialPrize = text(
    first(body.specialPrize, body.special_prize, body.special),
    30
  );

  if (specialPrize && !/^\d{1,30}$/.test(specialPrize)) {
    throw new Error("Special Prize must contain digits only.");
  }

  return {
    drawDate,
    drawNumber: text(
      first(body.drawNumber, body.draw_number, body.draw_no),
      40
    ),
    firstPrize,
    lastTwo,
    firstThree,
    nearFirst,
    lastThree,
    upThree,
    triple,
    specialPrize,
    second,
    third,
    fourth,
    fifth
  };
}

/* ADMIN AUTHENTICATION */

async function checkAdmin(request, env) {
  const auth = await authenticate(request, env);

  if (!auth?.user) {
    return {
      error: json({
        success: false,
        message: "Authentication required."
      }, 401)
    };
  }

  const denied = requireAdminPermission(auth);

  if (denied) {
    return {
      error: json({
        success: false,
        message: denied.message
      }, denied.status || 403)
    };
  }

  return { auth };
}

/* PUBLIC RESULTS */

async function getResults(env, url) {
  const limit = limitOf(url.searchParams.get("limit"));
  const offset = Math.max(
    0,
    Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
  );

  const result = await env.DB.prepare(`
    SELECT ${COLUMNS}
    FROM draw_results
    ORDER BY draw_date DESC, id DESC
    LIMIT ? OFFSET ?
  `).bind(limit, offset).all();

  return json({
    success: true,
    results: (result.results || []).map(formatResult),
    pagination: { limit, offset }
  });
}

async function getLatest(env) {
  const result = await env.DB.prepare(`
    SELECT ${COLUMNS}
    FROM draw_results
    ORDER BY draw_date DESC, id DESC
    LIMIT 1
  `).first();

  return json({
    success: true,
    result: formatResult(result)
  });
}

async function getByDate(env, date) {
  const result = await env.DB.prepare(`
    SELECT ${COLUMNS}
    FROM draw_results
    WHERE draw_date = ?
    LIMIT 1
  `).bind(date).first();

  return json({
    success: true,
    result: formatResult(result)
  });
}

/* ADMIN RESULTS LIST */

async function adminList(env, url) {
  return getResults(env, url);
}

/* ADMIN PUBLISH / UPDATE */

async function saveResult(request, env, auth, id = null) {
  const body = await readBody(request);

  if (!body) {
    return json({
      success: false,
      message: "Invalid JSON request."
    }, 400);
  }

  let p;

  try {
    p = buildPayload(body);
  } catch (error) {
    return json({
      success: false,
      message: error.message
    }, 400);
  }

  try {
    if (id !== null) {
      const existing = await env.DB.prepare(`
        SELECT id FROM draw_results
        WHERE id = ?
        LIMIT 1
      `).bind(id).first();

      if (!existing) {
        return json({
          success: false,
          message: "Result not found."
        }, 404);
      }

      await env.DB.prepare(`
        UPDATE draw_results SET
          draw_number = ?,
          draw_date = ?,
          first_prize = ?,
          last_two = ?,
          front_three = ?,
          near_first = ?,
          adjacent_first = ?,
          last_three = ?,
          up_three = ?,
          triple_prize = ?,
          special_prize = ?,
          second_prize = ?,
          third_prize = ?,
          fourth_prize = ?,
          fifth_prize = ?,
          updated_by = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).bind(
        p.drawNumber,
        p.drawDate,
        p.firstPrize,
        p.lastTwo,
        JSON.stringify(p.firstThree),
        JSON.stringify(p.nearFirst),
        JSON.stringify(p.nearFirst),
        JSON.stringify(p.lastThree),
        JSON.stringify(p.upThree),
        JSON.stringify(p.triple),
        p.specialPrize,
        JSON.stringify(p.second),
        JSON.stringify(p.third),
        JSON.stringify(p.fourth),
        JSON.stringify(p.fifth),
        String(auth.user.id),
        id
      ).run();

    } else {
      await env.DB.prepare(`
        INSERT INTO draw_results (
          draw_number,
          draw_date,
          first_prize,
          last_two,
          front_three,
          near_first,
          adjacent_first,
          last_three,
          up_three,
          triple_prize,
          special_prize,
          second_prize,
          third_prize,
          fourth_prize,
          fifth_prize,
          updated_by
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)

        ON CONFLICT(draw_date) DO UPDATE SET
          draw_number = excluded.draw_number,
          first_prize = excluded.first_prize,
          last_two = excluded.last_two,
          front_three = excluded.front_three,
          near_first = excluded.near_first,
          adjacent_first = excluded.adjacent_first,
          last_three = excluded.last_three,
          up_three = excluded.up_three,
          triple_prize = excluded.triple_prize,
          special_prize = excluded.special_prize,
          second_prize = excluded.second_prize,
          third_prize = excluded.third_prize,
          fourth_prize = excluded.fourth_prize,
          fifth_prize = excluded.fifth_prize,
          updated_by = excluded.updated_by,
          updated_at = CURRENT_TIMESTAMP
      `).bind(
        p.drawNumber,
        p.drawDate,
        p.firstPrize,
        p.lastTwo,
        JSON.stringify(p.firstThree),
        JSON.stringify(p.nearFirst),
        JSON.stringify(p.nearFirst),
        JSON.stringify(p.lastThree),
        JSON.stringify(p.upThree),
        JSON.stringify(p.triple),
        p.specialPrize,
        JSON.stringify(p.second),
        JSON.stringify(p.third),
        JSON.stringify(p.fourth),
        JSON.stringify(p.fifth),
        String(auth.user.id)
      ).run();
    }

    const saved = await env.DB.prepare(`
      SELECT ${COLUMNS}
      FROM draw_results
      WHERE draw_date = ?
      LIMIT 1
    `).bind(p.drawDate).first();

    return json({
      success: true,
      message: id !== null
        ? "Thai result updated successfully."
        : "Thai result published successfully.",
      result: formatResult(saved)
    }, id !== null ? 200 : 201);

  } catch (error) {
    console.error("Thai result save error:", error);

    return json({
      success: false,
      message: "Unable to save result. Check the database migration and draw date."
    }, 500);
  }
}

/* MAIN ROUTER */

export async function handleResultsRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  const publicRoute =
    path === "/api/results" ||
    path === "/api/results/latest" ||
    path === "/api/results/demo" ||
    path === "/api/results/settings" ||
    /^\/api\/results\/date\/\d{4}-\d{2}-\d{2}$/.test(path);

  const adminRoute =
    path === "/api/admin/results" ||
    /^\/api\/admin\/results\/\d+$/.test(path);

  if (!publicRoute && !adminRoute) {
    return null;
  }

  if (!env?.DB) {
    return json({
      success: false,
      message: "D1 database binding DB is missing."
    }, 500);
  }

  try {

    /* PUBLIC */

    if (path === "/api/results" && method === "GET") {
      return await getResults(env, url);
    }

    if (path === "/api/results/latest" && method === "GET") {
      return await getLatest(env);
    }

    const dateMatch = path.match(
      /^\/api\/results\/date\/(\d{4}-\d{2}-\d{2})$/
    );

    if (dateMatch && method === "GET") {
      if (!validDate(dateMatch[1])) {
        return json({
          success: false,
          message: "Invalid draw date."
        }, 400);
      }

      return await getByDate(env, dateMatch[1]);
    }

    if (path === "/api/results/demo" && method === "GET") {
      const result = await env.DB.prepare(`
        SELECT id, game_name, result, created_at
        FROM demo_results
        ORDER BY id DESC
        LIMIT ?
      `).bind(limitOf(url.searchParams.get("limit"), 20)).all();

      return json({
        success: true,
        results: result.results || []
      });
    }

    if (path === "/api/results/settings" && method === "GET") {
      const settings = await env.DB.prepare(`
        SELECT draw_number, draw_at, updated_at
        FROM draw_settings
        WHERE id = 1
        LIMIT 1
      `).first();

      return json({
        success: true,
        settings: settings || null
      });
    }

    /* ADMIN */

    if (adminRoute) {
      const checked = await checkAdmin(request, env);

      if (checked.error) return checked.error;

      const auth = checked.auth;

      if (path === "/api/admin/results" && method === "GET") {
        return await adminList(env, url);
      }

      if (path === "/api/admin/results" && method === "POST") {
        return await saveResult(request, env, auth);
      }

      const match = path.match(
        /^\/api\/admin\/results\/(\d+)$/
      );

      if (match) {
        const id = Number(match[1]);

        if (!Number.isSafeInteger(id) || id < 1) {
          return json({
            success: false,
            message: "Invalid result ID."
          }, 400);
        }

        if (method === "PUT") {
          return await saveResult(request, env, auth, id);
        }

        if (method === "DELETE") {
          const deleted = await env.DB.prepare(`
            DELETE FROM draw_results
            WHERE id = ?
          `).bind(id).run();

          if (!deleted.meta?.changes) {
            return json({
              success: false,
              message: "Result not found."
            }, 404);
          }

          return json({
            success: true,
            message: "Result deleted successfully."
          });
        }
      }
    }

    return json({
      success: false,
      message: "Method not allowed."
    }, 405);

  } catch (error) {
    console.error("GLO 365 Results API:", error);

    return json({
      success: false,
      message: "Unable to process results request."
    }, 500);
  }
}
