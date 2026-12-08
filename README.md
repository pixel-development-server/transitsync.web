# TransitSync

RFID campus shuttle operations console — a React panel, a Node/Express API with
MySQL, role-based access control, and live Server-Sent Events.

```
SYP/
├── client/   React + Vite panel (REST + SSE)
├── server/   Node/Express API, MySQL, RBAC, SSE hub
├── scripts/  launchers, service installers, server helpers
├── deploy/   Caddy and Cloudflare Worker configs
├── docs/     deployment and homelab runbooks
└── assets/   branding (icon etc.)
```

## Architecture

TransitSync is hosted in exactly one place: the self-hosted Windows server.

```
Browser --HTTPS--> Cloudflare edge --tunnel--> Caddy :8080 --> Express :3100 --> MySQL
                                                  |
                                                  └── client/dist (React SPA)
```

- The SPA and API share one origin (`https://transitsync.me`, `VITE_API_URL=/api`),
  so session cookies and SSE stay first-party.
- Google Sign-In is enabled in the client build by default
  (`VITE_ENABLE_GOOGLE_AUTH=false` opts out) and verified server-side against
  `GOOGLE_CLIENT_ID`.
- The Cloudflare Worker only health-checks this one origin. If it is down it
  returns a clean 503 — there is no second hosting provider.

See **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)** for build/deploy steps and
**[docs/HOMELAB_TUNNEL_RUNBOOK.md](docs/HOMELAB_TUNNEL_RUNBOOK.md)** for the
Windows service and tunnel specifics.

## Local development

```bash
cd client && npm install && npm run dev    # panel on :5173 (proxies /api)
cd server && npm install && npm start      # API on http://localhost:3100
```

A plain `npm run build` in `client/` produces the full console with Google
Sign-In. The built `client/dist` is served by Caddy (or by the Express process
directly in a simple local setup).

## Running the server (Windows)

The installed `TransitSync-Web` scheduled task runs the API, Caddy and the tunnel
in the background and survives logoffs and reboots. To watch the shared log,
double-click **start-transitsync-console.bat**; in service mode it is a read-only
viewer and closing it does not take the site offline.

```powershell
# restart the site
& 'C:\SYP\scripts\stop-web-service.ps1'
Start-ScheduledTask -TaskName 'TransitSync-Web'

# health
curl.exe http://127.0.0.1:8080/api/health
curl.exe https://transitsync.me/__edge/health
```

## Configuration

Secrets live in git-ignored local files and are **never** checked in:

- `server/.env` — DB credentials, `JWT_SECRET`, SMTP, `GOOGLE_CLIENT_ID`,
  CORS origins.
- `client/.env.production.local` — optional build flags such as `VITE_API_URL`.
- `%USERPROFILE%\.cloudflared\config.yml` and its credentials file — tunnel
  configuration.

The laptop zip contains these files so a copy of the site can be run on another
machine; treat it as sensitive and store it accordingly.
