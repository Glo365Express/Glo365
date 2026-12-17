
/**
 * GLO 365
 * 6 UP Demo Betting Routes
 * Cloudflare Workers + D1
 *
 * GET  /api/public/6up-settings
 * POST /api/demo/6up/bets
 *
 * Frontend payload:
 * {
 *   "rows": [
 *     { "number": "123456", "straight": 10, "rumble": 5 }
 *   ]
 * }
 */

import {
  authenticate,
  requireAuth
} from "../middleware/auth.js";

import {
  apiError,
  apiSuccess,
  jsonResponse,
  readJson
} from "../utils/helpers.js";

const MAX_ROWS = 50;
const MAX_BET_AMOUNT = 100000;
const DEFAULT_LOCK_MINUTES = 45;

function getDhakaDate(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);

  const values = Object.fromEntries(
    parts
      .filter(part => part.type !== "literal")
      .map(part => [part.type, part.value])
  );

  return `${values.year}-${values.month}-${values.day}`;
}

function validAmount(value) {
  const amount = Number(value);

  if (
    !Number.isFinite(amount) ||
    amount < 0 ||
    amount > MAX_BET_AMOUNT ||
    Math.round(amount * 100) !== amount * 100
  ) {
    return null;
  }

  return Math.round(amount * 100) / 100;
}

function normalizeRows(rows) {
  if (!Array.isArray(rows)) {
    return {
      error: "Bet rows must be an array."
    };
  }

  if (rows.length < 1 || rows.length > MAX_ROWS) {
    return {
      error: `You can submit between 1 and ${MAX_ROWS} rows.`
    };
  }

  const normalized = [];
  let total = 0;

  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];

    if (!row || typeof row !== "object" || Array.isArray(row)) {
      return {
        error: `Row ${index + 1} is invalid.`
      };
    }

    const number = String(row.number ?? "").trim();

    if (!/^\d{6}$/.test(number)) {
      return {
        error: `Row ${index + 1}: number must contain exactly 6 digits.`
      };
    }

    const straight = validAmount(row.straight ?? 0);
    const rumble = validAmount(row.rumble ?? 0);

    if (straight === null || rumble === null) {
      return {
        error: `Row ${index + 1}: invalid amount.`
      };
    }

    if (straight === 0 && rumble === 0) {
      return {
        error: `Row ${index + 1}: enter a Straight or Rumble amount.`
      };
    }

    total += straight + rumble;

    if (total > MAX_BET_AMOUNT) {
      return {
        error: "Total amount cannot exceed 100000 demo points."
      };
    }

    normalized.push({
      number,
      straight,
      rumble
    });
  }

  total = Math.round(total * 100) / 100;

  return {
    rows: normalized,
    total
  };
}

async function getSixUpSettings(env) {
  const settings = await env.DB.prepare(`
    SELECT discount_percent
    FROM demo_6up_settings
    WHERE id = 1
    LIMIT 1
  `).first();

  const draw = await env.DB.prepare(`
    SELECT draw_number, draw_at
    FROM draw_settings
    WHERE id = 1
    LIMIT 1
  `).first();

  const configuredDiscount = Number(
    settings?.discount_percent ?? 0
  );

  const discountPercent = Math.min(
    100,
    Math.max(
      0,
      Number.isFinite(configuredDiscount)
        ? configuredDiscount
        : 0
    )
  );

  const drawAt = draw?.draw_at || null;
  const drawTimestamp = drawAt
    ? new Date(drawAt).getTime()
    : NaN;

  const validDraw = Number.isFinite(drawTimestamp);

  return {
    is_demo: true,
    discount_percent: discountPercent,
    lock_minutes: DEFAULT_LOCK_MINUTES,
    betting_locked: !validDraw,
    drawSettings: {
      draw_number: draw?.draw_number || "",
      draw_at: validDraw ? drawAt : null
    }
  };
}

async function handlePublicSettings(env) {
  try {
    const settings = await getSixUpSettings(env);

    return jsonResponse(
      apiSuccess(settings)
    );
  } catch (error) {
    console.error("6UP settings error:", error);

    return jsonResponse(
      apiError("Could not load 6 UP settings.", 500),
      500
    );
  }
}

async function handlePlaceBet(request, env) {
  const auth = await authenticate(request, env);
  const denied = requireAuth(auth);

  if (denied) {
    return jsonResponse(denied, 401);
  }

  if (auth.user.status !== "active") {
    return jsonResponse(
      apiError("Your account is not active.", 403),
      403
    );
  }

  const body = await readJson(request);

  if (!body) {
    return jsonResponse(
      apiError("Invalid JSON request body."),
      400
    );
  }

  const normalized = normalizeRows(body.rows);

  if (normalized.error) {
    return jsonResponse(
      apiError(normalized.error),
      400
    );
  }

  const { rows, total } = normalized;

  try {
    const settings = await getSixUpSettings(env);

    if (
      settings.betting_locked ||
      !settings.drawSettings.draw_at
    ) {
      return jsonResponse(
        apiError(
          "Betting is unavailable. The draw schedule is not configured.",
          403
        ),
        403
      );
    }

    const drawTimestamp = new Date(
      settings.drawSettings.draw_at
    ).getTime();

    const remaining = drawTimestamp - Date.now();
    const cutoff = settings.lock_minutes * 60 * 1000;

    if (
      !Number.isFinite(drawTimestamp) ||
      remaining <= cutoff
    ) {
      return jsonResponse(
        apiError("6 UP betting is closed for this draw.", 403),
        403
      );
    }

    const discountPercent = settings.discount_percent;

    const discountAmount = Math.round(
      total * discountPercent
    ) / 100;

    const payableAmount = Math.round(
      (total - discountAmount) * 100
    ) / 100;

    if (
      !Number.isFinite(payableAmount) ||
      payableAmount <= 0
    ) {
      return jsonResponse(
        apiError("The payable amount must be greater than zero."),
        400
      );
    }

    const userId = Number(auth.user.id);

    if (!Number.isSafeInteger(userId) || userId <= 0) {
      return jsonResponse(
        apiError("Invalid authenticated user."),
        401
      );
    }

    const currentUser = await env.DB.prepare(`
      SELECT id, balance, status
      FROM users
      WHERE id = ?
      LIMIT 1
    `).bind(userId).first();

    if (!currentUser || currentUser.status !== "active") {
      return jsonResponse(
        apiError("User account was not found or is inactive."),
        403
      );
    }

    if (Number(currentUser.balance) < payableAmount) {
      return jsonResponse(
        apiError("Insufficient demo points.", 400, {
          balance: Number(currentUser.balance)
        }),
        400
      );
    }

    const drawDate = getDhakaDate(
      new Date(drawTimestamp)
    );

    const reference = `6UP-${crypto.randomUUID()}`;
    const rowsJson = JSON.stringify(rows);

    /*
     * D1 batch executes statements atomically.
     *
     * 1. Deduct points only if balance is sufficient.
     * 2. Insert the bet only if deduction succeeded.
     * 3. Insert wallet ledger only if bet insertion succeeded.
     */

    const results = await env.DB.batch([
      env.DB.prepare(`
        UPDATE users
        SET
          balance = balance - ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE
          id = ?
          AND status = 'active'
          AND balance >= ?
      `).bind(
        payableAmount,
        userId,
        payableAmount
      ),

      env.DB.prepare(`
        INSERT INTO demo_6up_bets (
          user_id,
          draw_number,
          rows_json,
          total_amount,
          discount_percent,
          discount_amount,
          payable_amount,
          status,
          draw_date
        )
        SELECT
          ?,
          ?,
          ?,
          ?,
          ?,
          ?,
          ?,
          'pending',
          ?
        WHERE changes() = 1
      `).bind(
        userId,
        settings.drawSettings.draw_number,
        rowsJson,
        total,
        discountPercent,
        discountAmount,
        payableAmount,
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
          '6up_bet',
          ?,
          'DEMO',
          '6 UP demo bet',
          ?
        WHERE changes() = 1
      `).bind(
        userId,
        -payableAmount,
        reference
      )
    ]);

    const deductionChanges = Number(
      results?.[0]?.meta?.changes ?? 0
    );

    if (deductionChanges !== 1) {
      return jsonResponse(
        apiError("Insufficient demo points or account is inactive."),
        400
      );
    }

    const betChanges = Number(
      results?.[1]?.meta?.changes ?? 0
    );

    const ledgerChanges = Number(
      results?.[2]?.meta?.changes ?? 0
    );

    if (betChanges !== 1 || ledgerChanges !== 1) {
      console.error("6UP batch result:", results);

      return jsonResponse(
        apiError("Bet transaction could not be completed.", 500),
        500
      );
    }

    const betId = results[1]?.meta?.last_row_id ?? null;

    const updatedUser = await env.DB.prepare(`
      SELECT balance
      FROM users
      WHERE id = ?
      LIMIT 1
    `).bind(userId).first();

    return jsonResponse(
      apiSuccess({
        message: "6 UP entry saved successfully.",
        bet: {
          id: betId,
          rows,
          total_amount: total,
          discount_percent: discountPercent,
          discount_amount: discountAmount,
          payable_amount: payableAmount,
          draw_number: settings.drawSettings.draw_number,
          draw_date: drawDate,
          status: "pending"
        },
        balance: Number(updatedUser?.balance ?? 0),
        wallet_balance: Number(updatedUser?.balance ?? 0)
      }),
      201
    );

  } catch (error) {
    console.error("6UP bet error:", error);

    return jsonResponse(
      apiError("Could not submit your 6 UP entry.", 500),
      500
    );
  }
}

export async function handleSixUpRoutes(
  request,
  env,
  url
) {
  const pathname = url.pathname;
  const method = request.method.toUpperCase();

  if (
    pathname === "/api/public/6up-settings" &&
    method === "GET"
  ) {
    return handlePublicSettings(env);
  }

  if (
    pathname === "/api/demo/6up/bets" &&
    method === "POST"
  ) {
    return handlePlaceBet(request, env);
  }

  return null;
}
