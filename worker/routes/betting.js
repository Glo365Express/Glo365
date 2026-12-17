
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

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value;
}

export async function handleBettingRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (!path.startsWith("/api/betting")) return null;

  const auth = await authenticate(request, env);

  if (!auth?.user) {
    return json({
      success: false,
      message: "Authentication required."
    }, 401);
  }

  const userId = auth.user.id;

  // GET /api/betting
  // User's own betting history
  if (path === "/api/betting" && method === "GET") {
    const limitValue = Number.parseInt(
      url.searchParams.get("limit") || "20", 10
    );
    const limit = Number.isFinite(limitValue)
      ? Math.min(Math.max(limitValue, 1), 100)
      : 20;

    const offsetValue = Number.parseInt(
      url.searchParams.get("offset") || "0", 10
    );
    const offset = Number.isFinite(offsetValue)
      ? Math.max(offsetValue, 0)
      : 0;

    try {
      const [user, bets] = await Promise.all([
        env.DB.prepare(`
          SELECT balance
          FROM users
          WHERE id = ?
        `).bind(userId).first(),

        env.DB.prepare(`
          SELECT
            id,
            game_name,
            selection,
            amount,
            status,
            draw_date,
            created_at
          FROM demo_bets
          WHERE user_id = ?
          ORDER BY id DESC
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
        bets: bets.results || [],
        pagination: { limit, offset }
      });

    } catch {
      return json({
        success: false,
        message: "Unable to load betting history."
      }, 500);
    }
  }

  // POST /api/betting
  // Single and 2D demo betting
  if (path === "/api/betting" && method === "POST") {
    const body = await readBody(request);

    if (!body) {
      return json({
        success: false,
        message: "Invalid request body."
      }, 400);
    }

    const gameName = String(body.game_name || "").trim();
    const selection = String(body.selection || "").trim();
    const amount = Number(body.amount);
    const drawDate = String(body.draw_date || "").trim();

    const allowedGames = ["Single", "2D"];

    if (!allowedGames.includes(gameName)) {
      return json({
        success: false,
        message: "Only Single and 2D betting are supported by this endpoint."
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

    if (
      selection.length < 1 ||
      selection.length > 50 ||
      !/^[0-9,\s-]+$/.test(selection)
    ) {
      return json({
        success: false,
        message: "Invalid number selection."
      }, 400);
    }

    if (!validDate(drawDate)) {
      return json({
        success: false,
        message: "A valid draw date is required."
      }, 400);
    }

    try {
      const user = await env.DB.prepare(`
        SELECT balance, status
        FROM users
        WHERE id = ?
      `).bind(userId).first();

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

      if (user.balance < amount) {
        return json({
          success: false,
          message: "Insufficient demo points.",
          balance: user.balance
        }, 400);
      }

      // Verify draw schedule and one-hour closing rule.
      const settings = await env.DB.prepare(`
        SELECT draw_at
        FROM draw_settings
        WHERE id = 1
      `).first();

      if (!settings?.draw_at) {
        return json({
          success: false,
          message: "Draw schedule is not configured."
        }, 400);
      }

      const drawTime = new Date(settings.draw_at).getTime();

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

      // Ensure requested date matches the configured draw date.
      const configuredDate = new Date(drawTime)
        .toISOString()
        .slice(0, 10);

      if (configuredDate !== drawDate) {
        return json({
          success: false,
          message: "Selected draw date does not match the active draw."
        }, 400);
      }

      // D1 batch runs statements atomically.
      // If balance deduction fails, no bet or ledger entry is inserted.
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
          INSERT INTO demo_bets (
            user_id,
            game_name,
            selection,
            amount,
            status,
            draw_date
          )
          SELECT ?, ?, ?, ?, 'pending', ?
          WHERE changes() > 0
        `).bind(
          userId,
          gameName,
          selection,
          amount,
          drawDate
        ),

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
            'demo_bet',
            ?,
            'DEMO',
            ?,
            ?
          WHERE changes() > 0
        `).bind(
          userId,
          -amount,
          `${gameName} demo bet`,
          `BET-${userId}-${crypto.randomUUID()}`
        )
      ]);

      const deducted = Number(results?.[0]?.meta?.changes || 0);
      const inserted = Number(results?.[1]?.meta?.changes || 0);

      if (deducted !== 1 || inserted !== 1) {
        return json({
          success: false,
          message: "Bet could not be placed. Please check your balance and try again."
        }, 400);
      }

      const updatedUser = await env.DB.prepare(`
        SELECT balance
        FROM users
        WHERE id = ?
      `).bind(userId).first();

      return json({
        success: true,
        message: "Demo bet placed successfully.",
        game_name: gameName,
        selection,
        amount,
        draw_date: drawDate,
        balance: updatedUser?.balance ?? null
      }, 201);

    } catch {
      return json({
        success: false,
        message: "Unable to place bet. Please try again."
      }, 500);
    }
  }

  return json({
    success: false,
    message: "Betting route not found."
  }, 404);
}
