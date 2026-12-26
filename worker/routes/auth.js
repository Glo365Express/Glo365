
/**
 * GLO 365
 * Authentication Routes
 * Cloudflare Workers + D1
 *
 * TEXT UUID user IDs
 */

import bcrypt from "bcryptjs";
import {
  authenticate,
  revokeCurrentSession
} from "../middleware/auth.js";

const encoder = new TextEncoder();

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
  return json({ success: false, message }, status);
}

async function readBody(request) {
  try {
    const body = await request.json();

    return body &&
      typeof body === "object" &&
      !Array.isArray(body)
      ? body
      : null;

  } catch {
    return null;
  }
}

function cleanText(value, max = 150) {
  return typeof value === "string"
    ? value.trim().slice(0, max)
    : "";
}

function validUsername(value) {
  return /^[a-z0-9_]{3,30}$/.test(value);
}

function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
    && value.length <= 150;
}

function validPassword(value) {
  return typeof value === "string"
    && value.length >= 6
    && value.length <= 16;
}

function base64url(value) {
  const bytes = value instanceof Uint8Array
    ? value
    : encoder.encode(value);

  let binary = "";

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function sha256(value) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(value)
  );

  return base64url(new Uint8Array(digest));
}

async function signToken(payload, secret) {
  const header = base64url(JSON.stringify({
    alg: "HS256",
    typ: "JWT"
  }));

  const body = base64url(JSON.stringify(payload));
  const unsigned = `${header}.${body}`;

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    {
      name: "HMAC",
      hash: "SHA-256"
    },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(unsigned)
  );

  return `${unsigned}.${base64url(
    new Uint8Array(signature)
  )}`;
}

/**
 * Create session with TEXT IDs.
 */
async function createSession(userId, env) {
  if (
    typeof userId !== "string" ||
    !userId.trim()
  ) {
    throw new Error("Invalid user ID.");
  }

  const now = Math.floor(Date.now() / 1000);
  const expires = now + 7 * 24 * 60 * 60;

  const token = await signToken({
    iss: "glo365",
    id: userId,
    iat: now,
    exp: expires
  }, env.JWT_SECRET);

  const tokenHash = await sha256(token);
  const sessionId = crypto.randomUUID();

  await env.DB.prepare(`
    INSERT INTO auth_sessions (
      id,
      user_id,
      token_hash,
      expires_at
    )
    VALUES (?, ?, ?, ?)
  `).bind(
    sessionId,
    userId,
    tokenHash,
    new Date(expires * 1000).toISOString()
  ).run();

  return token;
}

/**
 * Public user response.
 */
function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    country: user.country || "",
    country_code: user.country_code || "",
    role: user.role,
    status: user.status,
    balance: Number(user.balance || 0),
    referral_code: user.referral_code || "",
    referred_by_user_id:
      user.referred_by_user_id || null,
    created_at: user.created_at
  };
}

function validateEnvironment(env) {
  if (!env?.DB) {
    return error(
      "D1 database binding DB is missing.",
      500
    );
  }

  if (
    typeof env.JWT_SECRET !== "string" ||
    env.JWT_SECRET.length < 32
  ) {
    return error(
      "Worker JWT_SECRET is not configured.",
      500
    );
  }

  return null;
}

/**
 * GET /api/auth/username-availability
 */
async function usernameAvailability(url, env) {
  const username = cleanText(
    url.searchParams.get("username"),
    30
  ).toLowerCase();

  if (
    !validUsername(username) ||
    username === "adminglo365"
  ) {
    return json({
      success: true,
      available: false,
      valid: false
    });
  }

  const found = await env.DB.prepare(`
    SELECT id
    FROM users
    WHERE username = ? COLLATE NOCASE
    LIMIT 1
  `).bind(username).first();

  return json({
    success: true,
    available: !found,
    valid: true
  });
}

/**
 * POST /api/auth/register
 */
async function register(request, env) {
  const body = await readBody(request);

  if (!body) {
    return error("Invalid request body.");
  }

  const username = cleanText(
    body.username,
    30
  ).toLowerCase();

  const email = cleanText(
    body.email,
    150
  ).toLowerCase();

  const password = body.password;

  const country = cleanText(
    body.country,
    100
  );

  const countryCode = cleanText(
    body.country_code,
    10
  ).toUpperCase();

  const referralCode = cleanText(
    body.referral_code,
    30
  ).toUpperCase();

  if (!username || !email || !password) {
    return error(
      "Username, email and password are required."
    );
  }

  if (!validUsername(username)) {
    return error("Invalid username.");
  }

  if (!validEmail(email)) {
    return error("Invalid email address.");
  }

  if (username === "adminglo365") {
    return error(
      "This username is reserved.",
      409
    );
  }

  if (!validPassword(password)) {
    return error(
      "Password must be 6-16 characters."
    );
  }

  if (
    !country ||
    !/^[A-Z]{2,10}$/.test(countryCode)
  ) {
    return error(
      "Please select a valid country."
    );
  }

  let referrerId = null;

  /**
   * Affiliate referral validation.
   */
  if (referralCode) {
    const referrer = await env.DB.prepare(`
      SELECT id
      FROM users
      WHERE referral_code = ?
        AND role = 'affiliate'
        AND status = 'active'
      LIMIT 1
    `).bind(referralCode).first();

    if (!referrer) {
      return error(
        "Invalid referral code."
      );
    }

    referrerId = String(referrer.id);
  }

  const passwordHash = await bcrypt.hash(
    password,
    12
  );

  const passwordSalt = crypto.randomUUID();

  const userId = crypto.randomUUID();

  const generatedReferralCode =
    "GLO" +
    crypto.randomUUID()
      .replace(/-/g, "")
      .slice(0, 12)
      .toUpperCase();

  try {
    /**
     * Create user.
     * Direct registrations have no referrer.
     */
    await env.DB.prepare(`
      INSERT INTO users (
        id,
        username,
        email,
        password_hash,
        password_salt,
        country,
        country_code,
        role,
        status,
        referral_code,
        referred_by_user_id,
        email_verified,
        balance
      )
      VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        'user',
        'active',
        ?,
        ?,
        0,
        10000
      )
    `).bind(
      userId,
      username,
      email,
      passwordHash,
      passwordSalt,
      country,
      countryCode,
      generatedReferralCode,
      referrerId
    ).run();

    /**
     * Create profile if table exists.
     */
    const profileTable = await env.DB.prepare(`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table'
        AND name = 'profiles'
    `).first();

    if (profileTable) {
      await env.DB.prepare(`
        INSERT OR IGNORE INTO profiles (
          user_id
        )
        VALUES (?)
      `).bind(userId).run();
    }

    /**
     * Fetch created user.
     */
    const user = await env.DB.prepare(`
      SELECT
        id,
        username,
        email,
        country,
        country_code,
        role,
        status,
        balance,
        referral_code,
        referred_by_user_id,
        created_at
      FROM users
      WHERE id = ?
      LIMIT 1
    `).bind(userId).first();

    if (!user) {
      throw new Error(
        "Account creation could not be verified."
      );
    }

    const token = await createSession(
      userId,
      env
    );

    return json({
      success: true,
      message: "Account created successfully.",
      token,
      user: publicUser(user)
    }, 201);

  } catch (err) {
    const message = String(
      err?.message || ""
    ).toLowerCase();

    if (
      message.includes("unique") ||
      message.includes("constraint")
    ) {
      return error(
        "Username or email already exists.",
        409
      );
    }

    throw err;
  }
}

/**
 * POST /api/auth/login
 */
async function login(request, env) {
  const body = await readBody(request);

  if (!body) {
    return error("Invalid request body.");
  }

  const loginValue = cleanText(
    body.identifier ||
    body.email ||
    body.username ||
    body.login,
    150
  ).toLowerCase();

  if (
    !loginValue ||
    typeof body.password !== "string"
  ) {
    return error(
      "Login details are required."
    );
  }

  const user = await env.DB.prepare(`
    SELECT
      id,
      username,
      email,
      country,
      country_code,
      password_hash,
      role,
      status,
      balance,
      referral_code,
      referred_by_user_id,
      created_at
    FROM users
    WHERE email = ? COLLATE NOCASE
       OR username = ? COLLATE NOCASE
    LIMIT 1
  `).bind(
    loginValue,
    loginValue
  ).first();

  if (!user) {
    return error(
      "Invalid login details.",
      401
    );
  }

  const passwordMatches = await bcrypt.compare(
    body.password,
    user.password_hash
  );

  if (!passwordMatches) {
    return error(
      "Invalid login details.",
      401
    );
  }

  if (user.status !== "active") {
    return error(
      "Your account is not active.",
      403
    );
  }

  const token = await createSession(
    String(user.id),
    env
  );

  return json({
    success: true,
    message: "Login successful.",
    token,
    user: publicUser(user)
  });
}

/**
 * GET /api/auth/me
 */
async function currentUser(request, env) {
  const auth = await authenticate(
    request,
    env
  );

  if (!auth) {
    return error(
      "Authentication required.",
      401
    );
  }

  return json({
    success: true,
    user: publicUser(auth.user)
  });
}

/**
 * POST /api/auth/logout
 */
async function logout(request, env) {
  const auth = await authenticate(
    request,
    env
  );

  if (auth) {
    await revokeCurrentSession(
      auth,
      env
    );
  }

  return json({
    success: true,
    message: "Logged out successfully."
  });
}

/**
 * POST /api/auth/change-password
 */
async function changePassword(request, env) {
  const auth = await authenticate(
    request,
    env
  );

  if (!auth) {
    return error(
      "Authentication required.",
      401
    );
  }

  const body = await readBody(request);

  if (!body) {
    return error("Invalid request body.");
  }

  if (
    typeof body.current_password !== "string"
  ) {
    return error(
      "Current password is required."
    );
  }

  if (!validPassword(body.new_password)) {
    return error(
      "New password must be 6-16 characters."
    );
  }

  const user = await env.DB.prepare(`
    SELECT password_hash
    FROM users
    WHERE id = ?
    LIMIT 1
  `).bind(auth.user.id).first();

  if (!user) {
    return error(
      "User not found.",
      404
    );
  }

  const matches = await bcrypt.compare(
    body.current_password,
    user.password_hash
  );

  if (!matches) {
    return error(
      "Current password is incorrect.",
      401
    );
  }

  const newHash = await bcrypt.hash(
    body.new_password,
    12
  );

  const newSalt = crypto.randomUUID();

  await env.DB.batch([
    env.DB.prepare(`
      UPDATE users
      SET password_hash = ?,
          password_salt = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).bind(
      newHash,
      newSalt,
      auth.user.id
    ),

    env.DB.prepare(`
      UPDATE auth_sessions
      SET revoked_at = CURRENT_TIMESTAMP
      WHERE user_id = ?
        AND revoked_at IS NULL
    `).bind(auth.user.id)
  ]);

  return json({
    success: true,
    message:
      "Password changed. Please log in again."
  });
}

/**
 * Authentication route dispatcher.
 */
export async function handleAuthRoutes(
  request,
  env,
  url
) {
  const configError = validateEnvironment(env);

  if (configError) {
    return configError;
  }

  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (
    path === "/api/auth/username-availability" &&
    method === "GET"
  ) {
    return usernameAvailability(url, env);
  }

  if (
    path === "/api/auth/register" &&
    method === "POST"
  ) {
    return register(request, env);
  }

  if (
    path === "/api/auth/login" &&
    method === "POST"
  ) {
    return login(request, env);
  }

  if (
    path === "/api/auth/me" &&
    method === "GET"
  ) {
    return currentUser(request, env);
  }

  if (
    path === "/api/auth/logout" &&
    method === "POST"
  ) {
    return logout(request, env);
  }

  if (
    path === "/api/auth/change-password" &&
    method === "POST"
  ) {
    return changePassword(request, env);
  }

  return null;
}
