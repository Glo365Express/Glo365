
import { authenticate } from "../middleware/auth.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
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

const makeId = () => crypto.randomUUID();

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
    n <= 1000000000;
};

/*
=====================================================
 CUSTOMER OWNERSHIP
=====================================================
*/

async function getCustomer(env, userId) {
  return env.DB.prepare(`
    SELECT
      id,
      username,
      role,
      status,
      subadmin_owner_id
    FROM users
    WHERE id = ?
    LIMIT 1
  `).bind(String(userId)).first();
}

/*
=====================================================
 DEPOSIT REQUEST NOTIFICATIONS
=====================================================
*/

async function notifyDepositRequest(env, {
  requestId,
  userId,
  amount,
  currency,
  method,
  ownerId = null,
  ownerRole = "admin"
}) {
  try {
    const customer = await getCustomer(env, userId);
    if (!customer) return;

    const recipients = new Map();

    if (ownerId && ownerRole === "subadmin") {
      const subAdmin = await env.DB.prepare(`
        SELECT id
        FROM users
        WHERE id = ?
          AND role = 'subadmin'
        LIMIT 1
      `).bind(String(ownerId)).first();

      if (subAdmin?.id) {
        recipients.set(String(subAdmin.id), "subadmin");
      }
    } else {
      const primaryAdmin = await env.DB.prepare(`
        SELECT id
        FROM users
        WHERE role = 'admin'
          AND LOWER(username) = 'chawdree'
        LIMIT 1
      `).first();

      if (primaryAdmin?.id) {
        recipients.set(String(primaryAdmin.id), "admin");
      }
    }

    const customerName = String(
      customer.username || "Customer"
    ).slice(0, 80);

    const displayAmount = Number(amount).toLocaleString("en-US");

    for (const [recipientId, role] of recipients) {
      try {
        await env.DB.prepare(`
          INSERT OR IGNORE INTO notifications (
            id,
            recipient_user_id,
            created_by_user_id,
            title,
            message,
            type,
            data_json,
            event_key,
            created_at
          )
          VALUES (
            ?, ?, NULL, ?, ?, 'deposit', ?, ?, CURRENT_TIMESTAMP
          )
        `).bind(
          makeId(),
          recipientId,
          "New Deposit Request",
          `${customerName} submitted a deposit request of ${displayAmount} ${currency || ""} via ${method || "payment method"}.`,
          JSON.stringify({
            request_id: String(requestId),
            user_id: String(userId),
            username: customerName,
            amount: Number(amount),
            currency: String(currency || ""),
            method: String(method || ""),
            recipient_role: role,
            event: "deposit_request"
          }),
          `deposit-request:${ownerRole}:${requestId}:${recipientId}`
        ).run();

      } catch (error) {
        console.error("Deposit notification recipient error:", error);
      }
    }
  } catch (error) {
    console.error("Deposit notification error:", error);
  }
}

/*
=====================================================
 PAYMENT METHOD LIST
=====================================================
*/

async function getPaymentMethods(env, customer) {
  if (
    customer.role === "user" &&
    customer.subadmin_owner_id
  ) {
    const owner = await env.DB.prepare(`
      SELECT id
      FROM users
      WHERE id = ?
        AND role = 'subadmin'
        AND status = 'active'
      LIMIT 1
    `).bind(String(customer.subadmin_owner_id)).first();

    if (owner) {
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
          'subadmin' AS source
        FROM subadmin_payment_methods
        WHERE subadmin_id = ?
          AND active = 1
        ORDER BY id DESC
      `).bind(String(owner.id)).all();

      return (result.results || []).filter(item =>
        !isCardMethod(item.name)
      );
    }
  }

  const result = await env.DB.prepare(`
    SELECT
      id,
      preset,
      name,
      label,
      account,
      currency,
      instructions,
      active,
      rate_amount,
      rate_points,
      'admin' AS source
    FROM payment_methods
    WHERE active = 1
    ORDER BY id DESC
  `).all();

  return (result.results || []).filter(item =>
    !isCardMethod(item.name) &&
    !isCardMethod(item.preset)
  );
}

/*
=====================================================
 MAIN DEPOSIT ROUTES
=====================================================
*/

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

  const userId = String(auth.user.id);

  const customer = await getCustomer(env, userId);

  if (!customer) {
    return json({
      success: false,
      message: "User account not found."
    }, 404);
  }

  if (
    customer.role !== "user" ||
    customer.status !== "active"
  ) {
    return json({
      success: false,
      message: "Active customer account required."
    }, 403);
  }

  /*
  ================================================
  GET /api/deposit/methods
  ================================================
  */

  if (
    path === "/api/deposit/methods" &&
    method === "GET"
  ) {
    try {
      const methods = await getPaymentMethods(env, customer);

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

  /*
  ================================================
  POST /api/deposit/request
  ================================================
  */

  if (
    path === "/api/deposit/request" &&
    method === "POST"
  ) {
    const body = await getBody(request);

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

    const paymentMethodId = Number(body.paymentMethodId);
    const source = String(body.source || "admin").toLowerCase();
    const amount = Number(body.amount);

    const senderAccount = String(
      body.senderAccount || ""
    ).trim();

    const transactionId = String(
      body.transactionId || ""
    ).trim();

    if (
      !Number.isSafeInteger(paymentMethodId) ||
      paymentMethodId <= 0
    ) {
      return json({
        success: false,
        message: "Select a valid payment method."
      }, 400);
    }

    if (!["admin", "subadmin"].includes(source)) {
      return json({
        success: false,
        message: "Invalid payment method source."
      }, 400);
    }

    if (!validAmount(amount)) {
      return json({
        success: false,
        message: "Invalid deposit amount."
      }, 400);
    }

    if (
      senderAccount.length < 3 ||
      senderAccount.length > 100
    ) {
      return json({
        success: false,
        message: "Enter a valid sender account."
      }, 400);
    }

    if (
      transactionId.length < 4 ||
      transactionId.length > 150
    ) {
      return json({
        success: false,
        message: "Enter a valid transaction ID."
      }, 400);
    }

    if (
      /card|visa|mastercard|amex|cvv|cvc|otp|pin/i.test(
        senderAccount + " " + transactionId
      )
    ) {
      return json({
        success: false,
        message: "Card details, PIN, CVV and OTP are not accepted."
      }, 400);
    }

    try {
      /*
      ==============================================
      SUB-ADMIN PAYMENT METHOD
      ==============================================
      */

      if (source === "subadmin") {
        if (!customer.subadmin_owner_id) {
          return json({
            success: false,
            message: "You do not have an assigned Sub-Admin."
          }, 403);
        }

        const paymentMethod = await env.DB.prepare(`
          SELECT
            id,
            subadmin_id,
            name,
            label,
            account,
            currency,
            instructions,
            active,
            rate_amount,
            rate_points
          FROM subadmin_payment_methods
          WHERE id = ?
            AND subadmin_id = ?
            AND active = 1
          LIMIT 1
        `).bind(
          paymentMethodId,
          String(customer.subadmin_owner_id)
        ).first();

        if (!paymentMethod) {
          return json({
            success: false,
            message: "Sub-Admin payment method is unavailable."
          }, 404);
        }

        if (isCardMethod(paymentMethod.name)) {
          return json({
            success: false,
            message: "Card payments are not supported."
          }, 400);
        }

        const rateAmount = Number(paymentMethod.rate_amount);
        const ratePoints = Number(paymentMethod.rate_points);

        if (
          !validRate(rateAmount) ||
          !validRate(ratePoints)
        ) {
          return json({
            success: false,
            message: "Payment method point rate is not configured."
          }, 400);
        }

        /*
         * Existing schema stores deposit amount as INTEGER.
         * Reject fractional amounts for this table.
         */
        if (!Number.isSafeInteger(amount)) {
          return json({
            success: false,
            message: "Sub-Admin deposits must use a whole-number amount."
          }, 400);
        }

        const existing = await env.DB.prepare(`
          SELECT id
          FROM deposit_requests
          WHERE transaction_id = ? COLLATE NOCASE
          LIMIT 1
        `).bind(transactionId).first();

        const existingSubAdmin = await env.DB.prepare(`
          SELECT id
          FROM subadmin_deposits
          WHERE transaction_ref = ? COLLATE NOCASE
          LIMIT 1
        `).bind(transactionId).first();

        if (existing || existingSubAdmin) {
          return json({
            success: false,
            message: "This transaction ID has already been submitted."
          }, 409);
        }

        const creditedPoints = Math.round(
          (amount / rateAmount) * ratePoints * 100
        ) / 100;

        if (
          !Number.isSafeInteger(creditedPoints) ||
          creditedPoints <= 0
        ) {
          return json({
            success: false,
            message: "Calculated points must be a positive whole number."
          }, 400);
        }

        const insert = await env.DB.prepare(`
          INSERT INTO subadmin_deposits (
            subadmin_id,
            user_id,
            payment_method_id,
            amount,
            transaction_ref,
            status,
            rate_amount,
            rate_points,
            credited_points
          )
          SELECT
            ?,
            ?,
            ?,
            ?,
            ?,
            'pending',
            ?,
            ?,
            ?
          WHERE EXISTS (
            SELECT 1
            FROM users
            WHERE id = ?
              AND role = 'user'
              AND status = 'active'
              AND subadmin_owner_id = ?
          )
        `).bind(
          String(customer.subadmin_owner_id),
          userId,
          paymentMethod.id,
          amount,
          transactionId,
          rateAmount,
          ratePoints,
          creditedPoints,
          userId,
          String(customer.subadmin_owner_id)
        ).run();

        if (
          !insert.success ||
          Number(insert.meta?.changes || 0) !== 1
        ) {
          return json({
            success: false,
            message: "Unable to create Sub-Admin deposit request."
          }, 409);
        }

        const requestId = insert.meta?.last_row_id || null;

        if (requestId !== null) {
          await notifyDepositRequest(env, {
            requestId,
            userId,
            amount,
            currency: paymentMethod.currency || "BDT",
            method: paymentMethod.name,
            ownerId: customer.subadmin_owner_id,
            ownerRole: "subadmin"
          });
        }

        return json({
          success: true,
          message: "Deposit request submitted to your Sub-Admin.",
          requestId,
          status: "pending",
          source: "subadmin",
          currency: paymentMethod.currency || "BDT",
          rateAmount,
          ratePoints,
          suggestedPoints: creditedPoints
        }, 201);
      }

      /*
      ==============================================
      SUPER ADMIN PAYMENT METHOD
      ==============================================
      */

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
        WHERE id = ?
          AND active = 1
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
        !validRate(rateAmount) ||
        !validRate(ratePoints)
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

      const existingSubAdmin = await env.DB.prepare(`
        SELECT id
        FROM subadmin_deposits
        WHERE transaction_ref = ? COLLATE NOCASE
        LIMIT 1
      `).bind(transactionId).first();

      if (existing || existingSubAdmin) {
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
        paymentMethod.currency || "BDT",
        amount,
        senderAccount,
        transactionId,
        rateAmount,
        ratePoints
      ).run();

      const requestId = insert.meta?.last_row_id || null;

      const suggestedPoints = Math.round(
        (amount / rateAmount) * ratePoints * 100
      ) / 100;

      if (requestId !== null) {
        await notifyDepositRequest(env, {
          requestId,
          userId,
          amount,
          currency: paymentMethod.currency || "BDT",
          method: paymentMethod.name,
          ownerRole: "admin"
        });
      }

      return json({
        success: true,
        message: "Deposit request submitted. Waiting for admin review.",
        requestId,
        status: "pending",
        source: "admin",
        currency: paymentMethod.currency || "BDT",
        suggestedPoints
      }, 201);

    } catch (error) {
      console.error("Deposit submit error:", error);

      const message = String(
        error?.message || ""
      ).toLowerCase();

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

  /*
  ================================================
  GET /api/deposit/requests
  ================================================
  */

  if (
    path === "/api/deposit/requests" &&
    method === "GET"
  ) {
    const limit = getLimit(
      url.searchParams.get("limit"),
      20
    );

    const offset = Math.max(
      0,
      Number.parseInt(
        url.searchParams.get("offset") || "0",
        10
      ) || 0
    );

    try {
      const [adminResult, subadminResult] = await Promise.all([
        env.DB.prepare(`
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
            reviewed_at,
            'admin' AS source
          FROM deposit_requests
          WHERE user_id = ?
        `).bind(userId).all(),

        env.DB.prepare(`
          SELECT
            d.id,
            pm.name AS method,
            pm.currency,
            d.amount,
            d.rate_amount,
            d.rate_points,
            d.transaction_ref AS transaction_id,
            d.status,
            d.credited_points,
            COALESCE(d.admin_note, '') AS rejection_reason,
            d.created_at,
            d.reviewed_at,
            'subadmin' AS source
          FROM subadmin_deposits d
          LEFT JOIN subadmin_payment_methods pm
            ON pm.id = d.payment_method_id
          WHERE d.user_id = ?
        `).bind(userId).all()
      ]);

      const requests = [
        ...(adminResult.results || []),
        ...(subadminResult.results || [])
      ].sort((a, b) =>
        String(b.created_at || "").localeCompare(
          String(a.created_at || "")
        )
      ).slice(offset, offset + limit);

      return json({
        success: true,
        requests,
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
