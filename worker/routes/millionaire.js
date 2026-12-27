
import { authenticate } from "../middleware/auth.js";

import {
  ensureMillionaireDraws,
  getMillionaireSchedule
} from "../utils/millionaire-schedule.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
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
  const n = Number(value);

  if (!Number.isSafeInteger(n) || n < 1) {
    return 20;
  }

  return Math.min(n, 100);
}

function getOffset(value) {
  const n = Number(value);

  if (!Number.isSafeInteger(n) || n < 0) {
    return 0;
  }

  return Math.min(n, 1000000);
}

function validAmount(value) {
  const amount = Number(value);

  return (
    Number.isFinite(amount) &&
    amount > 0 &&
    amount <= 1000000 &&
    Math.abs(
      amount * 100 - Math.round(amount * 100)
    ) < 0.000001
  );
}

export async function handleMillionaireRoutes(
  request,
  env,
  url
) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  const publicResultPath =
    "/api/public/daily-millionaire/result";

  /*
   * Accept public result route and
   * authenticated Millionaire routes.
   */
  if (
    path !== publicResultPath &&
    !path.startsWith("/api/millionaire")
  ) {
    return null;
  }

  if (!env?.DB) {
    return json({
      success: false,
      message: "Database unavailable."
    }, 500);
  }

  /*
   * PUBLIC RESULT API
   *
   * GET /api/public/daily-millionaire/result
   *
   * No login required.
   * Only published results are returned.
   */
  if (path === publicResultPath) {
    if (method !== "GET") {
      return json({
        success: false,
        message: "Method not allowed."
      }, 405);
    }

    try {
      const row = await env.DB.prepare(`
        SELECT
          result,
          draw_number,
          draw_date,
          published_at
        FROM millionaire_draws
        WHERE result IS NOT NULL
          AND published_at IS NOT NULL
        ORDER BY
          published_at DESC,
          draw_at DESC,
          id DESC
        LIMIT 1
      `).first();

      if (!row) {
        return json({
          success: true,
          result: null,
          message: "No published Daily Millionaire result yet."
        });
      }

      return json({
        success: true,
        result: {
          result: String(row.result).padStart(3, "0"),
          draw_number: String(row.draw_number || ""),
          draw_date: row.draw_date,
          published_at: row.published_at
        },
        message: "Latest published result loaded."
      });

    } catch (error) {
      console.error(
        "Public Millionaire result error:",
        error
      );

      return json({
        success: false,
        message: "Unable to load Daily Millionaire result."
      }, 500);
    }
  }

  /*
   * AUTHENTICATION
   * Required for all other Millionaire routes.
   */
  const auth = await authenticate(request, env);

  if (!auth?.user) {
    return json({
      success: false,
      message: "Authentication required."
    }, 401);
  }

  const userId = String(auth.user.id);

  /*
   * GET /api/millionaire/draws
   */
  if (
    path === "/api/millionaire/draws" &&
    method === "GET"
  ) {
    try {
      await ensureMillionaireDraws(env);

      const result = await env.DB.prepare(`
        SELECT
          id,
          draw_date,
          draw_number,
          draw_at,
          result,
          CASE
            WHEN result IS NULL THEN 'pending'
            ELSE 'published'
          END AS result_status,
          published_at
        FROM millionaire_draws
        ORDER BY draw_at ASC
        LIMIT 100
      `).all();

      const now = Date.now();

      const draws = (result.results || []).map(draw => {
        const schedule = getMillionaireSchedule(
          draw,
          now
        );

        return {
          ...draw,
          ...schedule
        };
      });

      return json({
        success: true,
        timezone: "Asia/Dhaka",
        draw_time: "21:45",
        betting_open: "00:00",
        betting_close: "21:15",
        draws
      });

    } catch (error) {
      console.error(
        "Millionaire draws error:",
        error
      );

      return json({
        success: false,
        message: "Unable to load Millionaire draws."
      }, 500);
    }
  }

  /*
   * GET /api/millionaire/bets
   */
  if (
    path === "/api/millionaire/bets" &&
    method === "GET"
  ) {
    const limit = getLimit(
      url.searchParams.get("limit")
    );

    const offset = getOffset(
      url.searchParams.get("offset")
    );

    try {
      const [user, result, count] = await Promise.all([
        env.DB.prepare(`
          SELECT balance
          FROM users
          WHERE id = ?
          LIMIT 1
        `).bind(userId).first(),

        env.DB.prepare(`
          SELECT
            b.id,
            b.draw_id,
            d.draw_number,
            d.draw_date,
            d.draw_at,
            b.selection,
            b.amount,
            b.status,
            b.created_at
          FROM millionaire_bets b
          JOIN millionaire_draws d
            ON d.id = b.draw_id
          WHERE b.user_id = ?
          ORDER BY b.id DESC
          LIMIT ? OFFSET ?
        `).bind(
          userId,
          limit,
          offset
        ).all(),

        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM millionaire_bets
          WHERE user_id = ?
        `).bind(userId).first()
      ]);

      if (!user) {
        return json({
          success: false,
          message: "User account not found."
        }, 404);
      }

      const bets = result.results || [];
      const total = Number(count?.total || 0);

      return json({
        success: true,
        balance: Number(user.balance || 0),
        bets,
        pagination: {
          limit,
          offset,
          total,
          has_more: offset + bets.length < total
        }
      });

    } catch (error) {
      console.error(
        "Millionaire history error:",
        error
      );

      return json({
        success: false,
        message: "Unable to load Millionaire betting history."
      }, 500);
    }
  }

  /*
   * POST /api/millionaire/bet
   */
  if (
    path === "/api/millionaire/bet" &&
    method === "POST"
  ) {
    const body = await readBody(request);

    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body)
    ) {
      return json({
        success: false,
        message: "Invalid request body."
      }, 400);
    }

    const drawId = Number(body.draw_id);
    const rows = body.rows;

    if (
      !Number.isSafeInteger(drawId) ||
      drawId <= 0
    ) {
      return json({
        success: false,
        message: "Select a valid draw."
      }, 400);
    }

    if (
      !Array.isArray(rows) ||
      rows.length < 1 ||
      rows.length > 50
    ) {
      return json({
        success: false,
        message: "You can submit between 1 and 50 rows."
      }, 400);
    }

    let totalAmount = 0;
    const cleanRows = [];

    for (let i = 0; i < rows.length; i++) {
      const selection = String(
        rows[i]?.number ?? ""
      ).trim();

      const amount = Number(rows[i]?.amount);

      if (!/^\d{3}$/.test(selection)) {
        return json({
          success: false,
          message:
            `Row ${i + 1}: Number must contain exactly three digits.`
        }, 400);
      }

      if (!validAmount(amount)) {
        return json({
          success: false,
          message: `Row ${i + 1}: Invalid amount.`
        }, 400);
      }

      cleanRows.push({
        selection,
        amount
      });

      totalAmount += amount;
    }

    totalAmount = Math.round(
      totalAmount * 100
    ) / 100;

    if (
      !Number.isFinite(totalAmount) ||
      totalAmount <= 0 ||
      totalAmount > 50000000
    ) {
      return json({
        success: false,
        message: "Invalid total amount."
      }, 400);
    }

    try {
      await ensureMillionaireDraws(env);

      const reference =
        `MILL-${userId}-${crypto.randomUUID()}`;

      const statements = [
        env.DB.prepare(`
          UPDATE users
          SET
            balance = balance - ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
            AND status = 'active'
            AND balance >= ?
            AND EXISTS (
              SELECT 1
              FROM millionaire_draws
              WHERE id = ?
                AND result IS NULL
                AND (
                  unixepoch(draw_at) - 78300
                ) <= unixepoch('now')
                AND (
                  unixepoch(draw_at) - 1800
                ) > unixepoch('now')
            )
        `).bind(
          totalAmount,
          userId,
          totalAmount,
          drawId
        )
      ];

      for (const row of cleanRows) {
        statements.push(
          env.DB.prepare(`
            INSERT INTO millionaire_bets (
              user_id,
              draw_id,
              selection,
              amount,
              status
            )
            SELECT
              ?, ?, ?, ?, 'pending'
            WHERE changes() = 1
          `).bind(
            userId,
            drawId,
            row.selection,
            row.amount
          )
        );
      }

      statements.push(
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
            ?,
            ?
          WHERE changes() = 1
        `).bind(
          userId,
          -totalAmount,
          `Millionaire demo entry (${cleanRows.length} rows)`,
          reference
        )
      );

      const results = await env.DB.batch(statements);

      const deducted = Number(
        results?.[0]?.meta?.changes || 0
      );

      const insertedRows = results
        .slice(1, cleanRows.length + 1)
        .reduce(
          (sum, item) =>
            sum + Number(item?.meta?.changes || 0),
          0
        );

      const walletRecorded = Number(
        results?.[cleanRows.length + 1]?.meta?.changes || 0
      );

      if (
        deducted !== 1 ||
        insertedRows !== cleanRows.length ||
        walletRecorded !== 1
      ) {
        return json({
          success: false,
          message:
            "Bet could not be placed. Check the draw time, balance and try again."
        }, 400);
      }

      const updatedUser = await env.DB.prepare(`
        SELECT balance
        FROM users
        WHERE id = ?
        LIMIT 1
      `).bind(userId).first();

      return json({
        success: true,
        message:
          "Daily Millionaire entry submitted successfully.",
        draw_id: drawId,
        rows: cleanRows,
        row_count: cleanRows.length,
        total_amount: totalAmount,
        balance: Number(updatedUser?.balance || 0)
      }, 201);

    } catch (error) {
      console.error(
        "Millionaire bet submission error:",
        error
      );

      return json({
        success: false,
        message: "Unable to submit Millionaire entry."
      }, 500);
    }
  }

  return json({
    success: false,
    message: "Millionaire route not found."
  }, 404);
}
