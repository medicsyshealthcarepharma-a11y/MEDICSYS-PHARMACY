#!/usr/bin/env node
/**
 * Medicsys Pharmacy — CLI Admin Provisioning Tool
 *
 * Adds or updates administrator accounts directly in Cloudflare D1 (`admins` table).
 * Public signup is intentionally disabled for admins; use this CLI via CMD/PowerShell/Terminal.
 *
 * Examples:
 *   npm run admin:add
 *   node scripts/create-admin.mjs --email admin@medicsyspharmacy.in --password "StrongPass!123" --name "Raju Kumar"
 *   node scripts/create-admin.mjs --remote --email admin@medicsyspharmacy.in --password "StrongPass!123"
 *   node scripts/create-admin.mjs --update-password --email admin@medicsyspharmacy.in
 *   node scripts/create-admin.mjs --list
 */

import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

import { hashPassword } from '../worker/lib/crypto.js';
import {
  isValidEmail,
  normalizeEmail,
  normalizeFullName,
  validatePassword,
} from '../worker/lib/validation.js';
import { readWranglerD1Config } from './configure-d1.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');
const WRANGLER_BIN = join(PROJECT_ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

function resolveTargetDbName(explicitName = '') {
  if (explicitName && String(explicitName).trim()) {
    return String(explicitName).trim();
  }
  return readWranglerD1Config().databaseName;
}

function loadDotEnvIfPresent() {
  const envPath = join(PROJECT_ROOT, '.env');
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function printHelp() {
  console.log(`
Medicsys Pharmacy — Admin CLI Utility

Usage:
  node scripts/create-admin.mjs [options]

Options:
  --email <email>       Admin email address
  --password <pass>     Admin password (8-128 chars; omit to enter securely interactively)
  --name <fullName>     Admin display name (default: "Medicsys Admin")
  --update-password     Update password & unlock/activate an existing admin account
  --list                List all configured admins (without password hashes)
  --deactivate          Disable login and revoke active sessions for --email
  --activate            Re-enable login for --email
  --db <dbName>         Override D1 database_name from wrangler.jsonc
  --local               Target local Wrangler D1 emulator (default)
  --remote              Target live production Cloudflare D1 database
  -h, --help            Show this help text

CMD Examples:
  npm run admin:add
  node scripts/create-admin.mjs --email admin@medicsyspharmacy.in --password "YourStrongPassword123!"
  node scripts/create-admin.mjs --remote --email admin@medicsyspharmacy.in
  node scripts/create-admin.mjs --update-password --email admin@medicsyspharmacy.in
`);
}

function parseArgs(argv) {
  const opts = {
    email: '',
    password: '',
    name: '',
    db: '',
    updatePassword: false,
    list: false,
    deactivate: false,
    activate: false,
    remote: false,
    local: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--remote') opts.remote = true;
    else if (arg === '--local') opts.local = true;
    else if (arg === '--update-password') opts.updatePassword = true;
    else if (arg === '--list') opts.list = true;
    else if (arg === '--deactivate') opts.deactivate = true;
    else if (arg === '--activate') opts.activate = true;
    else if (arg === '--db' && i + 1 < argv.length) opts.db = argv[++i];
    else if (arg.startsWith('--db=')) opts.db = arg.slice('--db='.length);
    else if (arg === '--email' && i + 1 < argv.length) opts.email = argv[++i];
    else if (arg.startsWith('--email=')) opts.email = arg.slice('--email='.length);
    else if (arg === '--password' && i + 1 < argv.length) opts.password = argv[++i];
    else if (arg.startsWith('--password=')) opts.password = arg.slice('--password='.length);
    else if (arg === '--name' && i + 1 < argv.length) opts.name = argv[++i];
    else if (arg.startsWith('--name=')) opts.name = arg.slice('--name='.length);
    else {
      throw new Error(`Unknown or incomplete option: ${arg}`);
    }
  }

  if (opts.local && opts.remote) {
    throw new Error('Cannot specify both --local and --remote at the same time.');
  }
  if (opts.activate && opts.deactivate) {
    throw new Error('Cannot specify both --activate and --deactivate at the same time.');
  }

  return opts;
}

function sqlLiteral(value) {
  if (value === null || value === undefined) return 'NULL';
  const str = String(value);
  if (str.includes('\0')) {
    throw new Error('Input contains invalid null byte.');
  }
  return `'${str.replace(/'/g, "''")}'`;
}

function ensureAdminTablesSql() {
  return `
CREATE TABLE IF NOT EXISTS admins (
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
);
CREATE INDEX IF NOT EXISTS idx_admins_email ON admins(email);
CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  ip_address TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_token_hash ON admin_sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_admin_id ON admin_sessions(admin_id);
`.trim();
}

function executeD1Sql(sqlStatements, { remote, dbName }) {
  if (!existsSync(WRANGLER_BIN)) {
    throw new Error(
      `Wrangler CLI was not found at ${WRANGLER_BIN}. Run "npm install" first.`
    );
  }

  const targetDb = resolveTargetDbName(dbName);
  const tempSqlFile = join(tmpdir(), `medicsys-admin-${randomUUID()}.sql`);
  writeFileSync(tempSqlFile, sqlStatements, 'utf8');

  try {
    const targetFlag = remote ? '--remote' : '--local';
    const result = spawnSync(
      process.execPath,
      [WRANGLER_BIN, 'd1', 'execute', targetDb, targetFlag, '--yes', '--json', '--file', tempSqlFile],
      {
        cwd: PROJECT_ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    if (result.error) {
      throw result.error;
    }

    if (result.status !== 0) {
      const errMsg = (result.stderr || result.stdout || '').trim();
      throw new Error(errMsg || `Wrangler exited with status ${result.status}`);
    }

    const stdout = (result.stdout || '').trim();
    try {
      return JSON.parse(stdout);
    } catch {
      return [];
    }
  } finally {
    try {
      unlinkSync(tempSqlFile);
    } catch {
      // Ignore cleanup failure
    }
  }
}

async function promptHiddenPassword(label) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await rl.question(label);
    } finally {
      rl.close();
    }
  }

  return new Promise((resolvePrompt, rejectPrompt) => {
    process.stdout.write(label);
    const stdin = process.stdin;
    const wasRaw = Boolean(stdin.isRaw);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let value = '';

    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(wasRaw);
      stdin.pause();
    };

    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          cleanup();
          process.stdout.write('\n');
          resolvePrompt(value);
          return;
        }
        if (ch === '\u0003') {
          cleanup();
          process.stdout.write('\n');
          rejectPrompt(new Error('Cancelled by user.'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
            process.stdout.write('\b \b');
          }
          continue;
        }
        value += ch;
        process.stdout.write('*');
      }
    };

    stdin.on('data', onData);
  });
}

async function main() {
  loadDotEnvIfPresent();
  const opts = parseArgs(process.argv.slice(2));

  if (opts.help) {
    printHelp();
    return;
  }

  const targetRemote = opts.remote;
  const targetDb = resolveTargetDbName(opts.db);
  const targetLabel = targetRemote
    ? `REMOTE Cloudflare D1 (${targetDb})`
    : `LOCAL Wrangler D1 (${targetDb})`;
  console.log(`\nMedicsys Admin CLI -> Target: ${targetLabel}\n`);

  if (opts.list) {
    const output = executeD1Sql(
      `${ensureAdminTablesSql()}
SELECT id, full_name, email, role, is_active, failed_login_attempts, last_login_at, created_at
FROM admins
ORDER BY created_at DESC;`,
      { remote: targetRemote, dbName: targetDb }
    );
    const rows = output?.[output.length - 1]?.results || [];
    if (rows.length === 0) {
      console.log('No admin accounts exist yet.');
      return;
    }
    console.table(
      rows.map((r) => ({
        email: r.email,
        fullName: r.full_name,
        role: r.role,
        active: Boolean(r.is_active),
        failedAttempts: r.failed_login_attempts,
        lastLoginAt: r.last_login_at || '-',
      }))
    );
    return;
  }

  const rl =
    !opts.email || (!opts.deactivate && !opts.activate && !opts.name)
      ? readline.createInterface({ input: process.stdin, output: process.stdout })
      : null;

  try {
    if (!opts.email && rl) {
      opts.email = await rl.question('Admin Email: ');
    }

    const cleanEmail = normalizeEmail(opts.email);
    if (!isValidEmail(cleanEmail)) {
      throw new Error('Please provide a valid admin email address.');
    }

    if (opts.deactivate || opts.activate) {
      rl?.close();
      const existingCheck = executeD1Sql(
        `${ensureAdminTablesSql()}
SELECT id, email FROM admins WHERE email = ${sqlLiteral(cleanEmail)} LIMIT 1;`,
        { remote: targetRemote, dbName: targetDb }
      );
      const existing = existingCheck?.[existingCheck.length - 1]?.results?.[0];
      if (!existing) {
        throw new Error(`No admin account found for ${cleanEmail}.`);
      }

      const nowIso = new Date().toISOString();
      if (opts.deactivate) {
        executeD1Sql(
          `UPDATE admins SET is_active = 0, updated_at = ${sqlLiteral(nowIso)} WHERE id = ${sqlLiteral(existing.id)};
DELETE FROM admin_sessions WHERE admin_id = ${sqlLiteral(existing.id)};`,
          { remote: targetRemote, dbName: targetDb }
        );
        console.log(`Admin deactivated and sessions revoked: ${cleanEmail}`);
      } else {
        executeD1Sql(
          `UPDATE admins SET is_active = 1, failed_login_attempts = 0, locked_until = NULL, updated_at = ${sqlLiteral(nowIso)} WHERE id = ${sqlLiteral(existing.id)};`,
          { remote: targetRemote, dbName: targetDb }
        );
        console.log(`Admin reactivated and unlocked: ${cleanEmail}`);
      }
      return;
    }

    if (!opts.name && rl && !opts.updatePassword) {
      const enteredName = await rl.question('Admin Name (default: Medicsys Admin): ');
      opts.name = enteredName || 'Medicsys Admin';
    }
    rl?.close();

    const cleanName = normalizeFullName(opts.name || 'Medicsys Admin');
    if (cleanName.length < 2 || cleanName.length > 100) {
      throw new Error('Admin name must be between 2 and 100 characters.');
    }

    let plainPassword = opts.password;
    if (!plainPassword) {
      plainPassword = await promptHiddenPassword('Admin Password (min 8 chars): ');
      const confirm = await promptHiddenPassword('Confirm Password: ');
      if (plainPassword !== confirm) {
        throw new Error('Passwords do not match.');
      }
    }

    const pwdError = validatePassword(plainPassword);
    if (pwdError) {
      throw new Error(pwdError);
    }

    const existingCheck = executeD1Sql(
      `${ensureAdminTablesSql()}
SELECT id, email FROM admins WHERE email = ${sqlLiteral(cleanEmail)} LIMIT 1;`,
      { remote: targetRemote, dbName: targetDb }
    );
    const existing = existingCheck?.[existingCheck.length - 1]?.results?.[0];
    const passwordHash = await hashPassword(plainPassword);
    const nowIso = new Date().toISOString();

    if (existing) {
      if (!opts.updatePassword) {
        throw new Error(
          `Admin "${cleanEmail}" already exists. Re-run with --update-password to rotate their password.`
        );
      }

      executeD1Sql(
        `UPDATE admins
SET password_hash = ${sqlLiteral(passwordHash)},
    is_active = 1,
    failed_login_attempts = 0,
    locked_until = NULL,
    updated_at = ${sqlLiteral(nowIso)}
WHERE id = ${sqlLiteral(existing.id)};
DELETE FROM admin_sessions WHERE admin_id = ${sqlLiteral(existing.id)};`,
        { remote: targetRemote, dbName: targetDb }
      );
      console.log(`\nPassword updated and active sessions cleared for admin: ${cleanEmail}\n`);
      return;
    }

    const adminId = randomUUID();
    executeD1Sql(
      `INSERT INTO admins (
  id, full_name, email, password_hash, role, is_active, failed_login_attempts, locked_until, last_login_at, created_at, updated_at
) VALUES (
  ${sqlLiteral(adminId)},
  ${sqlLiteral(cleanName)},
  ${sqlLiteral(cleanEmail)},
  ${sqlLiteral(passwordHash)},
  'admin',
  1,
  0,
  NULL,
  NULL,
  ${sqlLiteral(nowIso)},
  ${sqlLiteral(nowIso)}
);`,
      { remote: targetRemote, dbName: targetDb }
    );

    console.log(`\nAdmin created successfully in ${targetLabel}!`);
    console.log(`  Email: ${cleanEmail}`);
    console.log(`  Name:  ${cleanName}`);
    console.log('  URL:   /admin (redirects to /admin/login until signed in)\n');
  } finally {
    rl?.close();
  }
}

main().catch((err) => {
  console.error(`\nError: ${err?.message || err}\n`);
  process.exit(1);
});
