
/**
 * GLO 365
 * Cloudflare D1 Database Utilities
 *
 * All database access goes through this module.
 * No PostgreSQL or external database driver.
 */

/**
 * Get the D1 database binding.
 */
export function getDatabase(env) {
  if (!env || !env.DB) {
    throw new Error("D1 database binding DB is missing.");
  }

  return env.DB;
}

/**
 * Prepare a D1 statement and bind parameters.
 */
export function prepareStatement(db, sql, params = []) {
  if (!db || typeof db.prepare !== "function") {
    throw new Error("Invalid D1 database connection.");
  }

  if (typeof sql !== "string" || !sql.trim()) {
    throw new Error("SQL statement is required.");
  }

  const statement = db.prepare(sql);

  if (!Array.isArray(params)) {
    throw new Error("SQL parameters must be an array.");
  }

  return params.length > 0
    ? statement.bind(...params)
    : statement;
}

/**
 * Return the first matching row.
 */
export async function dbFirst(db, sql, params = []) {
  const statement = prepareStatement(db, sql, params);
  return await statement.first();
}

/**
 * Return all matching rows.
 */
export async function dbAll(db, sql, params = []) {
  const statement = prepareStatement(db, sql, params);
  const result = await statement.all();

  return result?.results || [];
}

/**
 * Execute INSERT, UPDATE or DELETE.
 */
export async function dbRun(db, sql, params = []) {
  const statement = prepareStatement(db, sql, params);
  return await statement.run();
}

/**
 * Execute multiple prepared statements as a D1 batch.
 *
 * D1 batch executes statements sequentially
 * and rolls back the batch if a statement fails.
 */
export async function dbBatch(db, statements = []) {
  if (!db || typeof db.batch !== "function") {
    throw new Error("D1 batch is not available.");
  }

  if (!Array.isArray(statements) || statements.length === 0) {
    throw new Error("At least one statement is required.");
  }

  return await db.batch(statements);
}

/**
 * Build a prepared statement for use in dbBatch().
 */
export function createStatement(db, sql, params = []) {
  return prepareStatement(db, sql, params);
}

/**
 * Check whether D1 is responding.
 */
export async function checkDatabase(env) {
  const db = getDatabase(env);

  const result = await dbFirst(
    db,
    "SELECT 1 AS connected"
  );

  return result?.connected === 1;
}
