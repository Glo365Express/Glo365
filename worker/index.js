
import bcrypt from "bcryptjs";

/* ==========================================
   GLO 365 - CLOUDFLARE WORKER API
   Cloudflare Workers + D1
========================================== */

const ALLOWED_ORIGINS = new Set([
  "https://glo365.online",
  "https://www.glo365.online"
]);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function error(message, status = 400) {
  return { success: false, message, status };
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

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function getBearerToken(request) {
  const value = request.headers.get("Authorization") || "";
  return value.startsWith("Bearer ")
    ? value.slice(7).trim()
    : "";
}

/* ==========================================
   ENCODING
========================================== */

function base64url(input) {
  const bytes = input instanceof Uint8Array
    ? input
    : encoder.encode(input);

  let binary = "";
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
    c => c.charCodeAt(0)
  );
}

async function sha256(value) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(value)
  );

  return base64url(new Uint8Array(digest));
}

function hexToBytes(hex) {
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("Invalid encryption key.");
  }

  const bytes = new Uint8Array(32);

  for (let i = 0; i < 32; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }

  return bytes;
}

/* ==========================================
   VERIFICATION ENCRYPTION
   AES-256-GCM
========================================== */

async function getVerificationKey(env) {
  if (!env.VERIFICATION_ENCRYPTION_KEY) {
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
    c => c.charCodeAt(0)
  );
}

async function encryptVerificationValue(value, env) {
  const key = await getVerificationKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));

  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(value)
  );

  return [
    toBase64(iv),
    toBase64(new Uint8Array(encrypted))
  ].join(".");
}

async function decryptVerificationValue(value, env) {
  const parts = String(value || "").split(".");

  if (parts.length !== 2) {
    throw new Error("Invalid encrypted value.");
  }

  const key = await getVerificationKey(env);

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
    { name: "HMAC", hash: "SHA-256" },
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
    if (parts.length !== 3) return null;

    const unsigned = `${parts[0]}.${parts[1]}`;

    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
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
      decoder.decode(decodeBase64url(parts[1]))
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
   PUBLIC USER
========================================== */

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    role: user.role,
    status: user.status,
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
  const expires = now + 7 * 24 * 60 * 60;

  const token = await signToken({
    iss: "glo365",
    id: userId,
    iat: now,
    exp: expires
  }, env.JWT_SECRET);

  const tokenHash = await sha256(token);

  await env.DB.prepare(`
    INSERT INTO auth_sessions(user_id,token_hash,expires_at)
    VALUES(?,?,?)
  `).bind(
    userId,
    tokenHash,
    new Date(expires * 1000).toISOString()
  ).run();

  return token;
}

async function authenticate(request, env) {
  const token = getBearerToken(request);
  if (!token) return null;

  const payload = await verifyToken(token, env.JWT_SECRET);
  if (!payload) return null;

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
    JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=?
      AND s.user_id=?
      AND s.revoked_at IS NULL
      AND s.expires_at>?
    LIMIT 1
  `).bind(
    tokenHash,
    payload.id,
    new Date().toISOString()
  ).first();

  if (!user || user.status !== "active") return null;

  return { token, tokenHash, user };
}

/* ==========================================
   AUTHORIZATION
========================================== */

function requireAuth(auth) {
  return auth
    ? null
    : error("Authentication required.", 401);
}

function requireAdmin(auth) {
  if (!auth) return error("Authentication required.", 401);

  if (auth.user.role !== "admin") {
    return error("Admin permission required.", 403);
  }

  return null;
}

function requirePrimaryAdmin(auth) {
  if (!auth) return error("Authentication required.", 401);

  if (
    auth.user.role !== "admin" ||
    auth.user.username.toLowerCase() !== "adminglo365"
  ) {
    return error("Primary Admin permission required.", 403);
  }

  return null;
}

/* ==========================================
   AUDIT LOG
========================================== */

async function auditLog(env, actorId, action, targetId, details = {}) {
  await env.DB.prepare(`
    INSERT INTO audit_logs(
      actor_id,action,target_user_id,details
    )
    VALUES(?,?,?,?)
  `).bind(
    actorId,
    action,
    targetId || null,
    JSON.stringify(details)
  ).run();
}

/* ==========================================
   VERIFICATION VALIDATION
========================================== */

function validateVerificationInput(body) {
  const legalName = cleanText(body.legal_name, 120);
  const documentType = cleanText(body.document_type, 20).toUpperCase();
  const documentNumber = cleanText(body.document_number, 40).toUpperCase();
  const phone = cleanText(body.phone, 20);
  const email = cleanText(body.email, 150).toLowerCase();

  if (
    legalName.length < 3 ||
    !/^[\p{L}\p{M} .'-]+$/u.test(legalName)
  ) {
    return { error: "Enter a valid legal name." };
  }

  if (!["NID", "PASSPORT"].includes(documentType)) {
    return { error: "Document type must be NID or PASSPORT." };
  }

  if (
    documentNumber.length < 5 ||
    !/^[A-Z0-9-]+$/.test(documentNumber)
  ) {
    return { error: "Invalid document number." };
  }

  if (!/^\+?[0-9]{8,15}$/.test(phone)) {
    return { error: "Enter a valid phone number." };
  }

  if (!validEmail(email)) {
    return { error: "Enter a valid email address." };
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

function maskValue(value, first = 1, last = 2) {
  const text = String(value || "");
  if (!text) return "";

  if (text.length <= first + last) {
    return "*".repeat(text.length);
  }

  return text.slice(0, first)
    + "*".repeat(Math.min(8, text.length - first - last))
    + text.slice(-last);
}

async function verificationPublicView(row, env) {
  const name = await decryptVerificationValue(row.legal_name_enc, env);
  const document = await decryptVerificationValue(row.document_number_enc, env);
  const phone = await decryptVerificationValue(row.phone_enc, env);
  const email = await decryptVerificationValue(row.email_enc, env);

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

/* ==========================================
   API ROUTER
========================================== */

async function handleApi(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  if (!env.DB) {
    return error("D1 database binding DB is missing.", 500);
  }

  if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) {
    return error("Worker JWT_SECRET is not configured.", 500);
  }

  /* HEALTH */

  if (
    (path === "/api/health" || path === "/health") &&
    method === "GET"
  ) {
    await env.DB.prepare("SELECT 1").first();

    return {
      success: true,
      service: "GLO 365 API",
      runtime: "Cloudflare Workers",
      database: "connected",
      timestamp: new Date().toISOString()
    };
  }

  if (path === "/api/db-check" && method === "GET") {
    const result = await env.DB.prepare(
      "SELECT 1 AS connected"
    ).first();

    return {
      success: true,
      database: result?.connected === 1 ? "connected" : "unknown"
    };
  }

  /* USERNAME AVAILABILITY */

  if (
    path === "/api/auth/username-availability" &&
    method === "GET"
  ) {
    const username = cleanText(
      url.searchParams.get("username"),
      30
    ).toLowerCase();

    if (!validUsername(username) || username === "adminglo365") {
      return { success: true, available: false, valid: false };
    }

    const found = await env.DB.prepare(`
      SELECT id FROM users
      WHERE username=? COLLATE NOCASE
      LIMIT 1
    `).bind(username).first();

    return {
      success: true,
      available: !found,
      valid: true
    };
  }

  /* REGISTER */

  if (path === "/api/auth/register" && method === "POST") {
    const body = await readBody(request);
    if (!body) return error("Invalid request body.");

    const username = cleanText(body.username, 30).toLowerCase();
    const email = cleanText(body.email, 150).toLowerCase();
    const password = body.password;

    const referralCode = cleanText(body.referral_code, 30).toUpperCase();
    const inviteCode = cleanText(
      body.subadmin_invite_code || body.subadmin || body.invite_code,
      40
    ).toUpperCase();

    if (!username || !email || !password) {
      return error("Username, email and password are required.");
    }

    if (!validUsername(username)) {
      return error("Invalid username.");
    }

    if (!validEmail(email)) {
      return error("Invalid email address.");
    }

    if (username === "adminglo365") {
      return error("This username is reserved.", 409);
    }

    if (!validPassword(password)) {
      return error("Password must be 6-16 characters.");
    }

    let referrerId = null;
    let subadminOwnerId = null;

    if (referralCode) {
      const referrer = await env.DB.prepare(`
        SELECT id FROM users
        WHERE referral_code=?
          AND role='affiliate'
          AND status='active'
        LIMIT 1
      `).bind(referralCode).first();

      if (!referrer) return error("Invalid referral code.");
      referrerId = referrer.id;
    }

    if (inviteCode) {
      const owner = await env.DB.prepare(`
        SELECT id FROM users
        WHERE subadmin_invite_code=?
          AND role='subadmin'
          AND status='active'
        LIMIT 1
      `).bind(inviteCode).first();

      if (!owner) return error("Invalid Sub-Admin invite code.");
      subadminOwnerId = owner.id;
    }

    const passwordHash = await bcrypt.hash(password, 12);

    try {
      const insert = await env.DB.prepare(`
        INSERT INTO users(
          username,email,password_hash,role,status,
          referred_by,subadmin_owner_id
        )
        VALUES(?,?,?,'user','active',?,?)
      `).bind(
        username,
        email,
        passwordHash,
        referrerId,
        subadminOwnerId
      ).run();

      const userId = Number(insert.meta.last_row_id);

      await env.DB.batch([
        env.DB.prepare(`
          INSERT INTO profiles(user_id) VALUES(?)
        `).bind(userId),

        env.DB.prepare(`
          UPDATE users
          SET referral_code=?,updated_at=CURRENT_TIMESTAMP
          WHERE id=?
        `).bind(`GLO${userId}`, userId)
      ]);

      const user = await env.DB.prepare(`
        SELECT id,username,email,role,status,balance,
               referral_code,referred_by,created_at
        FROM users WHERE id=?
      `).bind(userId).first();

      const token = await createSession(userId, env);

      return {
        success: true,
        message: "Account created successfully.",
        token,
        user: publicUser(user)
      };
    } catch (err) {
      if (String(err.message || "").toLowerCase().includes("unique")) {
        return error("Username or email already exists.", 409);
      }
      throw err;
    }
  }

  /* LOGIN */

  if (path === "/api/auth/login" && method === "POST") {
    const body = await readBody(request);
    if (!body) return error("Invalid request body.");

    const loginValue = cleanText(
      body.email || body.username || body.login,
      150
    ).toLowerCase();

    if (!loginValue || typeof body.password !== "string") {
      return error("Login details are required.");
    }

    const user = await env.DB.prepare(`
      SELECT id,username,email,password_hash,role,status,
             balance,referral_code,referred_by,created_at
      FROM users
      WHERE email=? COLLATE NOCASE
         OR username=? COLLATE NOCASE
      LIMIT 1
    `).bind(loginValue, loginValue).first();

    if (!user) return error("Invalid login details.", 401);

    const valid = await bcrypt.compare(body.password, user.password_hash);
    if (!valid) return error("Invalid login details.", 401);

    if (user.status !== "active") {
      return error("Your account is not active.", 403);
    }

    const token = await createSession(user.id, env);
    delete user.password_hash;

    return {
      success: true,
      message: "Login successful.",
      token,
      user: publicUser(user)
    };
  }

  const auth = await authenticate(request, env);

  /* CURRENT USER */

  if (path === "/api/auth/me" && method === "GET") {
    const denied = requireAuth(auth);
    if (denied) return denied;

    return { success: true, user: publicUser(auth.user) };
  }

  /* LOGOUT */

  if (path === "/api/auth/logout" && method === "POST") {
    if (auth) {
      await env.DB.prepare(`
        UPDATE auth_sessions
        SET revoked_at=CURRENT_TIMESTAMP
        WHERE token_hash=?
      `).bind(auth.tokenHash).run();
    }

    return { success: true, message: "Logged out successfully." };
  }

  /* CHANGE PASSWORD */

  if (path === "/api/auth/change-password" && method === "POST") {
    const denied = requireAuth(auth);
    if (denied) return denied;

    const body = await readBody(request);
    if (!body) return error("Invalid request body.");

    if (typeof body.current_password !== "string") {
      return error("Current password is required.");
    }

    if (!validPassword(body.new_password)) {
      return error("New password must be 6-16 characters.");
    }

    const found = await env.DB.prepare(`
      SELECT password_hash FROM users WHERE id=?
    `).bind(auth.user.id).first();

    if (!found) return error("User not found.", 404);

    const matches = await bcrypt.compare(
      body.current_password,
      found.password_hash
    );

    if (!matches) return error("Current password is incorrect.", 401);

    const hash = await bcrypt.hash(body.new_password, 12);

    await env.DB.batch([
      env.DB.prepare(`
        UPDATE users SET password_hash=?,updated_at=CURRENT_TIMESTAMP
        WHERE id=?
      `).bind(hash, auth.user.id),

      env.DB.prepare(`
        UPDATE auth_sessions SET revoked_at=CURRENT_TIMESTAMP
        WHERE user_id=? AND revoked_at IS NULL
      `).bind(auth.user.id)
    ]);

    return {
      success: true,
      message: "Password changed. Please log in again."
    };
  }

  /* MY PROFILE GET */

  if (path === "/api/profile" && method === "GET") {
    const denied = requireAuth(auth);
    if (denied) return denied;

    const profile = await env.DB.prepare(`
      SELECT u.id,u.username,u.email,u.role,u.status,u.balance,
             u.referral_code,u.referred_by,u.created_at,
             p.full_name,p.avatar,p.bio,p.updated_at AS profile_updated_at
      FROM users u
      LEFT JOIN profiles p ON p.user_id=u.id
      WHERE u.id=? LIMIT 1
    `).bind(auth.user.id).first();

    if (!profile) return error("User not found.", 404);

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

  /* MY PROFILE UPDATE */

  if (path === "/api/profile" && method === "PUT") {
    const denied = requireAuth(auth);
    if (denied) return denied;

    const body = await readBody(request);
    if (!body || typeof body !== "object") {
      return error("Invalid request body.");
    }

    for (const field of ["full_name", "avatar", "bio"]) {
      if (body[field] !== undefined && typeof body[field] !== "string") {
        return error(`${field} must be text.`);
      }
    }

    const existing = await env.DB.prepare(`
      SELECT full_name,avatar,bio FROM profiles WHERE user_id=? LIMIT 1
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
        if (new URL(avatar).protocol !== "https:") {
          return error("Avatar URL must use HTTPS.");
        }
      } catch {
        return error("Invalid avatar URL.");
      }
    }

    await env.DB.prepare(`
      INSERT INTO profiles(user_id,full_name,avatar,bio,updated_at)
      VALUES(?,?,?,?,CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET
        full_name=excluded.full_name,
        avatar=excluded.avatar,
        bio=excluded.bio,
        updated_at=CURRENT_TIMESTAMP
    `).bind(
      auth.user.id,
      fullName,
      avatar,
      bio
    ).run();

    const profile = await env.DB.prepare(`
      SELECT full_name,avatar,bio,updated_at
      FROM profiles WHERE user_id=?
    `).bind(auth.user.id).first();

    return {
      success: true,
      message: "Profile updated successfully.",
      profile
    };
  }

  /* PUBLIC PROFILE */

  if (path.startsWith("/api/profile/") && method === "GET") {
    let username;

    try {
      username = decodeURIComponent(
        path.slice("/api/profile/".length)
      ).trim().toLowerCase();
    } catch {
      return error("Invalid username.");
    }

    if (!validUsername(username)) return error("Invalid username.");

    const profile = await env.DB.prepare(`
      SELECT u.id,u.username,u.role,u.created_at,
             p.full_name,p.avatar,p.bio
      FROM users u
      LEFT JOIN profiles p ON p.user_id=u.id
      WHERE u.username=? COLLATE NOCASE
        AND u.status='active'
      LIMIT 1
    `).bind(username).first();

    if (!profile) return error("Profile not found.", 404);

    return { success: true, profile };
  }

  /* ==========================================
     USER VERIFICATION - CURRENT USER
  ========================================== */

  if (path === "/api/verification/me" && method === "GET") {
    const denied = requireAuth(auth);
    if (denied) return denied;

    const row = await env.DB.prepare(`
      SELECT * FROM user_verifications WHERE user_id=? LIMIT 1
    `).bind(auth.user.id).first();

    if (!row) {
      return { success: true, submitted: false, verification: null };
    }

    try {
      return {
        success: true,
        submitted: true,
        verification: await verificationPublicView(row, env)
      };
    } catch (err) {
      if (err.message === "VERIFICATION_KEY_MISSING") {
        return error("Verification encryption is not configured.", 503);
      }
      throw err;
    }
  }

  /* SUBMIT VERIFICATION */

  if (path === "/api/verification" && method === "POST") {
    const denied = requireAuth(auth);
    if (denied) return denied;

    const body = await readBody(request);
    if (!body) return error("Invalid request body.");

    const checked = validateVerificationInput(body);
    if (checked.error) return error(checked.error);

    const existing = await env.DB.prepare(`
      SELECT id FROM user_verifications WHERE user_id=? LIMIT 1
    `).bind(auth.user.id).first();

    if (existing) {
      return error("Verification has already been submitted.", 409);
    }

    try {
      const v = checked.value;

      const encryptedName = await encryptVerificationValue(v.legalName, env);
      const encryptedDocument = await encryptVerificationValue(v.documentNumber, env);
      const encryptedPhone = await encryptVerificationValue(v.phone, env);
      const encryptedEmail = await encryptVerificationValue(v.email, env);

      await env.DB.prepare(`
        INSERT INTO user_verifications(
          user_id,legal_name_enc,document_type,
          document_number_enc,phone_enc,email_enc,status
        )
        VALUES(?,?,?,?,?,?, 'pending')
      `).bind(
        auth.user.id,
        encryptedName,
        v.documentType,
        encryptedDocument,
        encryptedPhone,
        encryptedEmail
      ).run();

      await auditLog(
        env,
        auth.user.id,
        "verification_submitted",
        auth.user.id,
        { document_type: v.documentType }
      );

      return {
        success: true,
        message: "Verification submitted for Admin review.",
        status: "pending"
      };
    } catch (err) {
      if (err.message === "VERIFICATION_KEY_MISSING") {
        return error("Verification encryption is not configured.", 503);
      }
      if (String(err.message || "").toLowerCase().includes("unique")) {
        return error("Verification has already been submitted.", 409);
      }
      throw err;
    }
  }

  /* ==========================================
     ADMIN - USER MANAGEMENT
  ========================================== */

  if (path === "/api/admin/users" && method === "GET") {
    const denied = requireAdmin(auth);
    if (denied) return denied;

    const search = cleanText(url.searchParams.get("search"), 100);
    const limit = Math.min(
      Math.max(Number(url.searchParams.get("limit") || 100), 1),
      200
    );

    const users = await env.DB.prepare(`
      SELECT id,username,email,role,status,balance,
             referral_code,created_at
      FROM users
      WHERE (?='' OR username LIKE '%' || ? || '%'
        OR email LIKE '%' || ? || '%')
      ORDER BY id DESC
      LIMIT ?
    `).bind(search, search, search, limit).all();

    return {
      success: true,
      users: users.results || []
    };
  }

  /* USER STATUS UPDATE */

  const statusMatch = path.match(/^\/api\/admin\/users\/(\d+)\/status$/);

  if (statusMatch && method === "PATCH") {
    const denied = requireAdmin(auth);
    if (denied) return denied;

    const targetId = Number(statusMatch[1]);
    const body = await readBody(request);

    if (!body || !["active", "suspended"].includes(body.status)) {
      return error("Status must be active or suspended.");
    }

    if (targetId === Number(auth.user.id)) {
      return error("You cannot change your own account status.");
    }

    const target = await env.DB.prepare(`
      SELECT id,username,role FROM users WHERE id=? LIMIT 1
    `).bind(targetId).first();

    if (!target) return error("User not found.", 404);

    if (
      target.role === "admin" ||
      target.username.toLowerCase() === "adminglo365"
    ) {
      return error("Primary Admin account is protected.", 403);
    }

    await env.DB.prepare(`
      UPDATE users
      SET status=?,updated_at=CURRENT_TIMESTAMP
      WHERE id=?
    `).bind(body.status, targetId).run();

    await auditLog(
      env,
      auth.user.id,
      "user_status_changed",
      targetId,
      { status: body.status }
    );

    return { success: true, message: "User status updated." };
  }

  /* USER ROLE UPDATE */

  const roleMatch = path.match(/^\/api\/admin\/users\/(\d+)\/role$/);

  if (roleMatch && method === "PATCH") {
    const denied = requireAdmin(auth);
    if (denied) return denied;

    const targetId = Number(roleMatch[1]);
    const body = await readBody(request);
    const allowedRoles = ["user", "moderator", "affiliate"];

    if (!body || !allowedRoles.includes(body.role)) {
      return error("Role must be user, moderator or affiliate.");
    }

    const target = await env.DB.prepare(`
      SELECT id,username,role FROM users WHERE id=? LIMIT 1
    `).bind(targetId).first();

    if (!target) return error("User not found.", 404);

    if (
      target.role === "admin" ||
      target.username.toLowerCase() === "adminglo365"
    ) {
      return error("Primary Admin account is protected.", 403);
    }

    if (target.id === auth.user.id) {
      return error("You cannot change your own role.");
    }

    const statements = [
      env.DB.prepare(`
        UPDATE users SET role=?,updated_at=CURRENT_TIMESTAMP
        WHERE id=?
      `).bind(body.role, targetId)
    ];

    if (body.role === "moderator") {
      statements.push(env.DB.prepare(`
        INSERT INTO moderator_permissions(user_id,permissions)
        VALUES(?,'{}')
        ON CONFLICT(user_id) DO NOTHING
      `).bind(targetId));
    } else {
      statements.push(env.DB.prepare(`
        DELETE FROM moderator_permissions WHERE user_id=?
      `).bind(targetId));
    }

    await env.DB.batch(statements);

    await auditLog(
      env,
      auth.user.id,
      "user_role_changed",
      targetId,
      { old_role: target.role, new_role: body.role }
    );

    return { success: true, message: "User role updated." };
  }

  /* ==========================================
     ADMIN - VERIFICATION LIST
  ========================================== */

  if (path === "/api/admin/verifications" && method === "GET") {
    const denied = requirePrimaryAdmin(auth);
    if (denied) return denied;

    const status = cleanText(url.searchParams.get("status"), 20);
    const allowedStatus = ["pending", "verified", "corrected", "rejected"];

    if (status && !allowedStatus.includes(status)) {
      return error("Invalid verification status.");
    }

    const rows = await env.DB.prepare(`
      SELECT v.id,v.user_id,u.username,v.document_type,
             v.status,v.created_at,v.updated_at
      FROM user_verifications v
      JOIN users u ON u.id=v.user_id
      WHERE (?='' OR v.status=?)
      ORDER BY v.created_at DESC
      LIMIT 200
    `).bind(status, status).all();

    return {
      success: true,
      verifications: rows.results || []
    };
  }

  /* ADMIN - VIEW FULL VERIFICATION */

  const verificationMatch = path.match(
    /^\/api\/admin\/verifications\/(\d+)$/
  );

  if (verificationMatch && method === "GET") {
    const denied = requirePrimaryAdmin(auth);
    if (denied) return denied;

    const userId = Number(verificationMatch[1]);

    const row = await env.DB.prepare(`
      SELECT v.*,u.username
      FROM user_verifications v
      JOIN users u ON u.id=v.user_id
      WHERE v.user_id=? LIMIT 1
    `).bind(userId).first();

    if (!row) return error("Verification not found.", 404);

    try {
      const full = {
        id: row.id,
        user_id: row.user_id,
        username: row.username,
        legal_name: await decryptVerificationValue(row.legal_name_enc, env),
        document_type: row.document_type,
        document_number: await decryptVerificationValue(row.document_number_enc, env),
        phone: await decryptVerificationValue(row.phone_enc, env),
        email: await decryptVerificationValue(row.email_enc, env),
        status: row.status,
        created_at: row.created_at,
        updated_at: row.updated_at
      };

      await auditLog(
        env,
        auth.user.id,
        "verification_sensitive_data_viewed",
        userId,
        { verification_id: row.id }
      );

      return { success: true, verification: full };
    } catch (err) {
      if (err.message === "VERIFICATION_KEY_MISSING") {
        return error("Verification encryption is not configured.", 503);
      }
      throw err;
    }
  }

  /* ADMIN - REVIEW VERIFICATION */

  if (verificationMatch && method === "PATCH") {
    const denied = requirePrimaryAdmin(auth);
    if (denied) return denied;

    const userId = Number(verificationMatch[1]);
    const body = await readBody(request);

    if (!body || !["verified", "rejected", "corrected"].includes(body.status)) {
      return error("Status must be verified, rejected or corrected.");
    }

    const row = await env.DB.prepare(`
      SELECT * FROM user_verifications WHERE user_id=? LIMIT 1
    `).bind(userId).first();

    if (!row) return error("Verification not found.", 404);

    if (body.status === "corrected") {
      const current = {
        legal_name: await decryptVerificationValue(row.legal_name_enc, env),
        document_type: row.document_type,
        document_number: await decryptVerificationValue(row.document_number_enc, env),
        phone: await decryptVerificationValue(row.phone_enc, env),
        email: await decryptVerificationValue(row.email_enc, env)
      };

      const merged = {
        legal_name: body.legal_name ?? current.legal_name,
        document_type: body.document_type ?? current.document_type,
        document_number: body.document_number ?? current.document_number,
        phone: body.phone ?? current.phone,
        email: body.email ?? current.email
      };

      const checked = validateVerificationInput(merged);
      if (checked.error) return error(checked.error);

      const v = checked.value;

      await env.DB.prepare(`
        UPDATE user_verifications
        SET legal_name_enc=?,
            document_type=?,
            document_number_enc=?,
            phone_enc=?,
            email_enc=?,
            status='corrected',
            updated_by=?,
            updated_at=CURRENT_TIMESTAMP
        WHERE user_id=?
      `).bind(
        await encryptVerificationValue(v.legalName, env),
        v.documentType,
        await encryptVerificationValue(v.documentNumber, env),
        await encryptVerificationValue(v.phone, env),
        await encryptVerificationValue(v.email, env),
        auth.user.id,
        userId
      ).run();
    } else {
      await env.DB.prepare(`
        UPDATE user_verifications
        SET status=?,
            updated_by=?,
            updated_at=CURRENT_TIMESTAMP
        WHERE user_id=?
      `).bind(
        body.status,
        auth.user.id,
        userId
      ).run();
    }

    await auditLog(
      env,
      auth.user.id,
      "verification_status_changed",
      userId,
      { status: body.status }
    );

    return {
      success: true,
      message: "Verification review saved."
    };
  }

  /* NOT MIGRATED */

  return error("API endpoint is not migrated yet.", 501);
}

/* ==========================================
   WORKER ENTRY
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

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: cors
      });
    }

    if (
      url.pathname.startsWith("/api/") ||
      url.pathname === "/health"
    ) {
      try {
        const result = await handleApi(request, env, url);
        const status = result.status || 200;

        const response = new Response(
          JSON.stringify(result),
          {
            status,
            headers: {
              ...cors,
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff"
            }
          }
        );

        return response;
      } catch (err) {
        console.error("GLO365 API error:", err);

        return new Response(JSON.stringify({
          success: false,
          message: "Internal server error."
        }), {
          status: 500,
          headers: {
            ...cors,
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store"
          }
        });
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("GLO 365 Worker is running.", {
      status: 200
    });
  }
};
