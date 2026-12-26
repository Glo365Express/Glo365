
/**
 * GLO 365
 * Authentication Routes
 * Cloudflare Workers + D1
 *
 * Routes:
 * POST /api/auth/register
 * POST /api/auth/login
 * POST /api/auth/logout
 * GET  /api/auth/me
 */

import bcrypt from "bcryptjs";

import {
  authenticate
} from "../middleware/auth.js";

import {
  apiError,
  cleanText,
  readJson,
  validUsername,
  validEmail,
  validPassword
} from "../utils/helpers.js";

/* ==========================================
   TOKEN HELPERS
========================================== */

const encoder = new TextEncoder();

function base64url(value) {
  const bytes = typeof value === "string"
    ? encoder.encode(value)
    : value;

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

async function createJwt(userId, secret, expiresAt) {
  const now = Math.floor(Date.now() / 1000);

  const header = {
    alg: "HS256",
    typ: "JWT"
  };

  const payload = {
    iss: "glo365",
    id: String(userId),
    iat: now,
    exp: Math.floor(expiresAt.getTime() / 1000)
  };

  const encodedHeader = base64url(
    JSON.stringify(header)
  );

  const encodedPayload = base64url(
    JSON.stringify(payload)
  );

  const unsignedToken =
    `${encodedHeader}.${encodedPayload}`;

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
    encoder.encode(unsignedToken)
  );

  return `${unsignedToken}.${base64url(
    new Uint8Array(signature)
  )}`;
}

/* ==========================================
   SESSION
========================================== */

async function createSession(userId, env) {
  if (
    typeof env.JWT_SECRET !== "string" ||
    env.JWT_SECRET.length < 32
  ) {
    throw new Error(
      "JWT_SECRET must contain at least 32 characters."
    );
  }

  const expiresAt = new Date(
    Date.now() + 30 * 24 * 60 * 60 * 1000
  );

  const token = await createJwt(
    userId,
    env.JWT_SECRET,
    expiresAt
  );

  const tokenHash = await sha256(token);

  await env.DB.prepare(`
    INSERT INTO auth_sessions (
      id,
      user_id,
      token_hash,
      expires_at,
      revoked_at,
      created_at,
      last_used_at
    )
    VALUES (?, ?, ?, ?, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).bind(
    crypto.randomUUID(),
    String(userId),
    tokenHash,
    expiresAt.toISOString()
  ).run();

  return token;
}

/* ==========================================
   PUBLIC USER
========================================== */

function publicUser(user) {
  if (!user) return null;

  return {
    id: String(user.id),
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

/* ==========================================
   REGISTER
========================================== */

async function register(request, env) {
  const body = await readJson(request);

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return apiError("Invalid request body.", 400);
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

  const subadminInviteCode = cleanText(
    body.subadmin_invite_code,
    50
  ).toUpperCase();

  if (!username || !email || !password) {
    return apiError(
      "Username, email and password are required.",
      400
    );
  }

  if (!validUsername(username)) {
    return apiError(
      "Username must be 3-30 characters and contain only letters, numbers or underscores.",
      400
    );
  }

  if (!validEmail(email)) {
    return apiError("Invalid email address.", 400);
  }

  if (username === "adminglo365") {
    return apiError(
      "This username is reserved.",
      409
    );
  }

  if (!validPassword(password, 6, 16)) {
    return apiError(
      "Password must be 6-16 characters.",
      400
    );
  }

  if (
    !country ||
    !/^[A-Z]{2,10}$/.test(countryCode)
  ) {
    return apiError(
      "Please select a valid country.",
      400
    );
  }

  if (referralCode && subadminInviteCode) {
    return apiError(
      "Use either an affiliate referral or a Sub-Admin invite.",
      400
    );
  }

  let referrerId = null;
  let ownerId = null;

  /* ======================================
     AFFILIATE REFERRAL
  ====================================== */

  if (referralCode) {
    const affiliate = await env.DB.prepare(`
      SELECT id, subadmin_owner_id
      FROM users
      WHERE referral_code = ?
        AND role = 'affiliate'
        AND status = 'active'
      LIMIT 1
    `).bind(referralCode).first();

    if (!affiliate) {
      return apiError(
        "Invalid affiliate referral code.",
        400
      );
    }

    referrerId = String(affiliate.id);

    ownerId = affiliate.subadmin_owner_id
      ? String(affiliate.subadmin_owner_id)
      : null;
  }

  /* ======================================
     SUB-ADMIN INVITE
  ====================================== */

  if (subadminInviteCode) {
    const subadmin = await env.DB.prepare(`
      SELECT id
      FROM users
      WHERE subadmin_invite_code = ?
        AND role = 'subadmin'
        AND status = 'active'
      LIMIT 1
    `).bind(subadminInviteCode).first();

    if (!subadmin) {
      return apiError(
        "Invalid Sub-Admin invite code.",
        400
      );
    }

    ownerId = String(subadmin.id);
    referrerId = String(subadmin.id);
  }

  /* ======================================
     CHECK DUPLICATES
  ====================================== */

  const existing = await env.DB.prepare(`
    SELECT id
    FROM users
    WHERE username = ? COLLATE NOCASE
       OR email = ? COLLATE NOCASE
    LIMIT 1
  `).bind(username, email).first();

  if (existing) {
    return apiError(
      "Username or email already exists.",
      409
    );
  }

  /* ======================================
     CREATE ACCOUNT
  ====================================== */

  const userId = crypto.randomUUID();

  const generatedReferralCode =
    "GLO" +
    crypto.randomUUID()
      .replace(/-/g, "")
      .slice(0, 12)
      .toUpperCase();

  const passwordHash = await bcrypt.hash(
    password,
    12
  );

  const passwordSalt = crypto.randomUUID();

  try {
    const statements = [
      env.DB.prepare(`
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
          subadmin_owner_id,
          email_verified,
          balance
        )
        VALUES (
          ?, ?, ?, ?, ?, ?, ?,
          'user',
          'active',
          ?, ?, ?, 0, 10000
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
        referrerId,
        ownerId
      ),

      env.DB.prepare(`
        INSERT INTO profiles (user_id)
        VALUES (?)
      `).bind(userId)
    ];

    if (ownerId) {
      statements.push(
        env.DB.prepare(`
          INSERT INTO subadmin_customer_accounts (
            subadmin_id,
            customer_id
          )
          VALUES (?, ?)
        `).bind(ownerId, userId)
      );
    }

    await env.DB.batch(statements);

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

    return {
      success: true,
      message: "Account created successfully.",
      token,
      user: publicUser(user)
    };

  } catch (err) {
    const message = String(
      err?.message || ""
    ).toLowerCase();

    if (
      message.includes("unique") ||
      message.includes("constraint")
    ) {
      return apiError(
        "Username or email already exists.",
        409
      );
    }

    throw err;
  }
}

/* ==========================================
   LOGIN
========================================== */

async function login(request, env) {
  const body = await readJson(request);

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return apiError("Invalid request body.", 400);
  }

  const identity = cleanText(
    body.username || body.email,
    150
  ).toLowerCase();

  const password = body.password;

  if (!identity || typeof password !== "string" || !password) {
    return apiError(
      "Username/email and password are required.",
      400
    );
  }

  const user = await env.DB.prepare(`
    SELECT
      id,
      username,
      email,
      password_hash,
      country,
      country_code,
      role,
      status,
      balance,
      referral_code,
      referred_by_user_id,
      created_at
    FROM users
    WHERE username = ? COLLATE NOCASE
       OR email = ? COLLATE NOCASE
    LIMIT 1
  `).bind(identity, identity).first();

  if (!user) {
    return apiError(
      "Invalid username/email or password.",
      401
    );
  }

  if (user.status !== "active") {
    return apiError(
      "Your account is not active.",
      403
    );
  }

  const passwordMatches = await bcrypt.compare(
    password,
    user.password_hash
  );

  if (!passwordMatches) {
    return apiError(
      "Invalid username/email or password.",
      401
    );
  }

  const token = await createSession(
    String(user.id),
    env
  );

  return {
    success: true,
    message: "Login successful.",
    token,
    user: publicUser(user)
  };
}

/* ==========================================
   LOGOUT
========================================== */

async function logout(request, env) {
  const auth = await authenticate(
    request,
    env
  );

  if (!auth) {
    return apiError(
      "Authentication required.",
      401
    );
  }

  await env.DB.prepare(`
    UPDATE auth_sessions
    SET revoked_at = CURRENT_TIMESTAMP
    WHERE token_hash = ?
      AND revoked_at IS NULL
  `).bind(auth.tokenHash).run();

  return {
    success: true,
    message: "Logged out successfully."
  };
}

/* ==========================================
   CURRENT USER
========================================== */

async function currentUser(request, env) {
  const auth = await authenticate(
    request,
    env
  );

  if (!auth) {
    return apiError(
      "Authentication required.",
      401
    );
  }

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
  `).bind(String(auth.user.id)).first();

  if (!user) {
    return apiError(
      "User not found.",
      404
    );
  }

  return {
    success: true,
    user: publicUser(user)
  };
}

/* ==========================================
   AUTH ROUTER
========================================== */

export async function handleAuthRoutes(
  request,
  env,
  url
) {
  const path = url.pathname;
  const method = request.method.toUpperCase();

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
    path === "/api/auth/logout" &&
    method === "POST"
  ) {
    return logout(request, env);
  }

  if (
    path === "/api/auth/me" &&
    method === "GET"
  ) {
    return currentUser(request, env);
  }

  return null;
}
