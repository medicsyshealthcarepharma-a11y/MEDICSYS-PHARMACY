/**
 * Cloudflare D1 access layer.
 * Uses the native `env.DB` binding by default, with an optional REST API adapter
 * when `CLOUDFLARE_D1_USE_REMOTE_API === "true"` or `env.DB` is unavailable.
 */

import { errorResponse } from './http.js';

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    phone TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    email_verified INTEGER NOT NULL DEFAULT 0,
    address_line TEXT NOT NULL DEFAULT '',
    city TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT '',
    pincode TEXT NOT NULL DEFAULT '',
    order_alerts INTEGER NOT NULL DEFAULT 1,
    health_tips_digest INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)`,
  `CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone)`,
  `CREATE TABLE IF NOT EXISTS otp_challenges (
    id TEXT PRIMARY KEY,
    purpose TEXT NOT NULL,
    email TEXT NOT NULL,
    otp_salt TEXT NOT NULL,
    otp_hash TEXT NOT NULL,
    payload_json TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    expires_at TEXT NOT NULL,
    consumed_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_otp_email_purpose ON otp_challenges(email, purpose, created_at)`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS admins (
    id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL DEFAULT 'Medicsys Admin',
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'admin',
    is_active INTEGER NOT NULL DEFAULT 1,
    failed_login_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    last_login_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_admins_email ON admins(email)`,
  `CREATE TABLE IF NOT EXISTS admin_sessions (
    id TEXT PRIMARY KEY,
    admin_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    ip_address TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_admin_sessions_token_hash ON admin_sessions(token_hash)`,
  `CREATE INDEX IF NOT EXISTS idx_admin_sessions_admin_id ON admin_sessions(admin_id)`,
];

let schemaInitialized = false;
let schemaInitPromise = null;

/**
 * Lightweight D1 HTTP API adapter implementing `.prepare().bind().first()/.all()/.run()` and `.batch()`.
 */
function createRemoteD1Adapter({ accountId, databaseId, apiToken }) {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
    accountId
  )}/d1/database/${encodeURIComponent(databaseId)}/query`;

  async function executeQuery(sql, params) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ sql, params }),
    });

    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.success) {
      const msg =
        data?.errors?.[0]?.message || `Cloudflare D1 HTTP query failed (${response.status}).`;
      throw new Error(msg);
    }

    const firstResult = Array.isArray(data.result) ? data.result[0] : data.result;
    return {
      success: Boolean(firstResult?.success ?? true),
      results: Array.isArray(firstResult?.results) ? firstResult.results : [],
      meta: firstResult?.meta || {},
    };
  }

  function makeStatement(sql, params = []) {
    return {
      sql,
      params,
      bind(...boundParams) {
        return makeStatement(sql, boundParams);
      },
      async first(colName) {
        const res = await executeQuery(sql, params);
        const row = res.results[0] ?? null;
        if (!row) return null;
        return colName ? row[colName] : row;
      },
      async all() {
        return executeQuery(sql, params);
      },
      async run() {
        return executeQuery(sql, params);
      },
    };
  }

  return {
    prepare(sql) {
      return makeStatement(sql);
    },
    async batch(statements) {
      const results = [];
      for (const stmt of statements) {
        results.push(await stmt.run());
      }
      return results;
    },
  };
}

/**
 * Resolve the active D1 database handle from Worker env.
 */
export function resolveDatabase(env) {
  const useRemoteApi = String(env?.CLOUDFLARE_D1_USE_REMOTE_API || '').toLowerCase() === 'true';
  const nativeBinding = env?.DB || env?.medicsys_pharmacy_db || null;

  if (useRemoteApi || !nativeBinding) {
    const accountId = env?.CLOUDFLARE_ACCOUNT_ID;
    const databaseId = env?.CLOUDFLARE_D1_DATABASE_ID;
    const apiToken = env?.CLOUDFLARE_API_TOKEN;

    if (accountId && databaseId && apiToken) {
      return {
        ok: true,
        db: createRemoteD1Adapter({ accountId, databaseId, apiToken }),
      };
    }

    if (useRemoteApi) {
      return {
        ok: false,
        response: errorResponse(
          'CLOUDFLARE_D1_USE_REMOTE_API is enabled, but CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID, or CLOUDFLARE_API_TOKEN is missing.',
          503
        ),
      };
    }
  }

  if (nativeBinding) {
    return { ok: true, db: nativeBinding };
  }

  return {
    ok: false,
    response: errorResponse(
      'Cloudflare D1 binding (DB) is not configured. Check wrangler.jsonc and D1 setup.',
      503
    ),
  };
}

/**
 * Ensure tables and indexes exist once per Worker isolate.
 */
export async function ensureSchema(db) {
  if (schemaInitialized) return;
  if (!schemaInitPromise) {
    schemaInitPromise = (async () => {
      const statements = SCHEMA_STATEMENTS.map((sql) => db.prepare(sql));
      await db.batch(statements);
      schemaInitialized = true;
    })().catch((err) => {
      schemaInitPromise = null;
      throw err;
    });
  }
  await schemaInitPromise;
}

/**
 * Convert a D1 `users` row into a safe client-facing user object (never includes password_hash).
 */
export function serializeUser(row, deliveryAccess = null) {
  if (!row) return null;
  return {
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone,
    emailVerified: Boolean(row.email_verified),
    addressLine: row.address_line || '',
    city: row.city || '',
    state: row.state || '',
    pincode: row.pincode || '',
    orderAlerts: Boolean(row.order_alerts),
    healthTipsDigest: Boolean(row.health_tips_digest),
    canScanQr: Boolean(deliveryAccess?.canScanQr),
    deliveryRole: deliveryAccess?.deliveryRole || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function findUserByEmail(db, email) {
  return db.prepare('SELECT * FROM users WHERE email = ? LIMIT 1').bind(email).first();
}

export async function findUserByPhone(db, phone) {
  return db.prepare('SELECT * FROM users WHERE phone = ? LIMIT 1').bind(phone).first();
}

export async function findUserById(db, id) {
  return db.prepare('SELECT * FROM users WHERE id = ? LIMIT 1').bind(id).first();
}

/**
 * Convert a D1 `admins` row into a safe client-facing admin object (never includes password_hash).
 */
export function serializeAdmin(row) {
  if (!row) return null;
  return {
    id: row.id,
    fullName: row.full_name || 'Medicsys Admin',
    email: row.email,
    role: row.role || 'admin',
    isActive: Boolean(row.is_active),
    lastLoginAt: row.last_login_at || null,
    createdAt: row.created_at,
  };
}

export async function findAdminByEmail(db, email) {
  return db.prepare('SELECT * FROM admins WHERE email = ? LIMIT 1').bind(email).first();
}

export async function findAdminById(db, id) {
  return db.prepare('SELECT * FROM admins WHERE id = ? LIMIT 1').bind(id).first();
}
