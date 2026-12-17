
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

function validLimit(value) {
  const n = Number.parseInt(value || "20", 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), 100) : 20;
}

function containsRestrictedDetails(value) {
  return /\b(card number|credit card|debit card|cvv|cvc|otp|pin|password|visa|mastercard)\b/i.test(
    String(value || "")
  );
}

export async function handleWithdrawalRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (!path.startsWith("/api/withdrawal")) {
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

  // GET /api/withdrawal
  // Current balance and withdrawal history
  if (path === "/api/withdrawal" && method === "GET") {
    const limit = validLimit(url.searchParams.get("limit"));
    const offset = Math.max(
      0,
      Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
    );

    try {
      const user = await env.DB.prepare(`
        SELECT balance
        FROM users
        WHERE id = ?
        LIMIT 1
      `).bind(userId).first();

      if (!user) {
        return json({
          success: false,
          message: "User account not found."
        }, 404);
      }

      const result = await env.DB.prepare(`
        SELECT
          id,
          amount,
          method,
          account,
          status,
          rejection_reason,
          points_deducted,
          created_at,
          reviewed_at
        FROM withdrawal_requests
        WHERE user_id = ?
        ORDER BY id DESC
        LIMIT ? OFFSET ?
      `).bind(userId, limit, offset).all();

      return json({
        success: true,
        balance: user.balance,
        requests: result.results || [],
        pagination: {
          limit,
          offset
        }
      });
    } catch {
      return json({
        success: false,
        message: "Unable to load withdrawal information."
      }, 500);
    }
  }

  // POST /api/withdrawal/request
  if (path === "/api/withdrawal/request" && method === "POST") {
    const body = await readBody(request);

    if (!body) {
      return json({
        success: false,
        message: "Invalid request body."
      }, 400);
    }

    const amount = Number(body.amount);
    const payoutMethod = String(body.method || "").trim();
    const payoutAccount = String(body.account || "").trim();

    if (
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      amount > 100000000
    ) {
      return json({
        success: false,
        message: "Enter a valid withdrawal amount."
      }, 400);
    }

    if (payoutMethod.length < 2 || payoutMethod.length > 50) {
      return json({
        success: false,
        message: "Enter a valid withdrawal method."
      }, 400);
    }

    if (payoutAccount.length < 4 || payoutAccount.length > 120) {
      return json({
        success: false,
        message: "Enter a valid receiving account."
      }, 400);
    }

    if (
      containsRestrictedDetails(payoutMethod) ||
      containsRestrictedDetails(payoutAccount)
    ) {
      return json({
        success: false,
        message: "Card details, PIN, CVV, OTP and passwords are not accepted."
      }, 400);
    }

    try {
      const user = await env.DB.prepare(`
        SELECT id, balance, status
        FROM users
        WHERE id = ?
        LIMIT 1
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

      if (amount > user.balance) {
        return json({
          success: false,
          message: "Insufficient balance.",
          balance: user.balance
        }, 400);
      }

      const result = await env.DB.prepare(`
        INSERT INTO withdrawal_requests (
          user_id,
          amount,
          method,
          account,
          status,
          points_deducted
        )
        VALUES (?, ?, ?, ?, 'pending', 0)
      `).bind(
        userId,
        amount,
        payoutMethod,
        payoutAccount
      ).run();

      return json({
        success: true,
        message: "Withdrawal request submitted. It is waiting for admin review.",
        requestId: result.meta?.last_row_id || null,
        amount,
        status: "pending",
        balance: user.balance,
        pointsDeducted: 0
      }, 201);

    } catch {
      return json({
        success: false,
        message: "Unable to submit withdrawal request."
      }, 500);
    }
  }

  return json({
    success: false,
    message: "Withdrawal route not found."
  }, 404);
}
