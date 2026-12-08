import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

import { ASSETS, ASSET_VERSION } from './src/config/assets.js';

const PUBLIC_DIR = resolve(import.meta.dirname, 'public');
const ASSET_DIRS = [
  // Root-level replaceables live here; the folders below hold the rest.
  resolve(PUBLIC_DIR, 'assets'),
  resolve(PUBLIC_DIR, 'assets', 'branding'),
  resolve(PUBLIC_DIR, 'assets', 'icons'),
  resolve(PUBLIC_DIR, 'assets', 'fonts'),
];

/**
 * Content hash across every editable local asset. It is appended to every
 * manifest URL at build time, so replacing a logo or icon changes its URL and
 * the Cloudflare edge immediately serves the new bytes instead of holding the
 * old file for its 4h static TTL. No manual cache purge is ever required.
 */
function assetContentVersion() {
  const hash = createHash('sha256');
  for (const dir of ASSET_DIRS) {
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of files) {
      hash.update(entry.name);
      hash.update(readFileSync(resolve(dir, entry.name)));
    }
  }
  return hash.digest('hex').slice(0, 10);
}

const BUILD_ASSET_VERSION = assetContentVersion();

/**
 * A local login video is optional. Only existing files are published to the
 * client, so an absent video never triggers a broken media request; the SVG
 * animation behind it is the zero-dependency default.
 */
const LOGIN_VIDEO_FILES = ['bg-bus-loop.webm', 'bg-bus-loop.mp4'];
const LOGIN_VIDEO_SOURCES = LOGIN_VIDEO_FILES
  .filter((name) => nonEmptyAsset(resolve(PUBLIC_DIR, 'assets', name)))
  .map((name) => `/assets/${name}?v=${BUILD_ASSET_VERSION}`);

function nonEmptyAsset(file) {
  try {
    return existsSync(file) && statSync(file).size > 0;
  } catch {
    return false;
  }
}

/** The manifest module runs in Node (where Vite's define is not applied). */
const versioned = (url) => url.replace(`?v=${ASSET_VERSION}`, `?v=${BUILD_ASSET_VERSION}`);

/**
 * Two brand files are intentionally replaceable without touching React code:
 * `public/assets/logo-mark.*` and `public/assets/icon-bus-badge.*`. Either an
 * SVG or a PNG wins, so dropping in your own artwork and rebuilding is enough.
 * The resolved URLs are injected into the central manifest as build constants.
 */
const REPLACEABLE_EXTENSIONS = ['svg', 'png'];
function replaceableAsset(baseName, fallbackUrl) {
  for (const extension of REPLACEABLE_EXTENSIONS) {
    const file = resolve(PUBLIC_DIR, 'assets', `${baseName}.${extension}`);
    if (nonEmptyAsset(file)) {
      return {
        url: `/assets/${baseName}.${extension}?v=${BUILD_ASSET_VERSION}`,
        type: extension === 'png' ? 'image/png' : 'image/svg+xml',
      };
    }
  }
  return {
    url: versioned(fallbackUrl),
    type: fallbackUrl.includes('.png') ? 'image/png' : 'image/svg+xml',
  };
}

const BRAND_MARK = replaceableAsset('logo-mark', ASSETS.branding.logoMark);
const BUS_BADGE = replaceableAsset('icon-bus-badge', ASSETS.icons.busBadge);
const BRAND_MARK_URL = BRAND_MARK.url;
const BUS_BADGE_URL = BUS_BADGE.url;

/**
 * Publish the central local asset manifest to the HTML shell and web manifest.
 *
 * Component code imports the same manifest (`src/config/assets.js`), so the
 * browser tab, login panel, navbar and dashboards all resolve from one place.
 * Replacing a file in `public/assets/` changes the site on the next build with
 * no component edits and no CDN / generated-file indirection.
 */
function localAssets() {
  let outDir = 'dist';
  return {
    name: 'local-asset-manifest',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    transformIndexHtml(html) {
      return html
        .replaceAll('__FAVICON__', versioned(ASSETS.branding.favicon))
        .replaceAll('__FAVICON_ICO__', versioned(ASSETS.branding.faviconIco))
        .replaceAll('__APPLE_TOUCH_ICON__', versioned(ASSETS.branding.appleTouchIcon));
    },
    closeBundle() {
      const manifest = resolve(outDir, 'manifest.webmanifest');
      if (!existsSync(manifest)) return;
      const text = readFileSync(manifest, 'utf8')
        .replaceAll('__WEB_MANIFEST_ICON__', BRAND_MARK_URL)
        .replaceAll('__WEB_MANIFEST_ICON_TYPE__', BRAND_MARK.type)
        .replaceAll('__WEB_MANIFEST_ICON_SIZES__', 'any');
      writeFileSync(manifest, text);
    },
  };
}

// The Express server serves `dist/` in production and proxies nothing, so the
// dev server must proxy `/api` itself. Proxying (rather than pointing fetch at
// http://localhost:3100) keeps the browser on a single origin, which matters
// because helmet's CSP sets `connectSrc: ["'self'"]` and login relies on an
// httpOnly cookie that cross-origin requests would not send.
const API_TARGET = process.env.VITE_API_TARGET || 'http://localhost:3100';

/**
 * Google Sign-In is a build-time feature, enabled for the primary self-hosted
 * console by default. A plain `npm run build` keeps the button; only a Google-free
 * build that explicitly sets VITE_ENABLE_GOOGLE_AUTH=false drops it via dead
 * code elimination.
 */
const GOOGLE_AUTH_ENABLED = process.env.VITE_ENABLE_GOOGLE_AUTH !== 'false';

export default defineConfig({
  // A boolean literal (not a runtime lookup) so the minifier can fold it.
  define: {
    __GOOGLE_AUTH_ENABLED__: JSON.stringify(GOOGLE_AUTH_ENABLED),
    __ASSET_VERSION__: JSON.stringify(BUILD_ASSET_VERSION),
    __BRAND_MARK_URL__: JSON.stringify(BRAND_MARK_URL),
    __BUS_BADGE_URL__: JSON.stringify(BUS_BADGE_URL),
    __LOGIN_VIDEO_SOURCES__: JSON.stringify(LOGIN_VIDEO_SOURCES),
  },
  plugins: [react(), tailwindcss(), localAssets()],
  server: {
    port: 5173,
    // Listen on every interface so phones/tablets on the LAN — and machines on a
    // Tailscale tailnet — can reach the dev server at http://<ip>:5173.
    host: true,
    // Accept any Host header (e.g. a Tailscale MagicDNS name like host.tailnet.ts.net).
    // Vite's DNS-rebinding guard otherwise 403s hostnames it does not recognise.
    allowedHosts: true,
    proxy: {
      '/api': {
        target: API_TARGET,
        // Keep the browser's Host on the proxied request. The API's CORS layer
        // treats a request as same-origin when its Origin host matches Host, so
        // rewriting Host to localhost:3100 would make every LAN/Tailscale client
        // look cross-origin and fail. Keeping it also means the session cookie is
        // scoped to the address the device actually used.
        changeOrigin: false,
        // SSE must not be buffered by the proxy.
        configure(proxy) {
          proxy.on('proxyRes', (proxyRes) => {
            if (proxyRes.headers['content-type']?.includes('text/event-stream')) {
              proxyRes.headers['cache-control'] = 'no-cache, no-transform';
            }
          });
        },
      },
    },
  },
  preview: {
    host: true,
    allowedHosts: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    // Vite keeps older hashed bundles here; scripts/prepare-client.mjs wipes dist
    // before EVERY start/restart so the site only serves the current build.
    emptyOutDir: false,
    // The console is an internal ops tool; a single vendor chunk keeps the
    // dashboard's first paint fast behind a slow campus link.
    chunkSizeWarningLimit: 900,
  },
});
