
/*
 * GLO 365 - DAILY MILLIONAIRE SCHEDULE
 *
 * Timezone: Asia/Dhaka
 * Draw: 09:45 PM
 * Betting closes: 09:15 PM
 * Next day's betting opens: 12:00 AM
 * First draw number: 1976
 *
 * Existing draw records are preserved.
 */

const TIME_ZONE = "Asia/Dhaka";

const DRAW_HOUR = 21;
const DRAW_MINUTE = 45;

const FIRST_DRAW_NUMBER = 1976;
const GENERATE_DAYS = 30;

/**
 * Returns current Bangladesh date as YYYY-MM-DD.
 */
function getDhakaDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const values = {};

  for (const part of parts) {
    values[part.type] = part.value;
  }

  return (
    values.year + "-" +
    values.month + "-" +
    values.day
  );
}

/**
 * Adds days to a YYYY-MM-DD date without relying
 * on the server's local timezone.
 */
function addDays(dateString, amount) {
  const [year, month, day] = dateString
    .split("-")
    .map(Number);

  const date = new Date(
    Date.UTC(year, month - 1, day + amount)
  );

  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0")
  ].join("-");
}

/**
 * Bangladesh is UTC+6.
 *
 * 09:45 PM Bangladesh = 03:45 PM UTC.
 */
function getDrawDateTime(drawDate) {
  const [year, month, day] = drawDate
    .split("-")
    .map(Number);

  return new Date(
    Date.UTC(
      year,
      month - 1,
      day,
      DRAW_HOUR - 6,
      DRAW_MINUTE,
      0,
      0
    )
  ).toISOString();
}

/**
 * Generates upcoming daily draw records.
 *
 * If the table is empty, the first draw number
 * will be 1976.
 *
 * If existing records are present, numbering
 * continues from the highest existing number.
 *
 * Existing records are never overwritten.
 */
export async function ensureMillionaireDraws(env) {
  if (!env?.DB) {
    throw new Error("D1 database is unavailable.");
  }

  const today = getDhakaDate();

  const statements = [];

  for (let i = 0; i < GENERATE_DAYS; i++) {
    const drawDate = addDays(today, i);
    const drawAt = getDrawDateTime(drawDate);

    statements.push(
      env.DB.prepare(`
        INSERT OR IGNORE INTO millionaire_draws (
          draw_date,
          draw_number,
          draw_at
        )
        SELECT
          ?,
          CAST(
            MAX(
              COALESCE(
                CAST(draw_number AS INTEGER),
                ?
              )
            ) + 1
            AS TEXT
          ),
          ?
        FROM millionaire_draws
        WHERE NOT EXISTS (
          SELECT 1
          FROM millionaire_draws
          WHERE draw_date = ?
        )
      `).bind(
        drawDate,
        FIRST_DRAW_NUMBER - 1,
        drawAt,
        drawDate
      )
    );
  }

  await env.DB.batch(statements);

  return {
    success: true,
    timezone: TIME_ZONE,
    draw_time: "21:45",
    betting_close: "21:15",
    betting_reopen: "00:00",
    first_draw_number: FIRST_DRAW_NUMBER,
    generated_days: GENERATE_DAYS
  };
}

/**
 * Returns schedule status for a draw.
 */
export function getMillionaireSchedule(draw, now = Date.now()) {
  if (!draw?.draw_at) {
    return {
      betting_locked: true,
      betting_status: "unavailable"
    };
  }

  const drawTime = new Date(draw.draw_at).getTime();

  if (!Number.isFinite(drawTime)) {
    return {
      betting_locked: true,
      betting_status: "unavailable"
    };
  }

  const closeTime = drawTime - (30 * 60 * 1000);

  const published =
    draw.result !== null &&
    draw.result !== undefined;

  const locked = published || now >= closeTime;

  return {
    betting_locked: locked,
    betting_status: published
      ? "published"
      : locked
        ? "closed"
        : "open",
    betting_closes_at: new Date(closeTime).toISOString(),
    draw_at: draw.draw_at
  };
}
