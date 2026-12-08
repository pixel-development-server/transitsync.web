#!/usr/bin/env node
/**
 * TransitSync — full asset + data reload gate.
 *
 * This is the "check everything, load everything again" step used by every
 * start/restart path. It is deliberately NON-DESTRUCTIVE: production data is
 * read and verified, never reset or reseeded.
 *
 * Modes:
 *   node scripts/full-check.mjs --local
 *       Audit every local asset file in source and dist, verify every manifest
 *       URL resolves to a real file, and run read-only database checks.
 *
 *   node scripts/full-check.mjs --live http://127.0.0.1:8080
 *       Fetch EVERY shipped asset again with a unique cache-buster and compare
 *       the response bytes with the current source file. This proves the origin
 *       is serving the freshly built files, not a cached/stale copy.
 *
 *   node scripts/full-check.mjs --all http://127.0.0.1:8080
 *       Both of the above.
 *
 * Exit code 0 = all checks passed, 1 = at least one failure.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ASSETS } from '../client/src/config/assets.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.resolve(here, '..');
const publicDir = path.join(root, 'client', 'public');
const distDir = path.join(root, 'client', 'dist');
const sourceAssetsDir = path.join(publicDir, 'assets');
const distAssetsDir = path.join(distDir, 'assets');

const CORE_TABLES = [
  'institutions',
  'institution_email_domains',
  'roles',
  'permissions',
  'role_permissions',
  'user_permissions',
  'users',
  'user_devices',
  'login_sessions',
  'login_challenges',
  'email_otp_codes',
  'routes',
  'route_stops',
  'buses',
  'students',
  'scan_events',
  'visitor_counts',
  'student_bookings',
  'alerts',
  'audit_logs',
  'settings',
  'system_meta',
  'schema_migrations',
];

const REQUIRED_SEEDED = [
  'institutions',
  'roles',
  'permissions',
  'users',
  'routes',
  'buses',
  'students',
  'settings',
];

const ORPHAN_CHECKS = [
  ['users.tenant_id', 'SELECT COUNT(*) AS n FROM users u LEFT JOIN institutions i ON u.tenant_id = i.id WHERE u.tenant_id IS NOT NULL AND i.id IS NULL'],
  ['students.tenant_id', 'SELECT COUNT(*) AS n FROM students s LEFT JOIN institutions i ON s.tenant_id = i.id WHERE s.tenant_id IS NOT NULL AND i.id IS NULL'],
  ['buses.tenant_id', 'SELECT COUNT(*) AS n FROM buses b LEFT JOIN institutions i ON b.tenant_id = i.id WHERE b.tenant_id IS NOT NULL AND i.id IS NULL'],
  ['routes.tenant_id', 'SELECT COUNT(*) AS n FROM routes r LEFT JOIN institutions i ON r.tenant_id = i.id WHERE r.tenant_id IS NOT NULL AND i.id IS NULL'],
  ['students.user_id', 'SELECT COUNT(*) AS n FROM students s LEFT JOIN users u ON s.user_id = u.id WHERE s.user_id IS NOT NULL AND u.id IS NULL'],
  ['login_sessions.user_id', 'SELECT COUNT(*) AS n FROM login_sessions ls LEFT JOIN users u ON ls.user_id = u.id WHERE u.id IS NULL'],
];

function makeReporter(log) {
  const failures = [];
  const say = (line) => { if (log) log(line); };
  const ok = (name, detail) => say(`[full-check] OK   ${name}${detail ? ` — ${detail}` : ''}`);
  const fail = (name, detail) => {
    failures.push(`${name}${detail ? `: ${detail}` : ''}`);
    say(`[full-check] FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  };
  return { failures, ok, fail };
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function nonEmptyFile(file) {
  try {
    return statSync(file).isFile() && statSync(file).size > 0;
  } catch {
    return false;
  }
}

/** Every file actually shipped under public/assets, including license files. */
function listAssetFiles(dir, base = dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listAssetFiles(full, base, out);
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort((a, b) => a.localeCompare(b));
}

/** Every URL in the central manifest, reduced to its local asset path. */
function collectManifestPaths() {
  const found = new Set();
  const walk = (value) => {
    if (typeof value === 'string' && value.startsWith('/assets/')) {
      found.add(value.split('?')[0]);
    } else if (value && typeof value === 'object') {
      for (const child of Object.values(value)) walk(child);
    }
  };
  walk(ASSETS);
  return [...found].sort((a, b) => a.localeCompare(b));
}

export function shippedAssetPaths() {
  const paths = new Set(collectManifestPaths());
  for (const rel of listAssetFiles(sourceAssetsDir, sourceAssetsDir)) paths.add(`/assets/${rel}`);
  return [...paths].sort((a, b) => a.localeCompare(b));
}

function localPathFor(urlPath) {
  return urlPath.replace(/^\/assets\//, '');
}

/** --- local audit ---------------------------------------------------------- */
export function auditLocalAssets(log) {
  const { failures, ok, fail } = makeReporter(log);
  const sourceFiles = listAssetFiles(sourceAssetsDir, sourceAssetsDir);
  const manifestPaths = collectManifestPaths();
  const allPaths = shippedAssetPaths();

  if (sourceFiles.length === 0) {
    fail('local asset folders', 'no files found under client/public/assets');
    return { ok: false, failures, checked: 0 };
  }

  const missingSource = allPaths.filter((urlPath) => !nonEmptyFile(path.join(sourceAssetsDir, localPathFor(urlPath))));
  missingSource.length === 0
    ? ok('local asset files', `${sourceFiles.length} source files verified`)
    : fail('local asset files', `missing or empty: ${missingSource.join(', ')}`);

  const missingManifest = manifestPaths.filter((urlPath) => !nonEmptyFile(path.join(sourceAssetsDir, localPathFor(urlPath))));
  missingManifest.length === 0
    ? ok('central asset manifest', `${manifestPaths.length} mapped URLs resolve to local files`)
    : fail('central asset manifest', `broken mappings: ${missingManifest.join(', ')}`);

  const missingDist = allPaths.filter((urlPath) => !nonEmptyFile(path.join(distAssetsDir, localPathFor(urlPath))));
  missingDist.length === 0
    ? ok('built asset files', `${allPaths.length} assets present in client/dist`)
    : fail('built asset files', `missing or empty: ${missingDist.join(', ')}`);

  const changed = allPaths.filter((urlPath) => {
    const source = path.join(sourceAssetsDir, localPathFor(urlPath));
    const built = path.join(distAssetsDir, localPathFor(urlPath));
    return nonEmptyFile(source) && nonEmptyFile(built)
      && sha256(readFileSync(source)) !== sha256(readFileSync(built));
  });
  changed.length === 0
    ? ok('built asset bytes', 'dist copies match the current source files')
    : fail('built asset bytes', `different from source: ${changed.join(', ')}`);

  return { ok: failures.length === 0, failures, checked: allPaths.length };
}

/** --- read-only database verification -------------------------------------- */
export async function verifyData(log) {
  const { failures, ok, fail } = makeReporter(log);
  let closeDb;

  try {
    const dbModule = await import('../server/db.js');
    const { pool } = dbModule;
    closeDb = dbModule.closeDb;

    const [[ping]] = await pool.query('SELECT 1 AS alive');
    ping?.alive === 1
      ? ok('database connection', 'MySQL/MariaDB reachable')
      : fail('database connection', 'SELECT 1 did not answer');

    const [tableRows] = await pool.query(
      `SELECT TABLE_NAME AS name FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${CORE_TABLES.map(() => '?').join(', ')})`,
      CORE_TABLES,
    );
    const present = new Set(tableRows.map((row) => row.name));
    const missingTables = CORE_TABLES.filter((name) => !present.has(name));
    missingTables.length === 0
      ? ok('database schema', `${CORE_TABLES.length}/${CORE_TABLES.length} required tables present`)
      : fail('database schema', `missing tables: ${missingTables.join(', ')}`);

    const counts = {};
    for (const table of present) {
      const [[row]] = await pool.query(`SELECT COUNT(*) AS n FROM \`${table}\``);
      counts[table] = Number(row?.n ?? 0);
    }

    const emptySeed = REQUIRED_SEEDED.filter((name) => !counts[name]);
    emptySeed.length === 0
      ? ok('seed data', REQUIRED_SEEDED.map((name) => `${name}=${counts[name]}`).join(', '))
      : fail('seed data', `empty required tables: ${emptySeed.join(', ')}`);

    const [[activeInstitutions]] = await pool.query(
      "SELECT COUNT(*) AS n FROM institutions WHERE status = 'ACTIVE' AND deleted_at IS NULL",
    );
    Number(activeInstitutions?.n ?? 0) > 0
      ? ok('active campus', `${activeInstitutions.n} active institution(s)`)
      : fail('active campus', 'no ACTIVE institution found');

    const [[activeUsers]] = await pool.query("SELECT COUNT(*) AS n FROM users WHERE status = 'active'");
    Number(activeUsers?.n ?? 0) > 0
      ? ok('active accounts', `${activeUsers.n} active user(s)`)
      : fail('active accounts', 'no active user found');

    const orphans = [];
    for (const [name, sql] of ORPHAN_CHECKS) {
      const [[row]] = await pool.query(sql);
      const n = Number(row?.n ?? 0);
      if (n > 0) orphans.push(`${name}=${n}`);
    }
    orphans.length === 0
      ? ok('data integrity', `${ORPHAN_CHECKS.length} tenant/user reference checks passed`)
      : fail('data integrity', `orphan references: ${orphans.join(', ')}`);

    const transactional = ['scan_events', 'student_bookings', 'alerts', 'audit_logs']
      .map((name) => `${name}=${counts[name] ?? 0}`).join(', ');
    ok('transactional data', transactional);
  } catch (error) {
    fail('database verification', error?.message || String(error));
  } finally {
    if (closeDb) {
      try { await closeDb(); } catch { /* best effort */ }
    }
  }

  return { ok: failures.length === 0, failures };
}

/** --- live reload check ---------------------------------------------------- */
export async function reloadLiveAssets(baseUrl = 'http://127.0.0.1:8080', log) {
  const { failures, ok, fail } = makeReporter(log);
  const paths = shippedAssetPaths();
  const stamp = Date.now().toString(36);
  let loaded = 0;

  // Small batches keep the check fast without hammering the origin.
  const concurrency = 8;
  for (let i = 0; i < paths.length; i += concurrency) {
    const batch = paths.slice(i, i + concurrency);
    await Promise.all(batch.map(async (urlPath, offset) => {
      const index = i + offset;
      const source = path.join(sourceAssetsDir, localPathFor(urlPath));
      try {
        const url = new URL(urlPath, baseUrl);
        url.searchParams.set('v', `reload-${stamp}-${index}`);
        const response = await fetch(url, {
          cache: 'no-store',
          signal: AbortSignal.timeout(12_000),
        });
        const bytes = Buffer.from(await response.arrayBuffer());
        const contentType = response.headers.get('content-type') || '';
        if (!response.ok) {
          fail(urlPath, `HTTP ${response.status}`);
          return;
        }
        if (contentType.includes('text/html')) {
          fail(urlPath, 'origin returned HTML instead of the asset');
          return;
        }
        if (sha256(bytes) !== sha256(readFileSync(source))) {
          fail(urlPath, 'served bytes differ from the current source file');
          return;
        }
        loaded += 1;
      } catch (error) {
        fail(urlPath, error?.name === 'TimeoutError' ? 'timed out' : (error?.message || String(error)));
      }
    }));
  }

  failures.length === 0
    ? ok('live asset reload', `${loaded}/${paths.length} assets fetched and byte-matched`)
    : fail('live asset reload', `${failures.length} of ${paths.length} assets failed`);

  return { ok: failures.length === 0, failures, checked: paths.length, loaded };
}

export async function runFullCheck({ local = false, liveUrl = null, log } = {}) {
  const failures = [];
  if (local) {
    const result = auditLocalAssets(log);
    failures.push(...result.failures);
    const data = await verifyData(log);
    failures.push(...data.failures);
  }
  if (liveUrl) {
    const result = await reloadLiveAssets(liveUrl, log);
    failures.push(...result.failures);
  }
  return { ok: failures.length === 0, failures };
}

// --- CLI --------------------------------------------------------------------
const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const liveIndex = args.indexOf('--live');
  const allIndex = args.indexOf('--all');
  const local = args.includes('--local') || allIndex >= 0
    || (liveIndex < 0 && allIndex < 0);
  const liveUrl = liveIndex >= 0
    ? args[liveIndex + 1]
    : (allIndex >= 0 ? args[allIndex + 1] : null);
  const result = await runFullCheck({ local, liveUrl, log: (line) => console.log(line) });
  if (result.ok) {
    console.log('[full-check] RESULT: PASS — assets and data verified.');
    process.exit(0);
  }
  console.log(`[full-check] RESULT: FAIL — ${result.failures.length} problem(s) found.`);
  for (const failure of result.failures) console.log(`  - ${failure}`);
  process.exit(1);
}
