
import { authenticate } from "../middleware/auth.js";
import { requireSubAdmin } from "../middleware/permissions.js";
import { createUserNotification } from "./notifications.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });

const readBody = async request => {
  try {
    return await request.json();
  } catch {
    return null;
  }
};

const getLimit = value => {
  const n = Number.parseInt(value || "20", 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), 100) : 20;
};

const validAmount = value => {
  const n = Number(value);
  return Number.isFinite(n) &&
    n > 0 &&
    n <= 100000000 &&
    Math.round(n * 100) === n * 100;
};

const validRate = value => {
  const n = Number(value);
  return Number.isFinite(n) &&
    n > 0 &&
    n <= 1000000000 &&
    Math.round(n * 100) === n * 100;
};

const isCardMethod = value =>
  /card|visa|mastercard|amex|credit|debit/i.test(
    String(value || "")
  );

const makeReference = prefix =>
  `${prefix}:${crypto.randomUUID()}`;

async function notifyCustomer(
  env,
  userId,
  title,
  message,
  type,
  eventKey,
  data = {}
) {
  try {
    await createUserNotification(env, {
      recipientUserId: userId,
      createdByUserId: null,
      title,
      message,
      type,
      data,
      eventKey
    });
  } catch (error) {
    console.error("Sub-Admin notification error:", error);
  }
}

async function getOwnedDeposit(env, id, subadminId) {
  return env.DB.prepare(`
    SELECT
      d.id,
      d.subadmin_id,
      d.user_id,
      d.amount,
      d.transaction_ref,
      d.status,
      d.rate_amount,
      d.rate_points,
      d.credited_points,
      u.username
    FROM subadmin_deposits d
    JOIN users u ON u.id = d.user_id
    WHERE d.id = ?
      AND d.subadmin_id = ?
      AND u.role = 'user'
      AND u.subadmin_owner_id = ?
    LIMIT 1
  `).bind(id, subadminId, subadminId).first();
}

async function getOwnedWithdrawal(env, id, subadminId) {
  return env.DB.prepare(`
    SELECT
      w.id,
      w.subadmin_id,
      w.user_id,
      w.amount,
      w.payout_method,
      w.payout_account,
      w.status,
      u.username
    FROM subadmin_withdrawals w
    JOIN users u ON u.id = w.user_id
    WHERE w.id = ?
      AND w.subadmin_id = ?
      AND u.role = 'user'
      AND u.subadmin_owner_id = ?
    LIMIT 1
  `).bind(id, subadminId, subadminId).first();
}

/*
=====================================================
 PAYMENT METHODS
=====================================================
*/

async function handlePaymentMethods(
  request,
  env,
  url,
  subadminId
) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (path === "/api/subadmin/payment-methods" && method === "GET") {
    const result = await env.DB.prepare(`
      SELECT
        id,
        name,
        label,
        account,
        currency,
        instructions,
        active,
        rate_amount,
        rate_points,
        created_at
      FROM subadmin_payment_methods
      WHERE subadmin_id = ?
      ORDER BY id DESC
    `).bind(subadminId).all();

    return json({
      success: true,
      paymentMethods: result.results || []
    });
  }

  if (path === "/api/subadmin/payment-methods" && method === "POST") {
    const body = await readBody(request);

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({
        success: false,
        message: "Invalid request body."
      }, 400);
    }

    const name = String(body.name || "").trim().slice(0, 60);
    const label = String(body.label || "").trim().slice(0, 60);
    const account = String(body.account || "").trim().slice(0, 150);
    const currency = String(body.currency || "BDT").trim().toUpperCase();
    const instructions = String(body.instructions || "").trim().slice(0, 1000);
    const rateAmount = Number(body.rateAmount);
    const ratePoints = Number(body.ratePoints);

    if (!name || !account) {
      return json({
        success: false,
        message: "Payment method name and account are required."
      }, 400);
    }

    if (isCardMethod(name)) {
      return json({
        success: false,
        message: "Card payments are not supported."
      }, 400);
    }

    if (!/^[A-Z]{3,5}$/.test(currency)) {
      return json({
        success: false,
        message: "Invalid currency."
      }, 400);
    }

    if (!validRate(rateAmount) || !validRate(ratePoints)) {
      return json({
        success: false,
        message: "Enter a valid payment point rate."
      }, 400);
    }

    const result = await env.DB.prepare(`
      INSERT INTO subadmin_payment_methods (
        subadmin_id,
        name,
        label,
        account,
        currency,
        instructions,
        active,
        rate_amount,
        rate_points
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      subadminId,
      name,
      label,
      account,
      currency,
      instructions,
      body.active === false ? 0 : 1,
      rateAmount,
      ratePoints
    ).run();

    return json({
      success: true,
      id: result.meta?.last_row_id || null,
      message: "Payment method added successfully."
    }, 201);
  }

  const itemMatch = path.match(
    /^\/api\/subadmin\/payment-methods\/(\d+)(?:\/status)?$/
  );

  if (!itemMatch) return null;

  const id = Number(itemMatch[1]);

  if (!Number.isSafeInteger(id) || id <= 0) {
    return json({
      success: false,
      message: "Invalid payment method ID."
    }, 400);
  }

  if (method === "PUT" && !path.endsWith("/status")) {
    const body = await readBody(request);

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({
        success: false,
        message: "Invalid request body."
      }, 400);
    }

    const name = String(body.name || "").trim().slice(0, 60);
    const label = String(body.label || "").trim().slice(0, 60);
    const account = String(body.account || "").trim().slice(0, 150);
    const currency = String(body.currency || "BDT").trim().toUpperCase();
    const instructions = String(body.instructions || "").trim().slice(0, 1000);
    const rateAmount = Number(body.rateAmount);
    const ratePoints = Number(body.ratePoints);

    if (!name || !account || isCardMethod(name)) {
      return json({
        success: false,
        message: "Enter a valid payment method and account."
      }, 400);
    }

    if (!/^[A-Z]{3,5}$/.test(currency)) {
      return json({
        success: false,
        message: "Invalid currency."
      }, 400);
    }

    if (!validRate(rateAmount) || !validRate(ratePoints)) {
      return json({
        success: false,
        message: "Enter a valid payment point rate."
      }, 400);
    }

    const result = await env.DB.prepare(`
      UPDATE subadmin_payment_methods
      SET
        name = ?,
        label = ?,
        account = ?,
        currency = ?,
        instructions = ?,
        rate_amount = ?,
        rate_points = ?
      WHERE id = ?
        AND subadmin_id = ?
    `).bind(
      name,
      label,
      account,
      currency,
      instructions,
      rateAmount,
      ratePoints,
      id,
      subadminId
    ).run();

    if (!result.meta?.changes) {
      return json({
        success: false,
        message: "Payment method not found."
      }, 404);
    }

    return json({
      success: true,
      message: "Payment method updated."
    });
  }

  if (method === "PATCH" && path.endsWith("/status")) {
    const body = await readBody(request);

    if (typeof body?.active !== "boolean") {
      return json({
        success: false,
        message: "Invalid payment method status."
      }, 400);
    }

    const result = await env.DB.prepare(`
      UPDATE subadmin_payment_methods
      SET active = ?
      WHERE id = ?
        AND subadmin_id = ?
    `).bind(
      body.active ? 1 : 0,
      id,
      subadminId
    ).run();

    if (!result.meta?.changes) {
      return json({
        success: false,
        message: "Payment method not found."
      }, 404);
    }

    return json({
      success: true,
      message: "Payment method status updated."
    });
  }

  if (method === "DELETE" && !path.endsWith("/status")) {
    const result = await env.DB.prepare(`
      DELETE FROM subadmin_payment_methods
      WHERE id = ?
        AND subadmin_id = ?
        AND NOT EXISTS (
          SELECT 1
          FROM subadmin_deposits
          WHERE payment_method_id = ?
        )
    `).bind(id, subadminId, id).run();

    if (!result.meta?.changes) {
      return json({
        success: false,
        message: "Payment method not found or already used by a deposit."
      }, 409);
    }

    return json({
      success: true,
      message: "Payment method deleted."
    });
  }

  return json({
    success: false,
    message: "Payment method endpoint not found."
  }, 404);
}

/*
=====================================================
 DEPOSIT APPROVAL
=====================================================
*/

async function approveDeposit(
  env,
  id,
  subadminId,
  note
) {
  const deposit = await getOwnedDeposit(env, id, subadminId);

  if (!deposit) {
    return json({
      success: false,
      message: "Deposit request not found."
    }, 404);
  }

  if (deposit.status !== "pending") {
    return json({
      success: false,
      message: "This deposit has already been reviewed."
    }, 409);
  }

  const amount = Number(deposit.amount);
  const rateAmount = Number(deposit.rate_amount);
  const ratePoints = Number(deposit.rate_points);

  if (
    !validAmount(amount) ||
    !validRate(rateAmount) ||
    !validRate(ratePoints)
  ) {
    return json({
      success: false,
      message: "Invalid deposit amount or payment rate."
    }, 400);
  }

  const points = Math.round(
    (amount / rateAmount) * ratePoints * 100
  ) / 100;

  if (!validAmount(points)) {
    return json({
      success: false,
      message: "Calculated points are invalid."
    }, 400);
  }

  /*
   * All wallet changes are performed in one D1 batch.
   *
   * 1. Claim the pending request only if the
   *    Sub-Admin has sufficient balance.
   * 2. Debit Sub-Admin wallet.
   * 3. Credit Customer wallet.
   * 4. Insert both wallet ledger records.
   *
   * changes() makes each following statement
   * conditional on the previous statement.
   */

  const results = await env.DB.batch([
    env.DB.prepare(`
      UPDATE subadmin_deposits
      SET
        status = 'approved',
        credited_points = ?,
        reviewed_by = ?,
        admin_note = ?,
        reviewed_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND subadmin_id = ?
        AND status = 'pending'
        AND EXISTS (
          SELECT 1
          FROM users s
          JOIN users u ON u.id = subadmin_deposits.user_id
          WHERE s.id = ?
            AND s.role = 'subadmin'
            AND COALESCE(s.balance, 0) >= ?
            AND u.role = 'user'
            AND u.subadmin_owner_id = s.id
        )
    `).bind(
      points,
      subadminId,
      note,
      id,
      subadminId,
      subadminId,
      points
    ),

    env.DB.prepare(`
      UPDATE users
      SET balance = COALESCE(balance, 0) - ?
      WHERE id = ?
        AND role = 'subadmin'
        AND COALESCE(balance, 0) >= ?
        AND changes() = 1
    `).bind(points, subadminId, points),

    env.DB.prepare(`
      UPDATE users
      SET balance = COALESCE(balance, 0) + ?
      WHERE id = ?
        AND role = 'user'
        AND subadmin_owner_id = ?
        AND changes() = 1
    `).bind(points, deposit.user_id, subadminId),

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
        'deposit',
        ?,
        'DEMO',
        'Deposit credited by Sub-Admin',
        ?
      WHERE changes() = 1
    `).bind(
      deposit.user_id,
      points,
      `subadmin-deposit:${id}`
    ),

    env.DB.prepare(`
      INSERT INTO subadmin_wallet_transactions (
        subadmin_id,
        type,
        amount,
        reference,
        description
      )
      SELECT
        ?,
        'deposit_transfer',
        ?,
        ?,
        ?
      WHERE changes() = 1
    `).bind(
      subadminId,
      -points,
      `subadmin-deposit:${id}`,
      `Deposit approved for ${deposit.username}`
    ),

    env.DB.prepare(`
      INSERT INTO subadmin_user_transactions (
        subadmin_id,
        user_id,
        type,
        amount,
        reference,
        description
      )
      SELECT
        ?,
        ?,
        'deposit',
        ?,
        ?,
        'Deposit approved by Sub-Admin'
      WHERE changes() = 1
    `).bind(
      subadminId,
      deposit.user_id,
      points,
      `subadmin-user-deposit:${id}`
    )
  ]);

  if (!results?.[0]?.meta?.changes) {
    return json({
      success: false,
      message: "Deposit could not be approved. Check Sub-Admin balance or request status."
    }, 409);
  }

  await notifyCustomer(
    env,
    deposit.user_id,
    "Deposit Approved",
    `${points.toLocaleString("en-US")} DEMO points have been credited to your wallet.`,
    "deposit",
    `subadmin-deposit-approved:${id}`,
    {
      deposit_id: id,
      credited_points: points,
      status: "approved"
    }
  );

  return json({
    success: true,
    message: "Deposit approved and wallet transfer completed.",
    depositId: id,
    amount,
    credited_points: points
  });
}

async function rejectDeposit(
  env,
  id,
  subadminId,
  reason
) {
  if (!reason) {
    return json({
      success: false,
      message: "Rejection reason is required."
    }, 400);
  }

  const deposit = await getOwnedDeposit(env, id, subadminId);

  if (!deposit || deposit.status !== "pending") {
    return json({
      success: false,
      message: "Deposit not found or already reviewed."
    }, 409);
  }

  const result = await env.DB.prepare(`
    UPDATE subadmin_deposits
    SET
      status = 'rejected',
      admin_note = ?,
      reviewed_by = ?,
      reviewed_at = CURRENT_TIMESTAMP
    WHERE id = ?
      AND subadmin_id = ?
      AND status = 'pending'
      AND EXISTS (
        SELECT 1
        FROM users
        WHERE id = subadmin_deposits.user_id
          AND role = 'user'
          AND subadmin_owner_id = ?
      )
  `).bind(
    reason,
    subadminId,
    id,
    subadminId,
    subadminId
  ).run();

  if (!result.meta?.changes) {
    return json({
      success: false,
      message: "Deposit not found or already reviewed."
    }, 409);
  }

  await notifyCustomer(
    env,
    deposit.user_id,
    "Deposit Rejected",
    `Your deposit request was rejected. Reason: ${reason}`,
    "deposit",
    `subadmin-deposit-rejected:${id}`,
    {
      deposit_id: id,
      status: "rejected",
      reason
    }
  );

  return json({
    success: true,
    message: "Deposit request rejected."
  });
}

/*
=====================================================
 WITHDRAWAL REVIEW
=====================================================
*/

async function approveWithdrawal(
  env,
  id,
  subadminId,
  note
) {
  const withdrawal = await getOwnedWithdrawal(
    env,
    id,
    subadminId
  );

  if (!withdrawal) {
    return json({
      success: false,
      message: "Withdrawal request not found."
    }, 404);
  }

  if (withdrawal.status !== "pending") {
    return json({
      success: false,
      message: "This withdrawal has already been reviewed."
    }, 409);
  }

  const amount = Number(withdrawal.amount);

  if (!Number.isSafeInteger(amount) || amount <= 0) {
    return json({
      success: false,
      message: "Invalid withdrawal amount."
    }, 400);
  }

  /*
   * Sub-Admin must first send the payment to
   * the customer's payout account.
   *
   * Approving this request deducts the customer's
   * reserved DEMO points from their wallet.
   */

  const results = await env.DB.batch([
    env.DB.prepare(`
      UPDATE subadmin_withdrawals
      SET
        status = 'approved',
        admin_note = ?,
        reviewed_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND subadmin_id = ?
        AND status = 'pending'
        AND EXISTS (
          SELECT 1
          FROM users
          WHERE id = subadmin_withdrawals.user_id
            AND role = 'user'
            AND subadmin_owner_id = ?
            AND COALESCE(balance, 0) >= subadmin_withdrawals.amount
        )
    `).bind(
      note,
      id,
      subadminId,
      subadminId
    ),

    env.DB.prepare(`
      UPDATE users
      SET balance = COALESCE(balance, 0) - ?
      WHERE id = ?
        AND role = 'user'
        AND subadmin_owner_id = ?
        AND COALESCE(balance, 0) >= ?
        AND changes() = 1
    `).bind(
      amount,
      withdrawal.user_id,
      subadminId,
      amount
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
        'withdrawal',
        -?,
        'DEMO',
        'Withdrawal paid by Sub-Admin',
        ?
      WHERE changes() = 1
    `).bind(
      withdrawal.user_id,
      amount,
      `subadmin-withdrawal:${id}`
    ),

    env.DB.prepare(`
      INSERT INTO subadmin_user_transactions (
        subadmin_id,
        user_id,
        type,
        amount,
        reference,
        description
      )
      SELECT
        ?,
        ?,
        'withdrawal',
        -?,
        ?,
        'Withdrawal processed by Sub-Admin'
      WHERE changes() = 1
    `).bind(
      subadminId,
      withdrawal.user_id,
      amount,
      `subadmin-user-withdrawal:${id}`
    )
  ]);

  if (!results?.[0]?.meta?.changes) {
    return json({
      success: false,
      message: "Withdrawal could not be approved. Check request status and customer balance."
    }, 409);
  }

  await notifyCustomer(
    env,
    withdrawal.user_id,
    "Withdrawal Approved",
    `Your withdrawal request for ${amount.toLocaleString("en-US")} points has been approved.`,
    "withdrawal",
    `subadmin-withdrawal-approved:${id}`,
    {
      withdrawal_id: id,
      amount,
      status: "approved",
      payout_method: withdrawal.payout_method,
      payout_account: withdrawal.payout_account
    }
  );

  return json({
    success: true,
    message: "Withdrawal approved. Customer points deducted.",
    withdrawalId: id,
    deducted_points: amount
  });
}

async function rejectWithdrawal(
  env,
  id,
  subadminId,
  reason
) {
  if (!reason) {
    return json({
      success: false,
      message: "Rejection reason is required."
    }, 400);
  }

  const withdrawal = await getOwnedWithdrawal(
    env,
    id,
    subadminId
  );

  if (!withdrawal || withdrawal.status !== "pending") {
    return json({
      success: false,
      message: "Withdrawal not found or already reviewed."
    }, 409);
  }

  const result = await env.DB.prepare(`
    UPDATE subadmin_withdrawals
    SET
      status = 'rejected',
      admin_note = ?,
      reviewed_at = CURRENT_TIMESTAMP
    WHERE id = ?
      AND subadmin_id = ?
      AND status = 'pending'
      AND EXISTS (
        SELECT 1
        FROM users
        WHERE id = subadmin_withdrawals.user_id
          AND role = 'user'
          AND subadmin_owner_id = ?
      )
  `).bind(
    reason,
    id,
    subadminId,
    subadminId
  ).run();

  if (!result.meta?.changes) {
    return json({
      success: false,
      message: "Withdrawal not found or already reviewed."
    }, 409);
  }

  await notifyCustomer(
    env,
    withdrawal.user_id,
    "Withdrawal Rejected",
    `Your withdrawal request was rejected. Reason: ${reason}`,
    "withdrawal",
    `subadmin-withdrawal-rejected:${id}`,
    {
      withdrawal_id: id,
      amount: withdrawal.amount,
      status: "rejected",
      reason
    }
  );

  return json({
    success: true,
    message: "Withdrawal request rejected. Customer points were not deducted."
  });
}

/*
=====================================================
 MAIN SUB-ADMIN ROUTER
=====================================================
*/

export async function handleSubAdminRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (!path.startsWith("/api/subadmin")) return null;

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

  const denied = requireSubAdmin(auth);

  if (denied) {
    return json({
      success: false,
      message: denied.message
    }, denied.status || 403);
  }

  const subadminId = String(auth.user.id);

  try {
    const paymentResponse = await handlePaymentMethods(
      request,
      env,
      url,
      subadminId
    );

    if (paymentResponse) return paymentResponse;

    // GET /api/subadmin/dashboard
    if (path === "/api/subadmin/dashboard" && method === "GET") {
      const [
        customers,
        wallet,
        deposits,
        withdrawals,
        transfers
      ] = await Promise.all([
        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM users
          WHERE role = 'user'
            AND subadmin_owner_id = ?
        `).bind(subadminId).first(),

        env.DB.prepare(`
          SELECT balance
          FROM users
          WHERE id = ?
            AND role = 'subadmin'
        `).bind(subadminId).first(),

        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM subadmin_deposits
          WHERE subadmin_id = ?
            AND status = 'pending'
        `).bind(subadminId).first(),

        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM subadmin_withdrawals
          WHERE subadmin_id = ?
            AND status = 'pending'
        `).bind(subadminId).first(),

        env.DB.prepare(`
          SELECT
            COUNT(*) AS total,
            COALESCE(SUM(amount), 0) AS total_points
          FROM subadmin_point_transfers
          WHERE subadmin_id = ?
        `).bind(subadminId).first()
      ]);

      return json({
        success: true,
        dashboard: {
          totalCustomers: Number(customers?.total || 0),
          balance: Number(wallet?.balance || 0),
          pendingDeposits: Number(deposits?.total || 0),
          pendingWithdrawals: Number(withdrawals?.total || 0),
          transfers: {
            total: Number(transfers?.total || 0),
            totalPoints: Number(transfers?.total_points || 0)
          }
        }
      });
    }

    // GET /api/subadmin/customers
    if (path === "/api/subadmin/customers" && method === "GET") {
      const limit = getLimit(url.searchParams.get("limit"));
      const offset = Math.max(
        0,
        Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
      );

      const [result, count] = await Promise.all([
        env.DB.prepare(`
          SELECT
            u.id,
            u.username,
            u.status,
            u.balance,
            u.created_at
          FROM users u
          WHERE u.role = 'user'
            AND u.subadmin_owner_id = ?
          ORDER BY u.created_at DESC
          LIMIT ? OFFSET ?
        `).bind(subadminId, limit, offset).all(),

        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM users
          WHERE role = 'user'
            AND subadmin_owner_id = ?
        `).bind(subadminId).first()
      ]);

      return json({
        success: true,
        customers: result.results || [],
        pagination: {
          total: Number(count?.total || 0),
          limit,
          offset
        }
      });
    }

    // GET /api/subadmin/transactions
    if (path === "/api/subadmin/transactions" && method === "GET") {
      const limit = getLimit(url.searchParams.get("limit"));
      const offset = Math.max(
        0,
        Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
      );

      const result = await env.DB.prepare(`
        SELECT
          id,
          type,
          amount,
          reference,
          description,
          created_at
        FROM subadmin_wallet_transactions
        WHERE subadmin_id = ?
        ORDER BY id DESC
        LIMIT ? OFFSET ?
      `).bind(subadminId, limit, offset).all();

      return json({
        success: true,
        transactions: result.results || [],
        pagination: { limit, offset }
      });
    }

    // GET /api/subadmin/deposits
    if (path === "/api/subadmin/deposits" && method === "GET") {
      const limit = getLimit(url.searchParams.get("limit"));
      const offset = Math.max(
        0,
        Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
      );

      const result = await env.DB.prepare(`
        SELECT
          d.id,
          d.user_id,
          u.username,
          d.payment_method_id,
          d.amount,
          d.transaction_ref,
          d.rate_amount,
          d.rate_points,
          d.credited_points,
          d.status,
          d.admin_note,
          d.created_at,
          d.reviewed_at
        FROM subadmin_deposits d
        JOIN users u ON u.id = d.user_id
        WHERE d.subadmin_id = ?
          AND u.role = 'user'
          AND u.subadmin_owner_id = ?
        ORDER BY d.id DESC
        LIMIT ? OFFSET ?
      `).bind(subadminId, subadminId, limit, offset).all();

      return json({
        success: true,
        deposits: result.results || [],
        pagination: { limit, offset }
      });
    }

    // POST /api/subadmin/deposits/:id/approve
    const depositApprove = path.match(
      /^\/api\/subadmin\/deposits\/(\d+)\/approve$/
    );

    if (depositApprove && method === "POST") {
      const id = Number(depositApprove[1]);
      const body = await readBody(request);

      if (!Number.isSafeInteger(id) || id <= 0) {
        return json({
          success: false,
          message: "Invalid deposit ID."
        }, 400);
      }

      const note = String(body?.note || "").trim().slice(0, 200);

      return await approveDeposit(
        env,
        id,
        subadminId,
        note
      );
    }

    // POST /api/subadmin/deposits/:id/reject
    const depositReject = path.match(
      /^\/api\/subadmin\/deposits\/(\d+)\/reject$/
    );

    if (depositReject && method === "POST") {
      const id = Number(depositReject[1]);
      const body = await readBody(request);

      if (!Number.isSafeInteger(id) || id <= 0) {
        return json({
          success: false,
          message: "Invalid deposit ID."
        }, 400);
      }

      const reason = String(body?.reason || "").trim().slice(0, 200);

      return await rejectDeposit(
        env,
        id,
        subadminId,
        reason
      );
    }

    // GET /api/subadmin/withdrawals
    if (path === "/api/subadmin/withdrawals" && method === "GET") {
      const limit = getLimit(url.searchParams.get("limit"));
      const offset = Math.max(
        0,
        Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
      );

      const result = await env.DB.prepare(`
        SELECT
          w.id,
          w.user_id,
          u.username,
          w.amount,
          w.payout_method,
          w.payout_account,
          w.status,
          w.admin_note,
          w.created_at,
          w.reviewed_at
        FROM subadmin_withdrawals w
        JOIN users u ON u.id = w.user_id
        WHERE w.subadmin_id = ?
          AND u.role = 'user'
          AND u.subadmin_owner_id = ?
        ORDER BY w.id DESC
        LIMIT ? OFFSET ?
      `).bind(subadminId, subadminId, limit, offset).all();

      return json({
        success: true,
        withdrawals: result.results || [],
        pagination: { limit, offset }
      });
    }

    // POST /api/subadmin/withdrawals/:id/approve
    const withdrawalApprove = path.match(
      /^\/api\/subadmin\/withdrawals\/(\d+)\/approve$/
    );

    if (withdrawalApprove && method === "POST") {
      const id = Number(withdrawalApprove[1]);
      const body = await readBody(request);

      if (!Number.isSafeInteger(id) || id <= 0) {
        return json({
          success: false,
          message: "Invalid withdrawal ID."
        }, 400);
      }

      const note = String(body?.note || "").trim().slice(0, 200);

      return await approveWithdrawal(
        env,
        id,
        subadminId,
        note
      );
    }

    // POST /api/subadmin/withdrawals/:id/reject
    const withdrawalReject = path.match(
      /^\/api\/subadmin\/withdrawals\/(\d+)\/reject$/
    );

    if (withdrawalReject && method === "POST") {
      const id = Number(withdrawalReject[1]);
      const body = await readBody(request);

      if (!Number.isSafeInteger(id) || id <= 0) {
        return json({
          success: false,
          message: "Invalid withdrawal ID."
        }, 400);
      }

      const reason = String(body?.reason || "").trim().slice(0, 200);

      return await rejectWithdrawal(
        env,
        id,
        subadminId,
        reason
      );
    }

    return json({
      success: false,
      message: "Sub-Admin route not found."
    }, 404);

  } catch (error) {
    console.error("Sub-Admin API error:", error);

    return json({
      success: false,
      message: "Unable to process Sub-Admin request."
    }, 500);
  }
}
