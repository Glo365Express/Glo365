
import { authenticate } from "../middleware/auth.js";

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

function getLimit(value) {
  const n = Number.parseInt(value || "20", 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), 100) : 20;
}

export async function handleMillionaireRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (!path.startsWith("/api/millionaire")) return null;

  const auth = await authenticate(request, env);

  if (!auth?.user) {
    return json({
      success: false,
      message: "Authentication required."
    }, 401);
  }

  const userId = auth.user.id;

  // GET /api/millionaire/draws
  if (path === "/api/millionaire/draws" && method === "GET") {
    try {
      const result = await env.DB.prepare(`
        SELECT
          id,
          draw_date,
          draw_number,
          draw_at,
          CASE
            WHEN result IS NULL THEN 'pending'
            ELSE 'published'
          END AS result_status,
          published_at
        FROM millionaire_draws
        ORDER BY draw_at DESC
        LIMIT 100
      `).all();

      return json({
        success: true,
        draws: result.results || []
      });
    } catch {
      return json({
        success: false,
        message: "Unable to load Millionaire draws."
      }, 500);
    }
  }

  // GET /api/millionaire/bets
  if (path === "/api/millionaire/bets" && method === "GET") {
    const limit = getLimit(url.searchParams.get("limit"));
    const offset = Math.max(
      0,
      Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
    );

    try {
      const [user, result] = await Promise.all([
        env.DB.prepare(`
          SELECT balance
          FROM users
          WHERE id = ?
        `).bind(userId).first(),

        env.DB.prepare(`
          SELECT
            b.id,
            b.draw_id,
            d.draw_number,
            d.draw_date,
            b.selection,
            b.amount,
            b.status,
            b.created_at
          FROM millionaire_bets b
          JOIN millionaire_draws d ON d.id = b.draw_id
          WHERE b.user_id = ?
          ORDER BY b.id DESC
          LIMIT ? OFFSET ?
        `).bind(userId, limit, offset).all()
      ]);

      if (!user) {
        return json({
          success: false,
          message: "User account not found."
        }, 404);
      }

      return json({
        success: true,
        balance: user.balance,
        bets: result.results || [],
        pagination: { limit, offset }
      });
    } catch {
      return json({
        success: false,
        message: "Unable to load Millionaire betting history."
      }, 500);
    }
  }

  // POST /api/millionaire/bet
  if (path === "/api/millionaire/bet" && method === "POST") {
    const body = await readBody(request);

    if (!body) {
      return json({
        success: false,
        message: "Invalid request body."
      }, 400);
    }

    const drawId = Number(body.draw_id);
    const selection = String(body.selection ?? "").trim();
    const amount = Number(body.amount);

    if (!Number.isSafeInteger(drawId) || drawId <= 0) {
      return json({
        success: false,
        message: "Select a valid draw."
      }, 400);
    }

    if (!/^\d{3}$/.test(selection)) {
      return json({
        success: false,
        message: "Selection must contain exactly three digits."
      }, 400);
    }

    if (
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      amount > 1000000
    ) {
      return json({
        success: false,
        message: "Invalid bet amount."
      }, 400);
    }

    try {
      const [user, draw] = await Promise.all([
        env.DB.prepare(`
          SELECT balance, status
          FROM users
          WHERE id = ?
        `).bind(userId).first(),

        env.DB.prepare(`
          SELECT id, draw_at, result
          FROM millionaire_draws
          WHERE id = ?
        `).bind(drawId).first()
      ]);

      if (!user) {
        return json({
          success: false,
          message: "User account not found."
        }, 404);
      }

      if (user.status !== "active") {
        return json({
          success: false,
          message: "Your account is not active."
        }, 403);
      }

      if (!draw) {
        return json({
          success: false,
          message: "Draw not found."
        }, 404);
      }

      if (draw.result !== null) {
        return json({
          success: false,
          message: "This draw has already published its result."
        }, 400);
      }

      const drawTime = new Date(draw.draw_at).getTime();

      if (!Number.isFinite(drawTime)) {
        return json({
          success: false,
          message: "Invalid draw schedule."
        }, 500);
      }

      if (Date.now() >= drawTime - 60 * 60 * 1000) {
        return json({
          success: false,
          message: "Betting is closed for this draw."
        }, 400);
      }

      if (user.balance < amount) {
        return json({
          success: false,
          message: "Insufficient demo points.",
          balance: user.balance
        }, 400);
      }

      const reference = `MILL-${userId}-${crypto.randomUUID()}`;

      const results = await env.DB.batch([
        env.DB.prepare(`
          UPDATE users
          SET balance = balance - ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
            AND status = 'active'
            AND balance >= ?
        `).bind(amount, userId, amount),

        env.DB.prepare(`
          INSERT INTO millionaire_bets (
            user_id,
            draw_id,
            selection,
            amount,
            status
          )
          SELECT ?, ?, ?, ?, 'pending'
          WHERE changes() > 0
        `).bind(userId, drawId, selection, amount),

        env.DB.prepare(`
          INSERT INTO wallet_transactions (
            user_id,
            type,
            amount,
            currency,
            description,
            reference
          )
          SELECT
            ?,
            'millionaire_bet',
            ?,
            'DEMO',
            'Millionaire demo bet',
            ?
          WHERE changes() > 0
        `).bind(userId, -amount, reference)
      ]);

      const deducted = Number(results?.[0]?.meta?.changes || 0);
      const inserted = Number(results?.[1]?.meta?.changes || 0);

      if (deducted !== 1 || inserted !== 1) {
        return json({
          success: false,
          message: "Bet could not be placed. Please try again."
        }, 400);
      }

      const updatedUser = await env.DB.prepare(`
        SELECT balance
        FROM users
        WHERE id = ?
      `).bind(userId).first();

      return json({
        success: true,
        message: "Millionaire demo bet placed successfully.",
        draw_id: drawId,
        selection,
        amount,
        balance: updatedUser?.balance ?? null
      }, 201);

    } catch {
      return json({
        success: false,
        message: "Unable to place Millionaire bet."
      }, 500);
    }
  }

  return json({
    success: false,
    message: "Millionaire route not found."
  }, 404);
}
