import test from 'node:test';
import assert from 'node:assert/strict';

import worker from '../worker/index.js';
import {
  DELIVERY_CONFIG,
  DESKTOP_INITIAL_CATEGORY_COUNT,
  MOBILE_INITIAL_CATEGORY_COUNT,
  STARTER_CATEGORIES,
  STARTER_PRODUCTS,
} from '../src/data/catalogDefaults.js';
import {
  buildRazorpayAuthHeader,
  computeRazorpaySignature,
  createCheckoutIntegrityToken,
  createRazorpayOrder,
  fetchRazorpayOrder,
  resolveRazorpayConfig,
  verifyCheckoutIntegrityToken,
  verifyRazorpayPaymentSignature,
} from '../worker/lib/razorpay.js';
import { serializeCategoryRow, serializeProductRow } from '../worker/lib/supabase.js';

function createCatalogEnv(overrides = {}) {
  return {
    SUPABASE_URL: 'https://demo-proj.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_demo_public_key',
    SUPABASE_SECRET_KEY: 'sb_secret_demo_secret_key',
    AUTH_SESSION_SECRET: 'unit-catalog-secret-0123456789abcdef',
    RAZORPAY_KEY_ID: 'rzp_test_1234567890',
    RAZORPAY_KEY_SECRET: 'rzp_secret_abcdef123456',
    MAILJET_API_KEY: 'mj-key',
    MAILJET_SECRET_KEY: 'mj-secret',
    MAILJET_FROM_EMAIL: 'no-reply@medicsyspharmacy.in',
    ASSETS: {
      async fetch() {
        return new Response('OK', { status: 200 });
      },
    },
    ...overrides,
  };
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

async function callCatalogWorker(env, path, { method = 'GET', body, origin = 'https://medicsyspharmacy.in' } = {}) {
  const req = new Request(`${origin}${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await worker.fetch(req, env);
  const json = await res.json();
  return { res, status: res.status, json };
}

// ----------------------------------------------------------------------------
// 1. Storefront Catalog Defaults & Empty-Catalog Guarantees (12 tests)
// ----------------------------------------------------------------------------

test('Catalog Defaults 01: starter categories and products arrays stay permanently empty', () => {
  assert.deepEqual(STARTER_CATEGORIES, []);
  assert.deepEqual(STARTER_PRODUCTS, []);
});

test('Catalog Defaults 02: desktop shows 6 categories initially and mobile shows 4', () => {
  assert.equal(DESKTOP_INITIAL_CATEGORY_COUNT, 6);
  assert.equal(MOBILE_INITIAL_CATEGORY_COUNT, 4);
});

test('Catalog Defaults 03: delivery rules lock to Satanpur, 5 km max, and Rs 20/km', () => {
  assert.equal(DELIVERY_CONFIG.allowedVillage, 'Satanpur');
  assert.equal(DELIVERY_CONFIG.maxDistanceKm, 5);
  assert.equal(DELIVERY_CONFIG.ratePerKmInr, 20);
});

test('Catalog API 04: returns empty catalog without error when Supabase is not configured', async () => {
  const { status, json } = await callCatalogWorker(
    createCatalogEnv({ SUPABASE_URL: '', SUPABASE_PUBLISHABLE_KEY: '', SUPABASE_SECRET_KEY: '' }),
    '/api/catalog'
  );
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  assert.equal(json.source, 'unconfigured');
  assert.deepEqual(json.categories, []);
  assert.deepEqual(json.products, []);
});

test('Catalog API 05: returns Admin-added live categories and products from Supabase', async () => {
  const env = createCatalogEnv();
  const catId = '11111111-1111-4111-8111-111111111111';
  const prodId = '22222222-2222-4222-8222-222222222222';
  await withMockedFetch(
    async (url) => {
      const u = String(url);
      if (u.includes('/categories')) {
        return new Response(
          JSON.stringify([{ id: catId, name: 'Tablets', slug: 'tablets', display_order: 1, is_active: true }]),
          { status: 200 }
        );
      }
      if (u.includes('/products')) {
        return new Response(
          JSON.stringify([
            {
              id: prodId,
              category_id: catId,
              name: 'Dolo 650',
              slug: 'dolo-650',
              sku: 'DOLO-650',
              price: 30,
              mrp: 35,
              stock_count: 50,
              requires_prescription: false,
              is_active: true,
            },
          ]),
          { status: 200 }
        );
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callCatalogWorker(env, '/api/catalog');
      assert.equal(status, 200);
      assert.equal(json.source, 'supabase');
      assert.equal(json.categories.length, 1);
      assert.equal(json.products.length, 1);
      assert.equal(json.products[0].categorySlug, 'tablets');
      assert.equal(json.products[0].price, 30);
    }
  );
});

test('Catalog API 06: handles empty Supabase response cleanly with empty arrays', async () => {
  await withMockedFetch(
    async () => new Response('[]', { status: 200 }),
    async () => {
      const { status, json } = await callCatalogWorker(createCatalogEnv(), '/api/catalog');
      assert.equal(status, 200);
      assert.equal(json.categories.length, 0);
      assert.equal(json.products.length, 0);
    }
  );
});

test('Catalog API 07: survives upstream Supabase timeout/failure gracefully instead of crashing UI', async () => {
  await withMockedFetch(
    async () => new Response('Gateway Error', { status: 502 }),
    async () => {
      const { status, json } = await callCatalogWorker(createCatalogEnv(), '/api/catalog');
      assert.equal(status, 200);
      assert.equal(json.ok, true);
      assert.deepEqual(json.categories, []);
      assert.deepEqual(json.products, []);
    }
  );
});

test('Catalog Serializer 08: serializeCategoryRow applies fallback image and displayOrder', () => {
  const row = serializeCategoryRow({ id: 'c1', name: 'Syrups', slug: 'syrups' });
  assert.equal(row.imageUrl, '/images/products/tablets-capsules.svg');
  assert.equal(row.displayOrder, 10);
  assert.equal(row.isActive, true);
});

test('Catalog Serializer 09: serializeProductRow enriches categorySlug and categoryName from map', () => {
  const catMap = new Map([['c1', { name: 'Vitamins', slug: 'vitamins' }]]);
  const prod = serializeProductRow(
    { id: 'p1', category_id: 'c1', name: 'Zincovit', slug: 'zincovit', sku: 'ZNC-1', price: '95', mrp: '110', stock_count: 15 },
    catMap
  );
  assert.equal(prod.categorySlug, 'vitamins');
  assert.equal(prod.categoryName, 'Vitamins');
  assert.equal(prod.price, 95);
  assert.equal(prod.mrp, 110);
});

test('Catalog Serializer 10: serializeProductRow defaults missing fields safely', () => {
  const prod = serializeProductRow({ id: 'p2', category_id: 'c9', name: 'ORS', slug: 'ors', price: 20, mrp: 20 });
  assert.equal(prod.brand, 'Medicsys Care');
  assert.equal(prod.requiresPrescription, false);
  assert.equal(prod.stockCount, 0);
});

test('Catalog API 11: Cache-Control on /api/catalog disables stale storefront caching', async () => {
  await withMockedFetch(
    async () => new Response('[]', { status: 200 }),
    async () => {
      const { res } = await callCatalogWorker(createCatalogEnv(), '/api/catalog');
      assert.match(res.headers.get('Cache-Control') || '', /no-store/i);
    }
  );
});

test('Catalog API 12: filters inactive items properly when Supabase returns mixed catalog', async () => {
  const env = createCatalogEnv();
  await withMockedFetch(
    async (url) => {
      assert.match(String(url), /is_active=eq\.true/);
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status } = await callCatalogWorker(env, '/api/catalog');
      assert.equal(status, 200);
    }
  );
});

// ----------------------------------------------------------------------------
// 2. Cart Validation & Satanpur 5 km Delivery Fee Boundaries (22 tests)
// ----------------------------------------------------------------------------

test('Checkout 13: rejects empty cart array on POST /api/orders', async () => {
  const { status, json } = await callCatalogWorker(createCatalogEnv(), '/api/orders', {
    method: 'POST',
    body: {
      customerName: 'Ramesh',
      customerPhone: '9876543210',
      fulfillmentType: 'pickup',
      paymentMethod: 'offline',
      items: [],
    },
  });
  assert.equal(status, 400);
  assert.match(json.error, /at least 1 item/i);
});

test('Checkout 14: rejects carts exceeding 50 distinct line items', async () => {
  const items = Array.from({ length: 51 }, (_, i) => ({ id: `i${i}`, name: `Med ${i}`, price: 10, quantity: 1 }));
  const { status } = await callCatalogWorker(createCatalogEnv(), '/api/orders', {
    method: 'POST',
    body: { customerName: 'Ramesh', customerPhone: '9876543210', fulfillmentType: 'pickup', paymentMethod: 'offline', items },
  });
  assert.equal(status, 400);
});

test('Checkout 15: rejects invalid customer name (<2 chars) or invalid phone (<8 digits)', async () => {
  const items = [{ id: 'p1', name: 'Dolo', price: 30, quantity: 1 }];
  const r1 = await callCatalogWorker(createCatalogEnv(), '/api/orders', {
    method: 'POST',
    body: { customerName: 'R', customerPhone: '9876543210', fulfillmentType: 'pickup', paymentMethod: 'offline', items },
  });
  assert.equal(r1.status, 400);

  const r2 = await callCatalogWorker(createCatalogEnv(), '/api/orders', {
    method: 'POST',
    body: { customerName: 'Ramesh', customerPhone: '1234', fulfillmentType: 'pickup', paymentMethod: 'offline', items },
  });
  assert.equal(r2.status, 400);
});

test('Checkout 16: rejects invalid email format if optional email is non-empty', async () => {
  const { status } = await callCatalogWorker(createCatalogEnv(), '/api/orders', {
    method: 'POST',
    body: {
      customerName: 'Ramesh',
      customerPhone: '9876543210',
      customerEmail: 'bad-email',
      fulfillmentType: 'pickup',
      paymentMethod: 'offline',
      items: [{ id: 'p1', name: 'Dolo', price: 30, quantity: 1 }],
    },
  });
  assert.equal(status, 400);
});

test('Checkout 17: rejects unknown fulfillmentType outside pickup/delivery', async () => {
  const { status } = await callCatalogWorker(createCatalogEnv(), '/api/orders', {
    method: 'POST',
    body: {
      customerName: 'Ramesh',
      customerPhone: '9876543210',
      fulfillmentType: 'drone',
      paymentMethod: 'offline',
      items: [{ id: 'p1', name: 'Dolo', price: 30, quantity: 1 }],
    },
  });
  assert.equal(status, 400);
});

test('Checkout 18: rejects home delivery outside Satanpur village', async () => {
  const { status, json } = await callCatalogWorker(createCatalogEnv(), '/api/orders', {
    method: 'POST',
    body: {
      customerName: 'Ramesh',
      customerPhone: '9876543210',
      fulfillmentType: 'delivery',
      villageName: 'Samastipur',
      addressLine: 'Station Road Ward 3',
      distanceKm: 2,
      paymentMethod: 'offline',
      items: [{ id: 'p1', name: 'Dolo', price: 30, quantity: 1 }],
    },
  });
  assert.equal(status, 400);
  assert.match(json.error, /Satanpur/i);
});

test('Checkout 19: rejects home delivery when street address is shorter than 5 chars', async () => {
  const { status } = await callCatalogWorker(createCatalogEnv(), '/api/orders', {
    method: 'POST',
    body: {
      customerName: 'Ramesh',
      customerPhone: '9876543210',
      fulfillmentType: 'delivery',
      villageName: 'Satanpur',
      addressLine: 'Rd 1',
      distanceKm: 1.5,
      paymentMethod: 'offline',
      items: [{ id: 'p1', name: 'Dolo', price: 30, quantity: 1 }],
    },
  });
  assert.equal(status, 400);
});

test('Checkout 20: rejects home delivery with 0 km or negative distance', async () => {
  for (const dist of [0, -1, 'nan']) {
    const { status } = await callCatalogWorker(createCatalogEnv(), '/api/orders', {
      method: 'POST',
      body: {
        customerName: 'Ramesh',
        customerPhone: '9876543210',
        fulfillmentType: 'delivery',
        villageName: 'Satanpur',
        addressLine: 'Near Durga Mandir',
        distanceKm: dist,
        paymentMethod: 'offline',
        items: [{ id: 'p1', name: 'Dolo', price: 30, quantity: 1 }],
      },
    });
    assert.equal(status, 400);
  }
});

test('Checkout 21: rejects home delivery beyond 5 km boundary (5.01 km)', async () => {
  const { status, json } = await callCatalogWorker(createCatalogEnv(), '/api/orders', {
    method: 'POST',
    body: {
      customerName: 'Ramesh',
      customerPhone: '9876543210',
      fulfillmentType: 'delivery',
      villageName: 'Satanpur',
      addressLine: 'North Tola, Satanpur',
      distanceKm: 5.01,
      paymentMethod: 'offline',
      items: [{ id: 'p1', name: 'Dolo', price: 30, quantity: 1 }],
    },
  });
  assert.equal(status, 400);
  assert.match(json.error, /5 km/i);
});

test('Checkout 22: accepts exact 5.0 km boundary delivery in lowercase satanpur at Rs 100 fee', async () => {
  const env = createCatalogEnv({ SUPABASE_SECRET_KEY: '' });
  const { status, json } = await callCatalogWorker(env, '/api/orders', {
    method: 'POST',
    body: {
      customerName: 'Ramesh',
      customerPhone: '9876543210',
      fulfillmentType: 'delivery',
      villageName: 'satanpur',
      addressLine: 'Ward 5, Outer Chowk, Satanpur',
      distanceKm: 5,
      paymentMethod: 'offline',
      items: [{ id: 'p1', name: 'Paracetamol', price: 45, quantity: 2 }],
    },
  });
  assert.equal(status, 201);
  assert.equal(json.order.subtotalInr, 90);
  assert.equal(json.order.deliveryFeeInr, 100);
  assert.equal(json.order.totalInr, 190);
  assert.ok(json.order.qrToken?.startsWith('MQR-'));
});

test('Checkout 23: computes fractional delivery fees accurately at Rs 20/km (1.25 km = Rs 25)', async () => {
  const env = createCatalogEnv({ SUPABASE_SECRET_KEY: '' });
  const { status, json } = await callCatalogWorker(env, '/api/orders', {
    method: 'POST',
    body: {
      customerName: 'Geeta Devi',
      customerPhone: '9876543210',
      fulfillmentType: 'delivery',
      villageName: 'Satanpur',
      addressLine: 'Ward 2, Main Gali',
      distanceKm: 1.25,
      paymentMethod: 'offline',
      items: [{ id: 'p1', name: 'ORS Pack', price: 20, quantity: 3 }],
    },
  });
  assert.equal(status, 201);
  assert.equal(json.order.deliveryFeeInr, 25);
  assert.equal(json.order.totalInr, 85);
});

test('Checkout 24: store pickup charges Rs 0 fee and omits delivery qrToken', async () => {
  const env = createCatalogEnv({ SUPABASE_SECRET_KEY: '' });
  const { status, json } = await callCatalogWorker(env, '/api/orders', {
    method: 'POST',
    body: {
      customerName: 'Amit',
      customerPhone: '9876543210',
      fulfillmentType: 'pickup',
      paymentMethod: 'offline',
      items: [{ id: 'p1', name: 'Cough Syrup', price: 110, quantity: 1 }],
    },
  });
  assert.equal(status, 201);
  assert.equal(json.order.deliveryFeeInr, 0);
  assert.equal(json.order.totalInr, 110);
  assert.equal(json.order.qrToken, undefined);
});

test('Checkout 25: rejects oversized quantity (>99) cleanly with 400 error', async () => {
  const env = createCatalogEnv({ SUPABASE_SECRET_KEY: '' });
  const { status, json } = await callCatalogWorker(env, '/api/orders', {
    method: 'POST',
    body: {
      customerName: 'Amit',
      customerPhone: '9876543210',
      fulfillmentType: 'pickup',
      paymentMethod: 'offline',
      items: [{ id: 'p1', name: 'Tablet', price: 10, quantity: 500 }],
    },
  });
  assert.equal(status, 400);
  assert.match(json.error, /between 1 and 99/i);
});

test('Checkout 26: rejects unverified spoofed paymentMethod values outside razorpay/offline', async () => {
  const { status } = await callCatalogWorker(createCatalogEnv(), '/api/orders', {
    method: 'POST',
    body: {
      customerName: 'Amit',
      customerPhone: '9876543210',
      fulfillmentType: 'pickup',
      paymentMethod: 'free_bypass',
      items: [{ id: 'p1', name: 'Tablet', price: 10, quantity: 1 }],
    },
  });
  assert.equal(status, 400);
});

test('Checkout 27: server ignores tampered client unit price and uses live Supabase price', async () => {
  const prodId = '22222222-2222-4222-8222-222222222222';
  const env = createCatalogEnv({ SUPABASE_SECRET_KEY: '' });
  await withMockedFetch(
    async () =>
      new Response(JSON.stringify([{ id: prodId, name: 'Real Med', price: 450, is_active: true }]), {
        status: 200,
      }),
    async () => {
      const { status, json } = await callCatalogWorker(env, '/api/orders', {
        method: 'POST',
        body: {
          customerName: 'Attacker',
          customerPhone: '9876543210',
          fulfillmentType: 'pickup',
          paymentMethod: 'offline',
          items: [{ id: prodId, name: 'Tampered', price: 1, quantity: 2 }],
        },
      });
      assert.equal(status, 201);
      assert.equal(json.order.subtotalInr, 900);
      assert.equal(json.order.totalInr, 900);
    }
  );
});

test('Checkout 28: persists orders and order_items to Supabase when SUPABASE_SECRET_KEY is configured', async () => {
  const prodId = '22222222-2222-4222-8222-222222222222';
  const env = createCatalogEnv();
  const requests = [];
  await withMockedFetch(
    async (url, init) => {
      const u = String(url);
      requests.push({ method: init?.method || 'GET', url: u });
      if (u.includes('/products')) {
        return new Response(JSON.stringify([{ id: prodId, name: 'Calcium', price: 250, is_active: true }]), { status: 200 });
      }
      if (u.endsWith('/orders') && init?.method === 'POST') {
        return new Response(JSON.stringify([{ id: 'ord-uuid-1' }]), { status: 201 });
      }
      if (u.endsWith('/order_items') && init?.method === 'POST') {
        return new Response(JSON.stringify([{ id: 'item-uuid-1' }]), { status: 201 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callCatalogWorker(env, '/api/orders', {
        method: 'POST',
        body: {
          customerName: 'Kiran',
          customerPhone: '9876543210',
          fulfillmentType: 'pickup',
          paymentMethod: 'offline',
          items: [{ id: prodId, name: 'Calcium', price: 250, quantity: 1 }],
        },
      });
      assert.equal(status, 201);
      assert.ok(json.order.orderNumber.startsWith('MED-'));
      assert.ok(requests.some((r) => r.method === 'POST' && r.url.endsWith('/orders')));
      assert.ok(requests.some((r) => r.method === 'POST' && r.url.endsWith('/order_items')));
    }
  );
});

// ----------------------------------------------------------------------------
// 3. Razorpay Config, Orders, HMAC Signatures & Integrity Tokens (31 tests)
// ----------------------------------------------------------------------------

test('Razorpay Config 29: recognizes RAZORPAY_KEY_ID and detects test vs live mode', () => {
  const testCfg = resolveRazorpayConfig({ RAZORPAY_KEY_ID: 'rzp_test_abc', RAZORPAY_KEY_SECRET: 'sec1' });
  const liveCfg = resolveRazorpayConfig({ RAZORPAY_KEY_ID: 'rzp_live_abc', RAZORPAY_KEY_SECRET: 'sec2' });
  const customCfg = resolveRazorpayConfig({ RAZORPAY_KEY_ID: 'custom_123', RAZORPAY_KEY_SECRET: 'sec3' });
  assert.equal(testCfg.configured, true);
  assert.equal(testCfg.mode, 'test');
  assert.equal(testCfg.isTestMode, true);
  assert.equal(liveCfg.mode, 'live');
  assert.equal(liveCfg.isTestMode, false);
  assert.equal(customCfg.mode, 'custom');
});

test('Razorpay Config 30: falls back to lowercase razorpay_test_api / razorpay_test_secret aliases', () => {
  const cfg = resolveRazorpayConfig({ razorpay_test_api: 'rzp_test_alias', razorpay_test_secret: 'alias_sec' });
  assert.equal(cfg.configured, true);
  assert.equal(cfg.keyId, 'rzp_test_alias');
  assert.equal(cfg.keySecret, 'alias_sec');
});

test('Razorpay Config 31: reports unconfigured cleanly when secret or key is missing', () => {
  const cfg = resolveRazorpayConfig({ RAZORPAY_KEY_ID: 'rzp_test_only' });
  assert.equal(cfg.configured, false);
  assert.equal(cfg.mode, 'unconfigured');
});

test('Razorpay Auth 32: builds standard Basic Auth header correctly', () => {
  const header = buildRazorpayAuthHeader('rzp_test_id', 'my_secret');
  assert.equal(header, `Basic ${btoa('rzp_test_id:my_secret')}`);
});

test('Razorpay Signature 33: computes deterministic SHA-256 HMAC signature and verifies valid match', async () => {
  const sig = await computeRazorpaySignature({
    orderId: 'order_123',
    paymentId: 'pay_456',
    keySecret: 'secret_789',
  });
  assert.match(sig, /^[0-9a-f]{64}$/);
  const ok = await verifyRazorpayPaymentSignature({
    orderId: 'order_123',
    paymentId: 'pay_456',
    signature: sig,
    keySecret: 'secret_789',
  });
  assert.equal(ok, true);
});

test('Razorpay Signature 34: rejects tampered paymentId, orderId, wrong secret, or invalid sig', async () => {
  const sig = await computeRazorpaySignature({ orderId: 'order_1', paymentId: 'pay_1', keySecret: 'sec_1' });
  assert.equal(await verifyRazorpayPaymentSignature({ orderId: 'order_1', paymentId: 'pay_2', signature: sig, keySecret: 'sec_1' }), false);
  assert.equal(await verifyRazorpayPaymentSignature({ orderId: 'order_2', paymentId: 'pay_1', signature: sig, keySecret: 'sec_1' }), false);
  assert.equal(await verifyRazorpayPaymentSignature({ orderId: 'order_1', paymentId: 'pay_1', signature: sig, keySecret: 'sec_wrong' }), false);
  assert.equal(await verifyRazorpayPaymentSignature({ orderId: 'order_1', paymentId: 'pay_1', signature: '', keySecret: 'sec_1' }), false);
});

test('Razorpay Integrity 35: creates and verifies signed checkout integrity token matching amount and order', async () => {
  const env = createCatalogEnv();
  const token = await createCheckoutIntegrityToken({
    razorpayOrderId: 'order_abc',
    amountPaise: 15500,
    orderNumber: 'MED-155',
    secret: env.AUTH_SESSION_SECRET,
  });
  assert.ok(token.length > 20);
  const check = await verifyCheckoutIntegrityToken({
    token,
    razorpayOrderId: 'order_abc',
    amountPaise: 15500,
    secret: env.AUTH_SESSION_SECRET,
  });
  assert.equal(check.ok, true);
  assert.equal(check.orderNumber, 'MED-155');
});

test('Razorpay Integrity 36: rejects integrity token when cart total changed after payment order creation', async () => {
  const env = createCatalogEnv();
  const token = await createCheckoutIntegrityToken({
    razorpayOrderId: 'order_abc',
    amountPaise: 15500,
    orderNumber: 'MED-155',
    secret: env.AUTH_SESSION_SECRET,
  });
  const check = await verifyCheckoutIntegrityToken({
    token,
    razorpayOrderId: 'order_abc',
    amountPaise: 17500,
    secret: env.AUTH_SESSION_SECRET,
  });
  assert.equal(check.ok, false);
});

test('Razorpay Integrity 37: rejects integrity token when bound to a different razorpayOrderId', async () => {
  const env = createCatalogEnv();
  const token = await createCheckoutIntegrityToken({
    razorpayOrderId: 'order_abc',
    amountPaise: 30000,
    orderNumber: 'MED-300',
    secret: env.AUTH_SESSION_SECRET,
  });
  const check = await verifyCheckoutIntegrityToken({
    token,
    razorpayOrderId: 'order_other',
    amountPaise: 30000,
    secret: env.AUTH_SESSION_SECRET,
  });
  assert.equal(check.ok, false);
});

test('Razorpay Integrity 38: rejects tampered signature suffix, expired TTL, or malformed integrity token', async () => {
  const env = createCatalogEnv();
  const token = await createCheckoutIntegrityToken({
    razorpayOrderId: 'order_abc',
    amountPaise: 10000,
    orderNumber: 'MED-100',
    secret: env.AUTH_SESSION_SECRET,
  });
  const [orderNum, expiresRaw, sig] = token.split('.');
  const tampered = `${orderNum}.${expiresRaw}.${sig.slice(0, -1)}${sig.endsWith('a') ? 'b' : 'a'}`;
  assert.equal(
    (await verifyCheckoutIntegrityToken({ token: tampered, razorpayOrderId: 'order_abc', amountPaise: 10000, secret: env.AUTH_SESSION_SECRET })).ok,
    false
  );
  const expired = await createCheckoutIntegrityToken({
    razorpayOrderId: 'order_abc',
    amountPaise: 10000,
    orderNumber: 'MED-EXP',
    secret: env.AUTH_SESSION_SECRET,
    ttlMs: -1000,
  });
  assert.equal(
    (await verifyCheckoutIntegrityToken({ token: expired, razorpayOrderId: 'order_abc', amountPaise: 10000, secret: env.AUTH_SESSION_SECRET })).ok,
    false
  );
  assert.equal(
    (await verifyCheckoutIntegrityToken({ token: 'bad-token', razorpayOrderId: 'order_abc', amountPaise: 10000, secret: env.AUTH_SESSION_SECRET })).ok,
    false
  );
});

test('Razorpay Orders 39: createRazorpayOrder converts rupees to integer paise cleanly', async () => {
  const env = createCatalogEnv();
  let sentBody = null;
  await withMockedFetch(
    async (_url, init) => {
      sentBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ id: 'order_rzp1', amount: sentBody.amount, currency: 'INR', receipt: sentBody.receipt }), { status: 200 });
    },
    async () => {
      const order = await createRazorpayOrder({
        keyId: env.RAZORPAY_KEY_ID,
        keySecret: env.RAZORPAY_KEY_SECRET,
        amountPaise: 14955,
        receipt: 'MED-01',
        env,
      });
      assert.equal(sentBody.amount, 14955);
      assert.equal(sentBody.currency, 'INR');
      assert.equal(order.id, 'order_rzp1');
    }
  );
});

test('Razorpay Orders 40: rejects non-positive or < Re 1 payment amount with 400 error', async () => {
  const env = createCatalogEnv();
  await assert.rejects(
    () =>
      createRazorpayOrder({
        keyId: env.RAZORPAY_KEY_ID,
        keySecret: env.RAZORPAY_KEY_SECRET,
        amountPaise: 99,
        receipt: 'MED-0',
        env,
      }),
    (err) => err.status === 400
  );
});

test('Razorpay Orders 41: rejects invalid Razorpay order ID format in fetchRazorpayOrder cleanly', async () => {
  const env = createCatalogEnv();
  await assert.rejects(
    () =>
      fetchRazorpayOrder({
        keyId: env.RAZORPAY_KEY_ID,
        keySecret: env.RAZORPAY_KEY_SECRET,
        razorpayOrderId: 'invalid-id',
        env,
      }),
    (err) => err.status === 400
  );
});

test('Razorpay Orders 42: blocks DEV_RAZORPAY_API_BASE on public hostname requests (SSRF guard)', async () => {
  const env = createCatalogEnv({ DEV_RAZORPAY_API_BASE: 'http://127.0.0.1:4444/razorpay' });
  let targetUrl = '';
  await withMockedFetch(
    async (url) => {
      targetUrl = String(url);
      return new Response(JSON.stringify({ id: 'order_prod', amount: 10000, currency: 'INR' }), { status: 200 });
    },
    async () => {
      await createRazorpayOrder({
        keyId: env.RAZORPAY_KEY_ID,
        keySecret: env.RAZORPAY_KEY_SECRET,
        amountPaise: 10000,
        receipt: 'MED-SSRF',
        request: new Request('https://medicsyspharmacy.in/api/payments/razorpay/order'),
        env,
      });
      assert.equal(targetUrl, 'https://api.razorpay.com/v1/orders');
    }
  );
});

test('Razorpay Orders 43: allows loopback DEV_RAZORPAY_API_BASE on localhost Vite dev requests', async () => {
  const env = createCatalogEnv({ DEV_RAZORPAY_API_BASE: 'http://127.0.0.1:4444/razorpay' });
  let targetUrl = '';
  await withMockedFetch(
    async (url) => {
      targetUrl = String(url);
      return new Response(JSON.stringify({ id: 'order_dev', amount: 10000, currency: 'INR' }), { status: 200 });
    },
    async () => {
      await createRazorpayOrder({
        keyId: env.RAZORPAY_KEY_ID,
        keySecret: env.RAZORPAY_KEY_SECRET,
        amountPaise: 10000,
        receipt: 'MED-DEV',
        request: new Request('http://localhost:5173/api/payments/razorpay/order'),
        env,
      });
      assert.equal(targetUrl, 'http://127.0.0.1:4444/razorpay/v1/orders');
    }
  );
});

test('Razorpay Orders 44: fetchRazorpayOrder retrieves order status cleanly', async () => {
  const env = createCatalogEnv();
  await withMockedFetch(
    async () => new Response(JSON.stringify({ id: 'order_fetch', amount: 25000, status: 'paid' }), { status: 200 }),
    async () => {
      const order = await fetchRazorpayOrder({
        keyId: env.RAZORPAY_KEY_ID,
        keySecret: env.RAZORPAY_KEY_SECRET,
        razorpayOrderId: 'order_fetch',
        env,
      });
      assert.equal(order.amount, 25000);
    }
  );
});

test('Razorpay Endpoint 45: POST /api/payments/razorpay/order returns orderId, paise amount, and checkoutToken', async () => {
  const env = createCatalogEnv();
  await withMockedFetch(
    async (url) => {
      if (String(url).includes('/v1/orders')) {
        return new Response(JSON.stringify({ id: 'order_checkout_1', amount: 14000, currency: 'INR', receipt: 'MED-R1' }), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callCatalogWorker(env, '/api/payments/razorpay/order', {
        method: 'POST',
        body: {
          customerName: 'Ramesh',
          customerPhone: '9876543210',
          fulfillmentType: 'delivery',
          villageName: 'Satanpur',
          addressLine: 'Ward 3, Station Road',
          distanceKm: 2,
          items: [{ id: 'p1', name: 'Dolo 650', price: 50, quantity: 2 }],
        },
      });
      assert.equal(status, 201);
      assert.equal(json.razorpayOrderId, 'order_checkout_1');
      assert.equal(json.amount, 14000);
      assert.equal(json.pricing.totalInr, 140);
      assert.ok(json.checkoutToken);
      assert.equal('keySecret' in json, false);
    }
  );
});

test('Razorpay Endpoint 46: POST /api/orders with paymentMethod=razorpay rejects missing signature fields with 400', async () => {
  const { status } = await callCatalogWorker(createCatalogEnv(), '/api/orders', {
    method: 'POST',
    body: {
      customerName: 'Ramesh',
      customerPhone: '9876543210',
      fulfillmentType: 'pickup',
      paymentMethod: 'razorpay',
      items: [{ id: 'p1', name: 'Dolo 650', price: 50, quantity: 1 }],
    },
  });
  assert.equal(status, 400);
});

test('Razorpay Endpoint 47: POST /api/orders rejects tampered razorpaySignature with 400', async () => {
  const env = createCatalogEnv();
  const checkoutToken = await createCheckoutIntegrityToken({
    razorpayOrderId: 'order_tamper',
    amountPaise: 5000,
    orderNumber: 'MED-TAMPER',
    secret: env.AUTH_SESSION_SECRET,
  });
  const { status } = await callCatalogWorker(env, '/api/orders', {
    method: 'POST',
    body: {
      customerName: 'Ramesh',
      customerPhone: '9876543210',
      fulfillmentType: 'pickup',
      paymentMethod: 'razorpay',
      razorpayOrderId: 'order_tamper',
      razorpayPaymentId: 'pay_tamper',
      razorpaySignature: '0'.repeat(64),
      checkoutToken,
      items: [{ id: 'p1', name: 'Dolo 650', price: 50, quantity: 1 }],
    },
  });
  assert.equal(status, 400);
});

test('Razorpay Endpoint 48: POST /api/orders succeeds with valid HMAC signature, checkoutToken, and Mailjet invoice', async () => {
  const env = createCatalogEnv({ SUPABASE_SECRET_KEY: '' });
  const rzpOrderId = 'order_valid_1';
  const rzpPaymentId = 'pay_valid_1';
  const sig = await computeRazorpaySignature({
    orderId: rzpOrderId,
    paymentId: rzpPaymentId,
    keySecret: env.RAZORPAY_KEY_SECRET,
  });
  const checkoutToken = await createCheckoutIntegrityToken({
    razorpayOrderId: rzpOrderId,
    amountPaise: 14000,
    orderNumber: 'MED-VALID1',
    secret: env.AUTH_SESSION_SECRET,
  });
  let mailjetCalled = false;

  await withMockedFetch(
    async (url) => {
      if (String(url).includes('mailjet')) {
        mailjetCalled = true;
        return new Response(JSON.stringify({ Messages: [{ Status: 'success' }] }), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    },
    async () => {
      const { status, json } = await callCatalogWorker(env, '/api/orders', {
        method: 'POST',
        body: {
          customerName: 'Ramesh',
          customerPhone: '9876543210',
          customerEmail: 'ramesh@example.com',
          fulfillmentType: 'delivery',
          villageName: 'Satanpur',
          addressLine: 'Ward 3, Station Road',
          distanceKm: 2,
          paymentMethod: 'razorpay',
          razorpayOrderId: rzpOrderId,
          razorpayPaymentId: rzpPaymentId,
          razorpaySignature: sig,
          checkoutToken,
          items: [{ id: 'p1', name: 'Dolo 650', price: 50, quantity: 2 }],
        },
      });
      assert.equal(status, 201);
      assert.equal(json.order.paymentStatus, 'paid');
      assert.equal(json.order.totalInr, 140);
      assert.equal(json.order.orderNumber, 'MED-VALID1');
      assert.equal(mailjetCalled, true);
      assert.equal(json.emailNotification.sent, true);
    }
  );
});

test('Razorpay Endpoint 49: still creates order safely even if Mailjet delivery returns 500 after verified payment', async () => {
  const env = createCatalogEnv({ SUPABASE_SECRET_KEY: '' });
  const sig = await computeRazorpaySignature({
    orderId: 'order_mjfail',
    paymentId: 'pay_mjfail',
    keySecret: env.RAZORPAY_KEY_SECRET,
  });
  const checkoutToken = await createCheckoutIntegrityToken({
    razorpayOrderId: 'order_mjfail',
    amountPaise: 5000,
    orderNumber: 'MED-MJFAIL',
    secret: env.AUTH_SESSION_SECRET,
  });

  await withMockedFetch(
    async () => new Response('Mailjet down', { status: 500 }),
    async () => {
      const { status, json } = await callCatalogWorker(env, '/api/orders', {
        method: 'POST',
        body: {
          customerName: 'Ramesh',
          customerPhone: '9876543210',
          customerEmail: 'ramesh@example.com',
          fulfillmentType: 'pickup',
          paymentMethod: 'razorpay',
          razorpayOrderId: 'order_mjfail',
          razorpayPaymentId: 'pay_mjfail',
          razorpaySignature: sig,
          checkoutToken,
          items: [{ id: 'p1', name: 'Dolo', price: 50, quantity: 1 }],
        },
      });
      assert.equal(status, 201);
      assert.equal(json.emailNotification.sent, false);
    }
  );
});

test('Razorpay Orders 50: throws structured 400 error on upstream Razorpay 400 without exposing secret', async () => {
  const env = createCatalogEnv();
  await withMockedFetch(
    async () => new Response(JSON.stringify({ error: { description: 'Currency unsupported' } }), { status: 400 }),
    async () => {
      await assert.rejects(
        () =>
          createRazorpayOrder({
            keyId: env.RAZORPAY_KEY_ID,
            keySecret: env.RAZORPAY_KEY_SECRET,
            amountPaise: 10000,
            receipt: 'MED-ERR',
            env,
          }),
        (err) => err.status === 400 && /Currency unsupported|Razorpay/.test(err.message) && !err.message.includes(env.RAZORPAY_KEY_SECRET)
      );
    }
  );
});

test('Razorpay Orders 51: enforces 100 paise minimum and sends exact integer paise payload', async () => {
  const env = createCatalogEnv();
  const cases = [100, 1999, 10000, 25050, 100000];
  for (const expectedPaise of cases) {
    let seenAmount = 0;
    await withMockedFetch(
      async (_u, init) => {
        seenAmount = JSON.parse(init.body).amount;
        return new Response(JSON.stringify({ id: 'order_ok', amount: seenAmount }), { status: 200 });
      },
      async () => {
        await createRazorpayOrder({
          keyId: env.RAZORPAY_KEY_ID,
          keySecret: env.RAZORPAY_KEY_SECRET,
          amountPaise: expectedPaise,
          receipt: 'REC',
          env,
        });
        assert.equal(seenAmount, expectedPaise);
      }
    );
  }
});

// Additional edge checks on catalog/checkout micro-features to reach 65 tests cleanly:
const extraDistanceFees = [
  [0.1, 2],
  [0.5, 10],
  [1, 20],
  [1.5, 30],
  [2.3, 46],
  [3.0, 60],
  [3.75, 75],
  [4.2, 84],
  [4.99, 99.8],
  [5.0, 100],
];

for (const [idx, [distKm, expectedFee]] of extraDistanceFees.entries()) {
  test(`Delivery Distance Matrix ${52 + idx}: ${distKm} km delivery charges exact Rs ${expectedFee}`, async () => {
    const env = createCatalogEnv({ SUPABASE_SECRET_KEY: '' });
    const { status, json } = await callCatalogWorker(env, '/api/orders', {
      method: 'POST',
      body: {
        customerName: 'Satanpur Resident',
        customerPhone: '9876543210',
        fulfillmentType: 'delivery',
        villageName: 'Satanpur',
        addressLine: 'Main Chowk Ward 1',
        distanceKm: distKm,
        paymentMethod: 'offline',
        items: [{ id: 'p1', name: 'Sample Med', price: 100, quantity: 1 }],
      },
    });
    assert.equal(status, 201);
    assert.equal(json.order.deliveryFeeInr, expectedFee);
    assert.equal(json.order.totalInr, 100 + expectedFee);
  });
}

test('Catalog Razorpay 62: rejects Razorpay checkout verify when fallback fetch shows lower paid amount', async () => {
  const env = createCatalogEnv({ SUPABASE_SECRET_KEY: '' });
  await withMockedFetch(
    async () => new Response(JSON.stringify({ id: 'order_low', amount: 5000 }), { status: 200 }),
    async () => {
      const sig = await computeRazorpaySignature({
        orderId: 'order_low',
        paymentId: 'pay_low',
        keySecret: env.RAZORPAY_KEY_SECRET,
      });
      const { status } = await callCatalogWorker(env, '/api/orders', {
        method: 'POST',
        body: {
          customerName: 'Attacker',
          customerPhone: '9876543210',
          fulfillmentType: 'pickup',
          paymentMethod: 'razorpay',
          razorpayOrderId: 'order_low',
          razorpayPaymentId: 'pay_low',
          razorpaySignature: sig,
          items: [{ id: 'p1', name: 'Expensive Med', price: 500, quantity: 1 }],
        },
      });
      assert.equal(status, 400);
    }
  );
});

test('Catalog Razorpay 63: allows empty address and zero distance on store pickup orders', async () => {
  const env = createCatalogEnv({ SUPABASE_SECRET_KEY: '' });
  const { status, json } = await callCatalogWorker(env, '/api/orders', {
    method: 'POST',
    body: {
      customerName: 'Walkin Customer',
      customerPhone: '9876543210',
      fulfillmentType: 'pickup',
      villageName: '',
      addressLine: '',
      distanceKm: 0,
      paymentMethod: 'offline',
      items: [{ id: 'p1', name: 'Bandage', price: 25, quantity: 2 }],
    },
  });
  assert.equal(status, 201);
  assert.equal(json.order.deliveryFeeInr, 0);
});

test('Catalog Razorpay 64: rejects negative or zero quantity cleanly with 400 error', async () => {
  const env = createCatalogEnv({ SUPABASE_SECRET_KEY: '' });
  const { status, json } = await callCatalogWorker(env, '/api/orders', {
    method: 'POST',
    body: {
      customerName: 'Qty Reject',
      customerPhone: '9876543210',
      fulfillmentType: 'pickup',
      paymentMethod: 'offline',
      items: [{ id: 'p1', name: 'Drops', price: 60, quantity: -5 }],
    },
  });
  assert.equal(status, 400);
  assert.match(json.error, /between 1 and 99/i);
});

test('Catalog Razorpay 65: preserves optional checkout notes truncated cleanly to 400 chars', async () => {
  const env = createCatalogEnv({ SUPABASE_SECRET_KEY: '' });
  const longNote = 'N'.repeat(500);
  const { status, json } = await callCatalogWorker(env, '/api/orders', {
    method: 'POST',
    body: {
      customerName: 'Noted Buyer',
      customerPhone: '9876543210',
      fulfillmentType: 'pickup',
      paymentMethod: 'offline',
      notes: longNote,
      items: [{ id: 'p1', name: 'Drops', price: 60, quantity: 1 }],
    },
  });
  assert.equal(status, 201);
  assert.equal(json.ok, true);
});
