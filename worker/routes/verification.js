/**
 * GLO 365 - User Verification Routes
 * Cloudflare Workers + D1
 *
 * Encryption: AES-256-GCM
 * Secret: VERIFICATION_ENCRYPTION_KEY
 *
 * User:
 * GET  /api/verification/me
 * POST /api/verification
 *
 * Primary Admin:
 * GET   /api/admin/verifications
 * GET   /api/admin/verifications/:userId
 * PATCH /api/admin/verifications/:userId
 *
 * User IDs: TEXT / UUID
 */

import { authenticate } from "../middleware/auth.js";
import { requirePrimaryAdminPermission } from "../middleware/permissions.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });

const cleanText = (value, max = 150) =>
  typeof value === "string"
    ? value.trim().slice(0, max)
    : "";

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function hexToBytes(hex) {
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("INVALID_ENCRYPTION_KEY");
  }

  const bytes = new Uint8Array(32);

  for (let i = 0; i < 32; i++) {
    bytes[i] = parseInt(
      hex.slice(i * 2, i * 2 + 2),
      16
    );
  }

  return bytes;
}

function toBase64(bytes) {
  let binary = "";

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary);
}

function fromBase64(value) {
  return Uint8Array.from(
    atob(value),
    character => character.charCodeAt(0)
  );
}

async function getEncryptionKey(env) {
  if (
    typeof env.VERIFICATION_ENCRYPTION_KEY !== "string" ||
    !env.VERIFICATION_ENCRYPTION_KEY.trim()
  ) {
    throw new Error("VERIFICATION_KEY_MISSING");
  }

  const raw = hexToBytes(
    env.VERIFICATION_ENCRYPTION_KEY.trim()
  );

  return crypto.subtle.importKey(
    "raw",
    raw,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"]
  );
}

async function encryptValue(value, env) {
  const key = await getEncryptionKey(env);

  const iv = crypto.getRandomValues(
    new Uint8Array(12)
  );

  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(String(value))
  );

  return [
    toBase64(iv),
    toBase64(new Uint8Array(encrypted))
  ].join(".");
}

async function decryptValue(value, env) {
  const parts = String(value || "").split(".");

  if (parts.length !== 2) {
    throw new Error("INVALID_ENCRYPTED_VALUE");
  }

  const key = await getEncryptionKey(env);

  const decrypted = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromBase64(parts[0])
    },
    key,
    fromBase64(parts[1])
  );

  return decoder.decode(decrypted);
}

function maskValue(value, first = 1, last = 2) {
  const text = String(value || "");

  if (!text) return "";

  if (text.length <= first + last) {
    return "*".repeat(text.length);
  }

  return (
    text.slice(0, first) +
    "*".repeat(
      Math.min(8, text.length - first - last)
    ) +
    text.slice(-last)
  );
}

function validateVerificationInput(body) {
  const legalName = cleanText(
    body.legal_name,
    120
  );

  const documentType = cleanText(
    body.document_type,
    20
  ).toUpperCase();

  const documentNumber = cleanText(
    body.document_number,
    40
  ).toUpperCase();

  const phone = cleanText(
    body.phone,
    20
  );

  const email = cleanText(
    body.email,
    150
  ).toLowerCase();

  if (
    legalName.length < 3 ||
    !/^[\p{L}\p{M} .'-]+$/u.test(legalName)
  ) {
    return {
      error: "Enter a valid legal name."
    };
  }

  if (
    !["NID", "PASSPORT"].includes(documentType)
  ) {
    return {
      error: "Document type must be NID or PASSPORT."
    };
  }

  if (
    documentNumber.length < 5 ||
    !/^[A-Z0-9-]+$/.test(documentNumber)
  ) {
    return {
      error: "Invalid document number."
    };
  }

  if (!/^\+?[0-9]{8,15}$/.test(phone)) {
    return {
      error: "Enter a valid phone number."
    };
  }

  if (
    email.length > 150 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    return {
      error: "Enter a valid email address."
    };
  }

  return {
    value: {
      legalName,
      documentType,
      documentNumber,
      phone,
      email
    }
  };
}

async function publicVerificationView(row, env) {
  const name = await decryptValue(
    row.legal_name_enc,
    env
  );

  const document = await decryptValue(
    row.document_number_enc,
    env
  );

  const phone = await decryptValue(
    row.phone_enc,
    env
  );

  const email = await decryptValue(
    row.email_enc,
    env
  );

  return {
    id: row.id,
    user_id: row.user_id,
    document_type: row.document_type,
    legal_name: maskValue(name, 1, 1),
    document_number: maskValue(document, 2, 2),
    phone: maskValue(phone, 3, 2),
    email: maskValue(email, 1, 8),
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

async function writeAuditLog(
  env,
  actorId,
  action,
  targetUserId,
  details = {}
) {
  await env.DB.prepare(`
    INSERT INTO audit_logs(
      actor_id,
      action,
      target_user_id,
      details
    )
    VALUES(?,?,?,?)
  `).bind(
    actorId,
    action,
    targetUserId || null,
    JSON.stringify(details)
  ).run();
}

function isEncryptionError(error) {
  return [
    "VERIFICATION_KEY_MISSING",
    "INVALID_ENCRYPTION_KEY"
  ].includes(error?.message);
}

/**
 * Decode and validate a TEXT / UUID User ID
 * from the Admin verification URL.
 */
function getTargetUserId(match) {
  if (!match || !match[1]) {
    return "";
  }

  try {
    const targetUserId = decodeURIComponent(
      match[1]
    ).trim();

    if (
      !targetUserId ||
      targetUserId.length > 128
    ) {
      return "";
    }

    return targetUserId;
  } catch {
    return "";
  }
}

export async function handleVerificationRoutes(
  request,
  env,
  url
) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  // =========================================
  // ROUTE MATCHING
  // =========================================

  const isUserRoute =
    path === "/api/verification" ||
    path === "/api/verification/me";

  const isAdminRoute =
    path === "/api/admin/verifications" ||
    /^\/api\/admin\/verifications\/[^/]+$/.test(path);

  if (!isUserRoute && !isAdminRoute) {
    return null;
  }

  if (!env?.DB) {
    return json({
      success: false,
      message: "Database is unavailable."
    }, 503);
  }

  // =========================================
  // AUTHENTICATION
  // =========================================

  let auth;

  try {
    auth = await authenticate(request, env);
  } catch {
    return json({
      success: false,
      message: "Authentication service unavailable."
    }, 503);
  }

  if (!auth?.user) {
    return json({
      success: false,
      message: "Authentication required."
    }, 401);
  }

  // D1 User IDs are TEXT / UUID.
  // Never convert User IDs to Number.
  const userId = String(
    auth.user.id ?? ""
  ).trim();

  if (
    !userId ||
    userId.length > 128
  ) {
    return json({
      success: false,
      message: "Invalid authenticated user ID."
    }, 401);
  }

  try {
    // =========================================
    // USER: GET VERIFICATION STATUS
    // GET /api/verification/me
    // =========================================

    if (
      path === "/api/verification/me" &&
      method === "GET"
    ) {
      const row = await env.DB.prepare(`
        SELECT *
        FROM user_verifications
        WHERE user_id = ?
        LIMIT 1
      `).bind(userId).first();

      if (!row) {
        return json({
          success: true,
          submitted: false,
          verification: null
        });
      }

      return json({
        success: true,
        submitted: true,
        verification: await publicVerificationView(
          row,
          env
        )
      });
    }

    // =========================================
    // USER: SUBMIT VERIFICATION
    // POST /api/verification
    // =========================================

    if (
      path === "/api/verification" &&
      method === "POST"
    ) {
      const body = await readBody(request);

      if (!body) {
        return json({
          success: false,
          message: "Invalid request body."
        }, 400);
      }

      const checked = validateVerificationInput(
        body
      );

      if (checked.error) {
        return json({
          success: false,
          message: checked.error
        }, 400);
      }

      const existing = await env.DB.prepare(`
        SELECT id
        FROM user_verifications
        WHERE user_id = ?
        LIMIT 1
      `).bind(userId).first();

      if (existing) {
        return json({
          success: false,
          message: "Verification has already been submitted."
        }, 409);
      }

      const v = checked.value;

      const encryptedName = await encryptValue(
        v.legalName,
        env
      );

      const encryptedDocument = await encryptValue(
        v.documentNumber,
        env
      );

      const encryptedPhone = await encryptValue(
        v.phone,
        env
      );

      const encryptedEmail = await encryptValue(
        v.email,
        env
      );

      await env.DB.prepare(`
        INSERT INTO user_verifications(
          user_id,
          legal_name_enc,
          document_type,
          document_number_enc,
          phone_enc,
          email_enc,
          status
        )
        VALUES(?,?,?,?,?,?, 'pending')
      `).bind(
        userId,
        encryptedName,
        v.documentType,
        encryptedDocument,
        encryptedPhone,
        encryptedEmail
      ).run();

      await writeAuditLog(
        env,
        userId,
        "verification_submitted",
        userId,
        {
          document_type: v.documentType
        }
      );

      return json({
        success: true,
        message: "Verification submitted for Admin review.",
        status: "pending"
      });
    }

    // =========================================
    // ADMIN ROUTES - PRIMARY ADMIN ONLY
    // =========================================

    if (isAdminRoute) {
      const denied =
        requirePrimaryAdminPermission(auth);

      if (denied) {
        return json({
          success: false,
          message: denied.message
        }, denied.status || 403);
      }
    }

    // =========================================
    // ADMIN: VERIFICATION LIST
    // GET /api/admin/verifications
    // =========================================

    if (
      path === "/api/admin/verifications" &&
      method === "GET"
    ) {
      const status = cleanText(
        url.searchParams.get("status"),
        20
      );

      const allowedStatuses = [
        "pending",
        "verified",
        "corrected",
        "rejected"
      ];

      if (
        status &&
        !allowedStatuses.includes(status)
      ) {
        return json({
          success: false,
          message: "Invalid verification status."
        }, 400);
      }

      const rows = await env.DB.prepare(`
        SELECT
          v.id,
          v.user_id,
          u.username,
          v.document_type,
          v.status,
          v.created_at,
          v.updated_at
        FROM user_verifications v
        JOIN users u ON u.id = v.user_id
        WHERE (? = '' OR v.status = ?)
        ORDER BY v.created_at DESC
        LIMIT 200
      `).bind(
        status,
        status
      ).all();

      return json({
        success: true,
        verifications: rows.results || []
      });
    }

    // =========================================
    // ADMIN: MATCH TEXT / UUID USER ID
    // =========================================

    const match = path.match(
      /^\/api\/admin\/verifications\/([^/]+)$/
    );

    // =========================================
    // ADMIN: VIEW FULL VERIFICATION
    // GET /api/admin/verifications/:userId
    // =========================================

    if (
      match &&
      method === "GET"
    ) {
      const targetUserId = getTargetUserId(match);

      if (!targetUserId) {
        return json({
          success: false,
          message: "Invalid user ID."
        }, 400);
      }

      const row = await env.DB.prepare(`
        SELECT v.*, u.username
        FROM user_verifications v
        JOIN users u ON u.id = v.user_id
        WHERE v.user_id = ?
        LIMIT 1
      `).bind(targetUserId).first();

      if (!row) {
        return json({
          success: false,
          message: "Verification not found."
        }, 404);
      }

      const full = {
        id: row.id,
        user_id: row.user_id,
        username: row.username,

        legal_name: await decryptValue(
          row.legal_name_enc,
          env
        ),

        document_type: row.document_type,

        document_number: await decryptValue(
          row.document_number_enc,
          env
        ),

        phone: await decryptValue(
          row.phone_enc,
          env
        ),

        email: await decryptValue(
          row.email_enc,
          env
        ),

        status: row.status,
        created_at: row.created_at,
        updated_at: row.updated_at
      };

      await writeAuditLog(
        env,
        userId,
        "verification_sensitive_data_viewed",
        targetUserId,
        {
          verification_id: row.id
        }
      );

      return json({
        success: true,
        verification: full
      });
    }

    // =========================================
    // ADMIN: REVIEW VERIFICATION
    // PATCH /api/admin/verifications/:userId
    // =========================================

    if (
      match &&
      method === "PATCH"
    ) {
      const targetUserId = getTargetUserId(match);

      if (!targetUserId) {
        return json({
          success: false,
          message: "Invalid user ID."
        }, 400);
      }

      const body = await readBody(request);

      if (
        !body ||
        ![
          "verified",
          "rejected",
          "corrected"
        ].includes(body.status)
      ) {
        return json({
          success: false,
          message: "Status must be verified, rejected or corrected."
        }, 400);
      }

      const row = await env.DB.prepare(`
        SELECT *
        FROM user_verifications
        WHERE user_id = ?
        LIMIT 1
      `).bind(targetUserId).first();

      if (!row) {
        return json({
          success: false,
          message: "Verification not found."
        }, 404);
      }

      // =========================================
      // ADMIN: CORRECT VERIFICATION INFORMATION
      // =========================================

      if (body.status === "corrected") {
        const current = {
          legal_name: await decryptValue(
            row.legal_name_enc,
            env
          ),

          document_type: row.document_type,

          document_number: await decryptValue(
            row.document_number_enc,
            env
          ),

          phone: await decryptValue(
            row.phone_enc,
            env
          ),

          email: await decryptValue(
            row.email_enc,
            env
          )
        };

        const merged = {
          legal_name:
            body.legal_name ?? current.legal_name,

          document_type:
            body.document_type ?? current.document_type,

          document_number:
            body.document_number ?? current.document_number,

          phone:
            body.phone ?? current.phone,

          email:
            body.email ?? current.email
        };

        const checked = validateVerificationInput(
          merged
        );

        if (checked.error) {
          return json({
            success: false,
            message: checked.error
          }, 400);
        }

        const v = checked.value;

        await env.DB.prepare(`
          UPDATE user_verifications
          SET
            legal_name_enc = ?,
            document_type = ?,
            document_number_enc = ?,
            phone_enc = ?,
            email_enc = ?,
            status = 'corrected',
            updated_by = ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE user_id = ?
        `).bind(
          await encryptValue(
            v.legalName,
            env
          ),

          v.documentType,

          await encryptValue(
            v.documentNumber,
            env
          ),

          await encryptValue(
            v.phone,
            env
          ),

          await encryptValue(
            v.email,
            env
          ),

          userId,
          targetUserId
        ).run();

      } else {

        // =========================================
        // ADMIN: VERIFY OR REJECT
        // =========================================

        await env.DB.prepare(`
          UPDATE user_verifications
          SET
            status = ?,
            updated_by = ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE user_id = ?
        `).bind(
          body.status,
          userId,
          targetUserId
        ).run();
      }

      // =========================================
      // AUDIT LOG
      // =========================================

      await writeAuditLog(
        env,
        userId,
        "verification_status_changed",
        targetUserId,
        {
          status: body.status
        }
      );

      return json({
        success: true,
        message: "Verification review saved."
      });
    }

    return json({
      success: false,
      message: "Method not allowed."
    }, 405);

  } catch (error) {
    if (isEncryptionError(error)) {
      return json({
        success: false,
        message: "Verification encryption is not configured correctly."
      }, 503);
    }

    // Avoid returning sensitive database
    // or encryption details.
    return json({
      success: false,
      message: "Verification request failed."
    }, 500);
  }
}
