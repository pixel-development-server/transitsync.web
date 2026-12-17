/**
 * TransitSync — live console supervisor (gated).
 *
 * Started by start-transitsync-console.bat (desktop mode) or by the
 * TransitSync-Web scheduled task via scripts/run-web-service.ps1 (--service).
 *
 * It owns the whole site:
 *
 *   * API         (node server/src/index.js)              -> 127.0.0.1:3100
 *   * Caddy       (caddy run --config Caddyfile)          -> 127.0.0.1:8080 (tunnel origin)
 *   * cloudflared (cloudflared --config <cfg> tunnel run) -> transitsync.me (public edge)
 *
 * START ORDER IS A HARD GATE
 *   The public tunnel is the LAST thing started and ONLY after:
 *     1. static preflight passes (files, built assets, env, routing config),
 *     2. the API answers /api/health with success:true AND database:"up",
 *     3. the Caddy proxy answers /api/health too.
 *   If any stage fails the console prints the diagnostics and the tunnel is
 *   never started — the public site stays offline instead of serving a broken
 *   or half-built app. After the proxy passes, EVERY shipped asset is fetched
 *   again with a cache-buster and byte-compared to the local source before the
 *   tunnel opens. If the API or proxy later dies, the tunnel is torn down first
 *   and only re-opened after a fresh health pass.
 *
 * WHY THIS EXISTS INSTEAD OF MULTIPLE `>>` REDIRECTIONS IN THE .bat
 *   Independent `cmd` processes appending (`>>`) to one log file fight over the
 *   handle on Windows. Here a SINGLE process owns the log handle and every child
 *   is piped through it, so all output lands in the console and in the log with
 *   no lock contention.
 *
 * TWO MODES
 *   desktop  (default): a direct child of the console window. Closing the window
 *              tears the whole tree down. A child that dies stops the console.
 *   --service: owned by a SYSTEM scheduled task, independent of any logon. A
 *              child that dies is restarted with backoff, and a stamp file
 *              (logs/transitsync-service.active) tells the desktop launcher to
 *              attach as a viewer instead of fighting for the ports.
 */

import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runStaticPreflight, probeHealth, settings, serverServesClient } from './preflight.mjs';
import { reloadLiveAssets } from './full-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const serverDir = path.join(root, 'server');
const logDir = path.join(root, 'logs');
const logPath = path.join(logDir, 'transitsync-console.log');
const stampPath = path.join(logDir, 'transitsync-service.active');

const SERVICE_MODE = process.argv.includes('--service');

const CADDY = settings.caddy;
const CLOUDFLARED = settings.cloudflared;
const TUNNEL_CONFIG = settings.tunnelConfig;
const API_PORT = settings.apiPort;
const PROXY_PORT = settings.proxyPort;
const API_HEALTH = `http://127.0.0.1:${API_PORT}/api/health`;
const PROXY_HEALTH = `http://127.0.0.1:${PROXY_PORT}/api/health`;
const API_READY_BUDGET_MS = 60_000;
const PROXY_READY_BUDGET_MS = 30_000;

mkdirSync(logDir, { recursive: true });
// Desktop mode truncates for a fresh session; service mode appends so the
// desktop viewer can keep tailing across a service restart.
const log = createWriteStream(logPath, { flags: SERVICE_MODE ? 'a' : 'w' });

const stamp = () => new Date().toISOString();
const banner = (s) => `\n${'='.repeat(64)}\n  ${s}\n${'='.repeat(64)}\n`;

// Fan a child's bytes to the log (and optionally to the console), prefixing
// each line so the source is obvious. A per-stream remainder buffer keeps
// half-lines intact. Backend-only mode shows only API logs in the console.
const BACKEND_ONLY = !process.argv.includes('--all-logs');
function makePump(label, onLine) {
  let pending = '';
  const showInConsole = !BACKEND_ONLY || label.trim() === 'api';
  return (buf) => {
    pending += buf.toString('utf8');
    let nl;
    while ((nl = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, nl).replace(/\r$/, '');
      pending = pending.slice(nl + 1);
      const out = `${label} | ${line}\n`;
      if (showInConsole) process.stdout.write(out);
      log.write(out);
      if (onLine) onLine(line);
    }
  };
}

function say(text, opts = {}) {
  const consoleOnly = opts.consoleOnly === true;
  const logOnly = opts.logOnly === true;
  if (!logOnly) process.stdout.write(text);
  if (!consoleOnly) log.write(text);
}

function writeStamp() {
  if (!SERVICE_MODE) return;
  try {
    writeFileSync(stampPath, JSON.stringify({
      pid: process.pid,
      mode: 'web-service',
      startedAt: stamp(),
    }, null, 2));
  } catch { /* best effort */ }
}

function clearStamp() {
  if (!SERVICE_MODE) return;
  try { rmSync(stampPath, { force: true }); } catch { /* best effort */ }
}

const children = [];
const respawnState = new Map();
let shuttingDown = false;
let publicOnline = false;
let tunnelStarting = false;

function findEntry(label) {
  return children.find((entry) => entry.label === label);
}

function start(label, command, args, cwd, onLine) {
  const child = spawn(command, args, { cwd, windowsHide: true, env: process.env });
  const entry = { label, child, alive: true };
  children.push(entry);
  const pump = makePump(label.padEnd(6), onLine);
  child.stdout.on('data', pump);
  child.stderr.on('data', pump);

  // `error` and `exit` can both fire for a failed spawn; `alive` guards it.
  const gone = (reason) => {
    if (!entry.alive || shuttingDown) return;
    entry.alive = false;
    handleChildLoss(label, command, args, cwd, onLine, reason);
  };

  child.on('error', (err) => gone(`${label} failed to start: ${err.message}`));
  child.on('exit', (code, signal) => gone(`${label} exited (code ${code}, signal ${signal ?? 'none'})`));
  return child;
}

/** Kill just the public connector. The local stack may keep running briefly. */
function takePublicOffline(reason) {
  if (!publicOnline && !findEntry('tunnel')) return;
  publicOnline = false;
  tunnelStarting = false;
  const entry = findEntry('tunnel');
  if (entry) {
    entry.alive = false; // suppress its exit handler — we own this shutdown
    children.splice(children.indexOf(entry), 1);
    try {
      if (entry.child.exitCode === null && !entry.child.killed) entry.child.kill();
    } catch { /* already gone */ }
  }
  say(banner(reason));
  say(`[${stamp()}] PUBLIC SITE OFFLINE — transitsync.me is not being served.\n`);
}

function stop(code, reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  publicOnline = false;
  say(banner(reason));
  clearStamp();
  for (const entry of children) {
    try {
      if (entry.alive && entry.child.exitCode === null && !entry.child.killed) entry.child.kill();
    } catch { /* already gone */ }
  }
  setTimeout(() => {
    log.end();
    process.exit(code);
  }, 600).unref();
}

process.on('SIGINT', () => stop(0, 'Ctrl+C — shutting down. Public site OFFLINE.'));
process.on('SIGTERM', () => stop(0, 'Terminated — shutting down. Public site OFFLINE.'));
process.on('exit', clearStamp);

/**
 * Poll until the endpoint is healthy. A plain 200 is not accepted: the body
 * must report success:true and, when present, database:"up".
 */
async function waitForStrictHealth(url, budgetMs, label) {
  const deadline = Date.now() + budgetMs;
  let last = 'not answering yet';
  say(`[${stamp()}] waiting for ${label} at ${url} ...\n`);
  while (Date.now() < deadline) {
    if (shuttingDown) return false;
    const probe = await probeHealth(url, label);
    if (probe.ok) {
      say(`[${stamp()}] ${label} READY (${probe.detail})\n`);
      return true;
    }
    last = probe.detail;
    await new Promise((r) => setTimeout(r, 400));
  }
  if (!shuttingDown) {
    say(`[${stamp()}] GATE FAILED: ${label} not healthy after ${Math.round(budgetMs / 1000)}s (${last})\n`);
  }
  return false;
}

function startTunnel() {
  if (publicOnline || tunnelStarting || shuttingDown) return;
  if (settings.localOnly) {
    say(`[${stamp()}] LOCAL-ONLY mode — public tunnel intentionally not started.\n`);
    return;
  }
  if (!existsSync(CLOUDFLARED) || !existsSync(TUNNEL_CONFIG)) {
    say(`[${stamp()}] GATE FAILED: cloudflared (${CLOUDFLARED}) or its config `
      + `(${TUNNEL_CONFIG}) is missing — public site stays OFFLINE.\n`);
    return;
  }
  tunnelStarting = true;
  let announced = false;
  start(
    'tunnel',
    CLOUDFLARED,
    ['--no-autoupdate', '--config', TUNNEL_CONFIG, 'tunnel', 'run'],
    root,
    (line) => {
      if (announced) return;
      if (/Registered tunnel connection|Connection .* registered/i.test(line)) {
        announced = true;
        tunnelStarting = false;
        publicOnline = true;
        say(banner('public site LIVE — transitsync.me is served by this console'));
      }
    },
  );
  // If registration never happens, do not leave the "starting" flag stuck.
  setTimeout(() => { tunnelStarting = false; }, 30_000).unref();
}

/** Recover a dead critical child: offline -> respawn -> re-gate -> back online. */
function recoverCritical(label, command, args, cwd, onLine, reason, delay) {
  const timer = setTimeout(async () => {
    if (shuttingDown) return;
    const dead = findEntry(label);
    if (dead) children.splice(children.indexOf(dead), 1);
    start(label, command, args, cwd, onLine);
    const url = label === 'api' ? API_HEALTH : PROXY_HEALTH;
    const budget = label === 'api' ? API_READY_BUDGET_MS : PROXY_READY_BUDGET_MS;
    const ok = await waitForStrictHealth(url, budget, label === 'api' ? 'API' : 'proxy');
    if (!shuttingDown && ok && !publicOnline) startTunnel();
  }, delay);
  timer.unref();
}

function handleChildLoss(label, command, args, cwd, onLine, reason) {
  // Public access must never outlive its upstream.
  if (label === 'api' || label === 'caddy') {
    takePublicOffline(`${reason} — taking the public site offline`);
  }

  const now = Date.now();
  let state = respawnState.get(label) || { count: 0, last: 0 };
  if (now - state.last > 30_000) state.count = 0;
  state.count += 1;
  state.last = now;
  respawnState.set(label, state);

  if (!SERVICE_MODE) {
    stop(1, `${reason} — stopping the console (desktop mode owns the site)`);
    return;
  }
  if (state.count > 10) {
    stop(1, `${reason} — too many restarts, exiting so the task scheduler can recover`);
    return;
  }
  const delay = Math.min(1000 * state.count, 10_000);
  say(`[${stamp()}] ${reason} — restarting ${label} in ${Math.round(delay / 1000)}s (attempt ${state.count}/10)\n`);

  if (label === 'tunnel') {
    const timer = setTimeout(() => {
      if (shuttingDown) return;
      const dead = findEntry('tunnel');
      if (dead) children.splice(children.indexOf(dead), 1);
      publicOnline = false;
      tunnelStarting = false;
      startTunnel();
    }, delay);
    timer.unref();
    return;
  }
  recoverCritical(label, command, args, cwd, onLine, reason, delay);
}

// ============================================================================
// Boot sequence — every stage is a gate.
// ============================================================================
say(`[${stamp()}] ==== ${SERVICE_MODE ? 'web service' : 'console'} session start ====\n`);
if (BACKEND_ONLY) {
  say(`[${stamp()}] console filter: backend API logs only (caddy/tunnel hidden; full log: ${logPath})\n`, { consoleOnly: true });
  say(`[${stamp()}] console filter: backend API logs only\n`, { logOnly: true });
}
// Mark the service as owning the stack so the desktop launcher attaches as a
// viewer instead of trying to grab the same ports. Cleared on any exit path.
writeStamp();
say(`[${stamp()}] caddy = ${CADDY}\n`);
say(`[${stamp()}] cloudflared = ${CLOUDFLARED || '(unset)'}\n`);
say(`[${stamp()}] public mode = ${settings.localOnly ? 'LOCAL ONLY' : 'transitsync.me'}\n`);

// --- Gate 0: static preflight. Nothing is started on failure. ---------------
say(banner('PRE-FLIGHT: files, built assets, configuration, routing'));
const preflight = runStaticPreflight((line) => say(`${line}\n`));
if (!preflight.ok) {
  say(`[${stamp()}] ${preflight.failures.length} pre-flight check(s) FAILED.\n`);
  for (const f of preflight.failures) say(`  - ${f.name}: ${f.detail}\n`);
  stop(2, 'PRE-FLIGHT FAILED — public site BLOCKED, no services started');
} else {
  say(`[${stamp()}] pre-flight PASSED (${preflight.checks.length} checks).\n`);

  // --- Gate 1: API + MySQL ---------------------------------------------------
  start('api', process.execPath, ['src/index.js'], serverDir);
  const apiReady = await waitForStrictHealth(API_HEALTH, API_READY_BUDGET_MS, 'API/MySQL');
  if (!apiReady) {
    stop(3, 'API/MySQL GATE FAILED — public site BLOCKED');
  } else {
    // --- Gate 2: Caddy reverse proxy ----------------------------------------
    start('caddy', CADDY, ['run', '--config', 'Caddyfile'], root);
    const proxyReady = await waitForStrictHealth(PROXY_HEALTH, PROXY_READY_BUDGET_MS, 'proxy');
    if (!proxyReady) {
      stop(4, 'PROXY GATE FAILED — public site BLOCKED');
    } else {
      // --- Gate 2.5: local SPA asset reload (legacy local-hosted mode only) ---
      // In split hosting the frontend is on GitHub Pages and Caddy is API-only,
      // so local dist asset byte-compare is intentionally skipped.
      const serveClient = serverServesClient();
      let assetGateOk = true;
      if (serveClient) {
        const assetReload = await reloadLiveAssets(
          `http://127.0.0.1:${PROXY_PORT}`,
          (line) => say(`${line}\n`),
        );
        assetGateOk = assetReload.ok;
        if (!assetReload.ok) {
          stop(5, 'ASSET RELOAD GATE FAILED ? public site BLOCKED');
        } else {
          say(`[${stamp()}] asset reload PASSED (${assetReload.loaded}/${assetReload.checked}).\n`);
        }
      } else {
        say(`[${stamp()}] asset reload SKIPPED (SERVE_CLIENT=false; frontend is hosted on GitHub Pages at https://transitsync.me).\n`);
      }

      if (assetGateOk) {
        // --- Gate 3: public tunnel (last) -------------------------------------
        // Stop any standalone connector so this console is the only one attached.
        const svc = spawn('powershell', ['-NoProfile', '-Command',
          "$s = Get-Service cloudflared -ErrorAction SilentlyContinue; if ($s -and $s.Status -eq 'Running') { Stop-Service cloudflared -Force }"],
        { windowsHide: true });
        svc.on('error', () => {});
        startTunnel();
        say(`[${stamp()}] backend is LIVE on 127.0.0.1:${PROXY_PORT} `
          + `(${settings.localOnly ? 'local only, no tunnel' : 'public API: https://api.transitsync.me'}; frontend: https://transitsync.me)\n`);
        if (BACKEND_ONLY) {
          say(`[${stamp()}] showing backend API logs only below (caddy/tunnel still running; full log: ${logPath})\n`, { consoleOnly: true });
        }
      }
    }
  }
}
