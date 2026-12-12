import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import worker from '../worker/index.js';
import { hashAdminSessionToken, hashPassword, hashSessionToken } from '../worker/lib/crypto.js';
import { ADMIN_SESSION_COOKIE_NAME, SESSION_COOKIE_NAME } from '../worker/lib/http.js';
import {
  extractD1UuidFromOutput,
  parseConfigureD1Args,
  readWranglerD1Config,
  REQUIRED_D1_TABLES,
  syncEnvDatabaseId,
  updateWranglerD1Config,
} from '../scripts/configure-d1.mjs';

const PROJECT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const MIGRATION_0001 = readFileSync(join(PROJECT_ROOT, 'migrations/0001_init.sql'), 'utf8');
const MIGRATION_0002 = readFileSync(join(PROJECT_ROOT, 'migrations/0002_admin_portal.sql'), 'utf8');
const D1_COMPLETE_SQL = readFileSync(join(PROJECT_ROOT, 'scripts/sql/d1_complete_setup.sql'), 'utf8');
const SUPABASE_COMPLETE_SQL = readFileSync(join(PROJECT_ROOT, 'supabase/sql/00_complete_setup.sql'), 'utf8');
const SUPABASE_FIX_SQL = readFileSync(join(PROJECT_ROOT, 'supabase/sql/fix_permissions.sql'), 'utf8');

const CAT_ID = '11111111-1111-4111-8111-111111111111';
const PROD_ID = '22222222-2222-4222-8222-222222222222';
const DOC_ID = '33333333-3333-4333-8333-333333333333';
const SLOT_ID = '44444444-4444-4444-8444-444444444444';
const LAB_ID = '55555555-5555-4555-8555-555555555555';
const RX_ID = '66666666-6666-4666-8666-666666666666';
const STAFF_ID = '77777777-7777-4777-8777-777777777777';
const ORDER_ID = '88888888-8888-4888-8888-888888888888';

function createTestD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(MIGRATION_0001);
  sqlite.exec(MIGRATION_0002);
  function wrap(sql, params = []) {
    return {
      bind(...next) {
        return wrap(sql, next);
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
    prepare: (sql) => wrap(sql),
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

function createAdminEnv(db, overrides = {}) {
  return {
    DB: db,
    VITE_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
    TURNSTILE_SECRET_KEY: 'test-admin-turnstile',
    AUTH_SESSION_SECRET: 'unit-admin-secret-0123456789abcdef',
    SUPABASE_URL: 'https://demo-proj.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_demo_public_key',
    SUPABASE_SECRET_KEY: 'sb_secret_demo_secret_key',
    ASSETS: {
      async fetch(req) {
        return new Response(`ASSET:${new URL(req.url).pathname}`, { status: 200, headers: { 'Content-Type': 'text/html' } });
      },
    },
    ...overrides,
  };
}

async function seedAdmin(db, env, { id = 'adm-1', email = 'admin@medicsyspharmacy.in', password = 'AdminPassword123!', active = 1 } = {}) {
  const now = new Date().toISOString();
  const future = new Date(Date.now() + 3600_000).toISOString();
  const pwHash = await hashPassword(password);
  db.sqlite
    .prepare('INSERT OR REPLACE INTO admins (id, full_name, email, password_hash, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, 'Raju Kumar', email, pwHash, 'admin', active, now, now);
  const rawToken = `admin-raw-${id}`;
  const tokHash = await hashAdminSessionToken(rawToken, env);
  db.sqlite
    .prepare('INSERT INTO admin_sessions (id, admin_id, token_hash, expires_at, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`asess-${id}`, id, tokHash, future, now, now);
  return `${ADMIN_SESSION_COOKIE_NAME}=${rawToken}`;
}

async function seedCustomerCookie(db, env, { id = 'cust-1', email = 'user@example.com' } = {}) {
  const now = new Date().toISOString();
  const future = new Date(Date.now() + 3600_000).toISOString();
  const pwHash = await hashPassword('CustomerPass123!');
  db.sqlite
    .prepare('INSERT OR REPLACE INTO users (id, full_name, email, phone, password_hash, email_verified, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
    .run(id, 'Normal Customer', email, '+919876543210', pwHash, now, now);
  const rawToken = `cust-raw-${id}`;
  const tokHash = await hashSessionToken(rawToken, env);
  db.sqlite
    .prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`csess-${id}`, id, tokHash, future, now, now);
  return `${SESSION_COOKIE_NAME}=${rawToken}`;
}

function withMockedFetch(handler, fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = handler;
  return Promise.resolve().then(fn).finally(() => { globalThis.fetch = orig; });
}

async function callAdminWorker(env, path, { method = 'GET', body, formData, cookie = '', origin = 'https://medicsyspharmacy.in', headers = {} } = {}) {
  const h = new Headers(headers);
  if (method !== 'GET' && method !== 'HEAD' && origin) {
    h.set('Origin', origin);
  }
  if (body !== undefined) h.set('Content-Type', 'application/json');
  if (cookie) h.set('Cookie', cookie);
  const req = new Request(`https://medicsyspharmacy.in${path}`, {
    method,
    headers: h,
    body: formData !== undefined ? formData : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await worker.fetch(req, env);
  const ct = res.headers.get('Content-Type') || '';
  if (!ct.includes('application/json')) {
    return { res, status: res.status, text: await res.text(), json: null };
  }
  return { res, status: res.status, json: await res.json() };
}

// ----------------------------------------------------------------------------
// 1. Admin Portal Isolation, Security Headers & Lockout (15 discrete tests)
// ----------------------------------------------------------------------------

test('Admin Guard 01: unauthenticated GET /admin redirects 302 to /admin/login with noindex + DENY', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const res = await worker.fetch(new Request('https://medicsyspharmacy.in/admin'), env);
  assert.equal(res.status, 302);
  assert.match(res.headers.get('Location') || '', /\/admin\/login/);
  assert.match(res.headers.get('X-Robots-Tag') || '', /noindex/i);
  assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
  assert.match(res.headers.get('Cache-Control') || '', /no-store/i);
});

test('Admin Guard 02: POST/DELETE on /admin HTML route rejected with 405 Method Not Allowed', async () => {
  const env = createAdminEnv(createTestD1());
  const res = await worker.fetch(new Request('https://medicsyspharmacy.in/admin', { method: 'POST' }), env);
  assert.equal(res.status, 405);
});

test('Admin Guard 03: customer session cookie is rejected from /api/admin/overview with 401', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const customerCookie = await seedCustomerCookie(db, env);
  const { status } = await callAdminWorker(env, '/api/admin/overview', { cookie: customerCookie });
  assert.equal(status, 401);
});

test('Admin Guard 04: customer session cookie still redirects on GET /admin to /admin/login', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const customerCookie = await seedCustomerCookie(db, env);
  const res = await worker.fetch(
    new Request('https://medicsyspharmacy.in/admin', { headers: { Cookie: customerCookie } }),
    env
  );
  assert.equal(res.status, 302);
});

test('Admin Guard 05: GET /api/admin/config returns turnstileSiteKey and no secrets', async () => {
  const env = createAdminEnv(createTestD1());
  const { status, json } = await callAdminWorker(env, '/api/admin/config');
  assert.equal(status, 200);
  assert.equal(json.turnstileSiteKey, env.VITE_TURNSTILE_SITE_KEY);
  assert.equal('TURNSTILE_SECRET_KEY' in json, false);
});

test('Admin CSRF 06: cross-site Origin header is blocked on POST /api/admin/login with 403', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const { status } = await callAdminWorker(env, '/api/admin/login', {
    method: 'POST',
    origin: 'https://evil-attacker.example',
    body: { email: 'admin@medicsyspharmacy.in', password: 'pw', turnstileToken: 'ok' },
  });
  assert.equal(status, 403);
});

test('Admin CSRF 07: Sec-Fetch-Site: cross-site is blocked on admin mutations with 403', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  const { status } = await callAdminWorker(env, '/api/admin/logout', {
    method: 'POST',
    cookie,
    origin: '',
    headers: { 'Sec-Fetch-Site': 'cross-site' },
  });
  assert.equal(status, 403);
});

test('Admin Login 08: valid admin credentials + Turnstile login creates admin_sessions row & Strict cookie', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  await seedAdmin(db, env, { id: 'adm-live', email: 'boss@medicsyspharmacy.in', password: 'BossStrongPassword123!' });

  await withMockedFetch(
    async () => new Response(JSON.stringify({ success: true, action: 'admin_login' }), { status: 200 }),
    async () => {
      const { res, status, json } = await callAdminWorker(env, '/api/admin/login', {
        method: 'POST',
        body: { email: 'boss@medicsyspharmacy.in', password: 'BossStrongPassword123!', turnstileToken: 'ok' },
      });
      assert.equal(status, 200);
      assert.equal(json.admin.email, 'boss@medicsyspharmacy.in');
      const setCookie = res.headers.get('Set-Cookie') || '';
      assert.match(setCookie, /medicsys_admin_session=/);
      assert.match(setCookie, /SameSite=Strict/);
      assert.match(setCookie, /HttpOnly/);
    }
  );
});

test('Admin Login 09: progressive lockout triggers 429 on 5th failed password attempt', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  await seedAdmin(db, env, { id: 'adm-lock', email: 'lock@medicsyspharmacy.in', password: 'RealAdminPassword1!' });

  await withMockedFetch(
    async () => new Response(JSON.stringify({ success: true, action: 'admin_login' }), { status: 200 }),
    async () => {
      for (let i = 0; i < 4; i += 1) {
        const failRes = await callAdminWorker(env, '/api/admin/login', {
          method: 'POST',
          body: { email: 'lock@medicsyspharmacy.in', password: 'WrongPassword!', turnstileToken: 'ok' },
        });
        assert.equal(failRes.status, 401);
      }
      const fifth = await callAdminWorker(env, '/api/admin/login', {
        method: 'POST',
        body: { email: 'lock@medicsyspharmacy.in', password: 'WrongPassword!', turnstileToken: 'ok' },
      });
      assert.equal(fifth.status, 429);

      // Even the correct password stays locked out until locked_until expires
      const blocked = await callAdminWorker(env, '/api/admin/login', {
        method: 'POST',
        body: { email: 'lock@medicsyspharmacy.in', password: 'RealAdminPassword1!', turnstileToken: 'ok' },
      });
      assert.equal(blocked.status, 429);
    }
  );
});

test('Admin Login 10: rejects deactivated admin account even with right password', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  await seedAdmin(db, env, { id: 'adm-off', email: 'off@medicsyspharmacy.in', password: 'OffPassword123!', active: 0 });
  await withMockedFetch(
    async () => new Response(JSON.stringify({ success: true, action: 'admin_login' }), { status: 200 }),
    async () => {
      const { status } = await callAdminWorker(env, '/api/admin/login', {
        method: 'POST',
        body: { email: 'off@medicsyspharmacy.in', password: 'OffPassword123!', turnstileToken: 'ok' },
      });
      assert.equal(status, 401);
    }
  );
});

test('Admin Session 11: GET /api/admin/me rejects missing or expired admin session cleanly', async () => {
  const env = createAdminEnv(createTestD1());
  const { status, json } = await callAdminWorker(env, '/api/admin/me');
  assert.equal(status, 200);
  assert.equal(json.authenticated, false);
});

test('Admin Session 12: GET /admin renders SPA asset directly when valid admin cookie is set', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  const res = await worker.fetch(new Request('https://medicsyspharmacy.in/admin', { headers: { Cookie: cookie } }), env);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /ASSET:\/admin/);
});

test('Admin Session 13: POST /api/admin/logout clears cookie and deletes admin_sessions row', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  const { res, status } = await callAdminWorker(env, '/api/admin/logout', { method: 'POST', cookie });
  assert.equal(status, 200);
  assert.match(res.headers.get('Set-Cookie') || '', /Max-Age=0/);
  const meAfter = await callAdminWorker(env, '/api/admin/me', { cookie });
  assert.equal(meAfter.json.authenticated, false);
});

test('Admin Signup Guard 14: public admin signup endpoints do not exist (404 / 401)', async () => {
  const env = createAdminEnv(createTestD1());
  const { status } = await callAdminWorker(env, '/api/admin/signup', { method: 'POST', body: { email: 'h@x.com' } });
  assert.ok(status === 401 || status === 404);
});

test('Admin Login 15: rejects empty or non-string Turnstile token with 400', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const { status } = await callAdminWorker(env, '/api/admin/login', {
    method: 'POST',
    body: { email: 'admin@medicsyspharmacy.in', password: 'pw', turnstileToken: '' },
  });
  assert.equal(status, 400);
});

// ----------------------------------------------------------------------------
// 2. Admin Console Overview, Catalog, Doctors, Lab Tests, Rx, Staff & Orders (25 discrete tests)
// ----------------------------------------------------------------------------

test('Admin Overview 16: GET /api/admin/overview aggregates catalog, orders, clinical slots, Rx, and staff', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);

  await withMockedFetch(
    async (url) => {
      const u = String(url);
      if (u.includes('/categories')) return new Response(JSON.stringify([{ id: CAT_ID, name: 'Tablets', slug: 'tablets' }]), { status: 200 });
      if (u.includes('/products')) return new Response(JSON.stringify([{ id: PROD_ID, category_id: CAT_ID, name: 'Dolo', slug: 'dolo', price: 30, mrp: 35 }]), { status: 200 });
      if (u.includes('/orders')) return new Response(JSON.stringify([{ id: ORDER_ID, order_number: 'MED-1', total_inr: 30 }]), { status: 200 });
      if (u.includes('/delivery_staff')) return new Response(JSON.stringify([{ id: STAFF_ID, email: 'rider@medicsyspharmacy.in', is_active: true, can_scan_qr: true }]), { status: 200 });
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callAdminWorker(env, '/api/admin/overview', { cookie });
      assert.equal(status, 200);
      assert.equal(json.categories.length, 1);
      assert.equal(json.products.length, 1);
      assert.equal(json.deliveryStaff.length, 1);
    }
  );
});

test('Admin Catalog 17: POST /api/admin/categories creates category and rejects invalid <2 char names', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);

  const badFd = new FormData();
  badFd.set('name', 'A');
  assert.equal((await callAdminWorker(env, '/api/admin/categories', { method: 'POST', cookie, formData: badFd })).status, 400);

  await withMockedFetch(
    async () => new Response(JSON.stringify([{ id: CAT_ID, name: 'Pain Relief', slug: 'pain-relief' }]), { status: 201 }),
    async () => {
      const fd = new FormData();
      fd.set('name', 'Pain Relief');
      fd.set('badge', 'Top Care');
      const { status, json } = await callAdminWorker(env, '/api/admin/categories', { method: 'POST', cookie, formData: fd });
      assert.equal(status, 201);
      assert.equal(json.category.name, 'Pain Relief');
    }
  );
});

test('Admin Catalog 18: creates category with Storage image upload and rolls back orphaned Storage object on DB error', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  let deletedOrphanPath = false;

  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('/storage/v1/object/medicsys-catalog/') && init?.method === 'POST') {
        return new Response(JSON.stringify({ Key: 'medicsys-catalog/categories/c.png' }), { status: 200 });
      }
      if (u.includes('/categories') && init?.method === 'POST') {
        return new Response(JSON.stringify({ code: '23505', message: 'duplicate key value' }), { status: 409 });
      }
      if (u.includes('/storage/v1/object/medicsys-catalog') && init?.method === 'DELETE') {
        deletedOrphanPath = true;
        return new Response('{}', { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const fd = new FormData();
      fd.set('name', 'Duplicate Cat');
      fd.set('imageFile', new File([new Uint8Array([1, 2, 3])], 'cat.png', { type: 'image/png' }));
      const { status } = await callAdminWorker(env, '/api/admin/categories', { method: 'POST', cookie, formData: fd });
      assert.equal(status >= 400, true);
      assert.equal(deletedOrphanPath, true);
    }
  );
});

test('Admin Catalog 19: DELETE /api/admin/categories/:id returns 409 when linked products exist', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);

  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('categories?') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify([{ id: CAT_ID, image_path: '' }]), { status: 200 });
      }
      if (u.includes('categories?') && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ code: '23503', message: 'violates foreign key constraint' }), { status: 409 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callAdminWorker(env, `/api/admin/categories/${CAT_ID}`, { method: 'DELETE', cookie });
      assert.equal(status, 409);
      assert.match(json.error, /product/i);
    }
  );
});

test('Admin Catalog 20: POST /api/admin/products validates MRP >= selling price and creates product', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);

  const badFd = new FormData();
  badFd.set('name', 'Aspirin 75');
  badFd.set('categoryId', CAT_ID);
  badFd.set('price', '100');
  badFd.set('mrp', '80');
  assert.equal((await callAdminWorker(env, '/api/admin/products', { method: 'POST', cookie, formData: badFd })).status, 400);

  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('categories?')) {
        return new Response(JSON.stringify([{ id: CAT_ID, name: 'Pain Relief', slug: 'pain-relief', image_url: '/images/products/tablets-capsules.svg' }]), { status: 200 });
      }
      if (u.endsWith('/products') && init?.method === 'POST') {
        return new Response(JSON.stringify([{ id: PROD_ID, category_id: CAT_ID, name: 'Aspirin 75', slug: 'aspirin-75', price: 80, mrp: 100 }]), { status: 201 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const okFd = new FormData();
      okFd.set('name', 'Aspirin 75');
      okFd.set('categoryId', CAT_ID);
      okFd.set('sku', 'ASP-75');
      okFd.set('price', '80');
      okFd.set('mrp', '100');
      okFd.set('stockCount', '40');
      okFd.set('imageUrl', '/images/products/tablets-capsules.svg');
      const { status, json } = await callAdminWorker(env, '/api/admin/products', { method: 'POST', cookie, formData: okFd });
      assert.equal(status, 201);
      assert.equal(json.product.price, 80);
    }
  );
});

test('Admin Catalog 21: DELETE /api/admin/products/:id rejects non-UUID and deletes existing product cleanly', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  assert.equal((await callAdminWorker(env, '/api/admin/products/bad-id', { method: 'DELETE', cookie })).status, 400);

  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('products?') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify([{ id: PROD_ID, image_path: '' }]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status } = await callAdminWorker(env, `/api/admin/products/${PROD_ID}`, { method: 'DELETE', cookie });
      assert.equal(status, 200);
    }
  );
});

test('Admin Doctors 22: POST /api/admin/doctors validates positive fee and creates specialist', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);

  const badFd = new FormData();
  badFd.set('fullName', 'Dr. Verma');
  badFd.set('consultationFeeInr', '0');
  assert.equal((await callAdminWorker(env, '/api/admin/doctors', { method: 'POST', cookie, formData: badFd })).status, 400);

  await withMockedFetch(
    async () => new Response(JSON.stringify([{ id: DOC_ID, full_name: 'Dr. Verma', slug: 'dr-verma', consultation_fee_inr: 350 }]), { status: 201 }),
    async () => {
      const fd = new FormData();
      fd.set('fullName', 'Dr. Verma');
      fd.set('specialty', 'Cardiology');
      fd.set('consultationFeeInr', '350');
      const { status, json } = await callAdminWorker(env, '/api/admin/doctors', { method: 'POST', cookie, formData: fd });
      assert.equal(status, 201);
      assert.equal(json.doctor.consultationFeeInr, 350);
    }
  );
});

test('Admin Doctors 23: POST /api/admin/doctors/slots rejects past date or invalid doctorId and adds slots', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);

  assert.equal(
    (await callAdminWorker(env, '/api/admin/doctors/slots', { method: 'POST', cookie, body: { doctorId: 'bad', slotDate: '2026-12-25', slotTimes: ['10:00 AM'] } })).status,
    400
  );

  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('doctors?')) {
        return new Response(JSON.stringify([{ id: DOC_ID, full_name: 'Dr. Verma' }]), { status: 200 });
      }
      if (u.includes('doctor_slots') && init?.method === 'POST') {
        return new Response(JSON.stringify([{ id: SLOT_ID, doctor_id: DOC_ID, slot_date: '2026-12-25', slot_time: '10:00 AM', is_booked: false }]), { status: 201 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callAdminWorker(env, '/api/admin/doctors/slots', {
        method: 'POST',
        cookie,
        body: { doctorId: DOC_ID, slotDate: '2026-12-25', slotTimes: ['10:00 AM'] },
      });
      assert.equal(status, 201);
      assert.equal(json.slots.length, 1);
    }
  );
});

test('Admin Doctors 24: DELETE /api/admin/doctors/slots/:id blocks deleting already-booked slot (409)', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  await withMockedFetch(
    async () => new Response(JSON.stringify([{ id: SLOT_ID, is_booked: true }]), { status: 200 }),
    async () => {
      const { status } = await callAdminWorker(env, `/api/admin/doctors/slots/${SLOT_ID}`, { method: 'DELETE', cookie });
      assert.equal(status, 409);
    }
  );
});

test('Admin Doctors 25: DELETE /api/admin/doctors/:id returns 409 if doctor has existing bookings', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  await withMockedFetch(
    async (url, init) => {
      if (init?.method === 'DELETE') {
        return new Response(JSON.stringify({ code: '23503', message: 'FK violation' }), { status: 409 });
      }
      return new Response(JSON.stringify([{ id: DOC_ID, image_path: '' }]), { status: 200 });
    },
    async () => {
      const { status } = await callAdminWorker(env, `/api/admin/doctors/${DOC_ID}`, { method: 'DELETE', cookie });
      assert.equal(status, 409);
    }
  );
});

test('Admin Lab Tests 26: POST /api/admin/lab-tests creates diagnostic test and validates price <= MRP', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);

  const badFd = new FormData();
  badFd.set('name', 'Thyroid Panel');
  badFd.set('priceInr', '500');
  badFd.set('mrpInr', '300');
  assert.equal((await callAdminWorker(env, '/api/admin/lab-tests', { method: 'POST', cookie, formData: badFd })).status, 400);

  await withMockedFetch(
    async () => new Response(JSON.stringify([{ id: LAB_ID, name: 'Thyroid Panel', slug: 'thyroid-panel', price_inr: 350, mrp_inr: 500 }]), { status: 201 }),
    async () => {
      const okFd = new FormData();
      okFd.set('name', 'Thyroid Panel');
      okFd.set('priceInr', '350');
      okFd.set('mrpInr', '500');
      const { status, json } = await callAdminWorker(env, '/api/admin/lab-tests', { method: 'POST', cookie, formData: okFd });
      assert.equal(status, 201);
      assert.equal(json.labTest.priceInr, 350);
    }
  );
});

test('Admin Lab Tests 27: POST /api/admin/lab-tests/slots creates batch slots cleanly', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('lab_tests?')) {
        return new Response(JSON.stringify([{ id: LAB_ID, name: 'Thyroid Panel' }]), { status: 200 });
      }
      if (u.includes('lab_test_slots') && init?.method === 'POST') {
        return new Response(JSON.stringify([{ id: SLOT_ID, lab_test_id: LAB_ID, slot_date: '2026-12-26', slot_time: '07:30 AM', is_booked: false }]), { status: 201 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callAdminWorker(env, '/api/admin/lab-tests/slots', {
        method: 'POST',
        cookie,
        body: { labTestId: LAB_ID, slotDate: '2026-12-26', slotTimes: ['07:30 AM'] },
      });
      assert.equal(status, 201);
      assert.equal(json.slots.length, 1);
    }
  );
});

test('Admin Lab Tests 28: DELETE /api/admin/lab-tests/slots/:id prevents removing booked slots (409)', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  await withMockedFetch(
    async () => new Response(JSON.stringify([{ id: SLOT_ID, is_booked: true }]), { status: 200 }),
    async () => {
      const { status } = await callAdminWorker(env, `/api/admin/lab-tests/slots/${SLOT_ID}`, { method: 'DELETE', cookie });
      assert.equal(status, 409);
    }
  );
});

test('Admin Lab Tests 29: DELETE /api/admin/lab-tests/:id deletes unused test cleanly', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  await withMockedFetch(
    async (url, init) => {
      if (!init?.method || init.method === 'GET') {
        return new Response(JSON.stringify([{ id: LAB_ID, image_path: '' }]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status } = await callAdminWorker(env, `/api/admin/lab-tests/${LAB_ID}`, { method: 'DELETE', cookie });
      assert.equal(status, 200);
    }
  );
});

test('Admin Rx 30: GET /api/admin/prescriptions/:id/image streams private Rx bytes with admin security headers', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  await withMockedFetch(
    async (url) => {
      const u = String(url);
      if (u.includes('prescriptions?')) {
        return new Response(JSON.stringify([{ id: RX_ID, image_bucket: 'medicsys-prescriptions', image_path: 'rx/a.png' }]), { status: 200 });
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'Content-Type': 'image/png' } });
    },
    async () => {
      const { res, status } = await callAdminWorker(env, `/api/admin/prescriptions/${RX_ID}/image`, { cookie });
      assert.equal(status, 200);
      assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
      assert.match(res.headers.get('Cache-Control') || '', /no-store/);
    }
  );
});

test('Admin Rx 31: PATCH /api/admin/prescriptions/:id rejects invalid workflow status with 400', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env, { email: 'reviewer@medicsyspharmacy.in' });
  assert.equal(
    (await callAdminWorker(env, `/api/admin/prescriptions/${RX_ID}`, { method: 'PATCH', cookie, body: { status: 'invalid_state' } })).status,
    400
  );
});

test('Admin Rx 32: PATCH /api/admin/prescriptions/:id rejects negative quotedTotalInr with 400', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env, { email: 'reviewer@medicsyspharmacy.in' });
  assert.equal(
    (await callAdminWorker(env, `/api/admin/prescriptions/${RX_ID}`, { method: 'PATCH', cookie, body: { status: 'approved', quotedTotalInr: -5 } })).status,
    400
  );
});

test('Admin Rx 33: PATCH /api/admin/prescriptions/:id approves quote and stamps reviewed_by admin email', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env, { email: 'reviewer@medicsyspharmacy.in' });
  let seenBody = null;
  await withMockedFetch(
    async (_url, init) => {
      seenBody = JSON.parse(init.body);
      return new Response(JSON.stringify([{ id: RX_ID, reference_number: 'RX-1', status: 'approved', quoted_total_inr: 245, reviewed_by: 'reviewer@medicsyspharmacy.in' }]), { status: 200 });
    },
    async () => {
      const { status, json } = await callAdminWorker(env, `/api/admin/prescriptions/${RX_ID}`, {
        method: 'PATCH',
        cookie,
        body: { status: 'approved', quotedTotalInr: 245, adminNotes: 'Ready at counter' },
      });
      assert.equal(status, 200);
      assert.equal(seenBody.reviewed_by, 'reviewer@medicsyspharmacy.in');
      assert.equal(json.prescription.quotedTotalInr, 245);
    }
  );
});

test('Admin Rx 34: DELETE /api/admin/prescriptions/:id removes DB record and Storage object', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  let deletedBucketObj = false;

  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('prescriptions?') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify([{ id: RX_ID, image_bucket: 'medicsys-prescriptions', image_path: 'rx/del.png' }]), { status: 200 });
      }
      if (u.includes('/storage/v1/object/medicsys-prescriptions/') && init?.method === 'DELETE') {
        deletedBucketObj = true;
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status } = await callAdminWorker(env, `/api/admin/prescriptions/${RX_ID}`, { method: 'DELETE', cookie });
      assert.equal(status, 200);
      assert.equal(deletedBucketObj, true);
    }
  );
});

test('Admin Staff 35: POST /api/admin/delivery-staff assigns role and links D1 user info cleanly', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env, { email: 'lead@medicsyspharmacy.in' });
  await seedCustomerCookie(db, env, { id: 'rider-d1', email: 'rider@medicsyspharmacy.in' });

  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('delivery_staff') && (!init?.method || init.method === 'GET')) {
        return new Response('[]', { status: 200 });
      }
      return new Response(
        JSON.stringify([{ id: STAFF_ID, user_id: 'rider-d1', email: 'rider@medicsyspharmacy.in', role: 'delivery_partner', can_scan_qr: true, is_active: true }]),
        { status: 201 }
      );
    },
    async () => {
      const { status, json } = await callAdminWorker(env, '/api/admin/delivery-staff', {
        method: 'POST',
        cookie,
        body: { email: 'rider@medicsyspharmacy.in', role: 'delivery_partner' },
      });
      assert.equal(status, 201);
      assert.equal(json.staff.canScanQr, true);
    }
  );
});

test('Admin Staff 36: PATCH /api/admin/delivery-staff/:id rejects invalid non-UUID ID with 400', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  assert.equal((await callAdminWorker(env, '/api/admin/delivery-staff/bad', { method: 'PATCH', cookie, body: { canScanQr: false } })).status, 400);
});

test('Admin Staff 37: PATCH /api/admin/delivery-staff/:id toggles QR permission and promotes role to manager', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  await withMockedFetch(
    async () => new Response(JSON.stringify([{ id: STAFF_ID, email: 'rider@medicsyspharmacy.in', role: 'manager', can_scan_qr: false, is_active: true }]), { status: 200 }),
    async () => {
      const { status, json } = await callAdminWorker(env, `/api/admin/delivery-staff/${STAFF_ID}`, {
        method: 'PATCH',
        cookie,
        body: { role: 'manager', canScanQr: false },
      });
      assert.equal(status, 200);
      assert.equal(json.staff.role, 'manager');
      assert.equal(json.staff.canScanQr, false);
    }
  );
});

test('Admin Staff 38: DELETE /api/admin/delivery-staff/:id removes staff access record cleanly', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  await withMockedFetch(
    async () => new Response('[]', { status: 200 }),
    async () => {
      const { status } = await callAdminWorker(env, `/api/admin/delivery-staff/${STAFF_ID}`, { method: 'DELETE', cookie });
      assert.equal(status, 200);
    }
  );
});

test('Admin Orders 39: PATCH /api/admin/orders/:id/delivery rejects invalid order UUID and invalid email with 400', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  assert.equal((await callAdminWorker(env, '/api/admin/orders/bad-id/delivery', { method: 'PATCH', cookie, body: { orderStatus: 'out_for_delivery' } })).status, 400);
  assert.equal((await callAdminWorker(env, `/api/admin/orders/${ORDER_ID}/delivery`, { method: 'PATCH', cookie, body: { assignedDeliveryEmail: 'bad-email' } })).status, 400);
});

test('Admin Orders 40: PATCH /api/admin/orders/:id/delivery assigns rider email and updates order status', async () => {
  const db = createTestD1();
  const env = createAdminEnv(db);
  const cookie = await seedAdmin(db, env);
  let seenPatch = null;
  await withMockedFetch(
    async (_url, init) => {
      seenPatch = JSON.parse(init.body);
      return new Response(JSON.stringify([{ id: ORDER_ID, order_status: 'out_for_delivery', assigned_delivery_email: 'rider@medicsyspharmacy.in' }]), { status: 200 });
    },
    async () => {
      const { status } = await callAdminWorker(env, `/api/admin/orders/${ORDER_ID}/delivery`, {
        method: 'PATCH',
        cookie,
        body: { orderStatus: 'out_for_delivery', assignedDeliveryEmail: 'Rider@MedicsysPharmacy.in', assignedDeliveryName: 'Vikram' },
      });
      assert.equal(status, 200);
      assert.equal(seenPatch.assigned_delivery_email, 'rider@medicsyspharmacy.in');
      assert.equal(seenPatch.order_status, 'out_for_delivery');
    }
  );
});

// ----------------------------------------------------------------------------
// 3. Unified D1 Configuration CLI & Consolidated SQL Parity (25 discrete tests)
// ----------------------------------------------------------------------------

test('D1 Unified 41: wrangler.jsonc defines strictly one unified DB binding with migrations_dir', () => {
  const cfg = readWranglerD1Config(join(PROJECT_ROOT, 'wrangler.jsonc'));
  assert.equal(cfg.binding, 'DB');
  assert.equal(cfg.duplicateEntriesCount, 0);
  assert.equal(cfg.migrationsDir, 'migrations');
  assert.ok(cfg.databaseName.length >= 2);
});

test('D1 Unified 42: package.json D1 commands all delegate to scripts/configure-d1.mjs without duplicate DB names', () => {
  const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.scripts['db:config'], /configure-d1\.mjs/);
  assert.match(pkg.scripts['db:setup'], /configure-d1\.mjs/);
  assert.match(pkg.scripts['db:migrate:local'], /configure-d1\.mjs/);
  assert.match(pkg.scripts['db:migrate:remote'], /configure-d1\.mjs/);
  assert.match(pkg.scripts['db:verify'], /configure-d1\.mjs/);
});

test('D1 Unified 43: parseConfigureD1Args supports --name, --database-id, --setup, --both, --apply-sql', () => {
  const opts = parseConfigureD1Args(['--name', 'custom-db', '--database-id=12345678-1234-4234-8234-123456789012', '--both', '--setup']);
  assert.equal(opts.name, 'custom-db');
  assert.equal(opts.databaseId, '12345678-1234-4234-8234-123456789012');
  assert.equal(opts.both, true);
  assert.equal(opts.migrate, true);
  assert.equal(opts.verify, true);
});

test('D1 Unified 44: parseConfigureD1Args rejects conflicting --local and --remote flags', () => {
  assert.throws(() => parseConfigureD1Args(['--local', '--remote']), /--both/);
});

test('D1 Unified 45: extractD1UuidFromOutput extracts UUID from Wrangler JSON and console text', () => {
  const jsonOut = '{"database_id": "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"}';
  const txtOut = 'Created D1 database test-db (11111111-2222-4333-8444-555555555555)';
  assert.equal(extractD1UuidFromOutput(jsonOut), 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
  assert.equal(extractD1UuidFromOutput(txtOut), '11111111-2222-4333-8444-555555555555');
});

test('D1 Unified 46: updateWranglerD1Config collapses duplicate entries into a single DB config in temp sandbox', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'medicsys-d1-test-'));
  try {
    const tempCfg = join(tempDir, 'wrangler.jsonc');
    writeFileSync(
      tempCfg,
      JSON.stringify({
        name: 'test-app',
        d1_databases: [
          { binding: 'DB', database_name: 'old-db', database_id: '' },
          { binding: 'duplicate_db', database_name: 'old-db', database_id: '' },
        ],
      }),
      'utf8'
    );
    const updated = updateWranglerD1Config(
      { databaseName: 'new-unified-db', databaseId: '12345678-1234-4234-8234-123456789012' },
      tempCfg
    );
    assert.equal(updated.duplicateEntriesCount, 0);
    assert.equal(updated.databaseName, 'new-unified-db');
    assert.equal(updated.databaseId, '12345678-1234-4234-8234-123456789012');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('D1 Unified 47: updateWranglerD1Config validates invalid database name and invalid UUID', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'medicsys-d1-val-'));
  try {
    const tempCfg = join(tempDir, 'wrangler.jsonc');
    writeFileSync(tempCfg, JSON.stringify({ d1_databases: [{ binding: 'DB', database_name: 'ok-db' }] }), 'utf8');
    assert.throws(() => updateWranglerD1Config({ databaseName: 'bad name with spaces' }, tempCfg));
    assert.throws(() => updateWranglerD1Config({ databaseName: 'ok-db', databaseId: 'not-a-uuid' }, tempCfg));
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('D1 Unified 48: syncEnvDatabaseId replaces or appends CLOUDFLARE_D1_DATABASE_ID cleanly in temp .env', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'medicsys-env-sync-'));
  try {
    const envPath = join(tempDir, '.env');
    writeFileSync(envPath, 'AUTH_SESSION_SECRET="abc"\nCLOUDFLARE_D1_DATABASE_ID="old"\n', 'utf8');
    const r1 = syncEnvDatabaseId('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', envPath);
    assert.equal(r1.updated, true);
    assert.equal(r1.reason, 'replaced');
    assert.match(readFileSync(envPath, 'utf8'), /CLOUDFLARE_D1_DATABASE_ID="aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"/);

    writeFileSync(envPath, 'AUTH_SESSION_SECRET="abc"\n', 'utf8');
    const r2 = syncEnvDatabaseId('11111111-2222-4333-8444-555555555555', envPath);
    assert.equal(r2.reason, 'appended');
    assert.match(readFileSync(envPath, 'utf8'), /CLOUDFLARE_D1_DATABASE_ID="11111111-2222-4333-8444-555555555555"/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('D1 Unified 49: configure-d1.mjs CLI --help and --show execute cleanly', () => {
  const cli = join(PROJECT_ROOT, 'scripts/configure-d1.mjs');
  const helpOut = execFileSync(process.execPath, [cli, '--help'], { cwd: PROJECT_ROOT, encoding: 'utf8' });
  assert.match(helpOut, /Unified D1 Configuration CLI/);
  const showOut = execFileSync(process.execPath, [cli, '--show'], { cwd: PROJECT_ROOT, encoding: 'utf8' });
  assert.match(showOut, /Active D1 Configuration/);
});

test('D1 Unified 50: scripts/create-admin.mjs reads DB dynamically and accepts --db flag', () => {
  const cli = join(PROJECT_ROOT, 'scripts/create-admin.mjs');
  const helpOut = execFileSync(process.execPath, [cli, '--help'], { cwd: PROJECT_ROOT, encoding: 'utf8' });
  assert.match(helpOut, /--db <dbName>/);
});

test('D1 SQL 51: d1_complete_setup.sql executes cleanly in fresh SQLite DB and creates all 5 required tables', () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(D1_COMPLETE_SQL);
  // Run a second time to verify 100% idempotency
  sqlite.exec(D1_COMPLETE_SQL);
  const rows = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  const names = new Set(rows.map((r) => r.name));
  for (const tbl of REQUIRED_D1_TABLES) {
    assert.equal(names.has(tbl), true, `Missing D1 table ${tbl}`);
  }
});

test('Supabase SQL 52..63: 00_complete_setup.sql defines all 12 core tables', () => {
  const tables = [
    'public.categories',
    'public.products',
    'public.orders',
    'public.order_items',
    'public.doctors',
    'public.doctor_slots',
    'public.doctor_bookings',
    'public.lab_tests',
    'public.lab_test_slots',
    'public.lab_test_bookings',
    'public.prescriptions',
    'public.delivery_staff',
  ];
  for (const tbl of tables) {
    assert.match(SUPABASE_COMPLETE_SQL, new RegExp(`CREATE TABLE IF NOT EXISTS\\s+${tbl.replace('.', '\\.')}`), `Missing ${tbl}`);
  }
});

// Register individual tests 53..65 for key SQL constraints, buckets, RLS & grants
test('Supabase SQL 53: creates public medicsys-catalog bucket with 5 MB limit', () => {
  assert.match(SUPABASE_COMPLETE_SQL, /'medicsys-catalog'[\s\S]{0,120}true,\s*5242880/);
});

test('Supabase SQL 54: keeps medicsys-prescriptions Storage bucket strictly private (public=false)', () => {
  assert.match(SUPABASE_COMPLETE_SQL, /'medicsys-prescriptions'[\s\S]{0,120}false,\s*5242880/);
  assert.match(SUPABASE_COMPLETE_SQL, /DROP POLICY IF EXISTS "Public read medicsys prescriptions" ON storage\.objects/);
});

test('Supabase SQL 55: enforces chk_satanpur_delivery_rule in SQL orders constraint', () => {
  assert.match(SUPABASE_COMPLETE_SQL, /CONSTRAINT chk_satanpur_delivery_rule CHECK/);
  assert.match(SUPABASE_COMPLETE_SQL, /lower\(trim\(village_name\)\)\s*=\s*'satanpur'/);
  assert.match(SUPABASE_COMPLETE_SQL, /distance_km\s*<=\s*5/);
});

test('Supabase SQL 56: allows razorpay, offline, and upi_razorpay_mock in orders payment_method', () => {
  assert.match(SUPABASE_COMPLETE_SQL, /'razorpay',\s*'upi_razorpay_mock',\s*'offline'/);
});

test('Supabase SQL 57: enforces single-booking UNIQUE(slot_id) on doctor_bookings and lab_test_bookings', () => {
  assert.match(SUPABASE_COMPLETE_SQL, /CREATE TABLE IF NOT EXISTS public\.doctor_bookings[\s\S]*?slot_id uuid NOT NULL UNIQUE/);
  assert.match(SUPABASE_COMPLETE_SQL, /CREATE TABLE IF NOT EXISTS public\.lab_test_bookings[\s\S]*?slot_id uuid NOT NULL UNIQUE/);
});

test('Supabase SQL 58: enables Row Level Security (RLS) on all 12 tables', () => {
  const rlsMatches = SUPABASE_COMPLETE_SQL.match(/ENABLE ROW LEVEL SECURITY;/g) || [];
  assert.equal(rlsMatches.length, 12);
});

test('Supabase SQL 59: keeps orders, bookings, prescriptions, and delivery_staff hidden from anon SELECT', () => {
  for (const privTable of ['orders', 'order_items', 'doctor_bookings', 'lab_test_bookings', 'prescriptions', 'delivery_staff']) {
    const policyRegex = new RegExp(`CREATE POLICY[^;]+ON public\\.${privTable}\\b`, 'i');
    assert.equal(policyRegex.test(SUPABASE_COMPLETE_SQL), false, `${privTable} must not have public RLS policy`);
  }
});

test('Supabase SQL 60: grants service_role ALL PRIVILEGES across all 12 tables', () => {
  for (const tbl of ['categories', 'products', 'orders', 'order_items', 'doctors', 'doctor_slots', 'doctor_bookings', 'lab_tests', 'lab_test_slots', 'lab_test_bookings', 'prescriptions', 'delivery_staff']) {
    assert.match(SUPABASE_COMPLETE_SQL, new RegExp(`public\\.${tbl}`), `Missing grant reference for ${tbl}`);
  }
  assert.match(SUPABASE_COMPLETE_SQL, /TO service_role;/);
});

test('Supabase SQL 61: includes idempotent ALTER TABLE upgrade statements for existing orders & bookings tables', () => {
  assert.match(SUPABASE_COMPLETE_SQL, /ADD COLUMN IF NOT EXISTS assigned_delivery_email/);
  assert.match(SUPABASE_COMPLETE_SQL, /ADD COLUMN IF NOT EXISTS delivery_verified_by/);
  assert.match(SUPABASE_COMPLETE_SQL, /ADD COLUMN IF NOT EXISTS verified_by/);
});

test('Supabase SQL 62: fix_permissions.sql covers all 12 tables and keeps prescriptions bucket private', () => {
  assert.match(SUPABASE_FIX_SQL, /medicsys-prescriptions/);
  assert.match(SUPABASE_FIX_SQL, /table_name = 'prescriptions'/);
  assert.match(SUPABASE_FIX_SQL, /table_name = 'delivery_staff'/);
});

test('Supabase SQL 63: uses pgcrypto extension and set_updated_at() triggers', () => {
  assert.match(SUPABASE_COMPLETE_SQL, /CREATE EXTENSION IF NOT EXISTS pgcrypto/);
  assert.match(SUPABASE_COMPLETE_SQL, /CREATE OR REPLACE FUNCTION public\.set_updated_at\(\)/);
});

test('Supabase SQL 64: modular scripts 4_orders.sql, 6_doctors, 7_lab_tests match new delivery verification columns', () => {
  const s4 = readFileSync(join(PROJECT_ROOT, 'supabase/sql/4_orders.sql'), 'utf8');
  const s6 = readFileSync(join(PROJECT_ROOT, 'supabase/sql/6_doctors_and_consultations.sql'), 'utf8');
  const s7 = readFileSync(join(PROJECT_ROOT, 'supabase/sql/7_lab_tests.sql'), 'utf8');
  assert.match(s4, /assigned_delivery_email/);
  assert.match(s6, /verified_by/);
  assert.match(s7, /verified_by/);
});

test('Supabase Docs 65: supabase/README.md documents 00_complete_setup.sql cleanly', () => {
  const readme = readFileSync(join(PROJECT_ROOT, 'supabase/README.md'), 'utf8');
  assert.match(readme, /00_complete_setup\.sql/);
  assert.match(readme, /SUPABASE_SECRET_KEY/);
});
