# TransitSync — Windows homelab + Cloudflare Tunnel runbook

## Current live setup (authoritative)

| Item | Value |
|---|---|
| Service task | `TransitSync-Web` (SYSTEM, session 0, startup + logon, restart-on-failure) |
| Watchdog task | `TransitSync-Web-Watchdog` (every 5 min, restarts the service if the origin is down) |
| Service body | `scripts\run-web-service.ps1` → `scripts\console-supervisor.mjs --service` |
| API | `127.0.0.1:3100` (Express, direct `node`; PM2 retired) |
| Origin | `127.0.0.1:8080` (Caddy) |
| Tunnel | cloudflared connector, `protocol: http2`, `edge-ip-version: "4"` |
| Tunnel config | `%USERPROFILE%\.cloudflared\config.yml` |
| Public | `https://transitsync.me` |
| Edge | Cloudflare Worker `transitsync-edge` (primary-only pass-through; clean 503 offline) |
| Startup gate | `scripts\preflight.mjs` (17 static checks) + strict API/proxy health before the tunnel starts |

The old `TransitSync-Caddy` / `TransitSync-PM2` tasks remain Disabled.

## Topology

```
Browser ──HTTPS──► Cloudflare edge (TLS terminates)
                        │ outbound-only tunnel (no open ports)
                        ▼
                  cloudflared
                        │ http://127.0.0.1:8080
                        ▼
                  Caddy :8080 (Caddyfile)
                     ├── /api/*, /socket.io/* ─► Express :3100
                     └── everything else      ─► C:\SYP\client\dist (SPA)
```

The SPA and API share one origin, so auth cookies and SSE stay first-party.
Cloudflare terminates TLS at the edge; Caddy forwards `X-Forwarded-Proto: https`
so Express marks the session cookie `Secure`.

Caddy serves the built SPA directly (not via Vite middleware). `/assets/*` gets
`public, max-age=31536000, immutable`, `index.html` gets `no-store`, and other
stable files are `no-cache`. gzip is enabled. `theme.js` is preloaded and
deferred in `client/index.html` so it cannot block first paint on a slow hop.
These headers are what keep a cold global load from stalling on the tunnel.

## Install / repair (elevated PowerShell)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-web-service.ps1
```

This installs `TransitSync-Web` and the watchdog. The service body runs
`scripts\prepare-client.mjs` first (rebuilds `client/dist` when sources change),
then hands control to `scripts\console-supervisor.mjs --service`.

The supervisor is a hard startup gate: static preflight (`scripts\preflight.mjs`,
17 checks for files, non-empty built assets, `.env`, and no GitHub fallback) →
API + MySQL strict health → Caddy strict health → **tunnel last**. Any failure
leaves the public hostname offline; there is no partial or external fallback
site. If the API or proxy later dies, the tunnel is torn down first and reopened
only after a fresh health pass. `TRANSITSYNC_LOCAL_ONLY=1` opts out of the
tunnel checks. The `cloudflared` Windows service is stopped so only one
connector is attached to the tunnel at a time.

## Start / stop / restart

```powershell
# stop (also stops the owned processes)
powershell -ExecutionPolicy Bypass -File scripts\stop-web-service.ps1

# start
Start-ScheduledTask -TaskName 'TransitSync-Web'

# restart
& 'C:\SYP\scripts\stop-web-service.ps1'
Start-ScheduledTask -TaskName 'TransitSync-Web'
```

`start-transitsync-console.bat` opens a live viewer of the shared log. While
`logs\transitsync-service.active` exists it is read-only and closing it does
not take the site offline.

## Tunnel ingress

`%USERPROFILE%\.cloudflared\config.yml`:

```yaml
tunnel: <your-tunnel-id>
credentials-file: C:/Users/Administrator/.cloudflared/<your-tunnel-id>.json
protocol: http2
edge-ip-version: "4"
ingress:
  - hostname: transitsync.me
    service: http://127.0.0.1:8080
  - hostname: www.transitsync.me
    service: http://127.0.0.1:8080
  - hostname: origin.transitsync.me
    service: http://127.0.0.1:8080
  - hostname: api.transitsync.me
    service: http://127.0.0.1:8080
  - service: http_status:404
```

`origin.transitsync.me` must not be matched by the edge Worker route
(`transitsync.me/*` only), otherwise the on-demand `/__edge/health` probe would
loop. It carries no Worker binding other than `PRIMARY_ORIGIN`; there is no
`FALLBACK_ORIGIN`.

DNS (Cloudflare, all four records proxied / orange cloud):

| Type | Name | Target | Proxy |
|---|---|---|---|
| CNAME | `@` (transitsync.me) | `<tunnel-id>.cfargotunnel.com` | Proxied |
| CNAME | `www` | `<tunnel-id>.cfargotunnel.com` | Proxied |
| CNAME | `origin` | `<tunnel-id>.cfargotunnel.com` | Proxied |
| CNAME | `api` | `<tunnel-id>.cfargotunnel.com` | Proxied |

SSL/TLS encryption mode: **Full** (never Flexible).

The edge source is `deploy/cloudflare/failover-worker.js`. `npx wrangler deploy`
is the normal upload path; a raw Cloudflare API upload must send the module part
as `Content-Type: application/javascript+module` and set only the `PRIMARY_ORIGIN`
binding (details in `docs/DEPLOYMENT.md` §6).

## Verify

```bat
rem local origin, bypassing Cloudflare
curl http://127.0.0.1:8080/api/health
curl -I http://127.0.0.1:8080/

rem through the tunnel / public edge
curl https://transitsync.me/api/health
curl https://transitsync.me/__edge/health
curl -I https://transitsync.me/
```

Expected: local and public health both `200` with `"database":"up"`;
`X-TransitSync-Mode: primary`; SPA deep links such as `/students` return the
React shell; no `x-github-*` or `via: varnish` headers. With the service stopped,
the edge answers `503` (`X-TransitSync-Mode: offline`, `/api/health` →
`PRIMARY_OFFLINE`) instead of any external fallback. The console log must show
`pre-flight PASSED (17 checks)`, `API/MySQL READY` and `proxy READY` before the
tunnel registers.

## Running a copy on a laptop

The zip contains the whole `C:\SYP` tree, including `node_modules`, the built
`client/dist`, local `.env` files and tunnel credentials. Prerequisites on the
laptop: Node.js 20+, MySQL/MariaDB with the schema from `server/sql/`, Caddy at
`C:\Caddy\caddy.exe`, and cloudflared if you want a public tunnel.

1. Copy/unzip to a path such as `C:\SYP` (the service scripts assume that path).
2. Start MySQL and import `server/sql/schema.sql`; update `server/.env` with the
   laptop's DB credentials.
3. For local-only use, serve `client/dist` with Caddy (`caddy run --config Caddyfile`)
   and start the API with `cd server && npm start`. The app is then at
   `http://127.0.0.1:8080`.
4. For the public hostname, update the tunnel config/credentials or point DNS at
   the laptop, then run the install script from an elevated PowerShell.

Treat the zip as sensitive: it contains JWT signing keys, DB credentials and
Google OAuth configuration.
