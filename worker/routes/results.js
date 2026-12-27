
/**
 * GLO 365 - Thai Results API
 * Cloudflare Workers + D1
 *
 * Supports:
 * - Independent Near First and Adjacent First prizes
 * - Independent publish/unpublish for every prize
 * - Safe draft updates (all publication flags reset on save)
 * - Public API hides unpublished prize values
 */

import { authenticate } from "../middleware/auth.js";
import { requireAdminPermission } from "../middleware/permissions.js";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  }
});

const MAX_LIMIT = 100;

const PRIZES = {
  firstPrize: {
    column: "first_prize",
    published: "first_prize_published",
    type: "single",
    digits: 6,
    label: "First Prize"
  },
  nearFirst: {
    column: "near_first",
    published: "near_first_published",
    type: "list",
    digits: 6,
    max: 10,
    label: "Near First Prize"
  },
  adjacentFirst: {
    column: "adjacent_first",
    published: "adjacent_first_published",
    type: "list",
    digits: 6,
    max: 10,
    label: "Adjacent First Prize"
  },
  firstThree: {
    column: "front_three",
    published: "first_three_published",
    type: "list",
    digits: 3,
    max: 20,
    label: "First 3 Digits"
  },
  lastThree: {
    column: "last_three",
    published: "last_three_published",
    type: "list",
    digits: 3,
    max: 20,
    label: "Last 3 Digits"
  },
  lastTwo: {
    column: "last_two",
    published: "last_two_published",
    type: "single",
    digits: 2,
    label: "Last 2 Digits"
  },
  upThree: {
    column: "up_three",
    published: "up_three_published",
    type: "list",
    digits: 3,
    max: 20,
    label: "3 UP Digits"
  },
  triplePrize: {
    column: "triple_prize",
    published: "triple_prize_published",
    type: "list",
    digits: 3,
    max: 100,
    label: "Triple Digit Prize"
  },
  specialPrize: {
    column: "special_prize",
    published: "special_prize_published",
    type: "special",
    label: "Special Prize"
  },
  secondPrize: {
    column: "second_prize",
    published: "second_prize_published",
    type: "list",
    digits: 6,
    max: 100,
    label: "2nd Prize"
  },
  thirdPrize: {
    column: "third_prize",
    published: "third_prize_published",
    type: "list",
    digits: 6,
    max: 100,
    label: "3rd Prize"
  },
  fourthPrize: {
    column: "fourth_prize",
    published: "fourth_prize_published",
    type: "list",
    digits: 6,
    max: 100,
    label: "4th Prize"
  },
  fifthPrize: {
    column: "fifth_prize",
    published: "fifth_prize_published",
    type: "list",
    digits: 6,
    max: 100,
    label: "5th Prize"
  }
};

const COLUMNS = `
  id, draw_number, draw_date,
  first_prize, last_two, front_three,
  near_first, adjacent_first, last_three,
  up_three, triple_prize, special_prize,
  second_prize, third_prize, fourth_prize,
  fifth_prize,
  first_prize_published,
  near_first_published,
  adjacent_first_published,
  first_three_published,
  last_three_published,
  last_two_published,
  up_three_published,
  triple_prize_published,
  special_prize_published,
  second_prize_published,
  third_prize_published,
  fourth_prize_published,
  fifth_prize_published,
  published_at, updated_at, updated_by
`;

const RESET_PUBLICATION = `
  first_prize_published = 0,
  near_first_published = 0,
  adjacent_first_published = 0,
  first_three_published = 0,
  last_three_published = 0,
  last_two_published = 0,
  up_three_published = 0,
  triple_prize_published = 0,
  special_prize_published = 0,
  second_prize_published = 0,
  third_prize_published = 0,
  fourth_prize_published = 0,
  fifth_prize_published = 0
`;

function limitOf(value, fallback = 100) {
  const n = Number.parseInt(value ?? String(fallback), 10);

  return Number.isFinite(n)
    ? Math.min(Math.max(n, 1), MAX_LIMIT)
    : fallback;
}

function validDate(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) return false;

  const date = new Date(value + "T00:00:00Z");

  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value;
}

function pick(body, ...keys) {
  for (const key of keys) {
    if (body[key] !== undefined && body[key] !== null) {
      return body[key];
    }
  }

  return undefined;
}

function cleanText(value, max = 100) {
  return typeof value === "string"
    ? value.trim().slice(0, max)
    : "";
}

function parseSingle(value, digits, label) {
  if (value === undefined || value === null || value === "") {
    return "";
  }

  const result = String(value).trim();

  if (!new RegExp("^\\d{" + digits + "}$").test(result)) {
    throw new Error(
      label + " must contain exactly " + digits + " digits."
    );
  }

  return result;
}

function parseList(value, digits, label, max) {
  if (value === undefined || value === null || value === "") {
    return [];
  }

  let items = value;

  if (typeof items === "string") {
    const raw = items.trim();

    if (raw.startsWith("[")) {
      try {
        items = JSON.parse(raw);
      } catch {
        throw new Error(label + " has invalid JSON.");
      }
    } else {
      items = raw.split(/[,;\s]+/).filter(Boolean);
    }
  }

  if (!Array.isArray(items)) {
    items = [items];
  }

  if (items.length > max) {
    throw new Error(label + " contains too many values.");
  }

  const values = items.map(v => String(v).trim());

  if (values.some(v =>
    !new RegExp("^\\d{" + digits + "}$").test(v)
  )) {
    throw new Error(
      label + " must contain " + digits + " digit numbers."
    );
  }

  return values;
}

function parseSpecial(value) {
  const result = cleanText(value, 100);

  if (result && !/^\d{1,100}$/.test(result)) {
    throw new Error("Special Prize must contain digits only.");
  }

  return result;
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
  if (typeof value !== "string" || !value) return [];

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function valueFor(row, key, isPublic) {
  const prize = PRIZES[key];

  if (isPublic && Number(row[prize.published]) !== 1) {
    return prize.type === "list" ? [] : "";
  }

  if (prize.type === "list") {
    return safeArray(row[prize.column]);
  }

  return row[prize.column] ?? "";
}

function formatResult(row, isPublic = false) {
  if (!row) return null;

  const get = key => valueFor(row, key, isPublic);

  const first = get("firstPrize");
  const near = get("nearFirst");
  const adjacent = get("adjacentFirst");
  const firstThree = get("firstThree");
  const lastThree = get("lastThree");
  const lastTwo = get("lastTwo");
  const upThree = get("upThree");
  const triple = get("triplePrize");
  const special = get("specialPrize");
  const second = get("secondPrize");
  const third = get("thirdPrize");
  const fourth = get("fourthPrize");
  const fifth = get("fifthPrize");

  const result = {
    id: row.id,
    country: "THAI",

    drawNumber: row.draw_number || "",
    draw_number: row.draw_number || "",

    drawDate: row.draw_date,
    draw_date: row.draw_date,
    date: row.draw_date,

    firstPrize: first,
    first_prize: first,

    nearFirst: near,
    near_first: near,

    adjacentFirst: adjacent,
    adjacent_first: adjacent,

    firstThree,
    first_three: firstThree,
    frontThree: firstThree,
    front_three: firstThree,

    lastThree,
    last_three: lastThree,

    lastTwo,
    last_two: lastTwo,

    upThree,
    up_three: upThree,

    triplePrize: triple,
    triple_prize: triple,

    specialPrize: special,
    special_prize: special,

    secondPrize: second,
    second_prize: second,

    thirdPrize: third,
    third_prize: third,

    fourthPrize: fourth,
    fourth_prize: fourth,

    fifthPrize: fifth,
    fifth_prize: fifth,

    publishedAt: row.published_at,
    published_at: row.published_at,
    updatedAt: row.updated_at,
    updated_at: row.updated_at
  };

  if (!isPublic) {
    result.publication = {};

    for (const [key, prize] of Object.entries(PRIZES)) {
      result.publication[key] =
        Number(row[prize.published]) === 1;
    }
  }

  return result;
}

function buildPayload(body) {
  const drawDate = cleanText(
    pick(body, "drawDate", "draw_date", "date"),
    10
  );

  if (!validDate(drawDate)) {
    throw new Error("Valid Draw Date is required.");
  }

  return {
    drawDate,

    drawNumber: cleanText(
      pick(body, "drawNumber", "draw_number", "draw_no") ?? "",
      40
    ),

    firstPrize: parseSingle(
      pick(body, "firstPrize", "first_prize", "first"),
      6,
      "First Prize"
    ),

    lastTwo: parseSingle(
      pick(body, "lastTwo", "last_two"),
      2,
      "Last 2 Digits"
    ),

    firstThree: parseList(
      pick(body, "firstThree", "first_three", "frontThree", "front_three"),
      3,
      "First 3 Digits",
      20
    ),

    nearFirst: parseList(
      pick(body, "nearFirst", "near_first"),
      6,
      "Near First Prize",
      10
    ),

    adjacentFirst: parseList(
      pick(body, "adjacentFirst", "adjacent_first"),
      6,
      "Adjacent First Prize",
      10
    ),

    lastThree: parseList(
      pick(body, "lastThree", "last_three"),
      3,
      "Last 3 Digits",
      20
    ),

    upThree: parseList(
      pick(body, "upThree", "up_three", "threeUp", "three_up"),
      3,
      "3 UP Digits",
      20
    ),

    triple: parseList(
      pick(body, "triplePrize", "triple_prize", "triple"),
      3,
      "Triple Digit Prize",
      100
    ),

    specialPrize: parseSpecial(
      pick(body, "specialPrize", "special_prize", "special")
    ),

    second: parseList(
      pick(body, "secondPrize", "second_prize", "second"),
      6,
      "2nd Prize",
      100
    ),

    third: parseList(
      pick(body, "thirdPrize", "third_prize", "third"),
      6,
      "3rd Prize",
      100
    ),

    fourth: parseList(
      pick(body, "fourthPrize", "fourth_prize", "fourth"),
      6,
      "4th Prize",
      100
    ),

    fifth: parseList(
      pick(body, "fifthPrize", "fifth_prize", "fifth"),
      6,
      "5th Prize",
      100
    )
  };
}

function payloadValues(p, userId) {
  return [
    p.drawNumber,
    p.drawDate,
    p.firstPrize,
    p.lastTwo,
    JSON.stringify(p.firstThree),
    JSON.stringify(p.nearFirst),
    JSON.stringify(p.adjacentFirst),
    JSON.stringify(p.lastThree),
    JSON.stringify(p.upThree),
    JSON.stringify(p.triple),
    p.specialPrize,
    JSON.stringify(p.second),
    JSON.stringify(p.third),
    JSON.stringify(p.fourth),
    JSON.stringify(p.fifth),
    userId
  ];
}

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

const PUBLISHED_WHERE = `
  first_prize_published = 1
  OR near_first_published = 1
  OR adjacent_first_published = 1
  OR first_three_published = 1
  OR last_three_published = 1
  OR last_two_published = 1
  OR up_three_published = 1
  OR triple_prize_published = 1
  OR special_prize_published = 1
  OR second_prize_published = 1
  OR third_prize_published = 1
  OR fourth_prize_published = 1
  OR fifth_prize_published = 1
`;

async function publicList(env, url) {
  const limit = limitOf(url.searchParams.get("limit"));
  const offset = Math.max(
    0,
    Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
  );

  const rows = await env.DB.prepare(`
    SELECT ${COLUMNS}
    FROM draw_results
    WHERE ${PUBLISHED_WHERE}
    ORDER BY draw_date DESC, id DESC
    LIMIT ? OFFSET ?
  `).bind(limit, offset).all();

  return json({
    success: true,
    results: (rows.results || []).map(row => formatResult(row, true)),
    pagination: { limit, offset }
  });
}

async function adminList(env, url) {
  const limit = limitOf(url.searchParams.get("limit"));
  const offset = Math.max(
    0,
    Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
  );

  const rows = await env.DB.prepare(`
    SELECT ${COLUMNS}
    FROM draw_results
    ORDER BY draw_date DESC, id DESC
    LIMIT ? OFFSET ?
  `).bind(limit, offset).all();

  return json({
    success: true,
    results: (rows.results || []).map(row => formatResult(row, false)),
    pagination: { limit, offset }
  });
}

async function getLatest(env) {
  const row = await env.DB.prepare(`
    SELECT ${COLUMNS}
    FROM draw_results
    WHERE ${PUBLISHED_WHERE}
    ORDER BY draw_date DESC, id DESC
    LIMIT 1
  `).first();

  return json({
    success: true,
    result: formatResult(row, true)
  });
}

async function getByDate(env, date) {
  const row = await env.DB.prepare(`
    SELECT ${COLUMNS}
    FROM draw_results
    WHERE draw_date = ?
    LIMIT 1
  `).bind(date).first();

  if (!row) {
    return json({ success: true, result: null });
  }

  const hasPublishedPrize = Object.values(PRIZES).some(
    prize => Number(row[prize.published]) === 1
  );

  return json({
    success: true,
    result: hasPublishedPrize ? formatResult(row, true) : null
  });
}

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

  const values = payloadValues(p, String(auth.user.id));

  try {
    if (id !== null) {
      const existing = await env.DB.prepare(`
        SELECT id
        FROM draw_results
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
          updated_at = CURRENT_TIMESTAMP,
          ${RESET_PUBLICATION}
        WHERE id = ?
      `).bind(
        ...values,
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
          updated_at = CURRENT_TIMESTAMP,
          ${RESET_PUBLICATION}
      `).bind(...values).run();
    }

    const saved = await env.DB.prepare(`
      SELECT ${COLUMNS}
      FROM draw_results
      WHERE draw_date = ?
      LIMIT 1
    `).bind(p.drawDate).first();

    return json({
      success: true,
      message: "Thai result saved as draft. Publish prizes separately.",
      result: formatResult(saved, false)
    }, id === null ? 201 : 200);

  } catch (error) {
    console.error("Thai result save error:", error);

    return json({
      success: false,
      message: "Unable to save result. Check database schema and draw date."
    }, 500);
  }
}

async function setPrizePublication(env, auth, id, prizeKey, published) {
  const prize = PRIZES[prizeKey];

  if (!prize) {
    return json({
      success: false,
      message: "Unknown prize key."
    }, 400);
  }

  const row = await env.DB.prepare(`
    SELECT id, ${prize.column} AS prize_value
    FROM draw_results
    WHERE id = ?
    LIMIT 1
  `).bind(id).first();

  if (!row) {
    return json({
      success: false,
      message: "Result not found."
    }, 404);
  }

  const empty = prize.type === "list"
    ? safeArray(row.prize_value).length === 0
    : String(row.prize_value ?? "").trim() === "";

  if (published && empty) {
    return json({
      success: false,
      message: prize.label + " has no value to publish."
    }, 400);
  }

  await env.DB.prepare(`
    UPDATE draw_results
    SET ${prize.published} = ?,
        updated_by = ?,
        updated_at = CURRENT_TIMESTAMP,
        published_at = CASE
          WHEN ? = 1 THEN CURRENT_TIMESTAMP
          ELSE published_at
        END
    WHERE id = ?
  `).bind(
    published ? 1 : 0,
    String(auth.user.id),
    published ? 1 : 0,
    id
  ).run();

  const updated = await env.DB.prepare(`
    SELECT ${COLUMNS}
    FROM draw_results
    WHERE id = ?
    LIMIT 1
  `).bind(id).first();

  return json({
    success: true,
    message: published
      ? prize.label + " published."
      : prize.label + " unpublished.",
    result: formatResult(updated, false)
  });
}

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
    /^\/api\/admin\/results\/\d+$/.test(path) ||
    /^\/api\/admin\/results\/\d+\/prizes\/[A-Za-z]+$/.test(path);

  if (!publicRoute && !adminRoute) return null;

  if (!env?.DB) {
    return json({
      success: false,
      message: "D1 database binding DB is missing."
    }, 500);
  }

  try {
    if (path === "/api/results" && method === "GET") {
      return await publicList(env, url);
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

      const prizeMatch = path.match(
        /^\/api\/admin\/results\/(\d+)\/prizes\/([A-Za-z]+)$/
      );

      if (prizeMatch && method === "PATCH") {
        const id = Number(prizeMatch[1]);

        if (!Number.isSafeInteger(id) || id < 1) {
          return json({
            success: false,
            message: "Invalid result ID."
          }, 400);
        }

        const body = await readBody(request);

        if (!body || typeof body.published !== "boolean") {
          return json({
            success: false,
            message: "published must be true or false."
          }, 400);
        }

        return await setPrizePublication(
          env,
          auth,
          id,
          prizeMatch[2],
          body.published
        );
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
