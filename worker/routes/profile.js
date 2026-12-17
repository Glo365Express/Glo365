
/**
 * GLO 365
 * Profile Routes
 * Cloudflare Workers + D1
 *
 * Supported endpoints:
 * GET  /api/profile/me
 * GET  /api/profile/:username
 * PUT  /api/profile
 */

import { authenticate } from "../middleware/auth.js";

const MAX_NAME_LENGTH = 100;
const MAX_BIO_LENGTH = 500;
const MAX_AVATAR_LENGTH = 1000;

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

async function readBody(request) {
  try {
    const body = await request.json();

    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body)
    ) {
      return null;
    }

    return body;
  } catch {
    return null;
  }
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") return "";

  return value.trim().slice(0, maxLength);
}

function validAvatar(value) {
  if (!value) return true;

  try {
    const url = new URL(value);

    return (
      ["https:", "http:"].includes(url.protocol) &&
      value.length <= MAX_AVATAR_LENGTH
    );
  } catch {
    return false;
  }
}

function publicProfile(row) {
  return {
    id: row.id,
    username: row.username,
    full_name: row.full_name || "",
    avatar: row.avatar || "",
    bio: row.bio || "",
    role: row.role,
    created_at: row.created_at
  };
}

/**
 * Get the authenticated user's complete profile.
 */
async function getMyProfile(request, env) {
  const auth = await authenticate(request, env);

  if (!auth) {
    return error("Authentication required.", 401);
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
    return error("Profile not found.", 404);
  }

  return json({
    success: true,
    profile: {
      ...publicProfile(profile),
      email: profile.email,
      status: profile.status,
      balance: Number(profile.balance || 0),
      referral_code: profile.referral_code || "",
      referred_by: profile.referred_by || null,
      profile_updated_at: profile.profile_updated_at || null
    }
  });
}

/**
 * Get a public profile by username.
 */
async function getPublicProfile(username, env) {
  const cleanUsername = cleanText(username, 30).toLowerCase();

  if (!/^[a-z0-9_]{3,30}$/.test(cleanUsername)) {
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
  `).bind(cleanUsername).first();

  if (!profile) {
    return error("User profile not found.", 404);
  }

  return json({
    success: true,
    profile: publicProfile(profile)
  });
}

/**
 * Update the authenticated user's profile.
 */
async function updateMyProfile(request, env) {
  const auth = await authenticate(request, env);

  if (!auth) {
    return error("Authentication required.", 401);
  }

  const body = await readBody(request);

  if (!body) {
    return error("Invalid request body.");
  }

  const fullName = cleanText(
    body.full_name,
    MAX_NAME_LENGTH
  );

  const avatar = cleanText(
    body.avatar,
    MAX_AVATAR_LENGTH
  );

  const bio = cleanText(
    body.bio,
    MAX_BIO_LENGTH
  );

  if (
    fullName &&
    !/^[\p{L}\p{M} .'-]+$/u.test(fullName)
  ) {
    return error("Please enter a valid name.");
  }

  if (!validAvatar(avatar)) {
    return error("Invalid profile image URL.");
  }

  try {
    await env.DB.prepare(`
      INSERT INTO profiles (
        user_id,
        full_name,
        avatar,
        bio,
        updated_at
      )
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id)
      DO UPDATE SET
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
      return error("Profile could not be loaded.", 500);
    }

    return json({
      success: true,
      message: "Profile updated successfully.",
      profile: {
        ...publicProfile(profile),
        email: profile.email,
        status: profile.status,
        balance: Number(profile.balance || 0),
        referral_code: profile.referral_code || "",
        referred_by: profile.referred_by || null,
        profile_updated_at: profile.profile_updated_at || null
      }
    });

  } catch (err) {
    return error("Unable to update profile.", 500);
  }
}

/**
 * Profile route dispatcher.
 *
 * Returns null when the request
 * does not match a profile route.
 */
export async function handleProfileRoutes(request, env, url) {
  if (!env.DB) {
    return error("D1 database binding is missing.", 500);
  }

  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (
    path === "/api/profile/me" &&
    method === "GET"
  ) {
    return getMyProfile(request, env);
  }

  if (
    path === "/api/profile" &&
    method === "PUT"
  ) {
    return updateMyProfile(request, env);
  }

  const match = path.match(
    /^\/api\/profile\/([^/]+)$/
  );

  if (match && method === "GET") {
    let username;

    try {
      username = decodeURIComponent(match[1]);
    } catch {
      return error("Invalid username.");
    }

    if (username.toLowerCase() === "me") {
      return getMyProfile(request, env);
    }

    return getPublicProfile(username, env);
  }

  return null;
}
