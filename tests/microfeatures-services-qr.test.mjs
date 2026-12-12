import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import worker from '../worker/index.js';
import { hashAdminSessionToken, hashPassword, hashSessionToken } from '../worker/lib/crypto.js';
import { ADMIN_SESSION_COOKIE_NAME, SESSION_COOKIE_NAME } from '../worker/lib/http.js';
import {
  buildQrScanUrl,
  createQrVerificationToken,
  generateQrSvgMarkup,
  verifyQrVerificationToken,
} from '../worker/lib/qr.js';
import { computeRazorpaySignature, createCheckoutIntegrityToken } from '../worker/lib/razorpay.js';
import {
  serializeDeliveryStaffRow,
  serializeDoctorBookingRow,
  serializeDoctorRow,
  serializeDoctorSlotRow,
  serializeLabBookingRow,
  serializeLabSlotRow,
  serializeLabTestRow,
  serializePrescriptionRow,
} from '../worker/lib/supabase.js';

const MIGRATION_0001 = readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8');
const MIGRATION_0002 = readFileSync(new URL('../migrations/0002_admin_portal.sql', import.meta.url), 'utf8');

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const DOC_SLOT_ID = '22222222-2222-4222-8222-222222222222';
const LAB_ID = '33333333-3333-4333-8333-333333333333';
const LAB_SLOT_ID = '44444444-4444-4444-8444-444444444444';
const RX_ID = '55555555-5555-4555-8555-555555555555';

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

function createServicesEnv(db, overrides = {}) {
  return {
    DB: db,
    SUPABASE_URL: 'https://demo-proj.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_demo_public_key',
    SUPABASE_SECRET_KEY: 'sb_secret_demo_secret_key',
    AUTH_SESSION_SECRET: 'unit-services-secret-0123456789abcdef',
    RAZORPAY_KEY_ID: 'rzp_test_services123',
    RAZORPAY_KEY_SECRET: 'rzp_sec_services123',
    MAILJET_API_KEY: 'mj-k',
    MAILJET_SECRET_KEY: 'mj-s',
    MAILJET_FROM_EMAIL: 'no-reply@medicsyspharmacy.in',
    ASSETS: { async fetch() { return new Response('OK', { status: 200 }); } },
    ...overrides,
  };
}

async function seedCustomerSession(db, env, { id = 'cust-1', email = 'patient@example.com' } = {}) {
  const now = new Date().toISOString();
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const pwHash = await hashPassword('CustomerPass123!');
  db.sqlite
    .prepare('INSERT OR REPLACE INTO users (id, full_name, email, phone, password_hash, email_verified, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
    .run(id, 'Patient User', email, `+9198${String(id).replace(/\D/g, '').padStart(8, '1').slice(0, 8)}`, pwHash, now, now);
  const rawToken = `raw-user-tok-${id}`;
  const tokHash = await hashSessionToken(rawToken, env);
  db.sqlite
    .prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`sess-${id}`, id, tokHash, future, now, now);
  return `${SESSION_COOKIE_NAME}=${rawToken}`;
}

async function seedAdminSession(db, env, { id = 'adm-1', email = 'admin@medicsyspharmacy.in' } = {}) {
  const now = new Date().toISOString();
  const future = new Date(Date.now() + 3600_000).toISOString();
  const pwHash = await hashPassword('AdminPass123!');
  db.sqlite
    .prepare('INSERT OR REPLACE INTO admins (id, full_name, email, password_hash, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
    .run(id, 'Super Admin', email, pwHash, 'admin', now, now);
  const rawToken = `raw-admin-tok-${id}`;
  const tokHash = await hashAdminSessionToken(rawToken, env);
  db.sqlite
    .prepare('INSERT INTO admin_sessions (id, admin_id, token_hash, expires_at, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`asess-${id}`, id, tokHash, future, now, now);
  return `${ADMIN_SESSION_COOKIE_NAME}=${rawToken}`;
}

function withMockedFetch(handler, fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = handler;
  return Promise.resolve().then(fn).finally(() => { globalThis.fetch = orig; });
}

async function callWorker(env, path, { method = 'GET', body, formData, cookie = '', headers = {} } = {}) {
  const h = new Headers(headers);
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
    return { res, status: res.status, bytes: new Uint8Array(await res.arrayBuffer()), json: null };
  }
  return { res, status: res.status, json: await res.json() };
}

// ----------------------------------------------------------------------------
// 1. QR Signing, URL Encoding, SVG Pass & Row Serializers (14 discrete tests)
// ----------------------------------------------------------------------------

test('QR 01: createQrVerificationToken emits deterministic MQR-<16hex> token', async () => {
  const env = createServicesEnv(null);
  const t1 = await createQrVerificationToken({ kind: 'order', refNumber: 'MED-101', customerName: 'Ramesh Kumar', env });
  const t2 = await createQrVerificationToken({ kind: 'order', refNumber: 'med-101', customerName: '  ramesh   kumar ', env });
  assert.match(t1, /^MQR-[0-9A-F]{16}$/);
  assert.equal(t1, t2);
});

test('QR 02: verifyQrVerificationToken accepts lowercase token and normalized name', async () => {
  const env = createServicesEnv(null);
  const token = await createQrVerificationToken({ kind: 'doctor', refNumber: 'DOC-55', customerName: 'Sita Devi', env });
  assert.equal(
    await verifyQrVerificationToken({ providedToken: token.toLowerCase(), kind: 'doctor', refNumber: 'DOC-55', customerName: 'sita  devi', env }),
    true
  );
});

test('QR 03: verifyQrVerificationToken rejects tampered customerName, refNumber, or kind', async () => {
  const env = createServicesEnv(null);
  const token = await createQrVerificationToken({ kind: 'order', refNumber: 'MED-200', customerName: 'Amit', env });
  assert.equal(await verifyQrVerificationToken({ providedToken: token, kind: 'order', refNumber: 'MED-200', customerName: 'Other', env }), false);
  assert.equal(await verifyQrVerificationToken({ providedToken: token, kind: 'order', refNumber: 'MED-201', customerName: 'Amit', env }), false);
  assert.equal(await verifyQrVerificationToken({ providedToken: token, kind: 'lab_test', refNumber: 'MED-200', customerName: 'Amit', env }), false);
});

test('QR 04: verifyQrVerificationToken accepts explicit storedToken exact match cleanly', async () => {
  const env = createServicesEnv(null);
  assert.equal(
    await verifyQrVerificationToken({ providedToken: 'MQR-STORED123456', storedToken: 'MQR-STORED123456', kind: 'order', refNumber: 'MED-1', customerName: 'X', env }),
    true
  );
});

test('QR 05: buildQrScanUrl encodes type, id, name, and token on /scan-qr', () => {
  const url = buildQrScanUrl({ origin: 'https://medicsyspharmacy.in', kind: 'lab_test', refNumber: 'LAB-77', customerName: 'Anil Kumar', token: 'MQR-ABC' });
  const parsed = new URL(url);
  assert.equal(parsed.pathname, '/scan-qr');
  assert.equal(parsed.searchParams.get('type'), 'lab_test');
  assert.equal(parsed.searchParams.get('id'), 'LAB-77');
  assert.equal(parsed.searchParams.get('name'), 'Anil Kumar');
  assert.equal(parsed.searchParams.get('token'), 'MQR-ABC');
});

test('QR 06: generateQrSvgMarkup emits valid scalable inline <svg> element', () => {
  const svg = generateQrSvgMarkup('https://medicsyspharmacy.in/scan-qr?id=MED-1');
  assert.ok(svg.startsWith('<svg'));
  assert.ok(svg.includes('</svg>'));
  assert.ok(svg.includes('<path'));
});

test('Serializer 07: serializeDoctorRow normalizes consultationFeeInr, experienceYears, and default image', () => {
  const doc = serializeDoctorRow({ id: DOC_ID, full_name: 'Dr. Roy', slug: 'dr-roy', consultation_fee_inr: '350', experience_years: 12 });
  assert.equal(doc.consultationFeeInr, 350);
  assert.equal(doc.experienceYears, 12);
  assert.equal(doc.imageUrl, '/images/doctor.png');
});

test('Serializer 08: serializeDoctorSlotRow maps date, time, and booked flag cleanly', () => {
  const dSlot = serializeDoctorSlotRow({ id: DOC_SLOT_ID, doctor_id: DOC_ID, slot_date: '2026-12-20', slot_time: '10:00 AM', is_booked: false });
  assert.equal(dSlot.slotDate, '2026-12-20');
  assert.equal(dSlot.isBooked, false);
});

test('Serializer 09: serializeDoctorBookingRow normalizes booking number and fee', () => {
  const dBook = serializeDoctorBookingRow({ id: 'b1', booking_number: 'DOC-1', doctor_id: DOC_ID, slot_id: DOC_SLOT_ID, patient_name: 'Raj', fee_inr: '350' });
  assert.equal(dBook.feeInr, 350);
  assert.equal(dBook.bookingNumber, 'DOC-1');
});

test('Serializer 10: serializeLabTestRow normalizes priceInr and mrpInr cleanly', () => {
  const testRow = serializeLabTestRow({ id: LAB_ID, name: 'CBC', slug: 'cbc', price_inr: '250', mrp_inr: '300' });
  assert.equal(testRow.priceInr, 250);
  assert.equal(testRow.mrpInr, 300);
});

test('Serializer 11: serializeLabSlotRow maps booked status and time accurately', () => {
  const lSlot = serializeLabSlotRow({ id: LAB_SLOT_ID, lab_test_id: LAB_ID, slot_date: '2026-12-21', slot_time: '08:00 AM', is_booked: true });
  assert.equal(lSlot.isBooked, true);
});

test('Serializer 12: serializeLabBookingRow converts testFeeInr, collectionFeeInr, and totalInr', () => {
  const lBook = serializeLabBookingRow({ id: 'lb1', booking_number: 'LAB-1', lab_test_id: LAB_ID, slot_id: LAB_SLOT_ID, patient_name: 'Sita', test_fee_inr: '250', collection_fee_inr: '40', total_inr: '290' });
  assert.equal(lBook.totalInr, 290);
});

test('Serializer 13: serializePrescriptionRow preserves review status and quoted total', () => {
  const rx = serializePrescriptionRow({ id: RX_ID, reference_number: 'RX-1', patient_name: 'Geeta', status: 'under_review', quoted_total_inr: 420 });
  assert.equal(rx.quotedTotalInr, 420);
  assert.equal(rx.status, 'under_review');
});

test('Serializer 14: serializeDeliveryStaffRow exposes role, active, and canScanQr booleans', () => {
  const staff = serializeDeliveryStaffRow({ id: 'st-1', email: 'staff@medicsyspharmacy.in', role: 'clinic_staff', can_scan_qr: true, is_active: true });
  assert.equal(staff.role, 'clinic_staff');
  assert.equal(staff.canScanQr, true);
});

// ----------------------------------------------------------------------------
// 2. Doctor Consultancy & Single-Booking Slot Lock (14 discrete tests)
// ----------------------------------------------------------------------------

test('Consultations 15: GET /api/consultations returns empty list cleanly when unconfigured', async () => {
  const { status, json } = await callWorker(createServicesEnv(null, { SUPABASE_URL: '', SUPABASE_SECRET_KEY: '', SUPABASE_PUBLISHABLE_KEY: '' }), '/api/consultations');
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  assert.deepEqual(json.doctors, []);
});

test('Consultations 16: GET /api/consultations loads active doctors and open slots arrays', async () => {
  const env = createServicesEnv(null);
  await withMockedFetch(
    async (url) => {
      const u = String(url);
      if (u.includes('doctors?')) {
        return new Response(JSON.stringify([{ id: DOC_ID, full_name: 'Dr. Sharma', slug: 'dr-sharma', consultation_fee_inr: 400, is_active: true }]), { status: 200 });
      }
      if (u.includes('doctor_slots?')) {
        return new Response(JSON.stringify([{ id: DOC_SLOT_ID, doctor_id: DOC_ID, slot_date: '2026-12-20', slot_time: '10:30 AM', is_booked: false }]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/consultations');
      assert.equal(status, 200);
      assert.equal(json.doctors.length, 1);
      assert.equal(json.slots.length, 1);
      assert.equal(json.slots[0].doctorId, DOC_ID);
    }
  );
});

test('Consultations 17: GET /api/consultations handles missing Supabase table (42P01) gracefully', async () => {
  const env = createServicesEnv(null);
  await withMockedFetch(
    async () => new Response(JSON.stringify({ code: '42P01', message: 'relation "doctors" does not exist' }), { status: 404 }),
    async () => {
      const { status, json } = await callWorker(env, '/api/consultations');
      assert.equal(status, 200);
      assert.equal(json.tablesReady, false);
    }
  );
});

test('Consultations 18: rejects booking with invalid doctorId / slotId UUID with 400', async () => {
  const { status } = await callWorker(createServicesEnv(null), '/api/consultations/book', {
    method: 'POST',
    body: { doctorId: 'bad', slotId: 'bad', patientName: 'Raju', patientPhone: '9876543210', paymentMethod: 'offline' },
  });
  assert.equal(status, 400);
});

test('Consultations 19: rejects booking when slot is already flagged is_booked=true (409 Conflict)', async () => {
  const env = createServicesEnv(null);
  await withMockedFetch(
    async (url) => {
      const u = String(url);
      if (u.includes('doctors?')) {
        return new Response(JSON.stringify([{ id: DOC_ID, full_name: 'Dr. Sharma', slug: 'dr-sharma', consultation_fee_inr: 400, is_active: true }]), { status: 200 });
      }
      if (u.includes('doctor_slots?')) {
        return new Response(JSON.stringify([{ id: DOC_SLOT_ID, doctor_id: DOC_ID, slot_date: '2026-12-20', slot_time: '10:30 AM', is_booked: true }]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/consultations/book', {
        method: 'POST',
        body: { doctorId: DOC_ID, slotId: DOC_SLOT_ID, patientName: 'Raju', patientPhone: '9876543210', consultationMode: 'clinic', paymentMethod: 'offline' },
      });
      assert.equal(status, 409);
      assert.match(json.error, /already booked/i);
    }
  );
});

test('Consultations 20: rejects concurrent double-booking if atomic PATCH &is_booked=eq.false updates 0 rows (409)', async () => {
  const env = createServicesEnv(null);
  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('doctors?')) {
        return new Response(JSON.stringify([{ id: DOC_ID, full_name: 'Dr. Sharma', slug: 'dr-sharma', consultation_fee_inr: 400, is_active: true }]), { status: 200 });
      }
      if (u.includes('doctor_slots?') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify([{ id: DOC_SLOT_ID, doctor_id: DOC_ID, slot_date: '2026-12-20', slot_time: '10:30 AM', is_booked: false }]), { status: 200 });
      }
      if (u.includes('doctor_slots?') && init?.method === 'PATCH') {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/consultations/book', {
        method: 'POST',
        body: { doctorId: DOC_ID, slotId: DOC_SLOT_ID, patientName: 'Raju', patientPhone: '9876543210', consultationMode: 'online', paymentMethod: 'offline' },
      });
      assert.equal(status, 409);
      assert.match(json.error, /just booked/i);
    }
  );
});

test('Consultations 21: rolls back doctor_slots.is_booked=false cleanly if doctor_bookings insert fails', async () => {
  const env = createServicesEnv(null);
  let rolledBack = false;
  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('doctors?')) {
        return new Response(JSON.stringify([{ id: DOC_ID, full_name: 'Dr. Sharma', slug: 'dr-sharma', consultation_fee_inr: 400, is_active: true }]), { status: 200 });
      }
      if (u.includes('doctor_slots?') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify([{ id: DOC_SLOT_ID, doctor_id: DOC_ID, slot_date: '2026-12-20', slot_time: '10:30 AM', is_booked: false }]), { status: 200 });
      }
      if (u.includes('doctor_slots?') && init?.method === 'PATCH') {
        if (JSON.parse(init.body).is_booked === false) rolledBack = true;
        return new Response(JSON.stringify([{ id: DOC_SLOT_ID }]), { status: 200 });
      }
      if (u.endsWith('/doctor_bookings') && init?.method === 'POST') {
        return new Response(JSON.stringify({ message: 'DB constraint error' }), { status: 409 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status } = await callWorker(env, '/api/consultations/book', {
        method: 'POST',
        body: { doctorId: DOC_ID, slotId: DOC_SLOT_ID, patientName: 'Raju', patientPhone: '9876543210', consultationMode: 'clinic', paymentMethod: 'offline' },
      });
      assert.equal(status >= 400, true);
      assert.equal(rolledBack, true);
    }
  );
});

test('Consultations 22: rejects out-of-range patientAge (<0 or >120) with 400', async () => {
  const { status } = await callWorker(createServicesEnv(null), '/api/consultations/book', {
    method: 'POST',
    body: { doctorId: DOC_ID, slotId: DOC_SLOT_ID, patientName: 'Raju', patientPhone: '9876543210', patientAge: 150, paymentMethod: 'offline' },
  });
  assert.equal(status, 400);
});

test('Consultations 23: defaults unrecognized consultationMode safely to clinic mode', async () => {
  const env = createServicesEnv(null);
  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('doctors?')) {
        return new Response(JSON.stringify([{ id: DOC_ID, full_name: 'Dr. Sharma', slug: 'dr-sharma', consultation_fee_inr: 300, is_active: true }]), { status: 200 });
      }
      if (u.includes('doctor_slots?') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify([{ id: DOC_SLOT_ID, doctor_id: DOC_ID, slot_date: '2026-12-20', slot_time: '11:00 AM', is_booked: false }]), { status: 200 });
      }
      if (u.includes('doctor_slots?') && init?.method === 'PATCH') {
        return new Response(JSON.stringify([{ id: DOC_SLOT_ID, is_booked: true }]), { status: 200 });
      }
      if (u.endsWith('/doctor_bookings')) {
        return new Response(JSON.stringify([{ id: 'docb-mode', booking_number: 'DOC-MODE' }]), { status: 201 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/consultations/book', {
        method: 'POST',
        body: { doctorId: DOC_ID, slotId: DOC_SLOT_ID, patientName: 'Raju', patientPhone: '9876543210', consultationMode: 'home', paymentMethod: 'offline' },
      });
      assert.equal(status, 201);
      assert.equal(json.booking.consultationMode, 'clinic');
    }
  );
});

test('Consultations 24: initiates Razorpay order for consultation fee in exact paise', async () => {
  const env = createServicesEnv(null);
  let razorpayPaise = 0;
  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('doctors?')) {
        return new Response(JSON.stringify([{ id: DOC_ID, full_name: 'Dr. Sharma', slug: 'dr-sharma', consultation_fee_inr: 350, is_active: true }]), { status: 200 });
      }
      if (u.includes('doctor_slots?')) {
        return new Response(JSON.stringify([{ id: DOC_SLOT_ID, doctor_id: DOC_ID, slot_date: '2026-12-20', slot_time: '10:30 AM', is_booked: false }]), { status: 200 });
      }
      if (u.includes('razorpay.com/v1/orders')) {
        razorpayPaise = JSON.parse(init.body).amount;
        return new Response(JSON.stringify({ id: 'order_doc_350', amount: razorpayPaise, currency: 'INR' }), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/consultations/razorpay/order', {
        method: 'POST',
        body: { doctorId: DOC_ID, slotId: DOC_SLOT_ID, patientName: 'Raju', patientPhone: '9876543210', consultationMode: 'online' },
      });
      assert.equal(status, 201);
      assert.equal(razorpayPaise, 35000);
      assert.ok(json.checkoutToken);
    }
  );
});

test('Consultations 25: books verified Razorpay consultation, generates QR token, and emails invoice', async () => {
  const env = createServicesEnv(null);
  const sig = await computeRazorpaySignature({ orderId: 'order_doc_ok', paymentId: 'pay_doc_ok', keySecret: env.RAZORPAY_KEY_SECRET });
  const token = await createCheckoutIntegrityToken({ razorpayOrderId: 'order_doc_ok', amountPaise: 35000, orderNumber: 'DOC-TEST1', secret: env.AUTH_SESSION_SECRET });
  let emailed = false;
  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('doctors?')) {
        return new Response(JSON.stringify([{ id: DOC_ID, full_name: 'Dr. Sharma', slug: 'dr-sharma', consultation_fee_inr: 350, is_active: true }]), { status: 200 });
      }
      if (u.includes('doctor_slots?') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify([{ id: DOC_SLOT_ID, doctor_id: DOC_ID, slot_date: '2026-12-20', slot_time: '10:30 AM', is_booked: false }]), { status: 200 });
      }
      if (u.includes('doctor_slots?') && init?.method === 'PATCH') {
        return new Response(JSON.stringify([{ id: DOC_SLOT_ID, is_booked: true }]), { status: 200 });
      }
      if (u.endsWith('/doctor_bookings')) {
        return new Response(JSON.stringify([{ id: 'docb-1', booking_number: 'DOC-TEST1', slot_id: DOC_SLOT_ID }]), { status: 201 });
      }
      if (u.includes('mailjet')) {
        emailed = true;
        return new Response(JSON.stringify({ Messages: [{ Status: 'success' }] }), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/consultations/book', {
        method: 'POST',
        body: {
          doctorId: DOC_ID,
          slotId: DOC_SLOT_ID,
          patientName: 'Raju',
          patientPhone: '9876543210',
          patientEmail: 'raju@example.com',
          consultationMode: 'online',
          paymentMethod: 'razorpay',
          razorpayOrderId: 'order_doc_ok',
          razorpayPaymentId: 'pay_doc_ok',
          razorpaySignature: sig,
          checkoutToken: token,
        },
      });
      assert.equal(status, 201);
      assert.ok(json.booking.qrToken.startsWith('MQR-'));
      assert.equal(emailed, true);
      assert.equal(json.emailNotification.sent, true);
    }
  );
});

test('Consultations 26: rejects tampered Razorpay amount via checkoutToken on consultation book', async () => {
  const env = createServicesEnv(null);
  const sig = await computeRazorpaySignature({ orderId: 'order_bad_amt', paymentId: 'pay_bad_amt', keySecret: env.RAZORPAY_KEY_SECRET });
  const token = await createCheckoutIntegrityToken({ razorpayOrderId: 'order_bad_amt', amountPaise: 10000, orderNumber: 'DOC-BAD', secret: env.AUTH_SESSION_SECRET });
  await withMockedFetch(
    async (url) => {
      const u = String(url);
      if (u.includes('doctors?')) {
        return new Response(JSON.stringify([{ id: DOC_ID, full_name: 'Dr. Sharma', slug: 'dr-sharma', consultation_fee_inr: 350, is_active: true }]), { status: 200 });
      }
      if (u.includes('doctor_slots?')) {
        return new Response(JSON.stringify([{ id: DOC_SLOT_ID, doctor_id: DOC_ID, slot_date: '2026-12-20', slot_time: '10:30 AM', is_booked: false }]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status } = await callWorker(env, '/api/consultations/book', {
        method: 'POST',
        body: {
          doctorId: DOC_ID,
          slotId: DOC_SLOT_ID,
          patientName: 'Raju',
          patientPhone: '9876543210',
          consultationMode: 'clinic',
          paymentMethod: 'razorpay',
          razorpayOrderId: 'order_bad_amt',
          razorpayPaymentId: 'pay_bad_amt',
          razorpaySignature: sig,
          checkoutToken: token,
        },
      });
      assert.equal(status, 400);
    }
  );
});

test('Consultations 27: returns 404 when doctor or slot is missing in Supabase', async () => {
  const env = createServicesEnv(null);
  await withMockedFetch(
    async () => new Response('[]', { status: 200 }),
    async () => {
      const { status } = await callWorker(env, '/api/consultations/book', {
        method: 'POST',
        body: { doctorId: DOC_ID, slotId: DOC_SLOT_ID, patientName: 'Raju', patientPhone: '9876543210', consultationMode: 'clinic', paymentMethod: 'offline' },
      });
      assert.equal(status, 404);
    }
  );
});

test('Consultations 28: creates Pay-at-Clinic consultation with paymentStatus=pending', async () => {
  const env = createServicesEnv(null);
  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('doctors?')) {
        return new Response(JSON.stringify([{ id: DOC_ID, full_name: 'Dr. Sharma', slug: 'dr-sharma', consultation_fee_inr: 300, is_active: true }]), { status: 200 });
      }
      if (u.includes('doctor_slots?') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify([{ id: DOC_SLOT_ID, doctor_id: DOC_ID, slot_date: '2026-12-20', slot_time: '11:00 AM', is_booked: false }]), { status: 200 });
      }
      if (u.includes('doctor_slots?') && init?.method === 'PATCH') {
        return new Response(JSON.stringify([{ id: DOC_SLOT_ID, is_booked: true }]), { status: 200 });
      }
      if (u.endsWith('/doctor_bookings')) {
        return new Response(JSON.stringify([{ id: 'docb-off', booking_number: 'DOC-OFF' }]), { status: 201 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/consultations/book', {
        method: 'POST',
        body: { doctorId: DOC_ID, slotId: DOC_SLOT_ID, patientName: 'Raju', patientPhone: '9876543210', consultationMode: 'clinic', paymentMethod: 'offline' },
      });
      assert.equal(status, 201);
      assert.equal(json.booking.paymentStatus, 'pending');
    }
  );
});

// ----------------------------------------------------------------------------
// 3. Diagnostic Lab Tests & Home Collection (11 discrete tests)
// ----------------------------------------------------------------------------

test('Lab Tests 29: GET /api/lab-tests returns tests and open slots from Supabase', async () => {
  const env = createServicesEnv(null);
  await withMockedFetch(
    async (url) => {
      const u = String(url);
      if (u.includes('lab_tests?')) {
        return new Response(JSON.stringify([{ id: LAB_ID, name: 'Lipid Profile', slug: 'lipid-profile', price_inr: 450, mrp_inr: 600, is_active: true }]), { status: 200 });
      }
      if (u.includes('lab_test_slots?')) {
        return new Response(JSON.stringify([{ id: LAB_SLOT_ID, lab_test_id: LAB_ID, slot_date: '2026-12-21', slot_time: '08:00 AM', is_booked: false }]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/lab-tests');
      assert.equal(status, 200);
      assert.equal(json.labTests.length, 1);
      assert.equal(json.slots.length, 1);
      assert.equal(json.slots[0].labTestId, LAB_ID);
    }
  );
});

test('Lab Tests 30: rejects home collection outside Satanpur village with 400', async () => {
  const { status } = await callWorker(createServicesEnv(null), '/api/lab-tests/razorpay/order', {
    method: 'POST',
    body: { labTestId: LAB_ID, slotId: LAB_SLOT_ID, patientName: 'Sita', patientPhone: '9876543210', collectionMode: 'home_collection', villageName: 'Dalsinghsarai', addressLine: 'Main Bazar Road', distanceKm: 2 },
  });
  assert.equal(status, 400);
});

test('Lab Tests 31: rejects home collection when address is shorter than 5 chars', async () => {
  const { status } = await callWorker(createServicesEnv(null), '/api/lab-tests/razorpay/order', {
    method: 'POST',
    body: { labTestId: LAB_ID, slotId: LAB_SLOT_ID, patientName: 'Sita', patientPhone: '9876543210', collectionMode: 'home_collection', villageName: 'Satanpur', addressLine: 'Rd', distanceKm: 2 },
  });
  assert.equal(status, 400);
});

test('Lab Tests 32: rejects home collection with zero or negative distance', async () => {
  const { status } = await callWorker(createServicesEnv(null), '/api/lab-tests/razorpay/order', {
    method: 'POST',
    body: { labTestId: LAB_ID, slotId: LAB_SLOT_ID, patientName: 'Sita', patientPhone: '9876543210', collectionMode: 'home_collection', villageName: 'Satanpur', addressLine: 'Ward 2 Satanpur', distanceKm: 0 },
  });
  assert.equal(status, 400);
});

test('Lab Tests 33: rejects home collection beyond 5 km boundary (5.1 km)', async () => {
  const { status } = await callWorker(createServicesEnv(null), '/api/lab-tests/razorpay/order', {
    method: 'POST',
    body: { labTestId: LAB_ID, slotId: LAB_SLOT_ID, patientName: 'Sita', patientPhone: '9876543210', collectionMode: 'home_collection', villageName: 'Satanpur', addressLine: 'Ward 2 Satanpur', distanceKm: 5.1 },
  });
  assert.equal(status, 400);
});

test('Lab Tests 34: computes lab home collection fee at Rs 20/km in Razorpay order (450 + 3*20 = 510)', async () => {
  const env = createServicesEnv(null);
  let paise = 0;
  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('lab_tests?')) {
        return new Response(JSON.stringify([{ id: LAB_ID, name: 'Lipid Profile', slug: 'lipid-profile', price_inr: 450, mrp_inr: 600, is_active: true }]), { status: 200 });
      }
      if (u.includes('lab_test_slots?')) {
        return new Response(JSON.stringify([{ id: LAB_SLOT_ID, lab_test_id: LAB_ID, slot_date: '2026-12-21', slot_time: '08:00 AM', is_booked: false }]), { status: 200 });
      }
      if (u.includes('razorpay.com/v1/orders')) {
        paise = JSON.parse(init.body).amount;
        return new Response(JSON.stringify({ id: 'order_lab_510', amount: paise, currency: 'INR' }), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/lab-tests/razorpay/order', {
        method: 'POST',
        body: {
          labTestId: LAB_ID,
          slotId: LAB_SLOT_ID,
          patientName: 'Sita',
          patientPhone: '9876543210',
          collectionMode: 'home_collection',
          villageName: 'Satanpur',
          addressLine: 'Ward 4 Near School',
          distanceKm: 3,
        },
      });
      assert.equal(status, 201);
      assert.equal(paise, 51000);
      assert.equal(json.totalInr, 510);
    }
  );
});

test('Lab Tests 35: rejects already-booked lab slot with 409 Conflict', async () => {
  const env = createServicesEnv(null);
  await withMockedFetch(
    async (url) => {
      if (String(url).includes('lab_tests?')) {
        return new Response(JSON.stringify([{ id: LAB_ID, name: 'CBC', slug: 'cbc', price_inr: 250, mrp_inr: 300, is_active: true }]), { status: 200 });
      }
      if (String(url).includes('lab_test_slots?')) {
        return new Response(JSON.stringify([{ id: LAB_SLOT_ID, lab_test_id: LAB_ID, slot_date: '2026-12-21', slot_time: '08:00 AM', is_booked: true }]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status } = await callWorker(env, '/api/lab-tests/book', {
        method: 'POST',
        body: { labTestId: LAB_ID, slotId: LAB_SLOT_ID, patientName: 'Sita', patientPhone: '9876543210', collectionMode: 'lab_visit', paymentMethod: 'offline' },
      });
      assert.equal(status, 409);
    }
  );
});

test('Lab Tests 36: rolls back lab_test_slots.is_booked=false cleanly if lab_test_bookings insert fails', async () => {
  const env = createServicesEnv(null);
  let rolledBack = false;
  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('lab_tests?')) {
        return new Response(JSON.stringify([{ id: LAB_ID, name: 'CBC', slug: 'cbc', price_inr: 250, mrp_inr: 300, is_active: true }]), { status: 200 });
      }
      if (u.includes('lab_test_slots?') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify([{ id: LAB_SLOT_ID, lab_test_id: LAB_ID, slot_date: '2026-12-21', slot_time: '08:00 AM', is_booked: false }]), { status: 200 });
      }
      if (u.includes('lab_test_slots?') && init?.method === 'PATCH') {
        if (JSON.parse(init.body).is_booked === false) rolledBack = true;
        return new Response(JSON.stringify([{ id: LAB_SLOT_ID }]), { status: 200 });
      }
      if (u.endsWith('/lab_test_bookings')) {
        return new Response(JSON.stringify({ message: 'Insert failed' }), { status: 500 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status } = await callWorker(env, '/api/lab-tests/book', {
        method: 'POST',
        body: { labTestId: LAB_ID, slotId: LAB_SLOT_ID, patientName: 'Sita', patientPhone: '9876543210', collectionMode: 'lab_visit', paymentMethod: 'offline' },
      });
      assert.equal(status >= 400, true);
      assert.equal(rolledBack, true);
    }
  );
});

test('Lab Tests 37: defaults unrecognized collectionMode safely to lab_visit with Rs 0 collection fee', async () => {
  const env = createServicesEnv(null);
  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('lab_tests?')) {
        return new Response(JSON.stringify([{ id: LAB_ID, name: 'CBC', slug: 'cbc', price_inr: 250, mrp_inr: 300, is_active: true }]), { status: 200 });
      }
      if (u.includes('lab_test_slots?') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify([{ id: LAB_SLOT_ID, lab_test_id: LAB_ID, slot_date: '2026-12-21', slot_time: '08:00 AM', is_booked: false }]), { status: 200 });
      }
      if (u.includes('lab_test_slots?') && init?.method === 'PATCH') {
        return new Response(JSON.stringify([{ id: LAB_SLOT_ID, is_booked: true }]), { status: 200 });
      }
      if (u.endsWith('/lab_test_bookings')) {
        return new Response(JSON.stringify([{ id: 'lb-mode', booking_number: 'LAB-MODE' }]), { status: 201 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/lab-tests/book', {
        method: 'POST',
        body: { labTestId: LAB_ID, slotId: LAB_SLOT_ID, patientName: 'Sita', patientPhone: '9876543210', collectionMode: 'other_mode', paymentMethod: 'offline' },
      });
      assert.equal(status, 201);
      assert.equal(json.booking.collectionMode, 'lab_visit');
      assert.equal(json.booking.collectionFeeInr, 0);
    }
  );
});

test('Lab Tests 38: completes verified Razorpay lab_visit booking with QR pass and Mailjet invoice', async () => {
  const env = createServicesEnv(null);
  const sig = await computeRazorpaySignature({ orderId: 'order_lab_ok', paymentId: 'pay_lab_ok', keySecret: env.RAZORPAY_KEY_SECRET });
  const token = await createCheckoutIntegrityToken({ razorpayOrderId: 'order_lab_ok', amountPaise: 25000, orderNumber: 'LAB-OK1', secret: env.AUTH_SESSION_SECRET });
  let emailSent = false;

  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('lab_tests?')) {
        return new Response(JSON.stringify([{ id: LAB_ID, name: 'CBC', slug: 'cbc', price_inr: 250, mrp_inr: 300, is_active: true }]), { status: 200 });
      }
      if (u.includes('lab_test_slots?') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify([{ id: LAB_SLOT_ID, lab_test_id: LAB_ID, slot_date: '2026-12-21', slot_time: '08:00 AM', is_booked: false }]), { status: 200 });
      }
      if (u.includes('lab_test_slots?') && init?.method === 'PATCH') {
        return new Response(JSON.stringify([{ id: LAB_SLOT_ID, is_booked: true }]), { status: 200 });
      }
      if (u.endsWith('/lab_test_bookings')) {
        return new Response(JSON.stringify([{ id: 'lb-ok', booking_number: 'LAB-OK1' }]), { status: 201 });
      }
      if (u.includes('mailjet')) {
        emailSent = true;
        return new Response(JSON.stringify({ Messages: [{ Status: 'success' }] }), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/lab-tests/book', {
        method: 'POST',
        body: {
          labTestId: LAB_ID,
          slotId: LAB_SLOT_ID,
          patientName: 'Sita',
          patientPhone: '9876543210',
          patientEmail: 'sita@example.com',
          collectionMode: 'lab_visit',
          paymentMethod: 'razorpay',
          razorpayOrderId: 'order_lab_ok',
          razorpayPaymentId: 'pay_lab_ok',
          razorpaySignature: sig,
          checkoutToken: token,
        },
      });
      assert.equal(status, 201);
      assert.equal(json.booking.collectionFeeInr, 0);
      assert.equal(json.booking.totalInr, 250);
      assert.ok(json.booking.qrToken.startsWith('MQR-'));
      assert.equal(emailSent, true);
    }
  );
});

test('Lab Tests 39: rejects unknown labTestId/slotId with 404 before initiating Razorpay', async () => {
  const env = createServicesEnv(null);
  await withMockedFetch(
    async () => new Response('[]', { status: 200 }),
    async () => {
      const { status } = await callWorker(env, '/api/lab-tests/razorpay/order', {
        method: 'POST',
        body: { labTestId: LAB_ID, slotId: LAB_SLOT_ID, patientName: 'Sita', patientPhone: '9876543210', collectionMode: 'lab_visit' },
      });
      assert.equal(status, 404);
    }
  );
});

// ----------------------------------------------------------------------------
// 4. Prescriptions Upload & Private Image Access (11 discrete tests)
// ----------------------------------------------------------------------------

test('Prescriptions 40: rejects non-multipart JSON submit on POST /api/prescriptions', async () => {
  const { status } = await callWorker(createServicesEnv(null), '/api/prescriptions', { method: 'POST', body: { patientName: 'Geeta' } });
  assert.equal(status, 400);
});

test('Prescriptions 41: rejects multipart submission without an attached prescription image', async () => {
  const fd = new FormData();
  fd.set('patientName', 'Geeta Devi');
  fd.set('patientPhone', '9876543210');
  const { status } = await callWorker(createServicesEnv(null), '/api/prescriptions', { method: 'POST', formData: fd });
  assert.equal(status, 400);
});

test('Prescriptions 42: rejects Rx delivery outside Satanpur village with 400', async () => {
  const fd = new FormData();
  fd.set('patientName', 'Geeta Devi');
  fd.set('patientPhone', '9876543210');
  fd.set('fulfillmentType', 'delivery');
  fd.set('villageName', 'Patna');
  fd.set('addressLine', 'Main Bazaar Ward 4');
  fd.set('distanceKm', '2');
  fd.set('prescriptionImage', new File(['img-bytes'], 'rx.png', { type: 'image/png' }));
  const { status } = await callWorker(createServicesEnv(null), '/api/prescriptions', { method: 'POST', formData: fd });
  assert.equal(status, 400);
});

test('Prescriptions 43: rejects Rx delivery distance exceeding 5 km with 400', async () => {
  const fd = new FormData();
  fd.set('patientName', 'Geeta Devi');
  fd.set('patientPhone', '9876543210');
  fd.set('fulfillmentType', 'delivery');
  fd.set('villageName', 'Satanpur');
  fd.set('addressLine', 'Main Bazaar Ward 4');
  fd.set('distanceKm', '6.5');
  fd.set('prescriptionImage', new File(['img-bytes'], 'rx.png', { type: 'image/png' }));
  const { status } = await callWorker(createServicesEnv(null), '/api/prescriptions', { method: 'POST', formData: fd });
  assert.equal(status, 400);
});

test('Prescriptions 44: uploads Rx image to private medicsys-prescriptions bucket and stores metadata', async () => {
  const db = createTestD1();
  const env = createServicesEnv(db);
  const cookie = await seedCustomerSession(db, env, { id: 'rx-user', email: 'rxuser@example.com' });
  let uploadUrl = '';

  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('/storage/v1/object/medicsys-prescriptions/')) {
        uploadUrl = u;
        return new Response(JSON.stringify({ Key: 'medicsys-prescriptions/rx/test.png' }), { status: 200 });
      }
      if (u.endsWith('/prescriptions') && init?.method === 'POST') {
        return new Response(JSON.stringify([{ id: RX_ID, reference_number: 'RX-101', user_id: 'rx-user', image_bucket: 'medicsys-prescriptions', image_path: 'prescriptions/rx-101.png' }]), { status: 201 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const fd = new FormData();
      fd.set('patientName', 'Geeta Devi');
      fd.set('patientPhone', '9876543210');
      fd.set('patientEmail', 'rxuser@example.com');
      fd.set('prescriptionImage', new File([new Uint8Array([137, 80, 78, 71])], 'rx.png', { type: 'image/png' }));

      const { status, json } = await callWorker(env, '/api/prescriptions', { method: 'POST', formData: fd, cookie });
      assert.equal(status, 201);
      assert.ok(uploadUrl.includes('/medicsys-prescriptions/'));
      assert.equal(json.prescription.imageBucket, 'medicsys-prescriptions');
    }
  );
});

test('Prescriptions 45: rejects unsupported MIME types like text/plain on prescription upload', async () => {
  const fd = new FormData();
  fd.set('patientName', 'Geeta Devi');
  fd.set('patientPhone', '9876543210');
  fd.set('prescriptionImage', new File(['bad'], 'evil.txt', { type: 'text/plain' }));
  const { status } = await callWorker(createServicesEnv(createTestD1()), '/api/prescriptions', { method: 'POST', formData: fd });
  assert.equal(status, 400);
});

test('Prescriptions 46: GET /api/prescriptions/my requires customer login (401)', async () => {
  const { status } = await callWorker(createServicesEnv(createTestD1()), '/api/prescriptions/my');
  assert.equal(status, 401);
});

test('Prescriptions 47: GET /api/prescriptions/my scopes query to signed-in user ID and email', async () => {
  const db = createTestD1();
  const env = createServicesEnv(db);
  const cookie = await seedCustomerSession(db, env, { id: 'rx-u1', email: 'rx1@example.com' });
  await withMockedFetch(
    async (url) => {
      assert.match(String(url), /user_id\.eq\.rx-u1/);
      return new Response(JSON.stringify([{ id: RX_ID, reference_number: 'RX-1', patient_name: 'Geeta', status: 'submitted' }]), { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/prescriptions/my', { cookie });
      assert.equal(status, 200);
      assert.equal(json.prescriptions.length, 1);
    }
  );
});

test('Prescriptions 48: GET /api/prescriptions/:id/image rejects unauthenticated request (401)', async () => {
  const { status } = await callWorker(createServicesEnv(createTestD1()), `/api/prescriptions/${RX_ID}/image`);
  assert.equal(status, 401);
});

test('Prescriptions 49: GET /api/prescriptions/:id/image blocks unrelated logged-in customer with 403', async () => {
  const db = createTestD1();
  const env = createServicesEnv(db);
  const cookie = await seedCustomerSession(db, env, { id: 'intruder-1', email: 'intruder@example.com' });
  await withMockedFetch(
    async () => new Response(JSON.stringify([{ id: RX_ID, user_id: 'owner-1', patient_email: 'owner@example.com', image_bucket: 'medicsys-prescriptions', image_path: 'rx/1.png' }]), { status: 200 }),
    async () => {
      const { status } = await callWorker(env, `/api/prescriptions/${RX_ID}/image`, { cookie });
      assert.equal(status, 403);
    }
  );
});

test('Prescriptions 50: streams private Rx image with no-store & nosniff headers for owner and rejects bad UUID', async () => {
  const db = createTestD1();
  const env = createServicesEnv(db);
  const cookie = await seedCustomerSession(db, env, { id: 'owner-1', email: 'owner@example.com' });
  assert.equal((await callWorker(env, '/api/prescriptions/not-a-uuid/image', { cookie })).status, 400);

  await withMockedFetch(
    async (url) => {
      const u = String(url);
      if (u.includes('prescriptions?')) {
        return new Response(JSON.stringify([{ id: RX_ID, user_id: 'owner-1', patient_email: 'owner@example.com', image_bucket: 'medicsys-prescriptions', image_path: 'rx/1.webp' }]), { status: 200 });
      }
      if (u.includes('/storage/v1/object/medicsys-prescriptions/')) {
        return new Response(new Uint8Array([82, 73, 70, 70]), { status: 200, headers: { 'Content-Type': 'image/webp' } });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { res, status, bytes } = await callWorker(env, `/api/prescriptions/${RX_ID}/image`, { cookie });
      assert.equal(status, 200);
      assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
      assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
      assert.equal(bytes.length, 4);
    }
  );
});

// ----------------------------------------------------------------------------
// 5. Delivery Staff RBAC & /api/qr/* Scanner (15 discrete tests)
// ----------------------------------------------------------------------------

test('QR Auth 51: blocks anonymous callers from GET /api/qr/deliveries with 401', async () => {
  assert.equal((await callWorker(createServicesEnv(createTestD1()), '/api/qr/deliveries')).status, 401);
});

test('QR Auth 52: blocks anonymous callers from POST /api/qr/lookup with 401', async () => {
  assert.equal((await callWorker(createServicesEnv(createTestD1()), '/api/qr/lookup', { method: 'POST', body: { refNumber: 'MED-1', name: 'A' } })).status, 401);
});

test('QR Auth 53: blocks anonymous callers from POST /api/qr/complete with 401', async () => {
  assert.equal((await callWorker(createServicesEnv(createTestD1()), '/api/qr/complete', { method: 'POST', body: { refNumber: 'MED-1', name: 'A' } })).status, 401);
});

test('QR RBAC 54: blocks signed-in regular customer not listed in delivery_staff with 403', async () => {
  const db = createTestD1();
  const env = createServicesEnv(db);
  const cookie = await seedCustomerSession(db, env, { id: 'plain-user', email: 'plain@example.com' });
  await withMockedFetch(
    async () => new Response('[]', { status: 200 }),
    async () => {
      const res = await callWorker(env, '/api/qr/deliveries', { cookie });
      assert.equal(res.status, 403);
    }
  );
});

test('QR RBAC 55: blocks staff query when Supabase filters out can_scan_qr=false / inactive rows (403)', async () => {
  const db = createTestD1();
  const env = createServicesEnv(db);
  const cookie = await seedCustomerSession(db, env, { id: 'disabled-staff', email: 'off@medicsyspharmacy.in' });
  await withMockedFetch(
    async (url) => {
      assert.match(String(url), /can_scan_qr=eq\.true/);
      return new Response('[]', { status: 200 });
    },
    async () => {
      const res = await callWorker(env, '/api/qr/lookup', { method: 'POST', body: { refNumber: 'MED-1', name: 'A' }, cookie });
      assert.equal(res.status, 403);
    }
  );
});

test('QR RBAC 56: allows active delivery staff with can_scan_qr=true on /api/qr/deliveries', async () => {
  const db = createTestD1();
  const env = createServicesEnv(db);
  const cookie = await seedCustomerSession(db, env, { id: 'rider-1', email: 'rider@medicsyspharmacy.in' });
  await withMockedFetch(
    async (url) => {
      const u = String(url);
      if (u.includes('delivery_staff')) {
        return new Response(JSON.stringify([{ id: 'ds1', email: 'rider@medicsyspharmacy.in', full_name: 'Vikram Rider', role: 'delivery_partner', can_scan_qr: true, is_active: true }]), { status: 200 });
      }
      if (u.includes('orders?')) {
        return new Response(
          JSON.stringify([
            { id: 'o1', order_number: 'MED-1', customer_name: 'Asha', assigned_delivery_email: 'rider@medicsyspharmacy.in', distance_km: 2, total_inr: 200 },
            { id: 'o2', order_number: 'MED-2', customer_name: 'Ravi', assigned_delivery_email: 'other@medicsyspharmacy.in', distance_km: 3, total_inr: 300 },
            { id: 'o3', order_number: 'MED-3', customer_name: 'Open', assigned_delivery_email: '', distance_km: 1, total_inr: 100 },
          ]),
          { status: 200 }
        );
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/qr/deliveries', { cookie });
      assert.equal(status, 200);
      assert.equal(json.actor.type, 'delivery_staff');
      assert.equal(json.deliveries.length, 2);
      assert.equal(json.deliveries[0].assignedToMe, true);
      assert.equal(json.deliveries[1].assignedToMe, false);
    }
  );
});

test('QR RBAC 57: allows authenticated Admin session on /api/qr/deliveries with full visibility', async () => {
  const db = createTestD1();
  const env = createServicesEnv(db);
  const adminCookie = await seedAdminSession(db, env);
  await withMockedFetch(
    async (url) => {
      if (String(url).includes('orders?')) {
        return new Response(
          JSON.stringify([
            { id: 'o1', order_number: 'MED-1', assigned_delivery_email: 'a@x.com' },
            { id: 'o2', order_number: 'MED-2', assigned_delivery_email: 'b@x.com' },
          ]),
          { status: 200 }
        );
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/qr/deliveries', { cookie: adminCookie });
      assert.equal(status, 200);
      assert.equal(json.actor.type, 'admin');
      assert.equal(json.deliveries.length, 2);
    }
  );
});

test('QR Lookup 58: resolves MED-* order record accurately and validates customer name match', async () => {
  const db = createTestD1();
  const env = createServicesEnv(db);
  const adminCookie = await seedAdminSession(db, env);
  const token = await createQrVerificationToken({ kind: 'order', refNumber: 'MED-500', customerName: 'Kiran Devi', env });

  await withMockedFetch(
    async (url) => {
      if (String(url).includes('orders?')) {
        return new Response(
          JSON.stringify([{ id: 'ord-500', order_number: 'MED-500', customer_name: 'Kiran Devi', customer_phone: '+919876543210', fulfillment_type: 'delivery', qr_token: token, total_inr: 150, order_status: 'out_for_delivery' }]),
          { status: 200 }
        );
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const okRes = await callWorker(env, '/api/qr/lookup', {
        method: 'POST',
        cookie: adminCookie,
        body: { type: 'order', refNumber: 'MED-500', name: 'kiran devi', token },
      });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.json.record.type, 'order');
      assert.equal(okRes.json.record.refNumber, 'MED-500');

      const mismatchRes = await callWorker(env, '/api/qr/lookup', {
        method: 'POST',
        cookie: adminCookie,
        body: { type: 'order', refNumber: 'MED-500', name: 'Wrong Name', token },
      });
      assert.equal(mismatchRes.status >= 400, true);
    }
  );
});

test('QR Lookup 59: rejects forged token when token param mismatches order signature', async () => {
  const db = createTestD1();
  const env = createServicesEnv(db);
  const adminCookie = await seedAdminSession(db, env);

  await withMockedFetch(
    async () =>
      new Response(
        JSON.stringify([{ id: 'ord-501', order_number: 'MED-501', customer_name: 'Sohan', fulfillment_type: 'delivery', qr_token: 'MQR-REALTOKEN123456' }]),
        { status: 200 }
      ),
    async () => {
      const res = await callWorker(env, '/api/qr/lookup', {
        method: 'POST',
        cookie: adminCookie,
        body: { type: 'order', refNumber: 'MED-501', name: 'Sohan', token: 'MQR-FORGED00000000' },
      });
      assert.equal(res.status, 403);
    }
  );
});

test('QR Complete 60: completes home delivery order and stamps delivery_verified_by', async () => {
  const db = createTestD1();
  const env = createServicesEnv(db);
  const adminCookie = await seedAdminSession(db, env, { email: 'verifier@medicsyspharmacy.in' });
  let patchedBody = null;

  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('orders?') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify([{ id: 'r1', order_number: 'MED-900', customer_name: 'Ramesh', fulfillment_type: 'delivery', order_status: 'out_for_delivery' }]), { status: 200 });
      }
      if (u.includes('orders?') && init?.method === 'PATCH') {
        patchedBody = JSON.parse(init.body);
        return new Response(JSON.stringify([{ id: 'r1', ...patchedBody }]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/qr/complete', {
        method: 'POST',
        cookie: adminCookie,
        body: { type: 'order', refNumber: 'MED-900', name: 'Ramesh' },
      });
      assert.equal(status, 200);
      assert.equal(json.ok, true);
      assert.equal(patchedBody.order_status, 'completed');
      assert.equal(patchedBody.delivery_verified_by, 'verifier@medicsyspharmacy.in');
    }
  );
});

test('QR Complete 61: completes doctor consultation booking and stamps verified_by', async () => {
  const db = createTestD1();
  const env = createServicesEnv(db);
  const adminCookie = await seedAdminSession(db, env, { email: 'verifier@medicsyspharmacy.in' });
  let patchedBody = null;

  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('doctor_bookings?') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify([{ id: 'd1', booking_number: 'DOC-900', patient_name: 'Meera', booking_status: 'confirmed' }]), { status: 200 });
      }
      if (u.includes('doctor_bookings?') && init?.method === 'PATCH') {
        patchedBody = JSON.parse(init.body);
        return new Response(JSON.stringify([{ id: 'd1', ...patchedBody }]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/qr/complete', {
        method: 'POST',
        cookie: adminCookie,
        body: { type: 'doctor', refNumber: 'DOC-900', name: 'Meera' },
      });
      assert.equal(status, 200);
      assert.equal(json.ok, true);
      assert.equal(patchedBody.booking_status, 'completed');
      assert.equal(patchedBody.verified_by, 'verifier@medicsyspharmacy.in');
    }
  );
});

test('QR Complete 62: completes lab test booking and stamps verified_by', async () => {
  const db = createTestD1();
  const env = createServicesEnv(db);
  const adminCookie = await seedAdminSession(db, env, { email: 'verifier@medicsyspharmacy.in' });
  let patchedBody = null;

  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      if (u.includes('lab_test_bookings?') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify([{ id: 'l1', booking_number: 'LAB-900', patient_name: 'Vikash', booking_status: 'confirmed' }]), { status: 200 });
      }
      if (u.includes('lab_test_bookings?') && init?.method === 'PATCH') {
        patchedBody = JSON.parse(init.body);
        return new Response(JSON.stringify([{ id: 'l1', ...patchedBody }]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callWorker(env, '/api/qr/complete', {
        method: 'POST',
        cookie: adminCookie,
        body: { type: 'lab_test', refNumber: 'LAB-900', name: 'Vikash' },
      });
      assert.equal(status, 200);
      assert.equal(json.ok, true);
      assert.equal(patchedBody.booking_status, 'completed');
      assert.equal(patchedBody.verified_by, 'verifier@medicsyspharmacy.in');
    }
  );
});

test('QR Complete 63: returns 404 cleanly when reference number does not exist in Supabase', async () => {
  const db = createTestD1();
  const env = createServicesEnv(db);
  const adminCookie = await seedAdminSession(db, env);
  await withMockedFetch(
    async () => new Response('[]', { status: 200 }),
    async () => {
      const res = await callWorker(env, '/api/qr/complete', {
        method: 'POST',
        cookie: adminCookie,
        body: { type: 'order', refNumber: 'MED-MISSING', name: 'Nobody' },
      });
      assert.equal(res.status, 404);
    }
  );
});

test('QR Lookup 64: rejects missing refNumber or customer name with 400 error', async () => {
  const db = createTestD1();
  const env = createServicesEnv(db);
  const adminCookie = await seedAdminSession(db, env);
  const missing = await callWorker(env, '/api/qr/lookup', {
    method: 'POST',
    cookie: adminCookie,
    body: { refNumber: '', name: '' },
  });
  assert.equal(missing.status, 400);
});

test('QR Complete 65: preserves idempotency by returning alreadyCompleted=true when order is already done', async () => {
  const db = createTestD1();
  const env = createServicesEnv(db);
  const adminCookie = await seedAdminSession(db, env);

  await withMockedFetch(
    async () =>
      new Response(
        JSON.stringify([{ id: 'o-done', order_number: 'MED-DONE', customer_name: 'Ravi', fulfillment_type: 'delivery', order_status: 'completed', payment_status: 'paid', delivery_verified_at: '2026-12-12T10:00:00Z' }]),
        { status: 200 }
      ),
    async () => {
      const res = await callWorker(env, '/api/qr/complete', {
        method: 'POST',
        cookie: adminCookie,
        body: { type: 'order', refNumber: 'MED-DONE', name: 'Ravi' },
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.alreadyCompleted, true);
      assert.equal(res.json.record.isDone, true);
    }
  );
});
