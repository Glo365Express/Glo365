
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

  if (
    path === "/api/subadmin/payment-methods" &&
    method === "GET"
  ) {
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

  if (
    path === "/api/subadmin/payment-methods" &&
    method === "POST"
  ) {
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
 TRANSACTION GUARD

 D1 batch statements execute in order inside a transaction.
 This SELECT checks the immediately preceding UPDATE.
 If it changed zero rows, malformed JSON raises a SQL error
 and D1 rolls back the complete batch.

 SELECT does not reset SQLite changes(), so the next guard
 still checks the preceding UPDATE.
=====================================================
*/

const transactionGuard = () => `
  SELECT CASE
    WHEN changes() = 1 THEN 1
    ELSE json_extract('INVALID_TRANSACTION_GUARD', '$')
  END AS transaction_guard
`;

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

  const rawPoints = amount / rateAmount * ratePoints;
  const points = Math.round(
    (rawPoints + Number.EPSILON) * 100
  ) / 100;

  if (!validAmount(points)) {
    return json({
      success: false,
      message: "Calculated points are invalid."
    }, 400);
  }

  const reference = `subadmin-deposit:${id}`;

  const results = await env.DB.batch([

    // 1. Debit Sub-Admin wallet.
    env.DB.prepare(`
      UPDATE users
      SET balance = ROUND(COALESCE(balance, 0) - ?, 2)
      WHERE id = ?
        AND role = 'subadmin'
        AND status = 'active'
        AND COALESCE(balance, 0) >= ?
        AND EXISTS (
          SELECT 1
          FROM subadmin_deposits d
          JOIN users u ON u.id = d.user_id
          WHERE d.id = ?
            AND d.subadmin_id = ?
            AND d.status = 'pending'
            AND d.user_id = ?
            AND u.role = 'user'
            AND u.subadmin_owner_id = ?
        )
    `).bind(
      points,
      subadminId,
      points,
      id,
      subadminId,
      deposit.user_id,
      subadminId
    ),

    // 2. Stop and roll back if debit failed.
    env.DB.prepare(transactionGuard()),

    // 3. Credit customer wallet.
    env.DB.prepare(`
      UPDATE users
      SET balance = ROUND(COALESCE(balance, 0) + ?, 2)
      WHERE id = ?
        AND role = 'user'
        AND subadmin_owner_id = ?
        AND EXISTS (
          SELECT 1
          FROM subadmin_deposits d
          WHERE d.id = ?
            AND d.user_id = users.id
            AND d.subadmin_id = ?
            AND d.status = 'pending'
        )
    `).bind(
      points,
      deposit.user_id,
      subadminId,
      id,
      subadminId
    ),

    // 4. Stop and roll back if customer credit failed.
    env.DB.prepare(transactionGuard()),

    // 5. Approve deposit only after both wallet updates.
    env.DB.prepare(`
      UPDATE subadmin_deposits
      SET
        status = 'approved',
        credited_points = ?,
        admin_note = ?,
        reviewed_by = ?,
        reviewed_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND subadmin_id = ?
        AND status = 'pending'
    `).bind(
      points,
      note,
      subadminId,
      id,
      subadminId
    ),

    // 6. Stop and roll back if deposit update failed.
    env.DB.prepare(transactionGuard()),

    // 7. Customer wallet ledger.
    env.DB.prepare(`
      INSERT INTO wallet_transactions (
        user_id,
        type,
        amount,
        currency,
        description,
        reference
      )
      VALUES (
        ?,
        'deposit',
        ?,
        'DEMO',
        'Deposit credited by Sub-Admin',
        ?
      )
    `).bind(
      deposit.user_id,
      points,
      reference
    ),

    // 8. Sub-Admin wallet ledger.
    env.DB.prepare(`
      INSERT INTO subadmin_wallet_transactions (
        subadmin_id,
        type,
        amount,
        reference,
        description
      )
      VALUES (
        ?,
        'deposit_transfer',
        ?,
        ?,
        ?
      )
    `).bind(
      subadminId,
      -points,
      reference,
      `Deposit approved for ${deposit.username}`
    ),

    // 9. Sub-Admin customer transaction history.
    env.DB.prepare(`
      INSERT INTO subadmin_user_transactions (
        subadmin_id,
        user_id,
        type,
        amount,
        reference,
        description
      )
      VALUES (
        ?,
        ?,
        'deposit',
        ?,
        ?,
        'Deposit approved by Sub-Admin'
      )
    `).bind(
      subadminId,
      deposit.user_id,
      points,
      `subadmin-user-deposit:${id}`
    )
  ]);

  const debitChanges = Number(
    results?.[0]?.meta?.changes || 0
  );

  const creditChanges = Number(
    results?.[2]?.meta?.changes || 0
  );

  const approvalChanges = Number(
    results?.[4]?.meta?.changes || 0
  );

  if (
    debitChanges !== 1 ||
    creditChanges !== 1 ||
    approvalChanges !== 1
  ) {
    console.error("Deposit transaction result mismatch:", {
      id,
      debitChanges,
      creditChanges,
      approvalChanges
    });

    return json({
      success: false,
      message: "Deposit transaction could not be verified."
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
   * The Sub-Admin must complete the external payout first.
   * This approval deducts the customer's DEMO points and
   * records the successful payout in the database.
   */

  const results = await env.DB.batch([

    // 1. Deduct customer wallet.
    env.DB.prepare(`
      UPDATE users
      SET balance = ROUND(COALESCE(balance, 0) - ?, 2)
      WHERE id = ?
        AND role = 'user'
        AND subadmin_owner_id = ?
        AND COALESCE(balance, 0) >= ?
        AND EXISTS (
          SELECT 1
          FROM subadmin_withdrawals w
          WHERE w.id = ?
            AND w.user_id = users.id
            AND w.subadmin_id = ?
            AND w.status = 'pending'
        )
    `).bind(
      amount,
      withdrawal.user_id,
      subadminId,
      amount,
      id,
      subadminId
    ),

    // 2. Stop and roll back if debit failed.
    env.DB.prepare(transactionGuard()),

    // 3. Mark withdrawal approved.
    env.DB.prepare(`
      UPDATE subadmin_withdrawals
      SET
        status = 'approved',
        admin_note = ?,
        reviewed_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND subadmin_id = ?
        AND user_id = ?
        AND status = 'pending'
    `).bind(
      note,
      id,
      subadminId,
      withdrawal.user_id
    ),

    // 4. Stop and roll back if status update failed.
    env.DB.prepare(transactionGuard()),

    // 5. Customer wallet ledger.
    env.DB.prepare(`
      INSERT INTO wallet_transactions (
        user_id,
        type,
        amount,
        currency,
        description,
        reference
      )
      VALUES (
        ?,
        'withdrawal',
        ?,
        'DEMO',
        'Withdrawal paid by Sub-Admin',
        ?
      )
    `).bind(
      withdrawal.user_id,
      -amount,
      `subadmin-withdrawal:${id}`
    ),

    // 6. Sub-Admin customer transaction history.
    env.DB.prepare(`
      INSERT INTO subadmin_user_transactions (
        subadmin_id,
        user_id,
        type,
        amount,
        reference,
        description
      )
      VALUES (
        ?,
        ?,
        'withdrawal',
        ?,
        ?,
        'Withdrawal processed by Sub-Admin'
      )
    `).bind(
      subadminId,
      withdrawal.user_id,
      -amount,
      `subadmin-user-withdrawal:${id}`
    )
  ]);

  const debitChanges = Number(
    results?.[0]?.meta?.changes || 0
  );

  const approvalChanges = Number(
    results?.[2]?.meta?.changes || 0
  );

  if (
    debitChanges !== 1 ||
    approvalChanges !== 1
  ) {
    console.error("Withdrawal transaction result mismatch:", {
      id,
      debitChanges,
      approvalChanges
    });

    return json({
      success: false,
      message: "Withdrawal transaction could not be verified."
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

  try {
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
      `).bind(
        subadminId,
        subadminId,
        limit,
        offset
      ).all();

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

      const note = String(body?.note || "")
        .trim()
        .slice(0, 200);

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

      const reason = String(body?.reason || "")
        .trim()
        .slice(0, 200);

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
      `).bind(
        subadminId,
        subadminId,
        limit,
        offset
      ).all();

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

      const note = String(body?.note || "")
        .trim()
        .slice(0, 200);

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

      const reason = String(body?.reason || "")
        .trim()
        .slice(0, 200);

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
