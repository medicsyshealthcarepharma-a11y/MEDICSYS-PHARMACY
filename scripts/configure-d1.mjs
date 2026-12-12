#!/usr/bin/env node
/**
 * Medicsys Pharmacy — Unified Cloudflare D1 Configuration & Setup CLI
 *
 * Keeps `wrangler.jsonc` (`d1_databases[0]`) as the single source of truth for
 * Cloudflare D1 database name, database_id, and migrations_dir, syncs `.env`
 * (`CLOUDFLARE_D1_DATABASE_ID`) when present, and runs migrations/verification.
 *
 * Examples:
 *   npm run db:config
 *   npm run db:setup
 *   npm run db:setup:remote
 *   node scripts/configure-d1.mjs --name my-medicsys-db --create --both --migrate --verify
 *   node scripts/configure-d1.mjs --name my-medicsys-db --database-id 00000000-0000-4000-8000-000000000001
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = resolve(__dirname, '..');
export const WRANGLER_BIN = join(PROJECT_ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
export const WRANGLER_CONFIG_PATH = join(PROJECT_ROOT, 'wrangler.jsonc');
export const ENV_FILE_PATH = join(PROJECT_ROOT, '.env');
export const MIGRATIONS_DIR = join(PROJECT_ROOT, 'migrations');
export const COMPLETE_SQL_PATH = join(PROJECT_ROOT, 'scripts', 'sql', 'd1_complete_setup.sql');
export const REQUIRED_D1_TABLES = [
  'users',
  'otp_challenges',
  'sessions',
  'admins',
  'admin_sessions',
];

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DB_NAME_REGEX = /^[a-z0-9][a-z0-9-_]{1,62}$/i;

function stripJsonComments(raw) {
  return raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

export function readWranglerD1Config(configPath = WRANGLER_CONFIG_PATH) {
  if (!existsSync(configPath)) {
    throw new Error(`wrangler.jsonc was not found at ${configPath}`);
  }
  const raw = readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(stripJsonComments(raw));
  const list = Array.isArray(parsed.d1_databases) ? parsed.d1_databases : [];
  const primary = list.find((entry) => entry?.binding === 'DB') || list[0] || {};
  return {
    binding: primary.binding || 'DB',
    databaseName: primary.database_name || 'medicsys-pharmacy-db',
    databaseId: primary.database_id || '',
    migrationsDir: primary.migrations_dir || 'migrations',
    duplicateEntriesCount: Math.max(0, list.length - 1),
    config: parsed,
  };
}

export function updateWranglerD1Config(
  { databaseName, databaseId, binding = 'DB', migrationsDir = 'migrations' },
  configPath = WRANGLER_CONFIG_PATH
) {
  const current = readWranglerD1Config(configPath);
  const nextName = (databaseName ?? current.databaseName ?? '').trim();
  const nextId = (databaseId ?? current.databaseId ?? '').trim();

  if (!DB_NAME_REGEX.test(nextName)) {
    throw new Error(
      `Invalid D1 database_name "${nextName}". Use 2-63 letters, numbers, hyphens, or underscores.`
    );
  }
  if (nextId && !UUID_REGEX.test(nextId)) {
    throw new Error(`Invalid D1 database_id UUID "${nextId}".`);
  }

  const nextConfig = {
    ...current.config,
    d1_databases: [
      {
        binding: binding || current.binding || 'DB',
        database_name: nextName,
        database_id: nextId,
        migrations_dir: migrationsDir || current.migrationsDir || 'migrations',
      },
    ],
  };

  writeFileSync(configPath, `${JSON.stringify(nextConfig, null, '\t')}\n`, 'utf8');
  return readWranglerD1Config(configPath);
}

export function syncEnvDatabaseId(databaseId, envPath = ENV_FILE_PATH) {
  if (!databaseId || !existsSync(envPath)) {
    return { updated: false, reason: existsSync(envPath) ? 'empty-id' : 'no-env-file' };
  }
  const cleanId = String(databaseId).trim();
  if (!UUID_REGEX.test(cleanId)) {
    throw new Error(`Cannot sync invalid database_id UUID "${cleanId}" into .env`);
  }

  const content = readFileSync(envPath, 'utf8');
  const newline = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);
  let found = false;

  const updatedLines = lines.map((line) => {
    if (/^\s*CLOUDFLARE_D1_DATABASE_ID\s*=/.test(line)) {
      found = true;
      return `CLOUDFLARE_D1_DATABASE_ID="${cleanId}"`;
    }
    return line;
  });

  if (!found) {
    if (updatedLines.length > 0 && updatedLines[updatedLines.length - 1] !== '') {
      updatedLines.push('');
    }
    updatedLines.push(`CLOUDFLARE_D1_DATABASE_ID="${cleanId}"`);
  }

  writeFileSync(envPath, updatedLines.join(newline), 'utf8');
  return { updated: true, reason: found ? 'replaced' : 'appended' };
}

export function extractD1UuidFromOutput(outputText) {
  const text = String(outputText || '');
  const jsonMatch = text.match(/"database_id"\s*:\s*"([0-9a-f-]{36})"/i);
  if (jsonMatch) return jsonMatch[1];
  const uuidMatch = text.match(/\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i);
  return uuidMatch ? uuidMatch[1] : '';
}

export function parseConfigureD1Args(argv) {
  const opts = {
    name: '',
    databaseId: '',
    create: false,
    migrate: false,
    applySql: false,
    verify: false,
    setup: false,
    show: false,
    local: false,
    remote: false,
    both: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--show') opts.show = true;
    else if (arg === '--create') opts.create = true;
    else if (arg === '--migrate') opts.migrate = true;
    else if (arg === '--apply-sql') opts.applySql = true;
    else if (arg === '--verify') opts.verify = true;
    else if (arg === '--setup') opts.setup = true;
    else if (arg === '--local') opts.local = true;
    else if (arg === '--remote') opts.remote = true;
    else if (arg === '--both') opts.both = true;
    else if (arg === '--name' && i + 1 < argv.length) opts.name = argv[++i];
    else if (arg.startsWith('--name=')) opts.name = arg.slice('--name='.length);
    else if (arg === '--database-id' && i + 1 < argv.length) opts.databaseId = argv[++i];
    else if (arg.startsWith('--database-id=')) opts.databaseId = arg.slice('--database-id='.length);
    else {
      throw new Error(`Unknown or incomplete option: ${arg}`);
    }
  }

  if (opts.local && opts.remote) {
    throw new Error('Use --both instead of passing both --local and --remote.');
  }
  if (opts.setup) {
    if (!opts.applySql) opts.migrate = true;
    opts.verify = true;
  }

  return opts;
}

function runWrangler(args) {
  if (!existsSync(WRANGLER_BIN)) {
    throw new Error(`Wrangler CLI not found at ${WRANGLER_BIN}. Run "npm install" first.`);
  }
  const result = spawnSync(process.execPath, [WRANGLER_BIN, ...args], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) throw result.error;
  const combined = `${result.stdout || ''}\n${result.stderr || ''}`.trim();
  if (result.status !== 0) {
    throw new Error(combined || `wrangler exited with code ${result.status}`);
  }
  return { stdout: result.stdout || '', stderr: result.stderr || '' };
}

function printHelp() {
  console.log(`
Medicsys Pharmacy — Unified D1 Configuration CLI

Usage:
  node scripts/configure-d1.mjs [options]

Options:
  --show                   Display active D1 config from wrangler.jsonc (default)
  --name <dbName>          Update single D1 database_name in wrangler.jsonc
  --database-id <uuid>     Update D1 database_id in wrangler.jsonc and .env (if present)
  --create                 Create the D1 database in Cloudflare via wrangler and bind its ID
  --migrate                Apply SQL migrations from migrations/ using wrangler.jsonc name
  --apply-sql              Apply consolidated scripts/sql/d1_complete_setup.sql directly
  --verify                 Verify all 5 required D1 tables exist
  --setup                  Run migrations + verify together
  --local                  Target local Wrangler D1 emulator (default)
  --remote                 Target remote production Cloudflare D1 database
  --both                   Run migrate/verify against both --local and --remote
  -h, --help               Show this help text

Examples:
  npm run db:config
  npm run db:setup
  npm run db:setup:remote
  node scripts/configure-d1.mjs --name my-pharmacy-db --create --both --setup
`);
}

function resolveTargets(opts) {
  if (opts.both) return ['local', 'remote'];
  if (opts.remote) return ['remote'];
  return ['local'];
}

function verifyD1Tables(databaseName, target) {
  const targetFlag = target === 'remote' ? '--remote' : '--local';
  const sql = "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name;";
  const { stdout } = runWrangler([
    'd1',
    'execute',
    databaseName,
    targetFlag,
    '--yes',
    '--json',
    '--command',
    sql,
  ]);
  const parsed = JSON.parse(stdout.trim() || '[]');
  const rows = parsed?.[parsed.length - 1]?.results || [];
  const present = new Set(rows.map((r) => String(r.name)));
  const missing = REQUIRED_D1_TABLES.filter((table) => !present.has(table));
  if (missing.length > 0) {
    throw new Error(
      `D1 (${target}) missing tables: ${missing.join(', ')}. Run --migrate or --setup first.`
    );
  }
  return REQUIRED_D1_TABLES;
}

async function main() {
  const opts = parseConfigureD1Args(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  let cfg = readWranglerD1Config();

  if (opts.name || opts.databaseId || cfg.duplicateEntriesCount > 0) {
    cfg = updateWranglerD1Config({
      databaseName: opts.name || cfg.databaseName,
      databaseId: opts.databaseId || cfg.databaseId,
      binding: cfg.binding,
      migrationsDir: cfg.migrationsDir,
    });
    if (opts.databaseId) {
      syncEnvDatabaseId(cfg.databaseId);
    }
    console.log(`Updated single D1 config in wrangler.jsonc -> ${cfg.databaseName} (${cfg.databaseId || 'unset'})`);
  }

  if (opts.create) {
    const targetName = opts.name || cfg.databaseName;
    console.log(`Creating Cloudflare D1 database "${targetName}"...`);
    const { stdout, stderr } = runWrangler(['d1', 'create', targetName]);
    const createdId = extractD1UuidFromOutput(`${stdout}\n${stderr}`);
    if (!createdId) {
      throw new Error(
        `D1 database created, but could not parse UUID automatically.\n${stdout}\n${stderr}`
      );
    }
    cfg = updateWranglerD1Config({
      databaseName: targetName,
      databaseId: createdId,
      binding: cfg.binding,
      migrationsDir: cfg.migrationsDir,
    });
    const envSync = syncEnvDatabaseId(createdId);
    console.log(`Bound D1 database "${cfg.databaseName}" -> ${cfg.databaseId}`);
    if (envSync.updated) {
      console.log(`Synced CLOUDFLARE_D1_DATABASE_ID into .env (${envSync.reason}).`);
    }
  }

  const targets = resolveTargets(opts);

  if (opts.migrate) {
    for (const target of targets) {
      const flag = target === 'remote' ? '--remote' : '--local';
      console.log(`Applying migrations to ${cfg.databaseName} (${target})...`);
      runWrangler(['d1', 'migrations', 'apply', cfg.databaseName, flag, '--yes']);
      console.log(`Migrations applied cleanly (${target}).`);
    }
  }

  if (opts.applySql) {
    if (!existsSync(COMPLETE_SQL_PATH)) {
      throw new Error(`Consolidated D1 SQL not found at ${COMPLETE_SQL_PATH}`);
    }
    for (const target of targets) {
      const flag = target === 'remote' ? '--remote' : '--local';
      console.log(`Applying scripts/sql/d1_complete_setup.sql to ${cfg.databaseName} (${target})...`);
      runWrangler(['d1', 'execute', cfg.databaseName, flag, '--yes', '--file', COMPLETE_SQL_PATH]);
      console.log(`Consolidated D1 SQL executed cleanly (${target}).`);
    }
  }

  if (opts.verify) {
    for (const target of targets) {
      const verified = verifyD1Tables(cfg.databaseName, target);
      console.log(`Verified ${verified.length} D1 tables (${target}): ${verified.join(', ')}`);
    }
  }

  const hasMutatingAction = Boolean(
    opts.name || opts.databaseId || opts.create || opts.migrate || opts.applySql || opts.verify
  );

  if (opts.show || !hasMutatingAction) {
    const latest = readWranglerD1Config();
    console.log('\nMedicsys Pharmacy — Active D1 Configuration (wrangler.jsonc)');
    console.log(`  Binding:        ${latest.binding}`);
    console.log(`  Database Name:  ${latest.databaseName}`);
    console.log(`  Database ID:    ${latest.databaseId || '(not set)'}`);
    console.log(`  Migrations Dir: ${latest.migrationsDir}`);
    console.log(`  Consolidated SQL: scripts/sql/d1_complete_setup.sql\n`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`\nError: ${err?.message || err}\n`);
    process.exit(1);
  });
}
