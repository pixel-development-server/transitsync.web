/**
 * TransitSync edge router — Cloudflare Worker (primary only, pass-through).
 *
 * Public hostname : transitsync.me/*  (Worker route)
 * PRIMARY_ORIGIN  : https://origin.transitsync.me  (tunnel origin; must NOT be
 *                   matched by the Worker route or it loops)
 *
 * Every request is proxyed straight to the one self-hosted origin. There is no
 * health probe: with only one origin, a probe would add a whole extra tunnel
 * round-trip (often 200-400ms) just to decide what the proxy fetch already tells
 * us. If the origin fetch fails or returns a gateway error, we return a clean
 * 503. No second hosting provider is used or referenced.
 */

const DEFAULT_PRIMARY = 'https://origin.transitsync.me';
const BAD_GATEWAY_STATUSES = new Set([500, 502, 503, 504, 520, 521, 522, 524]);

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function isFingerprinted(pathname) {
  return /\.[A-Za-z0-9_-]{8,}\.(js|css|woff2?|png|svg|webp|ico|jpg)$/.test(pathname);
}

function decorate(response, url) {
  const headers = new Headers(response.headers);
  headers.set('X-TransitSync-Mode', 'primary');
  // A transient 404/5xx during a clean rebuild must never be pinned as an
  // immutable asset. Only successful, fingerprinted responses get the long TTL.
  if (response.status >= 400) {
    headers.set('Cache-Control', 'no-store');
  } else if (isFingerprinted(url.pathname)) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (url.pathname === '/title-guard.js') {
    // This file evicts stale service-worker caches. It must never be cached
    // itself, or a future fix could be held at the edge for four hours.
    headers.set('Cache-Control', 'no-store');
  } else if (url.pathname === '/') {
    headers.set('Cache-Control', 'no-store');
  }
  // /api/* keeps the origin's Cache-Control (notably no-transform on SSE).
  if (response.status === 101 || response.webSocket) return response;
  const body = response.status === 204 || response.status === 304 ? null : response.body;
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function offlineApi() {
  return json(
    {
      success: false,
      error: {
        code: 'PRIMARY_OFFLINE',
        message:
          'The TransitSync server is offline. Sign-in and live data are temporarily unavailable.',
      },
    },
    503,
  );
}

function offlinePage() {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>TransitSync | Server Offline</title>
<style>body{font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;
display:grid;place-items:center;min-height:100vh;margin:0;text-align:center}
h1{color:#38bdf8}p{color:#94a3b8}</style></head><body><div>
<h1>TransitSync | Server Offline</h1><p>The server is offline. Please try again shortly.</p>
</div></body></html>`,
    {
      status: 503,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-TransitSync-Mode': 'offline',
      },
    },
  );
}

export default {
  async fetch(request, env) {
    const primary = env.PRIMARY_ORIGIN || DEFAULT_PRIMARY;
    const url = new URL(request.url);

    // Diagnostic endpoint only — probes the origin on demand. Normal traffic
    // never pays for this; the proxy fetch below is its own health signal.
    if (url.pathname === '/__edge/health') {
      let up = false;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2500);
        let probe;
        try {
          probe = await fetch(new URL('/api/health', primary).toString(), {
            signal: controller.signal,
            headers: { Accept: 'application/json' },
            cf: { cacheTtl: 0 },
          });
        } finally {
          clearTimeout(timer);
        }
        if (probe.ok) {
          const data = await probe.json();
          up = data?.success === true && data?.data?.database === 'up';
        }
      } catch {
        up = false;
      }
      return json({
        mode: up ? 'primary' : 'offline',
        primary: up ? 'up' : 'down',
        origin: primary,
        timestamp: new Date().toISOString(),
      });
    }

    try {
      const target = new URL(url.pathname + url.search, primary).toString();
      const headers = new Headers(request.headers);
      headers.delete('host');
      headers.set('X-Forwarded-Host', url.host);
      headers.set('X-Forwarded-Proto', 'https');
      const init = { method: request.method, headers, redirect: 'manual' };
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        init.body = request.body;
        init.duplex = 'half';
      }
      const response = await fetch(target, init);
      // SSE is a long-lived byte stream. Return it exactly as received: no
      // response rewriting (which can buffer/reframe the stream) and no header
      // decoration that changes the origin's streaming cache policy.
      if (url.pathname.startsWith('/api/stream')) {
        return response;
      }
      if (!BAD_GATEWAY_STATUSES.has(response.status)) {
        return decorate(response, url);
      }
    } catch {
      /* fall through to the offline response */
    }

    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/')) {
      return offlineApi();
    }
    return offlinePage();
  },
};
