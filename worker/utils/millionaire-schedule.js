
/*
 * GLO 365 - DAILY MILLIONAIRE SCHEDULE
 *
 * Timezone: Asia/Dhaka
 * Draw: 09:45 PM
 * Betting closes: 09:15 PM
 * Betting opens: 12:00 AM on draw date
 * First draw number: 1976
 *
 * Existing draw records are preserved.
 */

const TIME_ZONE = "Asia/Dhaka";

const DRAW_HOUR = 21;
const DRAW_MINUTE = 45;

const FIRST_DRAW_NUMBER = 1976;
const GENERATE_DAYS = 30;

const BETTING_OPEN_BEFORE_DRAW_MS =
  (21 * 60 + 45) * 60 * 1000;

const BETTING_CLOSE_BEFORE_DRAW_MS =
  30 * 60 * 1000;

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
 * Adds days to a YYYY-MM-DD date.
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
 * Empty table starts from 1976.
 * Existing draw numbers continue sequentially
 * from the highest existing numeric draw number.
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
              FIRST_NUMBER,
              COALESCE(
                MAX(CAST(draw_number AS INTEGER)),
                FIRST_NUMBER
              )
            ) + 1
            AS TEXT
          ),
          ?
        FROM millionaire_draws
        CROSS JOIN (
          SELECT ? AS FIRST_NUMBER
        )
        WHERE NOT EXISTS (
          SELECT 1
          FROM millionaire_draws
          WHERE draw_date = ?
        )
      `).bind(
        drawDate,
        drawAt,
        FIRST_DRAW_NUMBER - 1,
        drawDate
      )
    );
  }

  await env.DB.batch(statements);

  return {
    success: true,
    timezone: TIME_ZONE,
    draw_time: "21:45",
    betting_open: "00:00",
    betting_close: "21:15",
    first_draw_number: FIRST_DRAW_NUMBER,
    generated_days: GENERATE_DAYS
  };
}

/**
 * Returns schedule status for a draw.
 *
 * Betting opens at 12:00 AM Bangladesh time
 * on the draw date.
 *
 * Betting closes at 09:15 PM Bangladesh time.
 */
export function getMillionaireSchedule(
  draw,
  now = Date.now()
) {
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

  const openTime =
    drawTime - BETTING_OPEN_BEFORE_DRAW_MS;

  const closeTime =
    drawTime - BETTING_CLOSE_BEFORE_DRAW_MS;

  const published =
    draw.result !== null &&
    draw.result !== undefined;

  let status = "open";

  if (published) {
    status = "published";
  } else if (now < openTime) {
    status = "scheduled";
  } else if (now >= closeTime) {
    status = "closed";
  }

  return {
    betting_locked: status !== "open",
    betting_status: status,
    betting_opens_at: new Date(openTime).toISOString(),
    betting_closes_at: new Date(closeTime).toISOString(),
    draw_at: draw.draw_at
  };
}
