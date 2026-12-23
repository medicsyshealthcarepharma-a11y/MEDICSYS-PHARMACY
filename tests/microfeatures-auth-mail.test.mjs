import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import worker from '../worker/index.js';
import {
  bytesToHex,
  digestWithOptionalSecret,
  generateNumericOtp,
  hashOtp,
  hashPassword,
  hashSessionToken,
  hexToBytes,
  randomHex,
  randomToken,
  timingSafeEqualBytes,
  timingSafeEqualStrings,
  verifyPassword,
} from '../worker/lib/crypto.js';
import {
  buildSessionCookie,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
  SHORT_SESSION_TTL_SECONDS,
} from '../worker/lib/http.js';
import { buildPaymentInvoicePdfBytes, uint8ArrayToBase64 } from '../worker/lib/invoicePdf.js';
import { sendOtpEmail, sendPaymentInvoiceEmail } from '../worker/lib/mailjet.js';
import { verifyTurnstileToken } from '../worker/lib/turnstile.js';
import {
  isValidEmail,
  isValidOtpCode,
  maskEmail,
  normalizeEmail,
  normalizeFullName,
  normalizeOtpCode,
  normalizePhone,
  validatePassword,
} from '../worker/lib/validation.js';

const MIGRATION_0001 = readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8');
const MIGRATION_0002 = readFileSync(new URL('../migrations/0002_admin_portal.sql', import.meta.url), 'utf8');

function createTestD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(MIGRATION_0001);
  sqlite.exec(MIGRATION_0002);

  function wrapStatement(sql, params = []) {
    return {
      bind(...nextParams) {
        return wrapStatement(sql, nextParams);
      },
      async first(col) {
        const row = sqlite.prepare(sql).get(...params) ?? null;
        if (!row) return null;
        return col ? row[col] : row;
      },
      async all() {
        return { success: true, results: sqlite.prepare(sql).all(...params), meta: { changes: 0 } };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...params);
        return { success: true, results: [], meta: { changes: info.changes ?? 0 } };
      },
    };
  }

  return {
    sqlite,
    prepare(sql) {
      return wrapStatement(sql);
    },
    async batch(statements) {
      const out = [];
      for (const s of statements) out.push(await s.run());
      return out;
    },
  };
}

function createAuthEnv(db, overrides = {}) {
  return {
    DB: db,
    VITE_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
    TURNSTILE_SECRET_KEY: 'test-turnstile-secret',
    MAILJET_API_KEY: 'test-mj-key',
    MAILJET_SECRET_KEY: 'test-mj-secret',
    MAILJET_FROM_EMAIL: 'no-reply@medicsyspharmacy.in',
    MAILJET_FROM_NAME: 'Medicsys Pharmacy',
    AUTH_SESSION_SECRET: 'unit-auth-session-secret-0123456789abcdef',
    ASSETS: {
      async fetch(req) {
        return new Response(`ASSET:${new URL(req.url).pathname}`, { status: 200 });
      },
    },
    ...overrides,
  };
}

async function callApi(env, path, { method = 'GET', body, cookie = '', headers = {} } = {}) {
  const hdrs = new Headers(headers);
  if (body !== undefined) hdrs.set('Content-Type', 'application/json');
  if (cookie) hdrs.set('Cookie', cookie);
  const req = new Request(`https://medicsyspharmacy.in${path}`, {
    method,
    headers: hdrs,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await worker.fetch(req, env);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Non-JSON payload
  }
  return { res, status: res.status, text, json };
}

function withMockedFetch(handler, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = handler;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = originalFetch;
    });
}

function extractCookiePair(setCookieHeader, cookieName = SESSION_COOKIE_NAME) {
  if (!setCookieHeader) return '';
  const match = setCookieHeader.match(new RegExp(`${cookieName}=([^;]+)`));
  return match ? `${cookieName}=${match[1]}` : '';
}

async function seedVerifiedUser(db, { id = 'user-1', fullName = 'Ramesh Kumar', email = 'ramesh@example.com', phone = '+919876543210', password = 'Password123!' } = {}) {
  const hash = await hashPassword(password);
  const now = new Date().toISOString();
  db.sqlite
    .prepare(
      `INSERT INTO users (id, full_name, email, phone, password_hash, email_verified, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
    )
    .run(id, fullName, email, phone, hash, now, now);
  return { id, fullName, email, phone, password };
}

// ----------------------------------------------------------------------------
// 1. Input Validation & Normalization Micro-Features (15 tests)
// ----------------------------------------------------------------------------

test('Auth Validation 01: normalizeFullName collapses tabs, newlines, and extra spaces', () => {
  assert.equal(normalizeFullName('  Ramesh \n  Kumar  \t Sah  '), 'Ramesh Kumar Sah');
});

test('Auth Validation 02: normalizeFullName returns empty string for non-string input', () => {
  assert.equal(normalizeFullName(12345), '');
  assert.equal(normalizeFullName(null), '');
});

test('Auth Validation 03: normalizeEmail lowercases and trims addresses', () => {
  assert.equal(normalizeEmail('  User.Name+Rx@MedicsysPharmacy.IN  '), 'user.name+rx@medicsyspharmacy.in');
});

test('Auth Validation 04: isValidEmail accepts valid RFC-like addresses', () => {
  assert.equal(isValidEmail('patient@medicsyspharmacy.in'), true);
  assert.equal(isValidEmail('dr.verma+clinic@sub.domain.co.in'), true);
});

test('Auth Validation 05: isValidEmail rejects missing @, short TLD, or >254 char email', () => {
  assert.equal(isValidEmail('plainaddress'), false);
  assert.equal(isValidEmail('a@b.c'), false);
  assert.equal(isValidEmail(`${'a'.repeat(250)}@x.com`), false);
});

test('Auth Validation 06: normalizePhone converts 10-digit Indian mobile numbers to +91', () => {
  assert.equal(normalizePhone('9876543210'), '+919876543210');
});

test('Auth Validation 07: normalizePhone strips leading 0 from 11-digit numbers', () => {
  assert.equal(normalizePhone('09876543210'), '+919876543210');
});

test('Auth Validation 08: normalizePhone preserves formatted international +91 numbers', () => {
  assert.equal(normalizePhone('+91 (987) 654-3210'), '+919876543210');
});

test('Auth Validation 09: normalizePhone adds + to 91-prefixed 12-digit numbers', () => {
  assert.equal(normalizePhone('919876543210'), '+919876543210');
});

test('Auth Validation 10: normalizePhone returns empty for invalid short or non-digit strings', () => {
  assert.equal(normalizePhone('12345'), '');
  assert.equal(normalizePhone('abc-phone'), '');
});

test('Auth Validation 11: validatePassword rejects non-strings and <8 char passwords', () => {
  assert.match(validatePassword(null), /required/i);
  assert.match(validatePassword('Abc123!'), /at least 8/i);
});

test('Auth Validation 12: validatePassword rejects >128 char passwords', () => {
  assert.match(validatePassword('a'.repeat(129)), /128/);
});

test('Auth Validation 13: validatePassword accepts boundary 8 and 128 char passwords', () => {
  assert.equal(validatePassword('Pass1234'), '');
  assert.equal(validatePassword('P'.repeat(128)), '');
});

test('Auth Validation 14: normalizeOtpCode and isValidOtpCode enforce 6 numeric digits', () => {
  assert.equal(normalizeOtpCode(' 123456 '), '123456');
  assert.equal(isValidOtpCode('000421'), true);
  assert.equal(isValidOtpCode('12345'), false);
  assert.equal(isValidOtpCode('12a456'), false);
});

test('Auth Validation 15: maskEmail protects local-part characters safely for short and long names', () => {
  assert.equal(maskEmail('raju@medicsyspharmacy.in'), 'ra***u@medicsyspharmacy.in');
  assert.equal(maskEmail('ab@medicsyspharmacy.in'), 'a***@medicsyspharmacy.in');
});

// ----------------------------------------------------------------------------
// 2. Web Crypto, Hashing & Cookie Session Micro-Features (10 tests)
// ----------------------------------------------------------------------------

test('Auth Crypto 16: bytesToHex and hexToBytes roundtrip cleanly and reject odd/invalid hex', () => {
  const bytes = new Uint8Array([0, 15, 160, 255]);
  const hex = bytesToHex(bytes);
  assert.equal(hex, '000fa0ff');
  assert.deepEqual(hexToBytes(hex), bytes);
  assert.equal(hexToBytes('abc'), null);
  assert.equal(hexToBytes('zzzz'), null);
});

test('Auth Crypto 17: randomHex and randomToken return distinct non-predictable values', () => {
  const h1 = randomHex(16);
  const h2 = randomHex(16);
  const t1 = randomToken(32);
  const t2 = randomToken(32);
  assert.equal(h1.length, 32);
  assert.notEqual(h1, h2);
  assert.notEqual(t1, t2);
  assert.equal(/[+/=]/.test(t1), false);
});

test('Auth Crypto 18: generateNumericOtp produces 6-digit zero-padded strings', () => {
  for (let i = 0; i < 20; i += 1) {
    const code = generateNumericOtp(6);
    assert.match(code, /^\d{6}$/);
  }
});

test('Auth Crypto 19: timingSafeEqualBytes and timingSafeEqualStrings check length and content', () => {
  assert.equal(timingSafeEqualStrings('abcd', 'abcd'), true);
  assert.equal(timingSafeEqualStrings('abcd', 'abce'), false);
  assert.equal(timingSafeEqualStrings('abcd', 'abc'), false);
  assert.equal(timingSafeEqualBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2])), true);
});

test('Auth Crypto 20: hashPassword stores pbkdf2_sha256$100000$salt$hash with unique salts', async () => {
  const h1 = await hashPassword('Medicsys@123');
  const h2 = await hashPassword('Medicsys@123');
  assert.ok(h1.startsWith('pbkdf2_sha256$100000$'));
  assert.notEqual(h1, h2);
  assert.equal(await verifyPassword('Medicsys@123', h1), true);
  assert.equal(await verifyPassword('WrongPass@123', h1), false);
});

test('Auth Crypto 21: verifyPassword fails closed on malformed stored hashes', async () => {
  assert.equal(await verifyPassword('pass1234', 'plaintext'), false);
  assert.equal(await verifyPassword('pass1234', 'argon2$100$aa$bb'), false);
});

test('Auth Crypto 22: digestWithOptionalSecret switches prefix between hmac and sha256', async () => {
  const hmac = await digestWithOptionalSecret('hello', 'secret-key');
  const sha = await digestWithOptionalSecret('hello', '');
  assert.ok(hmac.startsWith('hmac:'));
  assert.ok(sha.startsWith('sha256:'));
});

test('Auth Crypto 23: hashOtp binds challengeId, purpose, email, salt, and code', async () => {
  const env = { AUTH_SESSION_SECRET: 's1' };
  const base = { challengeId: 'c1', purpose: 'signup', email: 'a@b.com', otpSalt: 'salt1', otpCode: '654321', env };
  const d1 = await hashOtp(base);
  const d2 = await hashOtp({ ...base, purpose: 'login' });
  const d3 = await hashOtp({ ...base, otpCode: '654322' });
  assert.notEqual(d1, d2);
  assert.notEqual(d1, d3);
});

test('Auth Crypto 24: customer vs admin session hashes are domain-separated', async () => {
  const env = { AUTH_SESSION_SECRET: 'shared-secret' };
  const userHash = await hashSessionToken('raw-tok-1', env);
  const adminHash = await hashSessionToken('admin:raw-tok-1', env);
  assert.notEqual(userHash, adminHash);
});

test('Auth Cookie 25: buildSessionCookie applies HttpOnly, SameSite=Lax, Max-Age, and HTTPS Secure flag', () => {
  const httpsReq = new Request('https://medicsyspharmacy.in/api/auth/login/password');
  const httpReq = new Request('http://127.0.0.1:5173/api/auth/login/password');
  const rememberCookie = buildSessionCookie('tok123', { request: httpsReq, rememberMe: true });
  const shortCookie = buildSessionCookie('tok123', { request: httpReq, rememberMe: false });
  const clearedCookie = buildSessionCookie('', { request: httpsReq, clear: true });

  assert.match(rememberCookie, new RegExp(`Max-Age=${SESSION_MAX_AGE_SECONDS}`));
  assert.match(rememberCookie, /HttpOnly/);
  assert.match(rememberCookie, /SameSite=Lax/);
  assert.match(rememberCookie, /; Secure/);
  assert.equal(/Max-Age=/.test(shortCookie), false);
  assert.equal(/; Secure/.test(shortCookie), false);
  assert.match(clearedCookie, /Max-Age=0/);
});

// ----------------------------------------------------------------------------
// 3. Turnstile & Worker Health/Config Micro-Features (7 tests)
// ----------------------------------------------------------------------------

test('Turnstile 26: fails closed with 503 when TURNSTILE_SECRET_KEY is absent', async () => {
  const res = await verifyTurnstileToken({
    token: '',
    request: new Request('https://medicsyspharmacy.in/api/auth/login/password'),
    env: {},
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 503);
});

test('Turnstile 27: rejects missing token with 400 when secret is configured', async () => {
  const res = await verifyTurnstileToken({
    token: '',
    request: new Request('https://medicsyspharmacy.in/api/auth/login/password'),
    env: { TURNSTILE_SECRET_KEY: 'live-secret' },
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 400);
});

test('Turnstile 28: rejects mismatched action returned by Cloudflare siteverify', async () => {
  await withMockedFetch(
    async () =>
      new Response(JSON.stringify({ success: true, action: 'other_action' }), { status: 200 }),
    async () => {
      const res = await verifyTurnstileToken({
        token: 'tok',
        request: new Request('https://medicsyspharmacy.in/api/auth/signup/request-otp'),
        env: { TURNSTILE_SECRET_KEY: 'live-secret' },
        expectedAction: 'signup',
      });
      assert.equal(res.ok, false);
      assert.equal(res.status, 400);
    }
  );
});

test('Turnstile 29: treats Cloudflare network failure as 502 error', async () => {
  await withMockedFetch(
    async () => {
      throw new Error('network down');
    },
    async () => {
      const res = await verifyTurnstileToken({
        token: 'tok',
        request: new Request('https://medicsyspharmacy.in/api/auth/login/password'),
        env: { TURNSTILE_SECRET_KEY: 'live-secret' },
      });
      assert.equal(res.ok, false);
      assert.equal(res.status, 502);
    }
  );
});

test('Turnstile 30: blocks non-localhost spoofed DEV_TURNSTILE_VERIFY_URL (SSRF guard)', async () => {
  let calledUrl = '';
  await withMockedFetch(
    async (url) => {
      calledUrl = String(url);
      return new Response(JSON.stringify({ success: true, action: 'login' }), { status: 200 });
    },
    async () => {
      await verifyTurnstileToken({
        token: 'tok',
        request: new Request('https://medicsyspharmacy.in/api/auth/login/password'),
        env: {
          TURNSTILE_SECRET_KEY: 'live-secret',
          DEV_TURNSTILE_VERIFY_URL: 'http://127.0.0.1:9999/siteverify',
        },
        expectedAction: 'login',
      });
      assert.equal(calledUrl, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    }
  );
});

test('Auth Health 31: GET /api/health reports D1, Turnstile, and Mailjet status without leaking keys', async () => {
  const db = createTestD1();
  const env = createAuthEnv(db);
  const { status, json } = await callApi(env, '/api/health');
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  assert.equal(json.d1Configured, true);
  assert.equal(json.turnstileConfigured, true);
  assert.equal(json.mailjetConfigured, true);
  assert.equal(JSON.stringify(json).includes(env.MAILJET_SECRET_KEY), false);
});

test('Auth Config 32: GET /api/auth/config exposes only public site key and never secret key', async () => {
  const db = createTestD1();
  const env = createAuthEnv(db);
  const { status, json } = await callApi(env, '/api/auth/config');
  assert.equal(status, 200);
  assert.equal(json.turnstileSiteKey, env.VITE_TURNSTILE_SITE_KEY);
  assert.equal('turnstileSecretKey' in json, false);
});

// ----------------------------------------------------------------------------
// 4. Customer Signup, Login, Password Reset & Account Micro-Features (18 tests)
// ----------------------------------------------------------------------------

test('Signup 33: rejects invalid full name or invalid email with 400 field error', async () => {
  const db = createTestD1();
  const env = createAuthEnv(db);
  await withMockedFetch(
    async () => new Response(JSON.stringify({ success: true, action: 'signup' }), { status: 200 }),
    async () => {
      const res1 = await callApi(env, '/api/auth/signup/request-otp', {
        method: 'POST',
        body: { fullName: 'A', email: 'ramesh@example.com', phone: '9876543210', password: 'Password123!', acceptedPolicies: true, turnstileToken: 'ok' },
      });
      assert.equal(res1.status, 400);

      const res2 = await callApi(env, '/api/auth/signup/request-otp', {
        method: 'POST',
        body: { fullName: 'Ramesh', email: 'not-email', phone: '9876543210', password: 'Password123!', acceptedPolicies: true, turnstileToken: 'ok' },
      });
      assert.equal(res2.status, 400);
    }
  );
});

test('Signup 34: complete signup request-otp + verify-otp creates user and sets session cookie', async () => {
  const db = createTestD1();
  const env = createAuthEnv(db);
  let capturedOtp = '';

  await withMockedFetch(
    async (url, init) => {
      const target = String(url);
      if (target.includes('turnstile')) {
        return new Response(JSON.stringify({ success: true, action: 'signup' }), { status: 200 });
      }
      if (target.includes('mailjet')) {
        const body = JSON.parse(init.body);
        const match = body.Messages[0].TextPart.match(/(\d{6})/);
        capturedOtp = match ? match[1] : '';
        return new Response(JSON.stringify({ Messages: [{ Status: 'success' }] }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    },
    async () => {
      const reqRes = await callApi(env, '/api/auth/signup/request-otp', {
        method: 'POST',
        body: {
          fullName: 'Sita Verma',
          email: 'Sita.Verma@Example.com',
          phone: '9876543210',
          password: 'StrongPassword123!',
          acceptedPolicies: true,
          turnstileToken: 'ok',
        },
      });
      assert.equal(reqRes.status, 200);
      assert.equal(reqRes.json.ok, true);
      assert.match(capturedOtp, /^\d{6}$/);

      const verRes = await callApi(env, '/api/auth/signup/verify-otp', {
        method: 'POST',
        body: {
          challengeId: reqRes.json.challengeId,
          email: 'sita.verma@example.com',
          otp: capturedOtp,
        },
      });
      assert.equal(verRes.status, 201);
      assert.equal(verRes.json.user.email, 'sita.verma@example.com');
      assert.equal(verRes.json.user.phone, '+919876543210');
      assert.ok(extractCookiePair(verRes.res.headers.get('Set-Cookie')));
    }
  );
});

test('Signup 35: rejects duplicate email registration cleanly with 409', async () => {
  const db = createTestD1();
  await seedVerifiedUser(db, { email: 'dup@example.com', phone: '+919876543210' });
  const env = createAuthEnv(db);

  await withMockedFetch(
    async () => new Response(JSON.stringify({ success: true, action: 'signup' }), { status: 200 }),
    async () => {
      const res = await callApi(env, '/api/auth/signup/request-otp', {
        method: 'POST',
        body: {
          fullName: 'Duplicate User',
          email: 'dup@example.com',
          phone: '9988776655',
          password: 'Password123!',
          acceptedPolicies: true,
          turnstileToken: 'ok',
        },
      });
      assert.equal(res.status, 409);
    }
  );
});

test('Signup 36: rejects duplicate normalized phone registration with 409', async () => {
  const db = createTestD1();
  await seedVerifiedUser(db, { email: 'first@example.com', phone: '+919876543210' });
  const env = createAuthEnv(db);

  await withMockedFetch(
    async () => new Response(JSON.stringify({ success: true, action: 'signup' }), { status: 200 }),
    async () => {
      const res = await callApi(env, '/api/auth/signup/request-otp', {
        method: 'POST',
        body: {
          fullName: 'Second User',
          email: 'second@example.com',
          phone: '09876543210',
          password: 'Password123!',
          acceptedPolicies: true,
          turnstileToken: 'ok',
        },
      });
      assert.equal(res.status, 409);
    }
  );
});

test('Signup 37: deletes failed OTP challenge automatically if Mailjet returns HTTP 500', async () => {
  const db = createTestD1();
  const env = createAuthEnv(db);

  await withMockedFetch(
    async (url) => {
      if (String(url).includes('turnstile')) {
        return new Response(JSON.stringify({ success: true, action: 'signup' }), { status: 200 });
      }
      return new Response(JSON.stringify({ ErrorMessage: 'Sender unauthorized' }), { status: 500 });
    },
    async () => {
      const res = await callApi(env, '/api/auth/signup/request-otp', {
        method: 'POST',
        body: {
          fullName: 'Mail Fail User',
          email: 'failmail@example.com',
          phone: '9123456789',
          password: 'Password123!',
          acceptedPolicies: true,
          turnstileToken: 'ok',
        },
      });
      assert.equal(res.status >= 400, true);
      const countRow = db.sqlite.prepare('SELECT COUNT(*) AS cnt FROM otp_challenges').get();
      assert.equal(countRow.cnt, 0);
    }
  );
});

test('Signup 38: OTP resend cooldown blocks immediate duplicate OTP spam with 429', async () => {
  const db = createTestD1();
  const env = createAuthEnv(db);

  await withMockedFetch(
    async (url) => {
      if (String(url).includes('turnstile')) {
        return new Response(JSON.stringify({ success: true, action: 'signup' }), { status: 200 });
      }
      return new Response(JSON.stringify({ Messages: [{ Status: 'success' }] }), { status: 200 });
    },
    async () => {
      const first = await callApi(env, '/api/auth/signup/request-otp', {
        method: 'POST',
        body: { fullName: 'Raju', email: 'raju@example.com', phone: '9876501234', password: 'Password123!', acceptedPolicies: true, turnstileToken: 'ok' },
      });
      assert.equal(first.status, 200);

      const second = await callApi(env, '/api/auth/signup/request-otp', {
        method: 'POST',
        body: { fullName: 'Raju', email: 'raju@example.com', phone: '9876501234', password: 'Password123!', acceptedPolicies: true, turnstileToken: 'ok' },
      });
      assert.equal(second.status, 429);
    }
  );
});

test('Login 39: authenticates customer using uppercase email + valid password', async () => {
  const db = createTestD1();
  await seedVerifiedUser(db, { email: 'buyer@example.com', password: 'BuyerPass123!' });
  const env = createAuthEnv(db);

  await withMockedFetch(
    async () => new Response(JSON.stringify({ success: true, action: 'login_password' }), { status: 200 }),
    async () => {
      const res = await callApi(env, '/api/auth/login/password', {
        method: 'POST',
        body: { identifier: '  BUYER@EXAMPLE.COM ', password: 'BuyerPass123!', turnstileToken: 'ok' },
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.user.email, 'buyer@example.com');
      assert.ok(extractCookiePair(res.res.headers.get('Set-Cookie')));
    }
  );
});

test('Login 40: authenticates customer using 10-digit phone number + valid password', async () => {
  const db = createTestD1();
  await seedVerifiedUser(db, { phone: '+919988776655', password: 'PhonePass123!' });
  const env = createAuthEnv(db);

  await withMockedFetch(
    async () => new Response(JSON.stringify({ success: true, action: 'login_password' }), { status: 200 }),
    async () => {
      const res = await callApi(env, '/api/auth/login/password', {
        method: 'POST',
        body: { identifier: '9988776655', password: 'PhonePass123!', turnstileToken: 'ok' },
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.user.phone, '+919988776655');
    }
  );
});

test('Login 41: rejects wrong password with 401 and sets no session cookie', async () => {
  const db = createTestD1();
  await seedVerifiedUser(db, { email: 'user@example.com', password: 'CorrectPass123!' });
  const env = createAuthEnv(db);

  await withMockedFetch(
    async () => new Response(JSON.stringify({ success: true, action: 'login_password' }), { status: 200 }),
    async () => {
      const res = await callApi(env, '/api/auth/login/password', {
        method: 'POST',
        body: { identifier: 'user@example.com', password: 'WrongPass123!', turnstileToken: 'ok' },
      });
      assert.equal(res.status, 401);
      assert.equal(res.res.headers.get('Set-Cookie'), null);
    }
  );
});

test('Login 42: passwordless login request-otp + verify-otp signs customer in cleanly', async () => {
  const db = createTestD1();
  await seedVerifiedUser(db, { email: 'otpuser@example.com' });
  const env = createAuthEnv(db);
  let otpCode = '';

  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('turnstile')) {
        return new Response(JSON.stringify({ success: true, action: 'login_otp' }), { status: 200 });
      }
      const body = JSON.parse(init.body);
      otpCode = body.Messages[0].TextPart.match(/(\d{6})/)?.[1] || '';
      return new Response(JSON.stringify({ Messages: [{ Status: 'success' }] }), { status: 200 });
    },
    async () => {
      const r1 = await callApi(env, '/api/auth/login/request-otp', {
        method: 'POST',
        body: { email: 'otpuser@example.com', turnstileToken: 'ok' },
      });
      assert.equal(r1.status, 200);

      const r2 = await callApi(env, '/api/auth/login/verify-otp', {
        method: 'POST',
        body: { challengeId: r1.json.challengeId, email: 'otpuser@example.com', otp: otpCode },
      });
      assert.equal(r2.status, 200);
      assert.equal(r2.json.user.email, 'otpuser@example.com');
    }
  );
});

test('Login 43: invalid OTP increments attempts and locks challenge after 5 failures', async () => {
  const db = createTestD1();
  await seedVerifiedUser(db, { email: 'lockuser@example.com' });
  const env = createAuthEnv(db);

  await withMockedFetch(
    async (url) => {
      if (String(url).includes('turnstile')) {
        return new Response(JSON.stringify({ success: true, action: 'login_otp' }), { status: 200 });
      }
      return new Response(JSON.stringify({ Messages: [{ Status: 'success' }] }), { status: 200 });
    },
    async () => {
      const r1 = await callApi(env, '/api/auth/login/request-otp', {
        method: 'POST',
        body: { email: 'lockuser@example.com', turnstileToken: 'ok' },
      });
      const cid = r1.json.challengeId;
      for (let i = 0; i < 4; i += 1) {
        const failRes = await callApi(env, '/api/auth/login/verify-otp', {
          method: 'POST',
          body: { challengeId: cid, email: 'lockuser@example.com', otp: '000000' },
        });
        assert.equal(failRes.status, 400);
      }
      const fail5 = await callApi(env, '/api/auth/login/verify-otp', {
        method: 'POST',
        body: { challengeId: cid, email: 'lockuser@example.com', otp: '000000' },
      });
      assert.equal(fail5.status, 400);
      const lockRes = await callApi(env, '/api/auth/login/verify-otp', {
        method: 'POST',
        body: { challengeId: cid, email: 'lockuser@example.com', otp: '000000' },
      });
      assert.equal(lockRes.status, 429);
    }
  );
});

test('Password Reset 44: password reset flow updates password hash and invalidates old sessions', async () => {
  const db = createTestD1();
  await seedVerifiedUser(db, { id: 'u-reset', email: 'reset@example.com', password: 'OldPassword1!' });
  const env = createAuthEnv(db);
  let oldCookie = '';
  let resetOtp = '';

  await withMockedFetch(
    async (url, init) => {
      if (String(url).includes('turnstile')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      const body = JSON.parse(init.body);
      resetOtp = body.Messages[0].TextPart.match(/(\d{6})/)?.[1] || '';
      return new Response(JSON.stringify({ Messages: [{ Status: 'success' }] }), { status: 200 });
    },
    async () => {
      const loginRes = await callApi(env, '/api/auth/login/password', {
        method: 'POST',
        body: { identifier: 'reset@example.com', password: 'OldPassword1!', turnstileToken: 'ok' },
      });
      oldCookie = extractCookiePair(loginRes.res.headers.get('Set-Cookie'));

      const reqReset = await callApi(env, '/api/auth/password-reset/request-otp', {
        method: 'POST',
        body: { email: 'reset@example.com', turnstileToken: 'ok' },
      });
      assert.equal(reqReset.status, 200);

      const confirmRes = await callApi(env, '/api/auth/password-reset/confirm', {
        method: 'POST',
        body: {
          challengeId: reqReset.json.challengeId,
          email: 'reset@example.com',
          otp: resetOtp,
          newPassword: 'BrandNewPassword9!',
        },
      });
      assert.equal(confirmRes.status, 200);

      // Old session must be revoked after password reset
      const staleMe = await callApi(env, '/api/auth/me', { cookie: oldCookie });
      assert.equal(staleMe.json.authenticated, false);

      // New password succeeds
      const newLogin = await callApi(env, '/api/auth/login/password', {
        method: 'POST',
        body: { identifier: 'reset@example.com', password: 'BrandNewPassword9!', turnstileToken: 'ok' },
      });
      assert.equal(newLogin.status, 200);
    }
  );
});

test('Session 45: GET /api/auth/me returns unauthenticated when cookie is missing or expired', async () => {
  const db = createTestD1();
  const env = createAuthEnv(db);
  const res = await callApi(env, '/api/auth/me');
  assert.equal(res.status, 200);
  assert.equal(res.json.authenticated, false);
  assert.equal(res.json.user, null);
});

test('Session 46: GET /api/auth/me purges expired D1 session row cleanly', async () => {
  const db = createTestD1();
  await seedVerifiedUser(db, { id: 'u-exp', email: 'exp@example.com' });
  const env = createAuthEnv(db);
  const rawTok = 'expired-token-xyz';
  const tokenHash = await hashSessionToken(rawTok, env);
  const pastIso = new Date(Date.now() - 60_000).toISOString();
  db.sqlite
    .prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('s-exp', 'u-exp', tokenHash, pastIso, pastIso, pastIso);

  const res = await callApi(env, '/api/auth/me', { cookie: `${SESSION_COOKIE_NAME}=${rawTok}` });
  assert.equal(res.json.authenticated, false);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE id = ?').get('s-exp').cnt, 0);
});

test('Session 47: POST /api/auth/logout deletes active session and clears cookie', async () => {
  const db = createTestD1();
  await seedVerifiedUser(db, { id: 'u-out', email: 'out@example.com', password: 'OutPassword1!' });
  const env = createAuthEnv(db);

  await withMockedFetch(
    async () => new Response(JSON.stringify({ success: true }), { status: 200 }),
    async () => {
      const loginRes = await callApi(env, '/api/auth/login/password', {
        method: 'POST',
        body: { identifier: 'out@example.com', password: 'OutPassword1!', turnstileToken: 'ok' },
      });
      const cookie = extractCookiePair(loginRes.res.headers.get('Set-Cookie'));
      const outRes = await callApi(env, '/api/auth/logout', { method: 'POST', cookie });
      assert.equal(outRes.status, 200);
      assert.match(outRes.res.headers.get('Set-Cookie') || '', /Max-Age=0/);

      const checkMe = await callApi(env, '/api/auth/me', { cookie });
      assert.equal(checkMe.json.authenticated, false);
    }
  );
});

test('Account 48: PUT /api/account/profile requires authenticated customer session', async () => {
  const db = createTestD1();
  const env = createAuthEnv(db);
  const res = await callApi(env, '/api/account/profile', {
    method: 'PUT',
    body: { fullName: 'Updated Name' },
  });
  assert.equal(res.status, 401);
});

test('Account 49: PUT /api/account/profile updates address, pincode, and notification flags in D1', async () => {
  const db = createTestD1();
  await seedVerifiedUser(db, { id: 'u-prof', email: 'prof@example.com', password: 'ProfPassword1!' });
  const env = createAuthEnv(db);

  await withMockedFetch(
    async () => new Response(JSON.stringify({ success: true }), { status: 200 }),
    async () => {
      const loginRes = await callApi(env, '/api/auth/login/password', {
        method: 'POST',
        body: { identifier: 'prof@example.com', password: 'ProfPassword1!', turnstileToken: 'ok' },
      });
      const cookie = extractCookiePair(loginRes.res.headers.get('Set-Cookie'));

      const updRes = await callApi(env, '/api/account/profile', {
        method: 'PUT',
        cookie,
        body: {
          fullName: 'Dr. Priya Singh',
          phone: '9123456780',
          addressLine: 'Ward 4, Main Road, Satanpur',
          city: 'Samastipur',
          state: 'Bihar',
          pincode: '848132',
          orderAlerts: false,
          healthTipsDigest: true,
        },
      });
      assert.equal(updRes.status, 200);
      assert.equal(updRes.json.user.fullName, 'Dr. Priya Singh');
      assert.equal(updRes.json.user.pincode, '848132');
      assert.equal(updRes.json.user.orderAlerts, false);
      assert.equal(updRes.json.user.healthTipsDigest, true);
    }
  );
});

test('Account 50: GET /api/auth/me attaches delivery staff privileges when user email is active staff', async () => {
  const db = createTestD1();
  await seedVerifiedUser(db, { id: 'u-staff', email: 'rider@medicsyspharmacy.in', password: 'StaffPass123!' });
  const env = createAuthEnv(db, {
    SUPABASE_URL: 'https://demo-proj.supabase.co',
    SUPABASE_SECRET_KEY: 'sb_secret_demo_key',
  });

  await withMockedFetch(
    async (url) => {
      const u = String(url);
      if (u.includes('turnstile')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (u.includes('delivery_staff')) {
        return new Response(
          JSON.stringify([{ id: 'ds-1', email: 'rider@medicsyspharmacy.in', role: 'delivery_partner', can_scan_qr: true, is_active: true }]),
          { status: 200 }
        );
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const loginRes = await callApi(env, '/api/auth/login/password', {
        method: 'POST',
        body: { identifier: 'rider@medicsyspharmacy.in', password: 'StaffPass123!', turnstileToken: 'ok' },
      });
      assert.equal(loginRes.status, 200);
      assert.equal(loginRes.json.user.canScanQr, true);
      assert.equal(loginRes.json.user.deliveryRole, 'delivery_partner');
    }
  );
});

// ----------------------------------------------------------------------------
// 5. Mailjet Transactional Email & PDF Invoice Micro-Features (15 tests)
// ----------------------------------------------------------------------------

test('Mailjet 51: returns 503 error if MAILJET_API_KEY or MAILJET_SECRET_KEY is missing', async () => {
  const res = await sendOtpEmail({ toEmail: 'a@b.com', toName: 'A', otpCode: '123456', purpose: 'signup', env: {} });
  assert.equal(res.ok, false);
  assert.equal(res.status, 503);
});

test('Mailjet 52: returns 503 error if MAILJET_FROM_EMAIL is missing', async () => {
  const res = await sendOtpEmail({
    toEmail: 'a@b.com',
    toName: 'A',
    otpCode: '123456',
    purpose: 'signup',
    env: { MAILJET_API_KEY: 'k', MAILJET_SECRET_KEY: 's' },
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 503);
});

test('Mailjet 53: sends Basic Auth header and OTP code in HTML + TextPart for signup', async () => {
  let capturedAuth = '';
  let capturedBody = null;
  await withMockedFetch(
    async (_url, init) => {
      capturedAuth = init.headers.Authorization;
      capturedBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ Messages: [{ Status: 'success' }] }), { status: 200 });
    },
    async () => {
      const res = await sendOtpEmail({
        toEmail: 'user@example.com',
        toName: 'Test <User>',
        otpCode: '482910',
        purpose: 'signup',
        env: createAuthEnv(null),
      });
      assert.equal(res.ok, true);
      assert.ok(capturedAuth.startsWith('Basic '));
      assert.match(capturedBody.Messages[0].TextPart, /482910/);
      assert.match(capturedBody.Messages[0].HTMLPart, /Test &lt;User&gt;/);
    }
  );
});

test('Mailjet 54: customizes copy cleanly for login and password_reset OTP purposes', async () => {
  const bodies = [];
  await withMockedFetch(
    async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ Messages: [{ Status: 'success' }] }), { status: 200 });
    },
    async () => {
      const env = createAuthEnv(null);
      await sendOtpEmail({ toEmail: 'u@x.com', toName: 'U', otpCode: '111222', purpose: 'login', env });
      await sendOtpEmail({ toEmail: 'u@x.com', toName: 'U', otpCode: '333444', purpose: 'reset_password', env });
      assert.match(bodies[0].Messages[0].HTMLPart, /Sign in/i);
      assert.match(bodies[1].Messages[0].HTMLPart, /Reset/i);
    }
  );
});

test('Mailjet 55: returns error details when Mailjet API responds with non-2xx HTTP status', async () => {
  await withMockedFetch(
    async () => new Response(JSON.stringify({ ErrorMessage: 'Blocked domain' }), { status: 403 }),
    async () => {
      const res = await sendOtpEmail({
        toEmail: 'u@x.com',
        toName: 'U',
        otpCode: '123456',
        purpose: 'login',
        env: createAuthEnv(null),
      });
      assert.equal(res.ok, false);
      assert.match(res.error, /Blocked domain|Mailjet/);
    }
  );
});

test('Mailjet 56: handle Mailjet network timeout/exception without throwing uncaught rejection', async () => {
  await withMockedFetch(
    async () => {
      throw new Error('ECONNRESET');
    },
    async () => {
      const res = await sendOtpEmail({
        toEmail: 'u@x.com',
        toName: 'U',
        otpCode: '123456',
        purpose: 'login',
        env: createAuthEnv(null),
      });
      assert.equal(res.ok, false);
      assert.match(res.error, /ECONNRESET|Mailjet/i);
    }
  );
});

test('Mailjet 57: sendPaymentInvoiceEmail attaches base64 PDF invoice with .pdf filename', async () => {
  let payload = null;
  await withMockedFetch(
    async (_url, init) => {
      payload = JSON.parse(init.body);
      return new Response(JSON.stringify({ Messages: [{ Status: 'success' }] }), { status: 200 });
    },
    async () => {
      const res = await sendPaymentInvoiceEmail({
        toEmail: 'patient@example.com',
        toName: 'Aarav',
        customerPhone: '+919876543210',
        invoiceType: 'Pharmacy Order',
        referenceNumber: 'MED-2026-001',
        razorpayPaymentId: 'pay_test123',
        razorpayOrderId: 'order_test123',
        items: [{ productName: 'Paracetamol 500', quantity: 2, unitPriceInr: 35, lineTotalInr: 70 }],
        subtotalInr: 70,
        extraFeeLabel: 'Satanpur Home Delivery (2 km)',
        extraFeeInr: 40,
        totalInr: 110,
        fulfillmentSummary: 'Home Delivery — Satanpur',
        qrVerifyUrl: 'https://medicsyspharmacy.in/scan-qr?type=order&id=MED-2026-001',
        qrToken: 'MQR-ABCDEF1234567890',
        createdAt: '2026-12-12T10:00:00.000Z',
        env: createAuthEnv(null),
      });
      assert.equal(res.ok, true);
      const msg = payload.Messages[0];
      assert.equal(msg.Attachments.length, 1);
      assert.equal(msg.Attachments[0].ContentType, 'application/pdf');
      assert.match(msg.Attachments[0].Filename, /MED-2026-001\.pdf$/);
      const decodedHeader = Buffer.from(msg.Attachments[0].Base64Content, 'base64').toString('ascii', 0, 8);
      assert.equal(decodedHeader, '%PDF-1.4');
    }
  );
});

test('Mailjet 58: sendPaymentInvoiceEmail works without MAILJET_ACCOUNT_EMAIL Bcc fallback', async () => {
  let payload = null;
  await withMockedFetch(
    async (_url, init) => {
      payload = JSON.parse(init.body);
      return new Response(JSON.stringify({ Messages: [{ Status: 'success' }] }), { status: 200 });
    },
    async () => {
      const res = await sendPaymentInvoiceEmail({
        toEmail: 'patient@example.com',
        toName: 'Sita',
        customerPhone: '+919876543210',
        invoiceType: 'Doctor Consultation',
        referenceNumber: 'DOC-100',
        items: [{ productName: 'Consultation', quantity: 1, unitPriceInr: 300, lineTotalInr: 300 }],
        subtotalInr: 300,
        extraFeeLabel: 'Clinic Fee',
        extraFeeInr: 0,
        totalInr: 300,
        fulfillmentSummary: 'Clinic Visit',
        env: createAuthEnv(null),
      });
      assert.equal(res.ok, true);
      assert.ok(Array.isArray(payload.Messages));
    }
  );
});

test('Mailjet 59: sendPaymentInvoiceEmail fails safely when Mailjet creds are absent', async () => {
  const res = await sendPaymentInvoiceEmail({
    toEmail: 'a@b.com',
    toName: 'Test',
    referenceNumber: 'MED-0',
    items: [],
    totalInr: 100,
    env: {},
  });
  assert.equal(res.ok, false);
});

test('PDF Invoice 60: buildPaymentInvoicePdfBytes outputs valid PDF 1.4 header and %%EOF trailer', () => {
  const pdf = buildPaymentInvoicePdfBytes({
    invoiceType: 'Pharmacy Order',
    referenceNumber: 'MED-999',
    customerName: 'Ramesh',
    customerPhone: '+919876543210',
    items: [{ productName: 'Vitamin C 500mg', quantity: 1, unitPriceInr: 120, lineTotalInr: 120 }],
    subtotalInr: 120,
    extraFeeLabel: 'Delivery',
    extraFeeInr: 20,
    totalInr: 140,
  });
  const text = Buffer.from(pdf).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.includes('%%EOF'));
  assert.ok(text.includes('MED-999'));
  assert.ok(text.includes('Vitamin C 500mg'));
});

test('PDF Invoice 61: sanitizes non-ASCII symbols such as Rupee glyph into safe ASCII Rs.', () => {
  const pdf = buildPaymentInvoicePdfBytes({
    invoiceType: 'Lab Test',
    referenceNumber: 'LAB-101',
    customerName: 'Anita ₹',
    customerPhone: '+919999988888',
    items: [{ productName: 'CBC Test', quantity: 1, unitPriceInr: 350, lineTotalInr: 350 }],
    subtotalInr: 350,
    extraFeeLabel: 'Home Collection',
    extraFeeInr: 40,
    totalInr: 390,
  });
  const text = Buffer.from(pdf).toString('latin1');
  assert.ok(text.includes('Rs. 390.00'));
});

test('PDF Invoice 62: escapes PDF string parentheses cleanly so malformed names do not break PDF syntax', () => {
  const pdf = buildPaymentInvoicePdfBytes({
    invoiceType: 'Order',
    referenceNumber: 'MED-ESC',
    customerName: 'Patient (Satanpur) \\ Ward-2',
    customerPhone: '9876543210',
    items: [{ productName: 'Gel (50g)', quantity: 1, unitPriceInr: 99, lineTotalInr: 99 }],
    subtotalInr: 99,
    totalInr: 99,
  });
  const text = Buffer.from(pdf).toString('latin1');
  assert.ok(text.includes('\\(Satanpur\\)'));
});

test('PDF Invoice 63: uint8ArrayToBase64 encodes large multi-KB payloads accurately', () => {
  const bytes = new Uint8Array(5000).map((_, idx) => idx % 256);
  const b64 = uint8ArrayToBase64(bytes);
  const roundtrip = new Uint8Array(Buffer.from(b64, 'base64'));
  assert.deepEqual(roundtrip, bytes);
});

test('PDF Invoice 64: embeds QR verification token when provided', () => {
  const pdf = buildPaymentInvoicePdfBytes({
    invoiceType: 'Order',
    referenceNumber: 'MED-QR',
    customerName: 'Mohan',
    customerPhone: '9876543210',
    qrToken: 'MQR-1234567890ABCDEF',
    items: [],
    totalInr: 200,
  });
  const text = Buffer.from(pdf).toString('latin1');
  assert.ok(text.includes('MQR-1234567890ABCDEF'));
});

test('PDF Invoice 65: truncates over-long item lists cleanly while fitting single-page PDF layout', () => {
  const manyItems = Array.from({ length: 30 }, (_, idx) => ({
    productName: `Medicine Item ${idx + 1}`,
    quantity: 1,
    unitPriceInr: 10,
    lineTotalInr: 10,
  }));
  const pdf = buildPaymentInvoicePdfBytes({
    invoiceType: 'Order',
    referenceNumber: 'MED-MANY',
    customerName: 'Bulk Buyer',
    customerPhone: '9876543210',
    items: manyItems,
    subtotalInr: 300,
    totalInr: 300,
  });
  const text = Buffer.from(pdf).toString('latin1');
  assert.ok(text.includes('%%EOF'));
});

// ----------------------------------------------------------------------------
// 6. OTP Dev Proxy SSRF Guard & Anti-Enumeration Response Parity (3 tests)
// ----------------------------------------------------------------------------

test('Mailjet 66: sendOtpEmail uses DEV_MAILJET_SEND_URL on localhost and blocks spoofed non-localhost hosts', async () => {
  const calledUrls = [];
  await withMockedFetch(
    async (url) => {
      calledUrls.push(String(url));
      return new Response(JSON.stringify({ Messages: [{ Status: 'success' }] }), { status: 200 });
    },
    async () => {
      const env = createAuthEnv(null, {
        DEV_MAILJET_SEND_URL: 'http://127.0.0.1:43210/mailjet/send',
      });
      await sendOtpEmail({
        toEmail: 'u@x.com',
        toName: 'Local Dev User',
        otpCode: '123456',
        purpose: 'login',
        request: new Request('http://127.0.0.1:5173/api/auth/login/request-otp'),
        env,
      });
      await sendOtpEmail({
        toEmail: 'u@x.com',
        toName: 'Prod User',
        otpCode: '123456',
        purpose: 'reset_password',
        request: new Request('https://medicsyspharmacy.in/api/auth/password-reset/request-otp'),
        env,
      });
    }
  );
  assert.equal(calledUrls[0], 'http://127.0.0.1:43210/mailjet/send');
  assert.equal(calledUrls[1], 'https://api.mailjet.com/v3.1/send');
});

test('Login OTP 67: login/request-otp returns uniform response keys and message while only emailing registered accounts', async () => {
  const db = createTestD1();
  await seedVerifiedUser(db, { id: 'u-parity-login', email: 'registered@example.com' });
  const env = createAuthEnv(db);
  const mailRecipients = [];

  await withMockedFetch(
    async (url, init) => {
      if (String(url).includes('turnstile')) {
        return new Response(JSON.stringify({ success: true, action: 'login_otp' }), { status: 200 });
      }
      if (String(url).includes('mailjet')) {
        const body = JSON.parse(init.body);
        mailRecipients.push(body.Messages[0].To[0].Email);
        return new Response(JSON.stringify({ Messages: [{ Status: 'success' }] }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    },
    async () => {
      const unknownRes = await callApi(env, '/api/auth/login/request-otp', {
        method: 'POST',
        body: { email: 'unregistered@example.com', turnstileToken: 'ok' },
      });
      const knownRes = await callApi(env, '/api/auth/login/request-otp', {
        method: 'POST',
        body: { email: 'registered@example.com', turnstileToken: 'ok' },
      });
      assert.equal(unknownRes.status, 200);
      assert.equal(knownRes.status, 200);
      assert.deepEqual(Object.keys(unknownRes.json).sort(), Object.keys(knownRes.json).sort());
      assert.equal(unknownRes.json.message, knownRes.json.message);
      assert.match(unknownRes.json.message, /if an account is registered/i);
      assert.deepEqual(mailRecipients, ['registered@example.com']);
    }
  );
});

test('Password Reset 68: password-reset/request-otp returns uniform response keys and message while only emailing registered accounts', async () => {
  const db = createTestD1();
  await seedVerifiedUser(db, { id: 'u-parity-reset', email: 'registered@example.com' });
  const env = createAuthEnv(db);
  const mailRecipients = [];

  await withMockedFetch(
    async (url, init) => {
      if (String(url).includes('turnstile')) {
        return new Response(JSON.stringify({ success: true, action: 'reset_password' }), { status: 200 });
      }
      if (String(url).includes('mailjet')) {
        const body = JSON.parse(init.body);
        mailRecipients.push(body.Messages[0].To[0].Email);
        return new Response(JSON.stringify({ Messages: [{ Status: 'success' }] }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    },
    async () => {
      const unknownRes = await callApi(env, '/api/auth/password-reset/request-otp', {
        method: 'POST',
        body: { email: 'unregistered@example.com', turnstileToken: 'ok' },
      });
      const knownRes = await callApi(env, '/api/auth/password-reset/request-otp', {
        method: 'POST',
        body: { email: 'registered@example.com', turnstileToken: 'ok' },
      });
      assert.equal(unknownRes.status, 200);
      assert.equal(knownRes.status, 200);
      assert.deepEqual(Object.keys(unknownRes.json).sort(), Object.keys(knownRes.json).sort());
      assert.equal(unknownRes.json.message, knownRes.json.message);
      assert.match(unknownRes.json.message, /if an account is registered/i);
      assert.deepEqual(mailRecipients, ['registered@example.com']);
    }
  );
});
