# TransitSync — self-hosted deployment

This is the runbook for `https://transitsync.me`. There is exactly one origin:
the self-hosted Windows server. No external/static hosting is used.

## 1. Topology

```
Browser --HTTPS--> Cloudflare edge --tunnel--> Caddy 127.0.0.1:8080
                                                 ├── /api/*, /socket.io/* --> Express 127.0.0.1:3100 --> MySQL
                                                 └── everything else      --> C:\SYP\client\dist
```

| Component | Role |
|---|---|
| `TransitSync-Web` scheduled task | Owns API + Caddy + cloudflared; opens the public tunnel only after the startup gate passes (SYSTEM, session 0, restarts on failure) |
| `TransitSync-Web-Watchdog` | Every 5 minutes, restarts the service if the origin is down |
| Express API | `127.0.0.1:3100`, runs migrations on boot |
| Caddy | `127.0.0.1:8080`, serves the SPA and proxies the API |
| cloudflared | Outbound-only tunnel; no inbound ports needed |
| Cloudflare Worker `transitsync-edge` | Primary-only pass-through to the tunnel; clean 503 if the server is down |

## 2. Build the client

A plain build produces the full console with Google Sign-In:

```powershell
cd C:\SYP\client
npm ci
npm run build
```

The flag is enabled by default in `client/vite.config.js`
(`GOOGLE_AUTH_ENABLED = process.env.VITE_ENABLE_GOOGLE_AUTH !== 'false'`).
Do not set `VITE_ENABLE_GOOGLE_AUTH=false` on this server — it removes the
Google button from the bundle.

`scripts\prepare-client.mjs` rebuilds `client/dist` when sources change and is
run automatically by the web service before Caddy starts.

## 3. Server configuration

All secrets are local and git-ignored:

- `server/.env` — `DB_*`, `JWT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
  `GOOGLE_DOMAIN_MAP`, `CORS_ORIGINS`, SMTP settings.
- `client/.env.production.local` — optional `VITE_API_URL=/api` and build flags.
- `%USERPROFILE%\.cloudflared\config.yml` — tunnel + ingress for
  `transitsync.me`, `www`, `origin` and `api`.

`CORS_ORIGINS` must include `https://transitsync.me` (and local dev origins).
Cookies are `httpOnly`, `SameSite=Lax`, and `Secure` when the request arrives over
HTTPS — Caddy sets `X-Forwarded-Proto: https` so Express sees `req.secure = true`.

## 4. Start / stop / restart

```powershell
# install or repair the service (elevated)
powershell -ExecutionPolicy Bypass -File scripts\install-web-service.ps1

# stop
powershell -ExecutionPolicy Bypass -File scripts\stop-web-service.ps1

# start
Start-ScheduledTask -TaskName 'TransitSync-Web'

# restart
& 'C:\SYP\scripts\stop-web-service.ps1'
Start-ScheduledTask -TaskName 'TransitSync-Web'
```

`start-transitsync-console.bat` opens a live log viewer. While the service stamp
`logs\transitsync-service.active` exists it is read-only and safe to close.

## 5. Startup gate (public access is gated)

The site is reachable from the internet **only while the managed server / live
console is running and healthy**. `scripts\console-supervisor.mjs` starts the
tunnel last and only after every earlier stage passes:

1. **Static preflight** — `scripts\preflight.mjs` runs 17 checks: Node >= 20,
   required files (`server/src/index.js`, `Caddyfile`, `client/index.html`,
   `server/.env`), DB/session keys and `GOOGLE_CLIENT_ID`, a non-empty
   `client/dist/index.html` with relative `/assets/*.js` + `/assets/*.css` refs
   that all exist and are non-empty, `theme.js`, the Caddy binary, the
   cloudflared binary and tunnel config, the ingress mapping
   `transitsync.me -> 127.0.0.1:8080`, and **no GitHub Pages / Git fallback** in
   any active routing config.
2. **API + MySQL** — `/api/health` must return `success:true` **and**
   `database:"up"`. A bare HTTP 200 is not enough.
3. **Caddy proxy** — the same strict health probe through `127.0.0.1:8080`.
4. **cloudflared tunnel** — registered only after 1–3 pass.

Any failure stops the boot there: no tunnel is opened, so the public hostname
stays offline instead of serving a broken or half-built app. Standalone
diagnostics:

```powershell
node scripts\preflight.mjs
# [preflight] RESULT: PASS — safe to bring the public site online.
# on failure: RESULT: FAIL — N check(s) failed. Public access BLOCKED. (exit 1)
```

If the API or Caddy dies while running, the supervisor tears the tunnel down
**first**, attempts a bounded restart (10 attempts with backoff in service mode),
re-runs the strict health probe, and only then reopens public access. Stopping
the console / `TransitSync-Web` task does a clean teardown: the tunnel connector
is killed and the stamp file removed. The public edge then answers `503` with
`X-TransitSync-Mode: offline` and `PRIMARY_OFFLINE` for `/api/*` — never a stale
or external copy. Watch `logs\transitsync-console.log` for
`pre-flight PASSED (17 checks)`, `API/MySQL READY`, `proxy READY` and the tunnel
registration line.

Public hosting is the default. Set `TRANSITSYNC_LOCAL_ONLY=1` to intentionally
skip the tunnel checks and keep the stack on `127.0.0.1` only.

## 6. Edge Worker (optional but currently in use)

`deploy/cloudflare/failover-worker.js` with `deploy/cloudflare/wrangler.toml`:

```bash
cd deploy/cloudflare
npx wrangler deploy
npx wrangler route put "transitsync.me/*" transitsync-edge
```

For a direct Cloudflare API upload (when Wrangler is unavailable), send a
multipart body with a `metadata` JSON part declaring `main_module` and one
plain-text binding, `PRIMARY_ORIGIN=https://origin.transitsync.me`. **The module
part's Content-Type must be `application/javascript+module`**; using
`application/javascript` makes the API validate it as a classic script and fail
with `Unexpected token 'export'`. Do not restore a `FALLBACK_ORIGIN` binding.
Only `transitsync.me/*` is routed to this Worker, so `origin.transitsync.me`
reaches the tunnel directly and the on-demand probe cannot loop.

It proxies every request straight to `PRIMARY_ORIGIN` — there is no per-request
health probe, so a request costs a single tunnel round-trip rather than two. The
proxy fetch itself is the health signal: a gateway error or network failure
returns a 503 status page (JSON with `PRIMARY_OFFLINE` for `/api/*`). It never
proxies to another host. The `/__edge/health` endpoint still probes on demand,
but normal traffic never calls it.

Hashed files under `/assets/*` are served by Caddy with
`Cache-Control: public, max-age=31536000, immutable`; `index.html` is `no-store`;
`theme.js` is preloaded and deferred so it never blocks first paint. Compression
(gzip/Brotli) is enabled at both the edge and Caddy.

Check the current decision:

```bash
curl -s https://transitsync.me/__edge/health
# {"mode":"primary","primary":"up",...}
```

Responses carry `X-TransitSync-Mode: primary|offline`.

## 7. Verification checklist

```powershell
# local origin
curl.exe http://127.0.0.1:8080/api/health
curl.exe http://127.0.0.1:8080/api/auth/google/config

# public
curl.exe https://transitsync.me/api/health
curl.exe https://transitsync.me/__edge/health
curl.exe -I https://transitsync.me/
```

Expected:

- Local and public `/api/health` → `200` with `"database":"up"`.
- `/api/auth/google/config` → `enabled:true` with the configured client id.
- `X-TransitSync-Mode: primary` on public responses.
- Login page shows the "Continue with Google" button; browser console shows
  `[GoogleAuth] ...` lines and the server log shows `google_auth event=...`.
- No `X-GitHub-*` / `via: varnish` response headers.
- Gate log shows `pre-flight PASSED (17 checks)`, `API/MySQL READY` and
  `proxy READY` before the tunnel registration line.
- With the service stopped: `https://transitsync.me/` returns `503` +
  `X-TransitSync-Mode: offline`, and `/api/health` returns `PRIMARY_OFFLINE`.
  No GitHub/static-host fallback ever answers.

## 8. Backups and recovery

- Keep a copy of `server/.env`, `client/.env.production.local`, the tunnel
  credentials in `%USERPROFILE%\.cloudflared\`, and a MySQL dump. The laptop zip
  is a convenience copy, not a backup schedule.
- If the API cannot start, check MySQL first (`:3306 listening`, credentials in
  `server/.env`) and read `logs\transitsync-console.log`.
- If the public site fails but `127.0.0.1:8080` is healthy, restart the
  `cloudflared` connector (the service task does this automatically).
- There is no fallback host: restore this server, then refresh the edge.
