
/**
 * GLO 365
 * Wallet Routes
 * Cloudflare Workers + D1
 *
 * Supported endpoints:
 * GET /api/wallet
 * GET /api/wallet/transactions
 */

import { authenticate } from "../middleware/auth.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

function error(message, status = 400) {
  return json({
    success: false,
    message
  }, status);
}

function parseLimit(value, fallback = 20) {
  const number = Number(value);

  if (!Number.isInteger(number) || number < 1) {
    return fallback;
  }

  return Math.min(number, 100);
}

function parseOffset(value) {
  const number = Number(value);

  if (!Number.isInteger(number) || number < 0) {
    return 0;
  }

  return Math.min(number, 1000000);
}

/**
 * Return wallet balance and transaction summary.
 */
async function getWallet(request, env) {
  const auth = await authenticate(request, env);

  if (!auth) {
    return error("Authentication required.", 401);
  }

  const user = await env.DB.prepare(`
    SELECT
      id,
      balance,
      created_at
    FROM users
    WHERE id = ?
    LIMIT 1
  `).bind(auth.user.id).first();

  if (!user) {
    return error("User account not found.", 404);
  }

  const summary = await env.DB.prepare(`
    SELECT
      COUNT(*) AS total_transactions,
      COALESCE(
        SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END),
        0
      ) AS total_credited,
      COALESCE(
        SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END),
        0
      ) AS total_debited
    FROM wallet_transactions
    WHERE user_id = ?
  `).bind(auth.user.id).first();

  return json({
    success: true,
    wallet: {
      balance: Number(user.balance || 0),
      currency: "DEMO",
      total_transactions: Number(
        summary?.total_transactions || 0
      ),
      total_credited: Number(
        summary?.total_credited || 0
      ),
      total_debited: Number(
        summary?.total_debited || 0
      ),
      account_created_at: user.created_at
    }
  });
}

/**
 * Return paginated wallet transaction history.
 */
async function getTransactions(request, env, url) {
  const auth = await authenticate(request, env);

  if (!auth) {
    return error("Authentication required.", 401);
  }

  const limit = parseLimit(
    url.searchParams.get("limit"),
    20
  );

  const offset = parseOffset(
    url.searchParams.get("offset")
  );

  const result = await env.DB.prepare(`
    SELECT
      id,
      type,
      amount,
      currency,
      description,
      reference,
      created_at
    FROM wallet_transactions
    WHERE user_id = ?
    ORDER BY created_at DESC, id DESC
    LIMIT ?
    OFFSET ?
  `).bind(
    auth.user.id,
    limit,
    offset
  ).all();

  const count = await env.DB.prepare(`
    SELECT COUNT(*) AS total
    FROM wallet_transactions
    WHERE user_id = ?
  `).bind(auth.user.id).first();

  const transactions = (result.results || []).map(row => ({
    id: row.id,
    type: row.type,
    amount: Number(row.amount || 0),
    currency: row.currency || "DEMO",
    description: row.description || "",
    reference: row.reference || null,
    created_at: row.created_at
  }));

  const total = Number(count?.total || 0);

  return json({
    success: true,
    transactions,
    pagination: {
      limit,
      offset,
      total,
      has_more: offset + transactions.length < total
    }
  });
}

/**
 * Wallet route dispatcher.
 *
 * Returns null when the request
 * does not match a wallet route.
 */
export async function handleWalletRoutes(request, env, url) {
  if (!env.DB) {
    return error("D1 database binding is missing.", 500);
  }

  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (
    path === "/api/wallet" &&
    method === "GET"
  ) {
    return getWallet(request, env);
  }

  if (
    path === "/api/wallet/transactions" &&
    method === "GET"
  ) {
    return getTransactions(request, env, url);
  }

  return null;
}
