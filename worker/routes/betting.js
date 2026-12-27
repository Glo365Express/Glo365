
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
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return false;
  }

  const date = new Date(`${value}T00:00:00.000Z`);

  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value;
}

function validIntegerAmount(value) {
  return Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 1000000;
}

function validateTwoDRows(inputRows) {
  if (
    !Array.isArray(inputRows) ||
    inputRows.length < 1 ||
    inputRows.length > 50
  ) {
    return {
      valid: false,
      message: "Select between 1 and 50 numbers."
    };
  }

  const rows = [];
  const usedNumbers = new Set();
  let total = 0;

  for (const item of inputRows) {
    if (!item || typeof item !== "object") {
      return {
        valid: false,
        message: "Invalid 2D selection."
      };
    }

    const number = String(item.number ?? "").trim();
    const straight = Number(item.straight ?? 0);
    const rumble = Number(item.rumble ?? 0);

    if (!/^\d{2}$/.test(number)) {
      return {
        valid: false,
        message: "Each 2D number must contain exactly two digits."
      };
    }

    if (usedNumbers.has(number)) {
      return {
        valid: false,
        message: `Duplicate number: ${number}.`
      };
    }

    if (
      !validIntegerAmount(straight) ||
      !validIntegerAmount(rumble)
    ) {
      return {
        valid: false,
        message: "Straight and Rumble amounts must be whole numbers."
      };
    }

    if (straight === 0 && rumble === 0) {
      return {
        valid: false,
        message: `Enter Straight or Rumble amount for ${number}.`
      };
    }

    total += straight + rumble;

    if (!Number.isSafeInteger(total) || total > 1000000) {
      return {
        valid: false,
        message: "Total bet amount cannot exceed 1,000,000 points."
      };
    }

    usedNumbers.add(number);

    rows.push({
      number,
      straight,
      rumble
    });
  }

  return {
    valid: true,
    rows,
    total
  };
}

/* PARSE SAVED BET ROWS */

function parseRows(value) {
  if (Array.isArray(value)) {
    return value;
  }

  if (typeof value !== "string" || !value.trim()) {
    return [];
  }

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/* NORMALIZE SINGLE / 2D BET */

function normalizeStandardBet(bet) {
  const amount = Number(bet.amount || 0);
  const rows = parseRows(bet.details_json);

  return {
    id: `BET-${bet.id}`,
    source_id: bet.id,
    game_name: bet.game_name,
    selection: bet.selection,
    rows,
    amount,
    total_amount: amount,
    discount_amount: 0,
    payable_amount: amount,
    status: bet.status,
    draw_date: bet.draw_date,
    created_at: bet.created_at
  };
}

/* NORMALIZE 3 UP / 6 UP BET */

function normalizeUpBet(bet, gameName, prefix) {
  const rows = parseRows(bet.rows_json);

  const totalAmount = Number(bet.total_amount || 0);
  const discountAmount = Number(bet.discount_amount || 0);
  const payableAmount = Number(bet.payable_amount || 0);

  return {
    id: `${prefix}-${bet.id}`,
    source_id: bet.id,
    game_name: gameName,
    selection: rows.map(row => String(row.number ?? "")).join(","),
    rows,
    draw_number: bet.draw_number,
    amount: payableAmount,
    total_amount: totalAmount,
    discount_percent: Number(bet.discount_percent || 0),
    discount_amount: discountAmount,
    payable_amount: payableAmount,
    status: bet.status,
    draw_date: bet.draw_date,
    created_at: bet.created_at
  };
}

/* ==========================================
   BETTING ROUTES
========================================== */

export async function handleBettingRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (!path.startsWith("/api/betting")) {
    return null;
  }

  const auth = await authenticate(request, env);

  if (!auth?.user) {
    return json({
      success: false,
      message: "Authentication required."
    }, 401);
  }

  const userId = auth.user.id;

  /* ======================================
     GET /api/betting
     ALL GAME HISTORY
     Single + 2D + 3 UP + 6 UP
  ====================================== */

  if (path === "/api/betting" && method === "GET") {
    const limitValue = Number.parseInt(
      url.searchParams.get("limit") || "20",
      10
    );

    const limit = Number.isFinite(limitValue)
      ? Math.min(Math.max(limitValue, 1), 100)
      : 20;

    const offsetValue = Number.parseInt(
      url.searchParams.get("offset") || "0",
      10
    );

    const offset = Number.isFinite(offsetValue)
      ? Math.min(Math.max(offsetValue, 0), 10000)
      : 0;

    /*
     * Fetch enough records from every table
     * to produce a correctly sorted combined page.
     */
    const fetchLimit = Math.min(limit + offset, 10000);

    try {
      const [
        user,
        standardResult,
        threeUpResult,
        sixUpResult
      ] = await Promise.all([

        env.DB.prepare(`
          SELECT balance
          FROM users
          WHERE id = ?
          LIMIT 1
        `).bind(userId).first(),

        env.DB.prepare(`
          SELECT
            id,
            game_name,
            selection,
            details_json,
            amount,
            status,
            draw_date,
            created_at
          FROM demo_bets
          WHERE user_id = ?
          ORDER BY created_at DESC, id DESC
          LIMIT ?
        `).bind(userId, fetchLimit).all(),

        env.DB.prepare(`
          SELECT
            id,
            draw_number,
            rows_json,
            total_amount,
            discount_percent,
            discount_amount,
            payable_amount,
            status,
            draw_date,
            created_at
          FROM demo_3up_bets
          WHERE user_id = ?
          ORDER BY created_at DESC, id DESC
          LIMIT ?
        `).bind(userId, fetchLimit).all(),

        env.DB.prepare(`
          SELECT
            id,
            draw_number,
            rows_json,
            total_amount,
            discount_percent,
            discount_amount,
            payable_amount,
            status,
            draw_date,
            created_at
          FROM demo_6up_bets
          WHERE user_id = ?
          ORDER BY created_at DESC, id DESC
          LIMIT ?
        `).bind(userId, fetchLimit).all()

      ]);

      if (!user) {
        return json({
          success: false,
          message: "User account not found."
        }, 404);
      }

      const standardBets = (
        standardResult.results || []
      ).map(normalizeStandardBet);

      const threeUpBets = (
        threeUpResult.results || []
      ).map(bet =>
        normalizeUpBet(bet, "3 UP", "3UP")
      );

      const sixUpBets = (
        sixUpResult.results || []
      ).map(bet =>
        normalizeUpBet(bet, "6 UP", "6UP")
      );

      const allBets = [
        ...standardBets,
        ...threeUpBets,
        ...sixUpBets
      ];

      allBets.sort((a, b) => {
        const timeA = new Date(a.created_at || 0).getTime();
        const timeB = new Date(b.created_at || 0).getTime();

        if (timeB !== timeA) {
          return timeB - timeA;
        }

        return String(b.id).localeCompare(String(a.id));
      });

      const pageBets = allBets.slice(
        offset,
        offset + limit
      );

      return json({
        success: true,
        balance: user.balance,
        bets: pageBets,
        pagination: {
          limit,
          offset,
          total_loaded: allBets.length,
          has_more: allBets.length > offset + limit
        }
      });

    } catch (error) {
      console.error("Bet history error:", error);

      return json({
        success: false,
        message: "Unable to load betting history."
      }, 500);
    }
  }

  /* ======================================
     POST /api/betting
     SINGLE AND 2D BETTING
  ====================================== */

  if (path === "/api/betting" && method === "POST") {
    const body = await readBody(request);

    if (!body) {
      return json({
        success: false,
        message: "Invalid request body."
      }, 400);
    }

    const gameName = String(
      body.game_name || ""
    ).trim();

    const drawDate = String(
      body.draw_date || ""
    ).trim();

    const allowedGames = ["Single", "2D"];

    if (!allowedGames.includes(gameName)) {
      return json({
        success: false,
        message: "Only Single and 2D betting are supported."
      }, 400);
    }

    if (!validDate(drawDate)) {
      return json({
        success: false,
        message: "A valid draw date is required."
      }, 400);
    }

    let selection = "";
    let amount = Number(body.amount);
    let detailsJson = "[]";

    /* 2D: STRAIGHT AND RUMBLE */

    if (gameName === "2D") {
      const validation = validateTwoDRows(body.rows);

      if (!validation.valid) {
        return json({
          success: false,
          message: validation.message
        }, 400);
      }

      if (
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        amount > 1000000
      ) {
        return json({
          success: false,
          message: "Invalid total bet amount."
        }, 400);
      }

      if (amount !== validation.total) {
        return json({
          success: false,
          message: "Total amount does not match the selected bets.",
          expected_amount: validation.total
        }, 400);
      }

      selection = validation.rows
        .map(row => row.number)
        .join(",");

      detailsJson = JSON.stringify(validation.rows);

    } else {

      /* SINGLE */

      selection = String(
        body.selection || ""
      ).trim();

      amount = Number(body.amount);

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

      if (Number(user.balance) < amount) {
        return json({
          success: false,
          message: "Insufficient demo points.",
          balance: user.balance
        }, 400);
      }

      /* VERIFY DRAW SCHEDULE */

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

      const drawTime = new Date(
        settings.draw_at
      ).getTime();

      if (!Number.isFinite(drawTime)) {
        return json({
          success: false,
          message: "Invalid draw schedule."
        }, 500);
      }

      const lockTime = drawTime - 60 * 60 * 1000;

      if (Date.now() >= lockTime) {
        return json({
          success: false,
          message: "Betting is closed for this draw."
        }, 400);
      }

      const configuredDate = new Date(drawTime)
        .toISOString()
        .slice(0, 10);

      if (configuredDate !== drawDate) {
        return json({
          success: false,
          message: "Selected draw date does not match the active draw."
        }, 400);
      }

      /* ATOMIC D1 BATCH */

      const results = await env.DB.batch([
        env.DB.prepare(`
          UPDATE users
          SET
            balance = balance - ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
            AND status = 'active'
            AND balance >= ?
        `).bind(
          amount,
          userId,
          amount
        ),

        env.DB.prepare(`
          INSERT INTO demo_bets (
            user_id,
            game_name,
            selection,
            details_json,
            amount,
            status,
            draw_date
          )
          SELECT
            ?,
            ?,
            ?,
            ?,
            ?,
            'pending',
            ?
          WHERE changes() > 0
        `).bind(
          userId,
          gameName,
          selection,
          detailsJson,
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

      const deducted = Number(
        results?.[0]?.meta?.changes || 0
      );

      const inserted = Number(
        results?.[1]?.meta?.changes || 0
      );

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
        details: gameName === "2D"
          ? JSON.parse(detailsJson)
          : [],
        amount,
        draw_date: drawDate,
        balance: updatedUser?.balance ?? null
      }, 201);

    } catch (error) {
      console.error("Place bet error:", error);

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
