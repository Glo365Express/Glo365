
/**
 * GLO 365
 * Authentication & Authorization Middleware
 * Cloudflare Workers + D1
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Create Base64 URL-safe string.
 */
function base64url(bytes) {
  let binary = "";

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/**
 * Decode Base64 URL-safe string.
 */
function decodeBase64url(value) {
  if (typeof value !== "string") {
    throw new Error("Invalid token encoding.");
  }

  const base64 = value
    .replace(/-/g, "+")
    .replace(/_/g, "/");

  const padded = base64 + "=".repeat(
    (4 - base64.length % 4) % 4
  );

  return Uint8Array.from(
    atob(padded),
    character => character.charCodeAt(0)
  );
}

/**
 * SHA-256 token hash.
 */
async function sha256(value) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(value)
  );

  return base64url(new Uint8Array(digest));
}

/**
 * Read Bearer token.
 */
export function getBearerToken(request) {
  const authorization =
    request.headers.get("Authorization") || "";

  if (!authorization.startsWith("Bearer ")) {
    return "";
  }

  return authorization.slice(7).trim();
}

/**
 * Verify JWT signature and payload.
 */
export async function verifyJwt(token, secret) {
  try {
    if (
      typeof token !== "string" ||
      typeof secret !== "string" ||
      secret.length < 32
    ) {
      return null;
    }

    const parts = token.split(".");

    if (parts.length !== 3) {
      return null;
    }

    const [encodedHeader, encodedPayload, signature] = parts;

    const header = JSON.parse(
      decoder.decode(decodeBase64url(encodedHeader))
    );

    if (
      header.alg !== "HS256" ||
      header.typ !== "JWT"
    ) {
      return null;
    }

    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      {
        name: "HMAC",
        hash: "SHA-256"
      },
      false,
      ["verify"]
    );

    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      decodeBase64url(signature),
      encoder.encode(`${encodedHeader}.${encodedPayload}`)
    );

    if (!valid) {
      return null;
    }

    const payload = JSON.parse(
      decoder.decode(decodeBase64url(encodedPayload))
    );

    const now = Math.floor(Date.now() / 1000);

    if (
      payload.iss !== "glo365" ||
      !Number.isSafeInteger(Number(payload.id)) ||
      Number(payload.id) <= 0 ||
      !Number.isFinite(payload.exp) ||
      payload.exp <= now
    ) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

/**
 * Authenticate a request using JWT + D1 session.
 */
export async function authenticate(request, env) {
  if (!env?.DB) {
    throw new Error("D1 database binding DB is missing.");
  }

  if (
    typeof env.JWT_SECRET !== "string" ||
    env.JWT_SECRET.length < 32
  ) {
    throw new Error("Worker JWT_SECRET is not configured.");
  }

  const token = getBearerToken(request);

  if (!token) {
    return null;
  }

  const payload = await verifyJwt(
    token,
    env.JWT_SECRET
  );

  if (!payload) {
    return null;
  }

  const tokenHash = await sha256(token);

  const user = await env.DB.prepare(`
    SELECT
      s.id AS session_id,
      s.token_hash,
      u.id,
      u.username,
      u.email,
      u.role,
      u.status,
      u.balance,
      u.referral_code,
      u.referred_by,
      u.created_at
    FROM auth_sessions s
    INNER JOIN users u
      ON u.id = s.user_id
    WHERE s.token_hash = ?
      AND s.user_id = ?
      AND s.revoked_at IS NULL
      AND s.expires_at > ?
    LIMIT 1
  `).bind(
    tokenHash,
    Number(payload.id),
    new Date().toISOString()
  ).first();

  if (!user || user.status !== "active") {
    return null;
  }

  return {
    token,
    tokenHash,
    payload,
    user
  };
}

/**
 * Require logged-in user.
 */
export function requireAuth(auth) {
  if (!auth || !auth.user) {
    return {
      success: false,
      message: "Authentication required.",
      status: 401
    };
  }

  return null;
}

/**
 * Require Admin.
 */
export function requireAdmin(auth) {
  const denied = requireAuth(auth);

  if (denied) {
    return denied;
  }

  if (auth.user.role !== "admin") {
    return {
      success: false,
      message: "Admin permission required.",
      status: 403
    };
  }

  return null;
}

/**
 * Require Primary Admin.
 */
export function requirePrimaryAdmin(auth) {
  const denied = requireAuth(auth);

  if (denied) {
    return denied;
  }

  if (
    auth.user.role !== "admin" ||
    String(auth.user.username).toLowerCase() !== "adminglo365"
  ) {
    return {
      success: false,
      message: "Primary Admin permission required.",
      status: 403
    };
  }

  return null;
}

/**
 * Require one of the allowed roles.
 */
export function requireRole(auth, allowedRoles = []) {
  const denied = requireAuth(auth);

  if (denied) {
    return denied;
  }

  if (
    !Array.isArray(allowedRoles) ||
    !allowedRoles.includes(auth.user.role)
  ) {
    return {
      success: false,
      message: "You do not have permission.",
      status: 403
    };
  }

  return null;
}

/**
 * Revoke current session.
 */
export async function revokeCurrentSession(auth, env) {
  if (!auth?.tokenHash || !env?.DB) {
    return false;
  }

  await env.DB.prepare(`
    UPDATE auth_sessions
    SET revoked_at = CURRENT_TIMESTAMP
    WHERE token_hash = ?
      AND revoked_at IS NULL
  `).bind(auth.tokenHash).run();

  return true;
}

/**
 * Revoke all sessions belonging to a user.
 */
export async function revokeAllUserSessions(userId, env) {
  const id = Number(userId);

  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error("Invalid user ID.");
  }

  await env.DB.prepare(`
    UPDATE auth_sessions
    SET revoked_at = CURRENT_TIMESTAMP
    WHERE user_id = ?
      AND revoked_at IS NULL
  `).bind(id).run();

  return true;
}
