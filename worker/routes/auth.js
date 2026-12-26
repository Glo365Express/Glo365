/**
 * POST /api/auth/register
 *
 * Ownership rules:
 * 1. Direct registration -> Super Admin
 * 2. Affiliate referral -> Affiliate owner's hierarchy
 * 3. SubAdmin invite -> That SubAdmin's hierarchy
 */

async function register(request, env) {
  const body = await readBody(request);

  if (!body) {
    return error("Invalid request body.");
  }

  const username = cleanText(body.username, 30).toLowerCase();
  const email = cleanText(body.email, 150).toLowerCase();
  const password = body.password;

  const country = cleanText(body.country, 100);
  const countryCode = cleanText(body.country_code, 10).toUpperCase();

  const referralCode = cleanText(
    body.referral_code,
    30
  ).toUpperCase();

  const subadminInviteCode = cleanText(
    body.subadmin_invite_code,
    50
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

  if (!country || !/^[A-Z]{2,10}$/.test(countryCode)) {
    return error("Please select a valid country.");
  }

  if (referralCode && subadminInviteCode) {
    return error(
      "Use either an affiliate referral or a Sub-Admin invite."
    );
  }

  let referrerId = null;
  let ownerId = null;

  // Affiliate referral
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
      return error("Invalid referral code.");
    }

    referrerId = String(affiliate.id);
    ownerId = affiliate.subadmin_owner_id
      ? String(affiliate.subadmin_owner_id)
      : null;
  }

  // Direct Sub-Admin invite
  if (subadminInviteCode) {
    const subadmin = await env.DB.prepare(`
      SELECT id
      FROM users
      WHERE subadmin_invite_code = ?
        AND role = 'subadmin'
        AND status = 'active'
      LIMIT 1
    `).bind(subadminInviteCode).first();

    if (!subadmin) {
      return error("Invalid Sub-Admin invite code.");
    }

    ownerId = String(subadmin.id);
    referrerId = String(subadmin.id);
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const passwordSalt = crypto.randomUUID();
  const userId = crypto.randomUUID();

  const generatedReferralCode =
    "GLO" +
    crypto.randomUUID()
      .replace(/-/g, "")
      .slice(0, 12)
      .toUpperCase();

  try {
    // Create user and assign owner
    await env.DB.prepare(`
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
        balance
      )
      VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        'user',
        'active',
        ?, ?, ?, 0, 10000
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
      referrerId,
      ownerId
    ).run();

    // Create profile
    await env.DB.prepare(`
      INSERT OR IGNORE INTO profiles (user_id)
      VALUES (?)
    `).bind(userId).run();

    // Link customer to the correct Sub-Admin
    if (ownerId) {
      await env.DB.prepare(`
        INSERT INTO subadmin_customer_accounts (
          subadmin_id,
          customer_id
        )
        VALUES (?, ?)
      `).bind(ownerId, userId).run();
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
    `).bind(userId).first();

    if (!user) {
      throw new Error("Account creation could not be verified.");
    }

    const token = await createSession(userId, env);

    return json({
      success: true,
      message: "Account created successfully.",
      token,
      user: publicUser(user)
    }, 201);

  } catch (err) {
    const message = String(err?.message || "").toLowerCase();

    if (
      message.includes("unique") ||
      message.includes("constraint")
    ) {
      return error("Username or email already exists.", 409);
    }

    throw err;
  }
}
