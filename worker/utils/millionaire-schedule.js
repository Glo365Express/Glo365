
/*
 * GLO 365 - DAILY MILLIONAIRE SCHEDULE
 *
 * Timezone: Asia/Dhaka
 * Draw: 09:45 PM
 * Betting opens: 12:00 AM
 * Betting closes: 09:15 PM
 * First draw number: 1976
 *
 * Existing draws and published results are preserved.
 * Numeric draw numbers ending in .0 are normalized.
 */

const TIME_ZONE = "Asia/Dhaka";

const DRAW_HOUR = 21;
const DRAW_MINUTE = 45;

const UTC_OFFSET_HOURS = 6;

const FIRST_DRAW_NUMBER = 1976;
const GENERATE_DAYS = 30;

const BETTING_OPEN_BEFORE_DRAW_MS =
  (21 * 60 + 45) * 60 * 1000;

const BETTING_CLOSE_BEFORE_DRAW_MS =
  30 * 60 * 1000;


/* ==========================================
   NORMALIZE DRAW NUMBER
========================================== */

function normalizeDrawNumber(value) {
  const text = String(value ?? "").trim();

  if (!text) return null;

  // Integer stored as text: 1976
  if (/^\d+$/.test(text)) {
    const number = Number(text);

    return Number.isSafeInteger(number)
      ? String(number)
      : null;
  }

  // Decimal ending only in .0: 1976.0
  if (/^\d+\.0+$/.test(text)) {
    const number = Number(text);

    return Number.isSafeInteger(number)
      ? String(number)
      : null;
  }

  // Do not alter other formats.
  return null;
}


/* ==========================================
   BANGLADESH DATE
========================================== */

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


/* ==========================================
   ADD DAYS
========================================== */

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


/* ==========================================
   DRAW DATETIME
========================================== */

/*
 * Bangladesh UTC+6.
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
      DRAW_HOUR - UTC_OFFSET_HOURS,
      DRAW_MINUTE,
      0,
      0
    )
  ).toISOString();
}


/* ==========================================
   ENSURE DRAW RECORDS
========================================== */

export async function ensureMillionaireDraws(env) {
  if (!env?.DB) {
    throw new Error(
      "D1 database binding DB is unavailable."
    );
  }

  const today = getDhakaDate();

  /*
   * Load existing records.
   * No existing record is deleted.
   */

  const existingResult = await env.DB.prepare(`
    SELECT
      id,
      draw_date,
      draw_number,
      draw_at,
      result,
      published_at
    FROM millionaire_draws
    ORDER BY draw_at ASC, id ASC
  `).all();

  const existingDraws =
    existingResult.results || [];

  let highestNumber =
    FIRST_DRAW_NUMBER - 1;

  /*
   * Find highest existing valid number.
   * Supports both 1976 and 1976.0.
   */

  for (const draw of existingDraws) {
    const normalized = normalizeDrawNumber(
      draw.draw_number
    );

    if (normalized !== null) {
      highestNumber = Math.max(
        highestNumber,
        Number(normalized)
      );
    }
  }

  const statements = [];

  /*
   * Repair old decimal-style draw numbers.
   * Only values ending in .0 are normalized.
   * Existing results are not modified.
   */

  for (const draw of existingDraws) {
    const original = String(
      draw.draw_number ?? ""
    ).trim();

    const normalized =
      normalizeDrawNumber(original);

    if (
      normalized !== null &&
      original !== normalized
    ) {
      statements.push(
        env.DB.prepare(`
          UPDATE millionaire_draws
          SET
            draw_number = ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
            AND draw_number = ?
        `).bind(
          normalized,
          draw.id,
          original
        )
      );
    }
  }

  /*
   * Repair missing draw numbers.
   * Do not overwrite existing numbers.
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
              OR TRIM(draw_number) = ''
            )
        `).bind(
          String(highestNumber),
          draw.id
        )
      );
    }
  }

  /*
   * Create upcoming 30 days.
   *
   * If the table is empty:
   * COALESCE(MAX(...), 1975) + 1 = 1976.
   *
   * Existing dates are protected by INSERT OR IGNORE.
   */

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
            COALESCE(
              (
                SELECT MAX(
                  CAST(draw_number AS INTEGER)
                )
                FROM millionaire_draws
                WHERE draw_number IS NOT NULL
                  AND TRIM(draw_number) <> ''
                  AND draw_number NOT GLOB '*[^0-9]*'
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

  /*
   * Execute all repairs and inserts in one D1 batch.
   */

  if (statements.length > 0) {
    await env.DB.batch(statements);
  }

  /*
   * Return final database information.
   */

  const finalResult = await env.DB.prepare(`
    SELECT
      COUNT(*) AS total_draws,
      MIN(CAST(draw_number AS INTEGER)) AS first_number,
      MAX(CAST(draw_number AS INTEGER)) AS last_number
    FROM millionaire_draws
  `).first();

  return {
    success: true,
    timezone: TIME_ZONE,
    draw_time: "21:45",
    betting_open: "00:00",
    betting_close: "21:15",
    first_draw_number: FIRST_DRAW_NUMBER,
    generated_days: GENERATE_DAYS,
    total_draws: Number(finalResult?.total_draws || 0),
    first_existing_number:
      finalResult?.first_number ?? null,
    last_existing_number:
      finalResult?.last_number ?? null
  };
}


/* ==========================================
   GET DRAW SCHEDULE
========================================== */

export function getMillionaireSchedule(
  draw,
  now = Date.now()
) {
  if (!draw?.draw_at) {
    return {
      betting_locked: true,
      betting_status: "unavailable",
      betting_opens_at: null,
      betting_closes_at: null,
      draw_at: null
    };
  }

  const drawTime = new Date(
    draw.draw_at
  ).getTime();

  if (!Number.isFinite(drawTime)) {
    return {
      betting_locked: true,
      betting_status: "unavailable",
      betting_opens_at: null,
      betting_closes_at: null,
      draw_at: null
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

    betting_opens_at:
      new Date(openTime).toISOString(),

    betting_closes_at:
      new Date(closeTime).toISOString(),

    draw_at: draw.draw_at
  };
}
