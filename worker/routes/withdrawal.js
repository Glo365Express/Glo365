
import { authenticate } from "../middleware/auth.js";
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

const fail = (message, status = 400) =>
  json({ success: false, message }, status);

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

async function getUserBalance(env, userId) {
  return env.DB.prepare(`
    SELECT balance
    FROM users
    WHERE id = ?
    LIMIT 1
  `).bind(userId).first();
}

/*
 * Pending withdrawals from both tables reserve points.
 * This prevents a customer from submitting requests
 * through different routes beyond their available balance.
 */
async function getReservedPoints(env, userId) {
  const result = await env.DB.prepare(`
    SELECT
      (
        SELECT COALESCE(SUM(amount), 0)
        FROM withdrawal_requests
        WHERE user_id = ?
          AND status = 'pending'
          AND COALESCE(points_deducted, 0) = 0
      )
      +
      (
        SELECT COALESCE(SUM(amount), 0)
        FROM subadmin_withdrawals
        WHERE user_id = ?
          AND status = 'pending'
      ) AS reserved
  `).bind(userId, userId).first();

  return Number(result?.reserved || 0);
}

/*
=====================================================
  WITHDRAWAL REQUEST NOTIFICATIONS
=====================================================
  Notify:
  1. Primary Super Admin
  2. Customer's owning Sub-Admin

  Notification failure must not cancel a request.
=====================================================
*/

async function notifyWithdrawalRequest(
  env,
  userId,
  requestId,
  amount,
  method
) {
  try {
    const customer = await env.DB.prepare(`
      SELECT id, username, subadmin_owner_id
      FROM users
      WHERE id = ?
      LIMIT 1
    `).bind(userId).first();

    if (!customer) return;

    const primaryAdmin = await env.DB.prepare(`
      SELECT id
      FROM users
      WHERE role = 'admin'
        AND lower(username) = 'chawdree'
      LIMIT 1
    `).first();

    const recipients = new Set();

    if (primaryAdmin?.id) {
      recipients.add(primaryAdmin.id);
    }

    if (customer.subadmin_owner_id) {
      const owner = await env.DB.prepare(`
        SELECT id
        FROM users
        WHERE id = ?
          AND role = 'subadmin'
          AND status = 'active'
        LIMIT 1
      `).bind(customer.subadmin_owner_id).first();

      if (owner?.id) {
        recipients.add(owner.id);
      }
    }

    const customerName = String(
      customer.username || customer.id
    );

    for (const recipientUserId of recipients) {
      try {
        await createUserNotification(env, {
          recipientUserId,
          createdByUserId: null,
          title: "New Withdrawal Request",
          message:
            `${customerName} submitted a withdrawal request ` +
            `for ${amount} points using ${method}.`,
          type: "withdrawal",
          data: {
            request_id: requestId,
            user_id: userId,
            amount,
            method,
            status: "pending"
          },
          eventKey: `withdrawal-request:${requestId}:${recipientUserId}`
        });
      } catch (error) {
        console.error(
          "Withdrawal recipient notification error:",
          error
        );
      }
    }
  } catch (error) {
    console.error(
      "Withdrawal request notification error:",
      error
    );
  }
}

export async function handleWithdrawalRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (!path.startsWith("/api/withdrawal")) {
    return null;
  }

  if (!env.DB) {
    return fail("Database connection unavailable.", 500);
  }

  const auth = await authenticate(request, env);

  if (!auth?.user) {
    return fail("Authentication required.", 401);
  }

  const userId = String(auth.user.id);

  try {
    /* ======================================
       GET /api/withdrawal

       Wallet balance + withdrawal history
    ====================================== */

    if (
      path === "/api/withdrawal" &&
      method === "GET"
    ) {
      const limit = validLimit(
        url.searchParams.get("limit")
      );

      const offset = Math.max(
        0,
        Number.parseInt(
          url.searchParams.get("offset") || "0",
          10
        ) || 0
      );

      const user = await env.DB.prepare(`
        SELECT id, balance, status
        FROM users
        WHERE id = ?
        LIMIT 1
      `).bind(userId).first();

      if (!user) {
        return fail("User account not found.", 404);
      }

      const [adminResult, subadminResult] = await Promise.all([
        env.DB.prepare(`
          SELECT
            id,
            amount,
            method,
            account,
            status,
            rejection_reason,
            points_deducted,
            created_at,
            reviewed_at,
            'admin' AS source
          FROM withdrawal_requests
          WHERE user_id = ?
        `).bind(userId).all(),

        env.DB.prepare(`
          SELECT
            id,
            amount,
            payout_method AS method,
            payout_account AS account,
            status,
            COALESCE(admin_note, '') AS rejection_reason,
            CASE
              WHEN status = 'approved' THEN amount
              ELSE 0
            END AS points_deducted,
            created_at,
            reviewed_at,
            'subadmin' AS source
          FROM subadmin_withdrawals
          WHERE user_id = ?
        `).bind(userId).all()
      ]);

      const requests = [
        ...(adminResult.results || []),
        ...(subadminResult.results || [])
      ].sort((a, b) => {
        const dateA = new Date(a.created_at || 0).getTime();
        const dateB = new Date(b.created_at || 0).getTime();
        return dateB - dateA || Number(b.id) - Number(a.id);
      });

      const reserved = await getReservedPoints(
        env,
        userId
      );

      const balance = Number(user.balance || 0);

      return json({
        success: true,
        balance,
        reserved,
        available_balance: Math.max(0, balance - reserved),
        requests: requests.slice(offset, offset + limit),
        pagination: {
          limit,
          offset,
          total: requests.length
        }
      });
    }

    /* ======================================
       POST /api/withdrawal/request

       Customer requests withdrawal.

       Super Admin customer:
         withdrawal_requests

       Sub-Admin customer:
         subadmin_withdrawals
    ====================================== */

    if (
      path === "/api/withdrawal/request" &&
      method === "POST"
    ) {
      const body = await readBody(request);

      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body)
      ) {
        return fail("Invalid request body.");
      }

      const amount = Number(body.amount);

      const payoutMethod = String(
        body.method || ""
      ).trim();

      const payoutAccount = String(
        body.account || ""
      ).trim();

      if (
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        amount > 100000000
      ) {
        return fail(
          "Withdrawal amount must be a positive whole number."
        );
      }

      const allowedMethods = [
        "Google Pay",
        "PayPal",
        "bKash",
        "Nagad",
        "Binance",
        "RedotPay",
        "Bank Transfer"
      ];

      if (!allowedMethods.includes(payoutMethod)) {
        return fail("Invalid withdrawal method.");
      }

      if (
        payoutAccount.length < 4 ||
        payoutAccount.length > 180
      ) {
        return fail(
          "Enter valid receiving account details."
        );
      }

      if (
        containsRestrictedDetails(payoutMethod) ||
        containsRestrictedDetails(payoutAccount)
      ) {
        return fail(
          "Card details, PIN, CVV, OTP and passwords are not accepted."
        );
      }

      const user = await env.DB.prepare(`
        SELECT
          id,
          balance,
          status,
          role,
          subadmin_owner_id
        FROM users
        WHERE id = ?
        LIMIT 1
      `).bind(userId).first();

      if (!user) {
        return fail("User account not found.", 404);
      }

      if (user.status !== "active") {
        return fail("Your account is not active.", 403);
      }

      if (user.role !== "user") {
        return fail(
          "Only customer accounts can submit withdrawal requests.",
          403
        );
      }

      /*
       * Verify Sub-Admin ownership.
       * Do not trust an owner ID sent by the frontend.
       */
      let ownerId = null;

      if (user.subadmin_owner_id) {
        const owner = await env.DB.prepare(`
          SELECT id
          FROM users
          WHERE id = ?
            AND role = 'subadmin'
            AND status = 'active'
          LIMIT 1
        `).bind(user.subadmin_owner_id).first();

        if (!owner) {
          return fail(
            "Your Sub-Admin account is unavailable. Please contact support.",
            403
          );
        }

        ownerId = String(owner.id);
      }

      /*
       * Sub-Admin customer:
       * Insert into subadmin_withdrawals.
       *
       * Ownership trigger in D1 verifies that
       * this customer belongs to this Sub-Admin.
       */
      if (ownerId) {
        const result = await env.DB.prepare(`
          INSERT INTO subadmin_withdrawals (
            subadmin_id,
            user_id,
            amount,
            payout_method,
            payout_account,
            status
          )
          SELECT
            ?,
            ?,
            ?,
            ?,
            ?,
            'pending'
          WHERE
            (
              SELECT balance
              FROM users
              WHERE id = ?
                AND role = 'user'
                AND status = 'active'
                AND subadmin_owner_id = ?
            )
            -
            (
              SELECT
                (
                  SELECT COALESCE(SUM(amount), 0)
                  FROM withdrawal_requests
                  WHERE user_id = ?
                    AND status = 'pending'
                    AND COALESCE(points_deducted, 0) = 0
                )
                +
                (
                  SELECT COALESCE(SUM(amount), 0)
                  FROM subadmin_withdrawals
                  WHERE user_id = ?
                    AND status = 'pending'
                )
            ) >= ?
        `).bind(
          ownerId,
          userId,
          amount,
          payoutMethod,
          payoutAccount,
          userId,
          ownerId,
          userId,
          userId,
          amount
        ).run();

        if (
          !result.success ||
          Number(result.meta?.changes || 0) !== 1
        ) {
          return fail(
            "Insufficient available balance. Pending withdrawal requests are reserved.",
            400
          );
        }

        const requestId = result.meta?.last_row_id || null;

        if (requestId !== null) {
          await notifyWithdrawalRequest(
            env,
            userId,
            requestId,
            amount,
            payoutMethod
          );
        }

        const updatedBalance = await getUserBalance(
          env,
          userId
        );

        const reserved = await getReservedPoints(
          env,
          userId
        );

        return json({
          success: true,
          message: "Withdrawal request submitted to your Sub-Admin successfully.",
          requestId,
          source: "subadmin",
          amount,
          status: "pending",
          pointsDeducted: 0,
          balance: Number(updatedBalance?.balance || 0),
          reserved,
          available_balance: Math.max(
            0,
            Number(updatedBalance?.balance || 0) - reserved
          )
        }, 201);
      }

      /*
       * Super Admin customer:
       * Keep the existing withdrawal_requests flow.
       */
      const result = await env.DB.prepare(`
        INSERT INTO withdrawal_requests (
          user_id,
          amount,
          method,
          account,
          status,
          points_deducted
        )
        SELECT
          ?,
          ?,
          ?,
          ?,
          'pending',
          0
        WHERE
          (
            SELECT balance
            FROM users
            WHERE id = ?
              AND role = 'user'
              AND status = 'active'
              AND subadmin_owner_id IS NULL
          )
          -
          (
            SELECT
              (
                SELECT COALESCE(SUM(amount), 0)
                FROM withdrawal_requests
                WHERE user_id = ?
                  AND status = 'pending'
                  AND COALESCE(points_deducted, 0) = 0
              )
              +
              (
                SELECT COALESCE(SUM(amount), 0)
                FROM subadmin_withdrawals
                WHERE user_id = ?
                  AND status = 'pending'
              )
          ) >= ?
      `).bind(
        userId,
        amount,
        payoutMethod,
        payoutAccount,
        userId,
        userId,
        userId,
        amount
      ).run();

      if (
        !result.success ||
        Number(result.meta?.changes || 0) !== 1
      ) {
        return fail(
          "Insufficient available balance. Pending withdrawal requests are reserved.",
          400
        );
      }

      const requestId = result.meta?.last_row_id || null;

      if (requestId !== null) {
        await notifyWithdrawalRequest(
          env,
          userId,
          requestId,
          amount,
          payoutMethod
        );
      }

      const updatedBalance = await getUserBalance(
        env,
        userId
      );

      const reserved = await getReservedPoints(
        env,
        userId
      );

      return json({
        success: true,
        message: "Withdrawal request submitted successfully.",
        requestId,
        source: "admin",
        amount,
        status: "pending",
        pointsDeducted: 0,
        balance: Number(updatedBalance?.balance || 0),
        reserved,
        available_balance: Math.max(
          0,
          Number(updatedBalance?.balance || 0) - reserved
        )
      }, 201);
    }

    return fail("Withdrawal route not found.", 404);

  } catch (error) {
    console.error("Withdrawal API error:", error);

    return fail(
      "Unable to process withdrawal request.",
      500
    );
  }
}
