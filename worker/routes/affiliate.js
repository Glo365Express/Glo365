
import bcrypt from "bcryptjs";
import { authenticate } from "../middleware/auth.js";
import {
  cleanText,
  readJson,
  validUsername,
  validEmail,
  validPassword
} from "../utils/helpers.js";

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

// Database stores commission as basis points:
// 5% = 500, 12.50% = 1250.
function rateToStorage(value) {
  const rate = Number(value);

  if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
    return null;
  }

  return Math.round(rate * 100);
}

function rateFromStorage(value) {
  return Number(value || 0) / 100;
}

async function audit(env, actorId, action, targetId, details = {}) {
  await env.DB.prepare(`
    INSERT INTO audit_logs (
      actor_id,
      action,
      target_user_id,
      details
    )
    VALUES (?, ?, ?, ?)
  `).bind(
    String(actorId),
    action,
    targetId ? String(targetId) : null,
    JSON.stringify(details)
  ).run();
}

export async function handleAdminAffiliateRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (!path.startsWith("/api/admin/affiliates")) {
    return null;
  }

  const auth = await authenticate(request, env);

  if (!auth?.user) {
    return fail("Authentication required.", 401);
  }

  if (
    auth.user.role !== "admin" ||
    auth.user.status !== "active"
  ) {
    return fail("Admin permission required.", 403);
  }

  try {
    // GET: Affiliate account list
    if (
      path === "/api/admin/affiliates" &&
      method === "GET"
    ) {
      const result = await env.DB.prepare(`
        SELECT
          u.id,
          u.username,
          u.email,
          u.status,
          u.referral_code,
          u.commission_rate,
          u.created_at,
          (
            SELECT COUNT(*)
            FROM users r
            WHERE r.referred_by_user_id = u.id
          ) AS referral_count
        FROM users u
        WHERE u.role = 'affiliate'
        ORDER BY u.created_at DESC
      `).all();

      const affiliates = (result.results || []).map(row => ({
        ...row,
        commission_rate: rateFromStorage(row.commission_rate),
        referral_count: Number(row.referral_count || 0)
      }));

      return json({
        success: true,
        affiliates
      });
    }

    // POST: Create Affiliate
    if (
      path === "/api/admin/affiliates" &&
      method === "POST"
    ) {
      const body = await readJson(request);

      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body)
      ) {
        return fail("Invalid request body.");
      }

      const username = cleanText(body.username, 30).toLowerCase();
      const email = cleanText(body.email, 150).toLowerCase();
      const password = body.password;
      const storedRate = rateToStorage(body.commission_rate);

      if (!validUsername(username)) {
        return fail(
          "Username must be 3-30 characters (a-z, 0-9, underscore)."
        );
      }

      if (!validEmail(email)) {
        return fail("Invalid email address.");
      }

      if (!validPassword(password, 8, 72)) {
        return fail("Password must be 8-72 characters.");
      }

      if (storedRate === null) {
        return fail("Commission rate must be between 0 and 100.");
      }

      const existing = await env.DB.prepare(`
        SELECT id
        FROM users
        WHERE username = ? COLLATE NOCASE
           OR email = ? COLLATE NOCASE
        LIMIT 1
      `).bind(username, email).first();

      if (existing) {
        return fail("Username or email already exists.", 409);
      }

      const id = crypto.randomUUID();

      const referralCode =
        "GLO" +
        crypto.randomUUID()
          .replace(/-/g, "")
          .slice(0, 12)
          .toUpperCase();

      const passwordHash = await bcrypt.hash(password, 12);

      await env.DB.batch([
        env.DB.prepare(`
          INSERT INTO users (
            id,
            username,
            email,
            password_hash,
            password_salt,
            role,
            status,
            referral_code,
            referred_by_user_id,
            subadmin_owner_id,
            email_verified,
            balance,
            commission_rate
          )
          VALUES (
            ?, ?, ?, ?, ?,
            'affiliate',
            'active',
            ?,
            NULL,
            NULL,
            0,
            10000,
            ?
          )
        `).bind(
          id,
          username,
          email,
          passwordHash,
          crypto.randomUUID(),
          referralCode,
          storedRate
        ),

        env.DB.prepare(`
          INSERT INTO profiles (user_id)
          VALUES (?)
        `).bind(id)
      ]);

      await audit(
        env,
        auth.user.id,
        "affiliate_created",
        id,
        {
          username,
          commission_rate: Number(body.commission_rate)
        }
      );

      const affiliate = await env.DB.prepare(`
        SELECT
          id,
          username,
          email,
          status,
          referral_code,
          commission_rate,
          created_at
        FROM users
        WHERE id = ?
        LIMIT 1
      `).bind(id).first();

      return json({
        success: true,
        message: "Affiliate account created successfully.",
        affiliate: {
          ...affiliate,
          commission_rate: rateFromStorage(
            affiliate.commission_rate
          )
        }
      }, 201);
    }

    // PATCH: Update commission rate
    const rateMatch = path.match(
      /^\/api\/admin\/affiliates\/([^/]+)\/rate$/
    );

    if (rateMatch && method === "PATCH") {
      const id = decodeURIComponent(rateMatch[1]);
      const body = await readJson(request);
      const storedRate = rateToStorage(body?.commission_rate);

      if (storedRate === null) {
        return fail("Commission rate must be between 0 and 100.");
      }

      const target = await env.DB.prepare(`
        SELECT id, role, commission_rate
        FROM users
        WHERE id = ?
        LIMIT 1
      `).bind(id).first();

      if (!target || target.role !== "affiliate") {
        return fail("Affiliate not found.", 404);
      }

      await env.DB.prepare(`
        UPDATE users
        SET
          commission_rate = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
          AND role = 'affiliate'
      `).bind(storedRate, id).run();

      await audit(
        env,
        auth.user.id,
        "affiliate_rate_changed",
        id,
        {
          old_rate: rateFromStorage(target.commission_rate),
          new_rate: Number(body.commission_rate)
        }
      );

      return json({
        success: true,
        message: "Commission rate updated."
      });
    }

    // PATCH: Suspend / Reactivate
    const statusMatch = path.match(
      /^\/api\/admin\/affiliates\/([^/]+)\/status$/
    );

    if (statusMatch && method === "PATCH") {
      const id = decodeURIComponent(statusMatch[1]);
      const body = await readJson(request);

      if (!["active", "suspended"].includes(body?.status)) {
        return fail("Invalid affiliate status.");
      }

      const target = await env.DB.prepare(`
        SELECT id, role, status
        FROM users
        WHERE id = ?
        LIMIT 1
      `).bind(id).first();

      if (!target || target.role !== "affiliate") {
        return fail("Affiliate not found.", 404);
      }

      await env.DB.prepare(`
        UPDATE users
        SET
          status = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
          AND role = 'affiliate'
      `).bind(body.status, id).run();

      await audit(
        env,
        auth.user.id,
        "affiliate_status_changed",
        id,
        {
          old_status: target.status,
          new_status: body.status
        }
      );

      return json({
        success: true,
        message: "Affiliate status updated."
      });
    }

    // GET: Loss Commission Ledger
    if (
      path === "/api/admin/affiliates/loss-commissions" &&
      method === "GET"
    ) {
      const result = await env.DB.prepare(`
        SELECT
          lc.id,
          lc.affiliate_id,
          a.username AS affiliate_username,
          lc.referred_user_id,
          r.username AS referred_username,
          lc.source_table,
          lc.source_bet_id,
          lc.loss_points,
          lc.commission_rate,
          lc.commission_amount,
          lc.created_at
        FROM affiliate_loss_commissions lc
        LEFT JOIN users a
          ON a.id = lc.affiliate_id
        LEFT JOIN users r
          ON r.id = lc.referred_user_id
        ORDER BY lc.created_at DESC, lc.id DESC
        LIMIT 500
      `).all();

      return json({
        success: true,
        commissions: (result.results || []).map(row => ({
          ...row,
          commission_rate: rateFromStorage(row.commission_rate)
        }))
      });
    }

    return fail("Affiliate admin route not found.", 404);

  } catch (error) {
    const message = String(error?.message || "").toLowerCase();

    if (
      message.includes("unique") ||
      message.includes("constraint")
    ) {
      return fail(
        "Username, email or referral code already exists.",
        409
      );
    }

    console.error("Admin affiliate route error:", error);

    return fail(
      "Unable to process Affiliate request.",
      500
    );
  }
}
