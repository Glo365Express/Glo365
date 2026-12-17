
/**
 * GLO 365 - Shared Worker Helpers
 * Cloudflare Workers + D1
 */

export function apiError(message, status = 400, extra = {}) {
  return {
    success: false,
    message: String(message || "Request failed."),
    status,
    ...extra
  };
}

export function apiSuccess(data = {}) {
  return { success: true, ...data };
}

export function cleanText(value, maxLength = 150) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

export function normalizeUsername(value) {
  return cleanText(value, 30).toLowerCase();
}

export function normalizeEmail(value) {
  return cleanText(value, 150).toLowerCase();
}

export function validUsername(value) {
  return typeof value === "string" &&
    /^[a-z0-9_]{3,30}$/.test(value);
}

export function validEmail(value) {
  return typeof value === "string" &&
    value.length <= 150 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export function validPassword(value, min = 6, max = 72) {
  return typeof value === "string" &&
    value.length >= min &&
    value.length <= max;
}

export async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export function getBearerToken(request) {
  const header = request.headers.get("Authorization") || "";

  if (!/^Bearer\s+/i.test(header)) return "";

  return header.replace(/^Bearer\s+/i, "").trim();
}

export function validPositiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function validPositiveInteger(
  value,
  maximum = Number.MAX_SAFE_INTEGER
) {
  const number = Number(value);

  return Number.isSafeInteger(number) &&
    number > 0 &&
    number <= maximum
    ? number
    : null;
}

export function clampInteger(value, fallback, minimum, maximum) {
  const number = Number.parseInt(value, 10);

  if (!Number.isFinite(number)) return fallback;

  return Math.min(maximum, Math.max(minimum, number));
}

export function createReference(prefix = "GLO") {
  const safePrefix = cleanText(prefix, 12)
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "") || "GLO";

  return safePrefix + "-" + crypto.randomUUID();
}

export function toIsoDate(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);

  if (Number.isNaN(date.getTime())) {
    throw new TypeError("Invalid date value.");
  }

  return date.toISOString();
}

export function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers
    }
  });
}

export function getDhakaDateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);

  return Object.fromEntries(
    parts
      .filter(part => part.type !== "literal")
      .map(part => [part.type, part.value])
  );
}
