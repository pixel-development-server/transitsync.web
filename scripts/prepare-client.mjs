#!/usr/bin/env node
/**
 * Prepare the web console before the launcher hands the browser to it.
 *
 * This runs on EVERY start/restart from both desktop launchers and from the
 * always-on web service. It deliberately does a CLEAN rebuild every time:
 *
 *   1. Confirm the central local asset manifest and asset folders exist.
 *   2. Remove client/dist so no old hashed bundle or retired asset survives.
 *   3. Run a fresh `npm run build` so all current source and local artwork is
 *      copied into the served build again.
 *
 * A stale-only check is not used any more: a restart must prove that every
 * change currently on disk is what the site serves, not merely that a newer
 * mtime was seen. scripts/full-check.mjs then verifies the copied bytes.
 *
 * The caller prints the numbered "[n/N] ... " label; this script prints a single
 * status line for it and exits non-zero when the build fails.
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const clientDir = path.join(root, 'client');
const publicDir = path.join(clientDir, 'public');
const distDir = path.join(clientDir, 'dist');
const assetManifest = path.join(clientDir, 'src', 'config', 'assets.js');
const assetDirs = [
  path.join(publicDir, 'assets'),
  path.join(publicDir, 'assets', 'branding'),
  path.join(publicDir, 'assets', 'icons'),
  path.join(publicDir, 'assets', 'fonts'),
];

/** Read a file, or null when it does not exist / cannot be read. */
function read(file) {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

// --- 1. local asset folders ------------------------------------------------
const assetsReady = Boolean(read(assetManifest))
  && assetDirs.every((dir) => fs.existsSync(dir) && fs.readdirSync(dir).length > 0);
if (!assetsReady) {
  process.stdout.write('FAILED (local asset manifest or asset folders are missing)\n');
  process.exit(1);
}

// --- 2. clean out the previous build ---------------------------------------
try {
  fs.rmSync(distDir, { recursive: true, force: true });
} catch (error) {
  process.stdout.write(`FAILED (could not clear client/dist: ${error?.message || error})\n`);
  process.exit(1);
}

// --- 3. fresh build ---------------------------------------------------------
try {
  if (!fs.existsSync(path.join(clientDir, 'node_modules'))) {
    process.stdout.write('installing client dependencies (first run)...\n');
    execSync('npm install', { cwd: clientDir, stdio: 'inherit' });
  }
  process.stdout.write('clean rebuild with all local assets...\n');
  execSync('npm run build', { cwd: clientDir, stdio: 'inherit' });
} catch {
  process.stdout.write('FAILED\n');
  process.exit(1);
}

process.stdout.write('OK  (clean rebuild complete)\n');
