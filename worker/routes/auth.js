
/**
 * GLO 365
 * Authentication Routes
 * Cloudflare Workers + D1
 *
 * Supports:
 * - Username / Email + Password Login
 * - Google Sign-In
 * - Registration
 * - Username Availability
 * - Current User
 * - Change Password
 * - Logout
 */

import bcrypt from "bcryptjs";
import { authenticate } from "../middleware/auth.js";

import {
  cleanText,
  readJson,
  validUsername,
  validEmail,
  validPassword
} from "../utils/helpers.js";

const encoder = new TextEncoder();
const SUPER_ADMIN_USERNAME = "chawdree";

/* ==========================================
   RESPONSE HELPERS
========================================== */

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

/* ==========================================
   TOKEN HELPERS
========================================== */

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

  const now = Math.floor(Date.now() / 1000);
  const expires = now + (30 * 24 * 60 * 60);

  const token = await signToken({
    iss: "glo365",
    id: String(userId),
    iat: now,
    exp: expires
  }, env.JWT_SECRET);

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
    new Date(expires * 1000).toISOString()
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
   ENVIRONMENT VALIDATION
========================================== */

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

/* ==========================================
   SUPER ADMIN LOOKUP
========================================== */

async function getSuperAdmin(env) {
  return await env.DB.prepare(`
    SELECT id, username, role, status
    FROM users
    WHERE username = ? COLLATE NOCASE
      AND role = 'admin'
      AND status = 'active'
    LIMIT 1
  `).bind(SUPER_ADMIN_USERNAME).first();
}

/* ==========================================
   USERNAME AVAILABILITY
   GET /api/auth/username-availability
========================================== */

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

/* ==========================================
   REFERRAL OWNERSHIP
========================================== */

async function resolveRegistrationOwner(
  env,
  referralCode,
  subadminInviteCode
) {
  if (referralCode && subadminInviteCode) {
    return {
      error: "Use either an affiliate referral or a Sub-Admin invite."
    };
  }

  let referrerId = null;
  let ownerId = null;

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
      return {
        error: "Invalid affiliate referral code."
      };
    }

    referrerId = String(affiliate.id);

    ownerId = affiliate.subadmin_owner_id
      ? String(affiliate.subadmin_owner_id)
      : null;
  } else if (subadminInviteCode) {
    const subadmin = await env.DB.prepare(`
      SELECT id
      FROM users
      WHERE subadmin_invite_code = ?
        AND role = 'subadmin'
        AND status = 'active'
      LIMIT 1
    `).bind(subadminInviteCode).first();

    if (!subadmin) {
      return {
        error: "Invalid Sub-Admin invite code."
      };
    }

    ownerId = String(subadmin.id);
    referrerId = String(subadmin.id);
  } else {
    const superAdmin = await getSuperAdmin(env);

    if (!superAdmin) {
      return {
        error: "Super Admin account chawdree was not found or is inactive.",
        status: 500
      };
    }

    referrerId = String(superAdmin.id);
    ownerId = null;
  }

  return {
    referrerId,
    ownerId
  };
}

/* ==========================================
   USER CREATION
========================================== */

async function createUserAccount(
  env,
  {
    username,
    email,
    passwordHash,
    passwordSalt,
    country,
    countryCode,
    googleSub = null,
    referralCode = "",
    subadminInviteCode = "",
    emailVerified = 0
  }
) {
  const ownership = await resolveRegistrationOwner(
    env,
    referralCode,
    subadminInviteCode
  );

  if (ownership.error) {
    return {
      error: ownership.error,
      status: ownership.status || 400
    };
  }

  const existing = await env.DB.prepare(`
    SELECT id
    FROM users
    WHERE username = ? COLLATE NOCASE
       OR email = ? COLLATE NOCASE
    LIMIT 1
  `).bind(username, email).first();

  if (existing) {
    return {
      error: "Username or email already exists.",
      status: 409
    };
  }

  const userId = crypto.randomUUID();

  const generatedReferralCode =
    "GLO" +
    crypto.randomUUID()
      .replace(/-/g, "")
      .slice(0, 12)
      .toUpperCase();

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
        balance,
        google_sub
      )
      VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        'user',
        'active',
        ?, ?, ?, ?, 0, ?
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
      ownership.referrerId,
      ownership.ownerId,
      emailVerified,
      googleSub
    ),

    env.DB.prepare(`
      INSERT INTO profiles (user_id)
      VALUES (?)
    `).bind(userId)
  ];

  if (ownership.ownerId) {
    statements.push(
      env.DB.prepare(`
        INSERT INTO subadmin_customer_accounts (
          subadmin_id,
          customer_id
        )
        VALUES (?, ?)
      `).bind(
        ownership.ownerId,
        userId
      )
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

  return {
    user,
    userId
  };
}

/* ==========================================
   REGISTER
   POST /api/auth/register
========================================== */

async function register(request, env) {
  const body = await readJson(request);

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  ) {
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

  const subadminInviteCode = cleanText(
    body.subadmin_invite_code ||
    body.subadmin ||
    body.invite_code,
    50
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

  if (!validPassword(password, 6, 16)) {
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

  try {
    const passwordHash = await bcrypt.hash(
      password,
      12
    );

    const result = await createUserAccount(
      env,
      {
        username,
        email,
        passwordHash,
        passwordSalt: crypto.randomUUID(),
        country,
        countryCode,
        referralCode,
        subadminInviteCode,
        emailVerified: 0
      }
    );

    if (result.error) {
      return error(
        result.error,
        result.status || 400
      );
    }

    const token = await createSession(
      result.userId,
      env
    );

    return json({
      success: true,
      message: "Account created successfully.",
      token,
      user: publicUser(result.user)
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

/* ==========================================
   LOGIN
   POST /api/auth/login
========================================== */

async function login(request, env) {
  const body = await readJson(request);

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  ) {
    return error("Invalid request body.");
  }

  const identity = cleanText(
    body.identifier ||
    body.username ||
    body.email,
    150
  ).toLowerCase();

  const password = body.password;

  if (
    !identity ||
    typeof password !== "string" ||
    !password
  ) {
    return error(
      "Username/email and password are required."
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
  `).bind(
    identity,
    identity
  ).first();

  if (!user) {
    return error(
      "Invalid username/email or password.",
      401
    );
  }

  if (user.status !== "active") {
    return error(
      "Your account is not active.",
      403
    );
  }

  let passwordMatches = false;

  if (
    typeof user.password_hash === "string" &&
    /^\$2[aby]\$/.test(user.password_hash)
  ) {
    passwordMatches = await bcrypt.compare(
      password,
      user.password_hash
    );
  }

  if (!passwordMatches) {
    return error(
      "Invalid username/email or password.",
      401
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

/* ==========================================
   GOOGLE TOKEN VERIFICATION
========================================== */

async function verifyGoogleIdToken(
  idToken,
  env
) {
  if (
    typeof env.GOOGLE_CLIENT_ID !== "string" ||
    !env.GOOGLE_CLIENT_ID.trim()
  ) {
    throw new Error(
      "Google Client ID is not configured in Worker."
    );
  }

  const response = await fetch(
    "https://oauth2.googleapis.com/tokeninfo?id_token=" +
    encodeURIComponent(idToken)
  );

  if (!response.ok) {
    return null;
  }

  const payload = await response.json();

  const issuerValid = [
    "accounts.google.com",
    "https://accounts.google.com"
  ].includes(payload.iss);

  const audienceValid =
    payload.aud === env.GOOGLE_CLIENT_ID;

  const expiryValid =
    Number(payload.exp) > Math.floor(Date.now() / 1000);

  const emailVerified =
    payload.email_verified === true ||
    payload.email_verified === "true";

  if (
    !issuerValid ||
    !audienceValid ||
    !expiryValid ||
    !emailVerified ||
    !payload.sub ||
    !validEmail(payload.email || "")
  ) {
    return null;
  }

  return {
    sub: String(payload.sub),
    email: String(payload.email).toLowerCase()
  };
}

/* ==========================================
   GOOGLE LOGIN
   POST /api/auth/google

   New account requires:
   username, country, country_code

   Optional:
   referral_code, subadmin_invite_code
========================================== */

async function googleLogin(request, env) {
  const body = await readJson(request);

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  ) {
    return error("Invalid request body.");
  }

  const idToken = body.id_token;

  if (
    typeof idToken !== "string" ||
    !idToken.trim() ||
    idToken.length > 10000
  ) {
    return error(
      "Google ID Token is required."
    );
  }

  let google;

  try {
    google = await verifyGoogleIdToken(
      idToken,
      env
    );
  } catch (err) {
    return error(
      err.message || "Google verification is unavailable.",
      500
    );
  }

  if (!google) {
    return error(
      "Google account verification failed.",
      401
    );
  }

  /* ======================================
     FIND EXISTING GOOGLE ACCOUNT
  ====================================== */

  let user = await env.DB.prepare(`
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
    WHERE google_sub = ?
    LIMIT 1
  `).bind(google.sub).first();

  /* ======================================
     LINK VERIFIED EMAIL ACCOUNT
  ====================================== */

  if (!user) {
    const emailUser = await env.DB.prepare(`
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
        created_at,
        google_sub
      FROM users
      WHERE email = ? COLLATE NOCASE
      LIMIT 1
    `).bind(google.email).first();

    if (emailUser) {
      if (
        emailUser.google_sub &&
        emailUser.google_sub !== google.sub
      ) {
        return error(
          "This email is already linked to another Google account.",
          409
        );
      }

      await env.DB.prepare(`
        UPDATE users
        SET google_sub = ?,
            email_verified = 1
        WHERE id = ?
          AND (google_sub IS NULL OR google_sub = '')
      `).bind(
        google.sub,
        String(emailUser.id)
      ).run();

      user = await env.DB.prepare(`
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
      `).bind(String(emailUser.id)).first();
    }
  }

  /* ======================================
     EXISTING ACCOUNT LOGIN
  ====================================== */

  if (user) {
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
      message: "Google login successful.",
      token,
      user: publicUser(user),
      is_new_user: false
    });
  }

  /* ======================================
     NEW ACCOUNT PROFILE REQUIRED
  ====================================== */

  const username = cleanText(
    body.username,
    30
  ).toLowerCase();

  const country = cleanText(
    body.country,
    100
  );

  const countryCode = cleanText(
    body.country_code,
    10
  ).toUpperCase();

  if (
    !username ||
    !country ||
    !countryCode
  ) {
    return json({
      success: false,
      profile_required: true,
      message: "Please provide your username and country."
    }, 200);
  }

  if (!validUsername(username)) {
    return error("Invalid username.");
  }

  if (username === "adminglo365") {
    return error(
      "This username is reserved.",
      409
    );
  }

  if (!/^[A-Z]{2,10}$/.test(countryCode)) {
    return error(
      "Please select a valid country."
    );
  }

  const referralCode = cleanText(
    body.referral_code,
    30
  ).toUpperCase();

  const subadminInviteCode = cleanText(
    body.subadmin_invite_code ||
    body.subadmin ||
    body.invite_code,
    50
  ).toUpperCase();

  /* ======================================
     CREATE GOOGLE USER
  ====================================== */

  try {
    /*
     * Google users still receive a password_hash
     * because the existing users table requires it.
     * This random password is never returned to the client.
     */
    const randomPassword =
      base64url(crypto.getRandomValues(
        new Uint8Array(32)
      ));

    const passwordHash = await bcrypt.hash(
      randomPassword,
      12
    );

    const result = await createUserAccount(
      env,
      {
        username,
        email: google.email,
        passwordHash,
        passwordSalt: crypto.randomUUID(),
        country,
        countryCode,
        googleSub: google.sub,
        referralCode,
        subadminInviteCode,
        emailVerified: 1
      }
    );

    if (result.error) {
      return error(
        result.error,
        result.status || 400
      );
    }

    const token = await createSession(
      result.userId,
      env
    );

    return json({
      success: true,
      message: "Google account created successfully.",
      token,
      user: publicUser(result.user),
      is_new_user: true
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

/* ==========================================
   CURRENT USER
   GET /api/auth/me
========================================== */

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
    return error("User not found.", 404);
  }

  return json({
    success: true,
    user: publicUser(user)
  });
}

/* ==========================================
   CHANGE PASSWORD
   POST /api/auth/change-password
========================================== */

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

  const body = await readJson(request);

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  ) {
    return error("Invalid request body.");
  }

  const currentPassword = body.current_password;
  const newPassword = body.new_password;

  if (
    typeof currentPassword !== "string" ||
    !currentPassword ||
    typeof newPassword !== "string" ||
    !newPassword
  ) {
    return error(
      "Current password and new password are required."
    );
  }

  if (!validPassword(newPassword, 6, 16)) {
    return error(
      "New password must be 6-16 characters."
    );
  }

  const user = await env.DB.prepare(`
    SELECT id, password_hash
    FROM users
    WHERE id = ?
    LIMIT 1
  `).bind(String(auth.user.id)).first();

  if (!user) {
    return error("User not found.", 404);
  }

  if (
    typeof user.password_hash !== "string" ||
    !/^\$2[aby]\$/.test(user.password_hash)
  ) {
    return error(
      "Password verification is unavailable for this account.",
      500
    );
  }

  const passwordMatches = await bcrypt.compare(
    currentPassword,
    user.password_hash
  );

  if (!passwordMatches) {
    return error(
      "Current password is incorrect.",
      401
    );
  }

  if (currentPassword === newPassword) {
    return error(
      "New password must be different from the current password."
    );
  }

  const newPasswordHash = await bcrypt.hash(
    newPassword,
    12
  );

  const result = await env.DB.prepare(`
    UPDATE users
    SET password_hash = ?
    WHERE id = ?
  `).bind(
    newPasswordHash,
    String(auth.user.id)
  ).run();

  if (!result.success || result.meta?.changes === 0) {
    return error(
      "Password could not be updated.",
      500
    );
  }

  return json({
    success: true,
    message: "Password updated successfully."
  });
}

/* ==========================================
   LOGOUT
   POST /api/auth/logout
========================================== */

async function logout(request, env) {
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

  await env.DB.prepare(`
    UPDATE auth_sessions
    SET revoked_at = CURRENT_TIMESTAMP
    WHERE token_hash = ?
      AND revoked_at IS NULL
  `).bind(auth.tokenHash).run();

  return json({
    success: true,
    message: "Logged out successfully."
  });
}

/* ==========================================
   AUTH ROUTER
========================================== */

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
    path === "/api/auth/google" &&
    method === "POST"
  ) {
    return googleLogin(request, env);
  }

  if (
    path === "/api/auth/me" &&
    method === "GET"
  ) {
    return currentUser(request, env);
  }

  if (
    path === "/api/auth/change-password" &&
    method === "POST"
  ) {
    return changePassword(request, env);
  }

  if (
    path === "/api/auth/logout" &&
    method === "POST"
  ) {
    return logout(request, env);
  }

  return null;
}
