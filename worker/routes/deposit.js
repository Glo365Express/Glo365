
import { authenticate } from "../middleware/auth.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });

const getBody = async request => {
  try {
    return await request.json();
  } catch {
    return null;
  }
};

const getLimit = (value, fallback = 20) => {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, 1), 100);
};

const isCardMethod = value => {
  const text = String(value || "").toLowerCase();
  return [
    "card",
    "credit card",
    "debit card",
    "visa",
    "mastercard",
    "amex"
  ].some(word => text.includes(word));
};

export async function handleDepositRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (!path.startsWith("/api/deposit")) return null;

  if (!env.DB) {
    return json({
      success: false,
      message: "Database unavailable."
    }, 500);
  }

  const auth = await authenticate(request, env);

  if (!auth?.user) {
    return json({
      success: false,
      message: "Authentication required."
    }, 401);
  }

  const userId = auth.user.id;

  // GET /api/deposit/methods
  if (path === "/api/deposit/methods" && method === "GET") {
    try {
      const result = await env.DB.prepare(`
        SELECT
          id,
          preset,
          name,
          label,
          account,
          currency,
          instructions,
          rate_amount,
          rate_points
        FROM payment_methods
        WHERE active = 1
        ORDER BY id DESC
      `).all();

      const methods = (result.results || []).filter(item =>
        !isCardMethod(item.name) &&
        !isCardMethod(item.preset)
      );

      return json({
        success: true,
        methods
      });
    } catch (error) {
      console.error("Deposit methods error:", error);

      return json({
        success: false,
        message: "Unable to load payment methods."
      }, 500);
    }
  }

  // POST /api/deposit/request
  if (path === "/api/deposit/request" && method === "POST") {
    const body = await getBody(request);

    if (!body) {
      return json({
        success: false,
        message: "Invalid request body."
      }, 400);
    }

    const paymentMethodId = Number(body.paymentMethodId);
    const amount = Number(body.amount);
    const senderAccount = String(body.senderAccount || "").trim();
    const transactionId = String(body.transactionId || "").trim();

    if (!Number.isSafeInteger(paymentMethodId) || paymentMethodId <= 0) {
      return json({
        success: false,
        message: "Select a valid payment method."
      }, 400);
    }

    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      amount > 100000000 ||
      Math.round(amount * 100) !== amount * 100
    ) {
      return json({
        success: false,
        message: "Invalid deposit amount."
      }, 400);
    }

    if (senderAccount.length < 3 || senderAccount.length > 100) {
      return json({
        success: false,
        message: "Enter a valid sender account."
      }, 400);
    }

    if (transactionId.length < 4 || transactionId.length > 150) {
      return json({
        success: false,
        message: "Enter a valid transaction ID."
      }, 400);
    }

    if (/card|visa|mastercard|amex|cvv|cvc|otp|pin/i.test(
      senderAccount + " " + transactionId
    )) {
      return json({
        success: false,
        message: "Card details, PIN, CVV and OTP are not accepted."
      }, 400);
    }

    try {
      const paymentMethod = await env.DB.prepare(`
        SELECT
          id,
          preset,
          name,
          label,
          account,
          currency,
          active,
          rate_amount,
          rate_points
        FROM payment_methods
        WHERE id = ? AND active = 1
        LIMIT 1
      `).bind(paymentMethodId).first();

      if (!paymentMethod) {
        return json({
          success: false,
          message: "Payment method is unavailable."
        }, 404);
      }

      if (
        isCardMethod(paymentMethod.name) ||
        isCardMethod(paymentMethod.preset)
      ) {
        return json({
          success: false,
          message: "Card payments are not supported."
        }, 400);
      }

      const rateAmount = Number(paymentMethod.rate_amount);
      const ratePoints = Number(paymentMethod.rate_points);

      if (
        !Number.isFinite(rateAmount) ||
        !Number.isFinite(ratePoints) ||
        rateAmount <= 0 ||
        ratePoints <= 0
      ) {
        return json({
          success: false,
          message: "Payment method point rate is not configured."
        }, 400);
      }

      const existing = await env.DB.prepare(`
        SELECT id
        FROM deposit_requests
        WHERE transaction_id = ? COLLATE NOCASE
        LIMIT 1
      `).bind(transactionId).first();

      if (existing) {
        return json({
          success: false,
          message: "This transaction ID has already been submitted."
        }, 409);
      }

      const insert = await env.DB.prepare(`
        INSERT INTO deposit_requests (
          user_id,
          payment_method_id,
          method,
          payment_account,
          currency,
          amount,
          sender_account,
          transaction_id,
          rate_amount,
          rate_points,
          status
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
      `).bind(
        userId,
        paymentMethod.id,
        paymentMethod.name,
        paymentMethod.account,
        paymentMethod.currency || "THB",
        amount,
        senderAccount,
        transactionId,
        rateAmount,
        ratePoints
      ).run();

      const suggestedPoints = Math.round(
        (amount / rateAmount) * ratePoints * 100
      ) / 100;

      return json({
        success: true,
        message: "Deposit request submitted. Waiting for admin review.",
        requestId: insert.meta?.last_row_id || null,
        status: "pending",
        currency: paymentMethod.currency,
        suggestedPoints
      }, 201);

    } catch (error) {
      console.error("Deposit submit error:", error);

      const message = String(error?.message || "").toLowerCase();

      if (
        message.includes("unique") ||
        message.includes("constraint")
      ) {
        return json({
          success: false,
          message: "This transaction ID has already been submitted."
        }, 409);
      }

      return json({
        success: false,
        message: "Unable to submit deposit request."
      }, 500);
    }
  }

  // GET /api/deposit/requests
  if (path === "/api/deposit/requests" && method === "GET") {
    const limit = getLimit(url.searchParams.get("limit"), 20);
    const offset = Math.max(
      0,
      Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
    );

    try {
      const result = await env.DB.prepare(`
        SELECT
          id,
          method,
          currency,
          amount,
          rate_amount,
          rate_points,
          transaction_id,
          status,
          credited_points,
          rejection_reason,
          created_at,
          reviewed_at
        FROM deposit_requests
        WHERE user_id = ?
        ORDER BY id DESC
        LIMIT ? OFFSET ?
      `).bind(userId, limit, offset).all();

      return json({
        success: true,
        requests: result.results || [],
        pagination: {
          limit,
          offset
        }
      });
    } catch (error) {
      console.error("Deposit history error:", error);

      return json({
        success: false,
        message: "Unable to load deposit history."
      }, 500);
    }
  }

  return json({
    success: false,
    message: "Deposit route not found."
  }, 404);
}
