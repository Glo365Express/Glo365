
import bcrypt from "bcryptjs";

/* ==========================================
   GLO 365 - CLOUDFLARE WORKER API
   Runtime: Cloudflare Workers
   Database: Cloudflare D1
========================================== */

const ALLOWED_ORIGINS = new Set([
  "https://glo365.online",
  "https://www.glo365.online"
]);

const encoder = new TextEncoder();

/* ==========================================
   RESPONSE HELPERS
========================================== */

function json(data, status = 200, origin = "") {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Vary": "Origin"
  };

  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Credentials"] = "true";
  }

  return new Response(JSON.stringify(data), {
    status,
    headers
  });
}

function error(message, status = 400) {
  return {
    success: false,
    message,
    status
  };
}

/* ==========================================
   ENCODING / CRYPTO
========================================== */

function base64url(input) {
  let binary = "";

  const bytes = input instanceof Uint8Array
    ? input
    : encoder.encode(input);

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function decodeBase64url(value) {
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

async function sha256(value) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(value)
  );

  return base64url(new Uint8Array(digest));
}

/* ==========================================
   JWT
========================================== */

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

async function verifyToken(token, secret) {
  try {
    const parts = token.split(".");

    if (parts.length !== 3) {
      return null;
    }

    const unsigned = `${parts[0]}.${parts[1]}`;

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
      decodeBase64url(parts[2]),
      encoder.encode(unsigned)
    );

    if (!valid) return null;

    const payload = JSON.parse(
      new TextDecoder().decode(
        decodeBase64url(parts[1])
      )
    );

    if (
      payload.iss !== "glo365" ||
      !payload.id ||
      !payload.exp ||
      payload.exp <= Math.floor(Date.now() / 1000)
    ) {
      return null;
    }

    return payload;

  } catch {
    return null;
  }
}

/* ==========================================
   VALIDATION
========================================== */

function cleanText(value, max = 150) {
  if (typeof value !== "string") return "";

  return value.trim().slice(0, max);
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

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function getBearerToken(request) {
  const value = request.headers.get("Authorization") || "";

  if (!value.startsWith("Bearer ")) {
    return "";
  }

  return value.slice(7).trim();
}

/* ==========================================
   PUBLIC USER DATA
========================================== */

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    role: user.role,
    status: user.status,

    // 10000 = exactly 10000 points.
    // No division or conversion.

    balance: Number(user.balance || 0),

    referral_code: user.referral_code || "",
    referred_by: user.referred_by || null,
    created_at: user.created_at
  };
}

/* ==========================================
   AUTH SESSION
========================================== */

async function createSession(userId, env) {
  const now = Math.floor(Date.now() / 1000);

  const expires = now + (7 * 24 * 60 * 60);

  const token = await signToken({
    iss: "glo365",
    id: userId,
    iat: now,
    exp: expires
  }, env.JWT_SECRET);

  const tokenHash = await sha256(token);

  const expiresAt = new Date(
    expires * 1000
  ).toISOString();

  await env.DB.prepare(`
    INSERT INTO auth_sessions (
      user_id,
      token_hash,
      expires_at
    )
    VALUES (?, ?, ?)
  `).bind(
    userId,
    tokenHash,
    expiresAt
  ).run();

  return token;
}

/* ==========================================
   AUTHENTICATION MIDDLEWARE
========================================== */

async function authenticate(request, env) {
  const token = getBearerToken(request);

  if (!token) return null;

  const payload = await verifyToken(
    token,
    env.JWT_SECRET
  );

  if (!payload) return null;

  const tokenHash = await sha256(token);

  const session = await env.DB.prepare(`
    SELECT
      s.id,
      u.id AS user_id,
      u.username,
      u.email,
      u.role,
      u.status,
      u.balance,
      u.referral_code,
      u.referred_by,
      u.created_at
    FROM auth_sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
      AND s.user_id = ?
      AND s.revoked_at IS NULL
      AND s.expires_at > ?
    LIMIT 1
  `).bind(
    tokenHash,
    payload.id,
    new Date().toISOString()
  ).first();

  if (!session || session.status !== "active") {
    return null;
  }

  return {
    token,
    tokenHash,
    user: session
  };
}

/* ==========================================
   API ROUTER
========================================== */

async function handleApi(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  if (!env.DB) {
    return error(
      "D1 database binding DB is missing.",
      500
    );
  }

  if (
    !env.JWT_SECRET ||
    env.JWT_SECRET.length < 32
  ) {
    return error(
      "Worker JWT_SECRET is not configured.",
      500
    );
  }

  /* ========================================
     HEALTH CHECK
  ======================================== */

  if (
    (path === "/api/health" || path === "/health") &&
    method === "GET"
  ) {
    await env.DB.prepare(
      "SELECT 1 AS connected"
    ).first();

    return {
      success: true,
      service: "GLO 365 API",
      runtime: "Cloudflare Workers",
      database: "connected",
      timestamp: new Date().toISOString()
    };
  }

  /* ========================================
     DATABASE CHECK
  ======================================== */

  if (
    path === "/api/db-check" &&
    method === "GET"
  ) {
    const result = await env.DB.prepare(
      "SELECT 1 AS connected"
    ).first();

    return {
      success: true,
      database: result?.connected === 1
        ? "connected"
        : "unknown"
    };
  }

  /* ========================================
     USERNAME AVAILABILITY
  ======================================== */

  if (
    path === "/api/auth/username-availability" &&
    method === "GET"
  ) {
    const username = cleanText(
      url.searchParams.get("username"),
      30
    ).toLowerCase();

    if (
      !validUsername(username) ||
      username === "adminglo365"
    ) {
      return {
        success: true,
        available: false,
        valid: false
      };
    }

    const found = await env.DB.prepare(`
      SELECT id
      FROM users
      WHERE username = ? COLLATE NOCASE
      LIMIT 1
    `).bind(username).first();

    return {
      success: true,
      available: !found,
      valid: true
    };
  }

  /* ========================================
     REGISTER
  ======================================== */

  if (
    path === "/api/auth/register" &&
    method === "POST"
  ) {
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

    const referralCode = cleanText(
      body.referral_code,
      30
    ).toUpperCase();

    const inviteCode = cleanText(
      body.subadmin_invite_code ||
      body.subadmin ||
      body.invite_code,
      40
    ).toUpperCase();

    if (!username || !email || !password) {
      return error(
        "Username, email and password are required."
      );
    }

    if (!validUsername(username)) {
      return error(
        "Username must be 3-30 characters using letters, numbers or underscore."
      );
    }

    if (!validEmail(email)) {
      return error("Please enter a valid email address.");
    }

    if (username === "adminglo365") {
      return error("This username is reserved.", 409);
    }

    if (!validPassword(password)) {
      return error(
        "Password must be 6-16 characters."
      );
    }

    let referrerId = null;
    let subadminOwnerId = null;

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
        return error("Invalid referral code.");
      }

      referrerId = referrer.id;
    }

    if (inviteCode) {
      const owner = await env.DB.prepare(`
        SELECT id
        FROM users
        WHERE subadmin_invite_code = ?
          AND role = 'subadmin'
          AND status = 'active'
        LIMIT 1
      `).bind(inviteCode).first();

      if (!owner) {
        return error(
          "Sub-Admin invite link is invalid or inactive."
        );
      }

      subadminOwnerId = owner.id;
    }

    const passwordHash = await bcrypt.hash(
      password,
      12
    );

    try {
      const insert = await env.DB.prepare(`
        INSERT INTO users (
          username,
          email,
          password_hash,
          role,
          status,
          referred_by,
          subadmin_owner_id
        )
        VALUES (?, ?, ?, 'user', 'active', ?, ?)
      `).bind(
        username,
        email,
        passwordHash,
        referrerId,
        subadminOwnerId
      ).run();

      const userId = Number(
        insert.meta.last_row_id
      );

      await env.DB.batch([
        env.DB.prepare(`
          INSERT INTO profiles (user_id)
          VALUES (?)
        `).bind(userId),

        env.DB.prepare(`
          UPDATE users
          SET referral_code = ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).bind(
          `GLO${userId}`,
          userId
        )
      ]);

      const user = await env.DB.prepare(`
        SELECT
          id,
          username,
          email,
          role,
          status,
          balance,
          referral_code,
          referred_by,
          created_at
        FROM users
        WHERE id = ?
      `).bind(userId).first();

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
      if (
        String(err.message || "")
          .toLowerCase()
          .includes("unique")
      ) {
        return error(
          "Username or email already exists.",
          409
        );
      }

      throw err;
    }
  }

  /* ========================================
     LOGIN
  ======================================== */

  if (
    path === "/api/auth/login" &&
    method === "POST"
  ) {
    const body = await readBody(request);

    if (!body) {
      return error("Invalid request body.");
    }

    const loginValue = cleanText(
      body.email || body.username || body.login,
      150
    ).toLowerCase();

    const password = body.password;

    if (
      !loginValue ||
      typeof password !== "string"
    ) {
      return error("Login details are required.");
    }

    const user = await env.DB.prepare(`
      SELECT
        id,
        username,
        email,
        password_hash,
        role,
        status,
        balance,
        referral_code,
        referred_by,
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

    const valid = await bcrypt.compare(
      password,
      user.password_hash
    );

    if (!valid) {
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
      user.id,
      env
    );

    delete user.password_hash;

    return {
      success: true,
      message: "Login successful.",
      token,
      user: publicUser(user)
    };
  }

  /* ========================================
     AUTHENTICATED ROUTES
  ======================================== */

  const auth = await authenticate(
    request,
    env
  );

  /* ========================================
     CURRENT USER
  ======================================== */

  if (
    path === "/api/auth/me" &&
    method === "GET"
  ) {
    if (!auth) {
      return error(
        "Authentication required.",
        401
      );
    }

    return {
      success: true,
      user: publicUser(auth.user)
    };
  }

  /* ========================================
     LOGOUT
  ======================================== */

  if (
    path === "/api/auth/logout" &&
    method === "POST"
  ) {
    if (auth) {
      await env.DB.prepare(`
        UPDATE auth_sessions
        SET revoked_at = CURRENT_TIMESTAMP
        WHERE token_hash = ?
      `).bind(auth.tokenHash).run();
    }

    return {
      success: true,
      message: "Logged out successfully."
    };
  }

  /* ========================================
     CHANGE PASSWORD
  ======================================== */

  if (
    path === "/api/auth/change-password" &&
    method === "POST"
  ) {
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

    const currentPassword = body.current_password;
    const newPassword = body.new_password;

    if (
      typeof currentPassword !== "string" ||
      !currentPassword
    ) {
      return error(
        "Current password is required."
      );
    }

    if (!validPassword(newPassword)) {
      return error(
        "New password must be 6-16 characters."
      );
    }

    const found = await env.DB.prepare(`
      SELECT password_hash
      FROM users
      WHERE id = ?
    `).bind(auth.user.id).first();

    if (!found) {
      return error("User not found.", 404);
    }

    const matches = await bcrypt.compare(
      currentPassword,
      found.password_hash
    );

    if (!matches) {
      return error(
        "Current password is incorrect.",
        401
      );
    }

    const passwordHash = await bcrypt.hash(
      newPassword,
      12
    );

    await env.DB.batch([
      env.DB.prepare(`
        UPDATE users
        SET password_hash = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).bind(
        passwordHash,
        auth.user.id
      ),

      env.DB.prepare(`
        UPDATE auth_sessions
        SET revoked_at = CURRENT_TIMESTAMP
        WHERE user_id = ?
          AND revoked_at IS NULL
      `).bind(auth.user.id)
    ]);

    return {
      success: true,
      message: "Password changed. Please log in again."
    };
  }

  /* ========================================
     MY PROFILE - GET
  ======================================== */

  if (
    path === "/api/profile" &&
    method === "GET"
  ) {
    if (!auth) {
      return error(
        "Authentication required.",
        401
      );
    }

    const profile = await env.DB.prepare(`
      SELECT
        u.id,
        u.username,
        u.email,
        u.role,
        u.status,
        u.balance,
        u.referral_code,
        u.referred_by,
        u.created_at,
        p.full_name,
        p.avatar,
        p.bio,
        p.updated_at AS profile_updated_at
      FROM users u
      LEFT JOIN profiles p ON p.user_id = u.id
      WHERE u.id = ?
      LIMIT 1
    `).bind(auth.user.id).first();

    if (!profile) {
      return error("User not found.", 404);
    }

    return {
      success: true,
      user: publicUser(profile),
      profile: {
        full_name: profile.full_name || "",
        avatar: profile.avatar || "",
        bio: profile.bio || "",
        updated_at: profile.profile_updated_at || null
      }
    };
  }

  /* ========================================
     MY PROFILE - UPDATE
  ======================================== */

  if (
    path === "/api/profile" &&
    method === "PUT"
  ) {
    if (!auth) {
      return error(
        "Authentication required.",
        401
      );
    }

    const body = await readBody(request);

    if (!body || typeof body !== "object") {
      return error("Invalid request body.");
    }

    if (
      body.full_name !== undefined &&
      typeof body.full_name !== "string"
    ) {
      return error("Full name must be text.");
    }

    if (
      body.avatar !== undefined &&
      typeof body.avatar !== "string"
    ) {
      return error("Avatar must be text.");
    }

    if (
      body.bio !== undefined &&
      typeof body.bio !== "string"
    ) {
      return error("Bio must be text.");
    }

    const existing = await env.DB.prepare(`
      SELECT full_name, avatar, bio
      FROM profiles
      WHERE user_id = ?
      LIMIT 1
    `).bind(auth.user.id).first();

    const fullName = body.full_name !== undefined
      ? cleanText(body.full_name, 100)
      : (existing?.full_name || "");

    const avatar = body.avatar !== undefined
      ? cleanText(body.avatar, 1000)
      : (existing?.avatar || "");

    const bio = body.bio !== undefined
      ? cleanText(body.bio, 500)
      : (existing?.bio || "");

    if (avatar) {
      try {
        const parsed = new URL(avatar);

        if (parsed.protocol !== "https:") {
          return error(
            "Avatar URL must use HTTPS."
          );
        }
      } catch {
        return error(
          "Please provide a valid avatar URL."
        );
      }
    }

    await env.DB.prepare(`
      INSERT INTO profiles (
        user_id,
        full_name,
        avatar,
        bio,
        updated_at
      )
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET
        full_name = excluded.full_name,
        avatar = excluded.avatar,
        bio = excluded.bio,
        updated_at = CURRENT_TIMESTAMP
    `).bind(
      auth.user.id,
      fullName,
      avatar,
      bio
    ).run();

    const profile = await env.DB.prepare(`
      SELECT
        full_name,
        avatar,
        bio,
        updated_at
      FROM profiles
      WHERE user_id = ?
      LIMIT 1
    `).bind(auth.user.id).first();

    return {
      success: true,
      message: "Profile updated successfully.",
      profile
    };
  }

  /* ========================================
     PUBLIC PROFILE BY USERNAME
  ======================================== */

  if (
    path.startsWith("/api/profile/") &&
    method === "GET"
  ) {
    let username;

    try {
      username = decodeURIComponent(
        path.slice("/api/profile/".length)
      ).trim().toLowerCase();
    } catch {
      return error("Invalid username.", 400);
    }

    if (!validUsername(username)) {
      return error("Invalid username.", 400);
    }

    const profile = await env.DB.prepare(`
      SELECT
        u.id,
        u.username,
        u.role,
        u.created_at,
        p.full_name,
        p.avatar,
        p.bio
      FROM users u
      LEFT JOIN profiles p ON p.user_id = u.id
      WHERE u.username = ? COLLATE NOCASE
        AND u.status = 'active'
      LIMIT 1
    `).bind(username).first();

    if (!profile) {
      return error("Profile not found.", 404);
    }

    return {
      success: true,
      profile
    };
  }

  /* ========================================
     NOT MIGRATED ROUTES
  ======================================== */

  return error(
    "API endpoint is not migrated yet.",
    501
  );
}

/* ==========================================
   WORKER ENTRY POINT
========================================== */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const origin = request.headers.get("Origin") || "";

    const cors = {
      "Access-Control-Allow-Methods":
        "GET, POST, PUT, PATCH, DELETE, OPTIONS",

      "Access-Control-Allow-Headers":
        "Content-Type, Authorization",

      "Access-Control-Max-Age": "86400",

      "Vary": "Origin"
    };

    if (ALLOWED_ORIGINS.has(origin)) {
      cors["Access-Control-Allow-Origin"] = origin;
      cors["Access-Control-Allow-Credentials"] = "true";
    }

    /* CORS PREFLIGHT */

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: cors
      });
    }

    /* API REQUESTS */

    if (
      url.pathname.startsWith("/api/") ||
      url.pathname === "/health"
    ) {
      try {
        const result = await handleApi(
          request,
          env,
          url
        );

        const status = result.status || 200;

        const response = json(
          result,
          status,
          origin
        );

        const headers = new Headers(
          response.headers
        );

        for (const [key, value] of Object.entries(cors)) {
          headers.set(key, value);
        }

        return new Response(response.body, {
          status: response.status,
          headers
        });

      } catch (err) {
        console.error(
          "GLO365 API error:",
          err
        );

        return json({
          success: false,
          message: "Internal server error."
        }, 500, origin);
      }
    }

    /* FRONTEND ASSETS */

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response(
      "GLO 365 Worker is running.",
      { status: 200 }
    );
  }
};
