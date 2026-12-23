/**
 * Medicsys Pharmacy Authentication & Account API routes for Cloudflare Workers + D1.
 */

import {
  generateNumericOtp,
  hashOtp,
  hashPassword,
  hashSessionToken,
  randomHex,
  randomToken,
  timingSafeEqualStrings,
  verifyPassword,
} from '../lib/crypto.js';
import {
  checkRateLimit,
  clearAuthFailures,
  ensureSchema,
  findUserByEmail,
  findUserByPhone,
  getAuthLockoutState,
  recordAuthFailure,
  recordSecurityAuditLog,
  resolveDatabase,
  serializeUser,
} from '../lib/db.js';
import {
  buildSessionCookie,
  errorResponse,
  getClientIp,
  jsonResponse,
  parseCookies,
  parseJsonBody,
  SESSION_COOKIE_NAME,
  SESSION_IDLE_TIMEOUT_SECONDS,
  SESSION_MAX_AGE_SECONDS,
  SHORT_SESSION_TTL_SECONDS,
  verifySameOriginMutation,
} from '../lib/http.js';
import { sendOtpEmail } from '../lib/mailjet.js';
import { resolveDeliveryStaffAccess } from '../lib/supabase.js';
import { verifyTurnstileToken } from '../lib/turnstile.js';
import {
  isValidEmail,
  isValidOtpCode,
  maskEmail,
  normalizeEmail,
  normalizeFullName,
  normalizeOtpCode,
  normalizePhone,
  validatePassword,
} from '../lib/validation.js';

const OTP_TTL_SECONDS = 10 * 60; // 10 minutes
const OTP_RESEND_COOLDOWN_SECONDS = 45;
const OTP_MAX_ATTEMPTS = 5;

// Precomputed dummy PBKDF2 hash used so unknown-user logins take comparable CPU time.
const DUMMY_PASSWORD_HASH =
  'pbkdf2_sha256$100000$000102030405060708090a0b0c0d0e0f$101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f';

export async function getActiveSession(request, db, env) {
  const cookies = parseCookies(request);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;

  const tokenHash = await hashSessionToken(rawToken, env);
  const row = await db
    .prepare(
      `SELECT
         s.id AS session_id,
         s.expires_at AS session_expires_at,
         s.last_seen_at AS session_last_seen_at,
         u.*
       FROM sessions s
       INNER JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?
       LIMIT 1`
    )
    .bind(tokenHash)
    .first();

  if (!row) return null;

  const nowMs = Date.now();
  const expiresMs = Date.parse(row.session_expires_at);
  const lastSeenMs = Date.parse(row.session_last_seen_at || '');
  const idleExpired =
    Number.isFinite(lastSeenMs) && nowMs - lastSeenMs > SESSION_IDLE_TIMEOUT_SECONDS * 1000;

  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs || idleExpired) {
    await db.prepare('DELETE FROM sessions WHERE id = ?').bind(row.session_id).run();
    return null;
  }

  // Refresh idle activity timestamp periodically (at most once every 5 minutes)
  if (!Number.isFinite(lastSeenMs) || nowMs - lastSeenMs > 5 * 60 * 1000) {
    await db
      .prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?')
      .bind(new Date(nowMs).toISOString(), row.session_id)
      .run();
  }

  return {
    sessionId: row.session_id,
    user: row,
  };
}

async function createSessionResponse({
  db,
  env,
  request,
  userRow,
  rememberMe = true,
  status = 200,
  extra = {},
}) {
  const rawToken = randomToken(32);
  const sessionId = crypto.randomUUID();
  const tokenHash = await hashSessionToken(rawToken, env);
  const now = new Date();
  const ttlSeconds = rememberMe ? SESSION_MAX_AGE_SECONDS : SHORT_SESSION_TTL_SECONDS;
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000).toISOString();
  const nowIso = now.toISOString();

  await db
    .prepare(
      `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(sessionId, userRow.id, tokenHash, expiresAt, nowIso, nowIso)
    .run();

  const cookie = buildSessionCookie(rawToken, { request, rememberMe });
  const deliveryAccess = await resolveDeliveryStaffAccess(userRow.email, env);
  return jsonResponse(
    {
      ok: true,
      user: serializeUser(userRow, deliveryAccess),
      ...extra,
    },
    status,
    { 'Set-Cookie': cookie }
  );
}

async function createAndSendOtpChallenge({
  db,
  env,
  request = null,
  purpose,
  email,
  toName,
  payload = null,
}) {
  const recent = await db
    .prepare(
      `SELECT created_at FROM otp_challenges
       WHERE email = ? AND purpose = ? AND consumed_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1`
    )
    .bind(email, purpose)
    .first();

  if (recent?.created_at) {
    const elapsedSeconds = Math.floor((Date.now() - Date.parse(recent.created_at)) / 1000);
    if (elapsedSeconds >= 0 && elapsedSeconds < OTP_RESEND_COOLDOWN_SECONDS) {
      const retryAfterSeconds = OTP_RESEND_COOLDOWN_SECONDS - elapsedSeconds;
      return {
        ok: false,
        status: 429,
        error: `Please wait ${retryAfterSeconds} seconds before requesting another verification code.`,
        extra: { retryAfterSeconds },
      };
    }
  }

  const challengeId = crypto.randomUUID();
  const otpCode = generateNumericOtp(6);
  const otpSalt = randomHex(16);
  const otpHash = await hashOtp({ challengeId, purpose, email, otpSalt, otpCode, env });
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + OTP_TTL_SECONDS * 1000).toISOString();
  const payloadJson = payload ? JSON.stringify(payload) : null;

  // Invalidate prior unconsumed challenges for the same email + purpose.
  await db
    .prepare(
      `UPDATE otp_challenges
       SET consumed_at = ?
       WHERE email = ? AND purpose = ? AND consumed_at IS NULL`
    )
    .bind(nowIso, email, purpose)
    .run();

  await db
    .prepare(
      `INSERT INTO otp_challenges (
         id, purpose, email, otp_salt, otp_hash, payload_json, attempts, max_attempts, expires_at, consumed_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, NULL, ?)`
    )
    .bind(
      challengeId,
      purpose,
      email,
      otpSalt,
      otpHash,
      payloadJson,
      OTP_MAX_ATTEMPTS,
      expiresAt,
      nowIso
    )
    .run();

  const mailResult = await sendOtpEmail({
    toEmail: email,
    toName,
    otpCode,
    purpose,
    expiresMinutes: Math.floor(OTP_TTL_SECONDS / 60),
    request,
    env,
  });

  if (!mailResult.ok) {
    // Clean up failed challenge so the user isn't blocked by resend cooldown.
    await db.prepare('DELETE FROM otp_challenges WHERE id = ?').bind(challengeId).run();
    return {
      ok: false,
      status: mailResult.status || 502,
      error: mailResult.error,
    };
  }

  return {
    ok: true,
    challengeId,
    maskedEmail: maskEmail(email),
    expiresInSeconds: OTP_TTL_SECONDS,
    resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
  };
}

async function verifyOtpChallenge({ db, env, challengeId, purpose, otpCode, email = '' }) {
  if (!challengeId || typeof challengeId !== 'string') {
    return { ok: false, status: 400, error: 'Missing verification challenge ID.' };
  }
  if (!isValidOtpCode(otpCode)) {
    return { ok: false, status: 400, error: 'Please enter the 6-digit numeric OTP code.' };
  }

  const challenge = await db
    .prepare('SELECT * FROM otp_challenges WHERE id = ? AND purpose = ? LIMIT 1')
    .bind(challengeId.trim(), purpose)
    .first();

  if (!challenge) {
    return { ok: false, status: 404, error: 'Verification request not found. Please request a new OTP.' };
  }

  if (email) {
    const normalizedExpected = normalizeEmail(email);
    if (!normalizedExpected || normalizedExpected !== String(challenge.email || '').toLowerCase()) {
      return { ok: false, status: 403, error: 'Verification challenge does not match this account.' };
    }
  }

  if (challenge.consumed_at) {
    return { ok: false, status: 400, error: 'This OTP has already been used or replaced. Request a new code.' };
  }

  if (Date.parse(challenge.expires_at) <= Date.now()) {
    return { ok: false, status: 400, error: 'This OTP code has expired. Please request a new one.' };
  }

  if (challenge.attempts >= challenge.max_attempts) {
    return {
      ok: false,
      status: 429,
      error: 'Maximum OTP verification attempts exceeded. Please request a new code.',
    };
  }

  const candidateHash = await hashOtp({
    challengeId: challenge.id,
    purpose: challenge.purpose,
    email: challenge.email,
    otpSalt: challenge.otp_salt,
    otpCode,
    env,
  });

  if (!timingSafeEqualStrings(candidateHash, challenge.otp_hash)) {
    const nextAttempts = challenge.attempts + 1;
    await db
      .prepare('UPDATE otp_challenges SET attempts = ? WHERE id = ?')
      .bind(nextAttempts, challenge.id)
      .run();

    const remaining = Math.max(0, challenge.max_attempts - nextAttempts);
    return {
      ok: false,
      status: 400,
      error:
        remaining > 0
          ? `Incorrect OTP code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
          : 'Incorrect OTP code. Maximum attempts reached — please request a new code.',
    };
  }

  const nowIso = new Date().toISOString();
  const consumeRes = await db
    .prepare(
      'UPDATE otp_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL'
    )
    .bind(nowIso, challenge.id)
    .run();

  if (consumeRes?.meta?.changes === 0) {
    return { ok: false, status: 409, error: 'This OTP has already been redeemed.' };
  }

  return { ok: true, challenge };
}

async function handleSignupRequestOtp(request, db, env) {
  const clientIp = getClientIp(request) || 'unknown';
  const rate = await checkRateLimit(db, {
    key: `ip:otp_req:${clientIp}`,
    limit: 20,
    windowSeconds: 60,
    blockSeconds: 300,
  });
  if (!rate.allowed) {
    return errorResponse(
      'Too many verification requests from this network. Please try again shortly.',
      429,
      {},
      { 'Retry-After': String(rate.retryAfterSeconds) }
    );
  }

  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return errorResponse(parsed.error, parsed.status);

  const { fullName, email, phone, password, acceptedPolicies, turnstileToken } = parsed.data;

  const turnstile = await verifyTurnstileToken({
    token: turnstileToken,
    request,
    env,
    expectedAction: 'signup',
  });
  if (!turnstile.ok) {
    return errorResponse(turnstile.error, turnstile.status, { codes: turnstile.codes });
  }

  const cleanName = normalizeFullName(fullName);
  const cleanEmail = normalizeEmail(email);
  const cleanPhone = normalizePhone(phone);
  const passwordError = validatePassword(password);

  if (cleanName.length < 2 || cleanName.length > 100) {
    return errorResponse('Please enter your full name (2 to 100 characters).', 400);
  }
  if (!isValidEmail(cleanEmail)) {
    return errorResponse('Please enter a valid email address.', 400);
  }
  if (!cleanPhone) {
    return errorResponse('Please enter a valid mobile number (e.g., +91 98XXXXXXXX).', 400);
  }
  if (passwordError) {
    return errorResponse(passwordError, 400);
  }
  if (!acceptedPolicies) {
    return errorResponse(
      'You must accept the Terms & Conditions, Privacy Policy, and Refund Policy.',
      400
    );
  }

  const existingEmail = await findUserByEmail(db, cleanEmail);
  if (existingEmail) {
    return errorResponse('An account with this email address already exists. Please sign in.', 409);
  }

  const existingPhone = await findUserByPhone(db, cleanPhone);
  if (existingPhone) {
    return errorResponse('An account with this mobile number already exists. Please sign in.', 409);
  }

  const passwordHash = await hashPassword(password);
  const challengeResult = await createAndSendOtpChallenge({
    db,
    env,
    request,
    purpose: 'signup',
    email: cleanEmail,
    toName: cleanName,
    payload: {
      fullName: cleanName,
      email: cleanEmail,
      phone: cleanPhone,
      passwordHash,
    },
  });

  if (!challengeResult.ok) {
    return errorResponse(
      challengeResult.error,
      challengeResult.status,
      challengeResult.extra || {}
    );
  }

  return jsonResponse({
    ok: true,
    challengeId: challengeResult.challengeId,
    maskedEmail: challengeResult.maskedEmail,
    expiresInSeconds: challengeResult.expiresInSeconds,
    resendCooldownSeconds: challengeResult.resendCooldownSeconds,
  });
}

async function handleSignupVerifyOtp(request, db, env) {
  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return errorResponse(parsed.error, parsed.status);

  const { challengeId, email, otp, rememberMe = true } = parsed.data;
  const otpResult = await verifyOtpChallenge({
    db,
    env,
    challengeId,
    purpose: 'signup',
    otpCode: normalizeOtpCode(otp),
    email: typeof email === 'string' ? email : '',
  });

  if (!otpResult.ok) {
    return errorResponse(otpResult.error, otpResult.status);
  }

  let signupData;
  try {
    signupData = JSON.parse(otpResult.challenge.payload_json || '{}');
  } catch {
    return errorResponse('Stored registration payload is corrupted. Please sign up again.', 400);
  }

  if (!signupData.email || !signupData.phone || !signupData.fullName || !signupData.passwordHash) {
    return errorResponse('Incomplete registration payload. Please sign up again.', 400);
  }

  const existingEmail = await findUserByEmail(db, signupData.email);
  if (existingEmail) {
    return errorResponse('An account with this email already exists. Please sign in.', 409);
  }
  const existingPhone = await findUserByPhone(db, signupData.phone);
  if (existingPhone) {
    return errorResponse('An account with this mobile number already exists. Please sign in.', 409);
  }

  const userId = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO users (
         id, full_name, email, phone, password_hash, email_verified, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
    )
    .bind(
      userId,
      signupData.fullName,
      signupData.email,
      signupData.phone,
      signupData.passwordHash,
      nowIso,
      nowIso
    )
    .run();

  const createdUser = await db.prepare('SELECT * FROM users WHERE id = ? LIMIT 1').bind(userId).first();
  if (!createdUser) {
    return errorResponse('Account creation failed unexpectedly. Please retry.', 500);
  }

  return createSessionResponse({
    db,
    env,
    request,
    userRow: createdUser,
    rememberMe: Boolean(rememberMe),
    status: 201,
  });
}

async function handleLoginPassword(request, db, env) {
  const clientIp = getClientIp(request) || 'unknown';
  const ipRate = await checkRateLimit(db, {
    key: `ip:login_pw:${clientIp}`,
    limit: 35,
    windowSeconds: 60,
    blockSeconds: 300,
  });
  if (!ipRate.allowed) {
    return errorResponse(
      'Too many login requests. Please wait a few minutes and try again.',
      429,
      {},
      { 'Retry-After': String(ipRate.retryAfterSeconds) }
    );
  }

  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return errorResponse(parsed.error, parsed.status);

  const { identifier, password, rememberMe = true, turnstileToken } = parsed.data;

  const turnstile = await verifyTurnstileToken({
    token: turnstileToken,
    request,
    env,
    expectedAction: 'login_password',
  });
  if (!turnstile.ok) {
    return errorResponse(turnstile.error, turnstile.status, { codes: turnstile.codes });
  }

  if (typeof identifier !== 'string' || !identifier.trim() || typeof password !== 'string' || !password) {
    return errorResponse('Please enter both your email/mobile number and password.', 400);
  }

  const trimmed = identifier.trim();
  let normalizedKey = trimmed.toLowerCase();
  let user = null;
  if (trimmed.includes('@')) {
    const email = normalizeEmail(trimmed);
    normalizedKey = email || normalizedKey;
    if (isValidEmail(email)) {
      user = await findUserByEmail(db, email);
    }
  } else {
    const phone = normalizePhone(trimmed);
    normalizedKey = phone || normalizedKey;
    if (phone) {
      user = await findUserByPhone(db, phone);
    }
  }

  const lockKey = `cust_pw:${user?.id || normalizedKey}`;
  const lockState = await getAuthLockoutState(db, lockKey);
  if (lockState.locked) {
    return errorResponse(
      'Too many failed sign-in attempts. Please wait 15 minutes before trying again.',
      429,
      {},
      { 'Retry-After': String(lockState.retryAfterSeconds) }
    );
  }

  const passwordValid = await verifyPassword(password, user?.password_hash || DUMMY_PASSWORD_HASH);
  if (!user || !passwordValid) {
    const failure = await recordAuthFailure(db, { lockKey, maxAttempts: 5, lockoutSeconds: 900 });
    await recordSecurityAuditLog(db, {
      actorType: 'customer',
      actorId: user?.id || '',
      actorEmail: user?.email || '',
      action: failure.locked ? 'customer_login_locked' : 'customer_login_failed',
      ipAddress: clientIp,
    });
    if (failure.locked) {
      return errorResponse(
        'Too many failed sign-in attempts. Please wait 15 minutes before trying again.',
        429,
        {},
        { 'Retry-After': String(failure.retryAfterSeconds) }
      );
    }
    return errorResponse('Invalid email/mobile number or password.', 401);
  }

  await clearAuthFailures(db, lockKey);

  if (!user.email_verified) {
    const challengeResult = await createAndSendOtpChallenge({
      db,
      env,
      request,
      purpose: 'login',
      email: user.email,
      toName: user.full_name,
    });
    if (!challengeResult.ok) {
      return errorResponse(challengeResult.error, challengeResult.status, challengeResult.extra || {});
    }
    return jsonResponse(
      {
        ok: true,
        requiresOtp: true,
        challengeId: challengeResult.challengeId,
        maskedEmail: challengeResult.maskedEmail,
        expiresInSeconds: challengeResult.expiresInSeconds,
        resendCooldownSeconds: challengeResult.resendCooldownSeconds,
      },
      202
    );
  }

  return createSessionResponse({
    db,
    env,
    request,
    userRow: user,
    rememberMe: Boolean(rememberMe),
  });
}

async function handleLoginRequestOtp(request, db, env) {
  const clientIp = getClientIp(request) || 'unknown';
  const ipRate = await checkRateLimit(db, {
    key: `ip:otp_req:${clientIp}`,
    limit: 20,
    windowSeconds: 60,
    blockSeconds: 300,
  });
  if (!ipRate.allowed) {
    return errorResponse(
      'Too many OTP requests. Please wait a moment and try again.',
      429,
      {},
      { 'Retry-After': String(ipRate.retryAfterSeconds) }
    );
  }

  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return errorResponse(parsed.error, parsed.status);

  const { email, turnstileToken } = parsed.data;

  const turnstile = await verifyTurnstileToken({
    token: turnstileToken,
    request,
    env,
    expectedAction: 'login_otp',
  });
  if (!turnstile.ok) {
    return errorResponse(turnstile.error, turnstile.status, { codes: turnstile.codes });
  }

  const cleanEmail = normalizeEmail(email);
  if (!isValidEmail(cleanEmail)) {
    return errorResponse('Please enter a valid registered email address.', 400);
  }

  const loginOtpNotice =
    'If an account is registered with that email address, an OTP has been sent.';
  const user = await findUserByEmail(db, cleanEmail);
  if (!user) {
    // Return uniform response shape to prevent customer account enumeration
    return jsonResponse({
      ok: true,
      challengeId: crypto.randomUUID(),
      maskedEmail: maskEmail(cleanEmail),
      expiresInSeconds: OTP_TTL_SECONDS,
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      message: loginOtpNotice,
    });
  }

  const challengeResult = await createAndSendOtpChallenge({
    db,
    env,
    request,
    purpose: 'login',
    email: user.email,
    toName: user.full_name,
  });

  if (!challengeResult.ok) {
    return errorResponse(
      challengeResult.error,
      challengeResult.status,
      challengeResult.extra || {}
    );
  }

  return jsonResponse({
    ok: true,
    challengeId: challengeResult.challengeId,
    maskedEmail: challengeResult.maskedEmail,
    expiresInSeconds: challengeResult.expiresInSeconds,
    resendCooldownSeconds: challengeResult.resendCooldownSeconds,
    message: loginOtpNotice,
  });
}

async function handleLoginVerifyOtp(request, db, env) {
  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return errorResponse(parsed.error, parsed.status);

  const { challengeId, email, otp, rememberMe = true } = parsed.data;
  const otpResult = await verifyOtpChallenge({
    db,
    env,
    challengeId,
    purpose: 'login',
    otpCode: normalizeOtpCode(otp),
    email: typeof email === 'string' ? email : '',
  });

  if (!otpResult.ok) {
    return errorResponse(otpResult.error, otpResult.status);
  }

  const user = await findUserByEmail(db, otpResult.challenge.email);
  if (!user) {
    return errorResponse('Account no longer exists.', 404);
  }

  if (!user.email_verified) {
    const nowIso = new Date().toISOString();
    await db
      .prepare('UPDATE users SET email_verified = 1, updated_at = ? WHERE id = ?')
      .bind(nowIso, user.id)
      .run();
    user.email_verified = 1;
    user.updated_at = nowIso;
  }

  return createSessionResponse({
    db,
    env,
    request,
    userRow: user,
    rememberMe: Boolean(rememberMe),
  });
}

async function handlePasswordResetRequestOtp(request, db, env) {
  const clientIp = getClientIp(request) || 'unknown';
  const ipRate = await checkRateLimit(db, {
    key: `ip:otp_req:${clientIp}`,
    limit: 20,
    windowSeconds: 60,
    blockSeconds: 300,
  });
  if (!ipRate.allowed) {
    return errorResponse(
      'Too many password reset requests. Please wait a moment and try again.',
      429,
      {},
      { 'Retry-After': String(ipRate.retryAfterSeconds) }
    );
  }

  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return errorResponse(parsed.error, parsed.status);

  const { email, turnstileToken } = parsed.data;

  const turnstile = await verifyTurnstileToken({
    token: turnstileToken,
    request,
    env,
    expectedAction: 'reset_password',
  });
  if (!turnstile.ok) {
    return errorResponse(turnstile.error, turnstile.status, { codes: turnstile.codes });
  }

  const cleanEmail = normalizeEmail(email);
  if (!isValidEmail(cleanEmail)) {
    return errorResponse('Please enter a valid registered email address.', 400);
  }

  const resetOtpNotice =
    'If an account is registered with that email address, a password reset OTP has been sent.';
  const user = await findUserByEmail(db, cleanEmail);
  if (!user) {
    // Return uniform response shape to prevent customer account enumeration
    return jsonResponse({
      ok: true,
      challengeId: crypto.randomUUID(),
      maskedEmail: maskEmail(cleanEmail),
      expiresInSeconds: OTP_TTL_SECONDS,
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      message: resetOtpNotice,
    });
  }

  const challengeResult = await createAndSendOtpChallenge({
    db,
    env,
    request,
    purpose: 'reset_password',
    email: user.email,
    toName: user.full_name,
  });

  if (!challengeResult.ok) {
    return errorResponse(
      challengeResult.error,
      challengeResult.status,
      challengeResult.extra || {}
    );
  }

  return jsonResponse({
    ok: true,
    challengeId: challengeResult.challengeId,
    maskedEmail: challengeResult.maskedEmail,
    expiresInSeconds: challengeResult.expiresInSeconds,
    resendCooldownSeconds: challengeResult.resendCooldownSeconds,
    message: resetOtpNotice,
  });
}

async function handlePasswordResetConfirm(request, db, env) {
  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return errorResponse(parsed.error, parsed.status);

  const { challengeId, email, otp, newPassword } = parsed.data;
  const passwordError = validatePassword(newPassword);
  if (passwordError) {
    return errorResponse(passwordError, 400);
  }

  const otpResult = await verifyOtpChallenge({
    db,
    env,
    challengeId,
    purpose: 'reset_password',
    otpCode: normalizeOtpCode(otp),
    email: typeof email === 'string' ? email : '',
  });

  if (!otpResult.ok) {
    return errorResponse(otpResult.error, otpResult.status);
  }

  const user = await findUserByEmail(db, otpResult.challenge.email);
  if (!user) {
    return errorResponse('Account not found.', 404);
  }

  const newHash = await hashPassword(newPassword);
  const nowIso = new Date().toISOString();

  await db
    .prepare('UPDATE users SET password_hash = ?, email_verified = 1, updated_at = ? WHERE id = ?')
    .bind(newHash, nowIso, user.id)
    .run();

  // Revoke existing sessions and clear password brute-force lockouts after password change.
  await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id).run();
  await clearAuthFailures(db, `cust_pw:${user.id}`);
  await clearAuthFailures(db, `cust_pw:${user.email}`);
  await clearAuthFailures(db, `cust_pw:${user.phone}`);
  await recordSecurityAuditLog(db, {
    actorType: 'customer',
    actorId: user.id,
    actorEmail: user.email,
    action: 'customer_password_reset',
    ipAddress: getClientIp(request),
  });

  user.email_verified = 1;
  user.updated_at = nowIso;

  return createSessionResponse({
    db,
    env,
    request,
    userRow: user,
    rememberMe: true,
  });
}

async function handleUpdateAccountProfile(request, db, env) {
  const session = await getActiveSession(request, db, env);
  if (!session) {
    return errorResponse('Authentication required. Please sign in first.', 401);
  }

  const parsed = await parseJsonBody(request);
  if (!parsed.ok) return errorResponse(parsed.error, parsed.status);

  const data = parsed.data;
  const nextName =
    data.fullName !== undefined ? normalizeFullName(data.fullName) : session.user.full_name;
  const nextPhone =
    data.phone !== undefined ? normalizePhone(data.phone) : session.user.phone;

  if (!nextName || nextName.length < 2 || nextName.length > 100) {
    return errorResponse('Full name must be between 2 and 100 characters.', 400);
  }
  if (!nextPhone) {
    return errorResponse('Please enter a valid mobile number.', 400);
  }

  if (nextPhone !== session.user.phone) {
    const phoneOwner = await findUserByPhone(db, nextPhone);
    if (phoneOwner && phoneOwner.id !== session.user.id) {
      return errorResponse('That mobile number is already registered to another account.', 409);
    }
  }

  const addressLine =
    typeof data.addressLine === 'string'
      ? data.addressLine.trim().slice(0, 200)
      : session.user.address_line || '';
  const city =
    typeof data.city === 'string' ? data.city.trim().slice(0, 80) : session.user.city || '';
  const state =
    typeof data.state === 'string' ? data.state.trim().slice(0, 80) : session.user.state || '';
  const pincode =
    typeof data.pincode === 'string'
      ? data.pincode.trim().slice(0, 16)
      : session.user.pincode || '';
  const orderAlerts =
    data.orderAlerts !== undefined ? (data.orderAlerts ? 1 : 0) : session.user.order_alerts;
  const healthTipsDigest =
    data.healthTipsDigest !== undefined
      ? data.healthTipsDigest
        ? 1
        : 0
      : session.user.health_tips_digest;

  const nowIso = new Date().toISOString();

  await db
    .prepare(
      `UPDATE users
       SET full_name = ?, phone = ?, address_line = ?, city = ?, state = ?, pincode = ?,
           order_alerts = ?, health_tips_digest = ?, updated_at = ?
       WHERE id = ?`
    )
    .bind(
      nextName,
      nextPhone,
      addressLine,
      city,
      state,
      pincode,
      orderAlerts,
      healthTipsDigest,
      nowIso,
      session.user.id
    )
    .run();

  const updated = await db
    .prepare('SELECT * FROM users WHERE id = ? LIMIT 1')
    .bind(session.user.id)
    .first();

  const deliveryAccess = await resolveDeliveryStaffAccess(updated.email, env);

  return jsonResponse({
    ok: true,
    user: serializeUser(updated, deliveryAccess),
  });
}

/**
 * Dispatch `/api/*` requests to the appropriate handler.
 */
export async function handleApiRequest(request, env) {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method.toUpperCase();

  if (pathname === '/api/health' && method === 'GET') {
    const dbCheck = resolveDatabase(env);
    return jsonResponse({
      ok: true,
      service: 'medicsys-pharmacy-api',
      d1Configured: dbCheck.ok,
      turnstileConfigured: Boolean(env?.TURNSTILE_SECRET_KEY),
      mailjetConfigured: Boolean(
        env?.MAILJET_API_KEY && env?.MAILJET_SECRET_KEY && env?.MAILJET_FROM_EMAIL
      ),
    });
  }

  if (pathname === '/api/auth/config' && method === 'GET') {
    const siteKey = String(
      env?.VITE_TURNSTILE_SITE_KEY || env?.TURNSTILE_SITE_KEY || ''
    ).trim();
    return jsonResponse({
      ok: true,
      turnstileSiteKey: siteKey,
    });
  }

  const dbResolved = resolveDatabase(env);
  if (!dbResolved.ok) {
    return dbResolved.response;
  }

  const db = dbResolved.db;
  await ensureSchema(db);

  if (pathname === '/api/auth/me' && method === 'GET') {
    const session = await getActiveSession(request, db, env);
    if (!session) {
      return jsonResponse({ ok: true, authenticated: false, user: null });
    }
    const deliveryAccess = await resolveDeliveryStaffAccess(session.user.email, env);
    return jsonResponse({
      ok: true,
      authenticated: true,
      user: serializeUser(session.user, deliveryAccess),
    });
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    const originCheck = verifySameOriginMutation(request);
    if (!originCheck.ok) {
      return errorResponse(originCheck.error, 403);
    }
    const cookies = parseCookies(request);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    if (rawToken) {
      const tokenHash = await hashSessionToken(rawToken, env);
      await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    }
    const clearCookie = buildSessionCookie('', { request, clear: true });
    return jsonResponse({ ok: true }, 200, { 'Set-Cookie': clearCookie });
  }

  if (method !== 'GET' && method !== 'HEAD') {
    const originCheck = verifySameOriginMutation(request);
    if (!originCheck.ok) {
      return errorResponse(originCheck.error, 403);
    }
  }

  if (pathname === '/api/auth/signup/request-otp' && method === 'POST') {
    return handleSignupRequestOtp(request, db, env);
  }

  if (pathname === '/api/auth/signup/verify-otp' && method === 'POST') {
    return handleSignupVerifyOtp(request, db, env);
  }

  if (pathname === '/api/auth/login/password' && method === 'POST') {
    return handleLoginPassword(request, db, env);
  }

  if (pathname === '/api/auth/login/request-otp' && method === 'POST') {
    return handleLoginRequestOtp(request, db, env);
  }

  if (pathname === '/api/auth/login/verify-otp' && method === 'POST') {
    return handleLoginVerifyOtp(request, db, env);
  }

  if (pathname === '/api/auth/password-reset/request-otp' && method === 'POST') {
    return handlePasswordResetRequestOtp(request, db, env);
  }

  if (pathname === '/api/auth/password-reset/confirm' && method === 'POST') {
    return handlePasswordResetConfirm(request, db, env);
  }

  if (pathname === '/api/account/profile' && method === 'PUT') {
    return handleUpdateAccountProfile(request, db, env);
  }

  return errorResponse('API endpoint not found.', 404);
}
