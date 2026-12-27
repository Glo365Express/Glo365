
/*
 * GLO 365 - DAILY MILLIONAIRE SCHEDULE
 *
 * Timezone: Asia/Dhaka
 * Draw: 09:45 PM
 * Betting opens: 12:00 AM
 * Betting closes: 09:15 PM
 * First draw number: 1976
 *
 * Existing draw records and results are preserved.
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

/*
 * Bangladesh time is UTC+6.
 * 21:45 Bangladesh = 15:45 UTC.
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

/*
 * Generate upcoming draws.
 *
 * Important:
 * - Empty table starts at 1976.
 * - Existing draw records are not deleted.
 * - Existing published results are not changed.
 * - Existing valid draw numbers are preserved.
 * - Missing draw numbers are repaired safely.
 */
export async function ensureMillionaireDraws(env) {
  if (!env?.DB) {
    throw new Error("D1 database is unavailable.");
  }

  const today = getDhakaDate();

  const existingResult = await env.DB.prepare(`
    SELECT
      id,
      draw_date,
      draw_number,
      draw_at
    FROM millionaire_draws
    ORDER BY draw_at ASC, id ASC
  `).all();

  const existingDraws = existingResult.results || [];

  let highestNumber = FIRST_DRAW_NUMBER - 1;

  for (const draw of existingDraws) {
    const number = Number(draw.draw_number);

    if (
      draw.draw_number !== null &&
      draw.draw_number !== undefined &&
      /^\d+$/.test(String(draw.draw_number)) &&
      Number.isSafeInteger(number)
    ) {
      highestNumber = Math.max(
        highestNumber,
        number
      );
    }
  }

  const statements = [];

  /*
   * Repair old records that have NULL or empty
   * draw numbers without changing existing numbers.
   */
  for (const draw of existingDraws) {
    const currentNumber = String(
      draw.draw_number ?? ""
    ).trim();

    if (!currentNumber) {
      highestNumber++;

      statements.push(
        env.DB.prepare(`
          UPDATE millionaire_draws
          SET
            draw_number = ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
            AND (
              draw_number IS NULL
              OR draw_number = ''
            )
        `).bind(
          String(highestNumber),
          draw.id
        )
      );
    }
  }

  /*
   * Create missing dates.
   *
   * COALESCE(MAX(...), 1975) ensures that
   * the first new draw number is 1976.
   */
  for (let i = 0; i < GENERATE_DAYS; i++) {
    const drawDate = addDays(today, i);
    const drawAt = getDrawDateTime(drawDate);

    highestNumber++;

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
            COALESCE(
              (
                SELECT MAX(
                  CAST(draw_number AS INTEGER)
                )
                FROM millionaire_draws
                WHERE draw_number GLOB '[0-9]*'
              ),
              ?
            ) + 1
            AS TEXT
          ),
          ?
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

  if (statements.length > 0) {
    await env.DB.batch(statements);
  }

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

/*
 * Return betting schedule status.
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

  const drawTime = new Date(
    draw.draw_at
  ).getTime();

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
