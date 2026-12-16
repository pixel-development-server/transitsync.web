#!/usr/bin/env node
/**
 * TransitSync — startup gate / pre-flight verification.
 *
 * This is the single source of truth for "is this install fit to go public?".
 * It is called by:
 *
 *   * start-transitsync-console.bat  (visible step in the live console)
 *   * scripts/console-supervisor.mjs (hard gate before the tunnel is started)
 *   * `node scripts/preflight.mjs`   (standalone diagnostic)
 *
 * On every start/restart this runs after scripts/prepare-client.mjs (clean
 * rebuild) and scripts/full-check.mjs (all asset bytes + read-only data check).
 *
 * It performs STATIC checks only — files, built assets, configuration and
 * routing. Runtime readiness (MySQL + /api/health + proxy) is checked by the
 * supervisor with `probeHealth()` below, because those endpoints only exist
 * once the API has been started. A static pass is necessary, never sufficient:
 * the supervisor will not open the public tunnel until BOTH layers pass.
 *
 * Exit code 0 = all checks passed, 1 = at least one failure.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.resolve(here, '..');

export const paths = {
  serverEntry: path.join(root, 'server', 'src', 'index.js'),
  serverEnv: path.join(root, 'server', '.env'),
  clientIndexSource: path.join(root, 'client', 'index.html'),
  cnameSource: path.join(root, 'client', 'public', 'CNAME'),
  spa404Source: path.join(root, 'client', 'public', '404.html'),
  titleGuardSource: path.join(root, 'client', 'public', 'title-guard.js'),
  themeSource: path.join(root, 'client', 'public', 'theme.js'),
  libThemeSource: path.join(root, 'client', 'src', 'lib', 'theme.js'),
  assetManifest: path.join(root, 'client', 'src', 'config', 'assets.js'),
  cssSource: path.join(root, 'client', 'src', 'index.css'),
  appSource: path.join(root, 'client', 'src', 'App.jsx'),
  loginSource: path.join(root, 'client', 'src', 'pages', 'Login.jsx'),
  uiSource: path.join(root, 'client', 'src', 'components', 'ui.jsx'),
  loginBackdropSource: path.join(root, 'client', 'src', 'components', 'LoginBackdrop.jsx'),
  splashSource: path.join(root, 'client', 'src', 'components', 'LoadingSplash.jsx'),
  googleButtonSource: path.join(root, 'client', 'src', 'components', 'GoogleSignInButton.jsx'),
  assetsDir: path.join(root, 'client', 'public', 'assets'),
  brandingDir: path.join(root, 'client', 'public', 'assets', 'branding'),
  iconsDir: path.join(root, 'client', 'public', 'assets', 'icons'),
  fontsDir: path.join(root, 'client', 'public', 'assets', 'fonts'),
  distAssetsDir: path.join(root, 'client', 'dist', 'assets'),
  distFontsDir: path.join(root, 'client', 'dist', 'assets', 'fonts'),
  publicRedirects: path.join(root, 'client', 'public', '_redirects'),
  distDir: path.join(root, 'client', 'dist'),
  distIndex: path.join(root, 'client', 'dist', 'index.html'),
  distCname: path.join(root, 'client', 'dist', 'CNAME'),
  dist404: path.join(root, 'client', 'dist', '404.html'),
  distTitleGuard: path.join(root, 'client', 'dist', 'title-guard.js'),
  caddyfile: path.join(root, 'Caddyfile'),
  workerSource: path.join(root, 'deploy', 'cloudflare', 'failover-worker.js'),
  wranglerConfig: path.join(root, 'deploy', 'cloudflare', 'wrangler.toml'),
};

export const settings = {
  caddy: process.env.TRANSITSYNC_CADDY || 'C:\\Caddy\\caddy.exe',
  cloudflared: process.env.TRANSITSYNC_CLOUDFLARED
    || 'C:\\Program Files\\cloudflared\\cloudflared.exe',
  tunnelConfig: process.env.TRANSITSYNC_TUNNEL_CONFIG
    || 'C:\\Users\\Administrator\\.cloudflared\\config.yml',
  apiPort: Number(process.env.TRANSITSYNC_API_PORT || 3100),
  proxyPort: Number(process.env.TRANSITSYNC_PROXY_PORT || 8080),
  // Local-only runs must opt out explicitly; public hosting is the default.
  localOnly: process.env.TRANSITSYNC_LOCAL_ONLY === '1',
};

/** Parse a dotenv file without loading it into process.env. */
export function readEnvFile(file) {
  const out = {};
  if (!existsSync(file)) return out;
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function nonEmpty(file) {
  try {
    return statSync(file).isFile() && statSync(file).size > 0;
  } catch {
    return false;
  }
}

const result = (name, ok, detail) => ({ name, ok: Boolean(ok), detail: detail || '' });

/**
 * Run every static check. Returns { ok, checks, failures }.
 * `log` receives one human-readable line per check when supplied.
 */
export function runStaticPreflight(log) {
  const checks = [];
  const add = (name, ok, detail) => {
    const entry = result(name, ok, detail);
    checks.push(entry);
    if (log) {
      const mark = entry.ok ? 'OK  ' : 'FAIL';
      log(`[preflight] ${mark} ${name}${entry.detail ? ` — ${entry.detail}` : ''}`);
    }
    return entry.ok;
  };

  // Drop-in artwork may be SVG or PNG; either extension satisfies the gate.
  const replaceableAssets = [
    ['brand mark', 'logo-mark'],
    ['bus badge', 'icon-bus-badge'],
  ];
  const hasReplaceable = (dir, base) => ['svg', 'png']
    .some((extension) => nonEmpty(path.join(dir, `${base}.${extension}`)));
  const missingReplaceable = (dir) => replaceableAssets
    .filter(([, base]) => !hasReplaceable(dir, base))
    .map(([label]) => label);

  // 1. Runtime ----------------------------------------------------------------
  const major = Number(process.versions.node.split('.')[0]);
  add('Node.js >= 20', major >= 20, `running ${process.versions.node}`);

  // 2. Required source files --------------------------------------------------
  for (const [label, file] of [
    ['server entry', paths.serverEntry],
    ['Caddyfile', paths.caddyfile],
    ['client index source', paths.clientIndexSource],
    ['server .env', paths.serverEnv],
  ]) {
    add(label, nonEmpty(file), file);
  }

  // 2b. Central local asset source --------------------------------------------
  add('central local asset manifest', nonEmpty(paths.assetManifest), paths.assetManifest);

  const missingSourceReplaceables = missingReplaceable(paths.assetsDir);
  add('replaceable local brand artwork', missingSourceReplaceables.length === 0,
    missingSourceReplaceables.length
      ? `missing: ${missingSourceReplaceables.join(', ')}`
      : 'logo-mark + icon-bus-badge verified');

  let manifestSource = '';
  try { manifestSource = readFileSync(paths.assetManifest, 'utf8'); } catch { manifestSource = ''; }
  add('central manifest exposes replaceable keys',
    manifestSource.includes('BRAND_MARK_URL') && manifestSource.includes('BUS_BADGE_URL'),
    paths.assetManifest);

  const requiredBranding = [
    'logo-main.svg', 'logo-mark.svg', 'favicon.svg', 'favicon.ico',
    'apple-touch-icon.png', 'icon-bus.svg', 'icon-student.svg',
    'icon-staff.svg', 'icon-rfid.svg', 'bus-scene.svg',
  ];
  const sourceBranding = requiredBranding.filter((name) =>
    !nonEmpty(path.join(paths.brandingDir, name)));
  add('branding assets present in local folder', sourceBranding.length === 0,
    sourceBranding.length ? `missing: ${sourceBranding.join(', ')}` : `${requiredBranding.length} files verified`);

  let sourceIconCount = 0;
  try { sourceIconCount = readdirSync(paths.iconsDir).filter((f) => f.endsWith('.svg')).length; } catch { /* none */ }
  add('UI icons present in local folder', sourceIconCount >= 50, `${sourceIconCount} SVG icons`);

  // 2c. Self-hosted typography — no remote font CDN is permitted.
  const requiredFonts = [
    'inter-latin.woff2', 'plus-jakarta-sans-latin.woff2',
    'OFL-Inter.txt', 'OFL-PlusJakartaSans.txt',
  ];
  const missingFonts = requiredFonts.filter((name) => !nonEmpty(path.join(paths.fontsDir, name)));
  add('self-hosted fonts + licenses in local folder', missingFonts.length === 0,
    missingFonts.length ? `missing: ${missingFonts.join(', ')}` : `${requiredFonts.length} files verified`);

  let cssText = '';
  try { cssText = readFileSync(paths.cssSource, 'utf8'); } catch { cssText = ''; }

  // Small helper: pull one CSS rule body without matching across later rules.
  const cssBlock = (text, selector) => {
    const start = text.indexOf(selector);
    if (start < 0) return '';
    const open = text.indexOf('{', start);
    if (open < 0) return '';
    let depth = 0;
    for (let index = open; index < text.length; index += 1) {
      if (text[index] === '{') depth += 1;
      if (text[index] === '}' && --depth === 0) return text.slice(open + 1, index);
    }
    return '';
  };
  const lightLoginBlock = cssBlock(cssText, '.login-shell {');
  const darkLoginBlock = cssBlock(cssText, '.dark .login-shell {');

  add('local font faces declared without a remote CDN',
    cssText.includes("font-family: 'Inter'")
      && cssText.includes("font-family: 'Plus Jakarta Sans'")
      && cssText.includes('/assets/fonts/inter-latin.woff2')
      && cssText.includes('/assets/fonts/plus-jakarta-sans-latin.woff2')
      && !/fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(cssText),
    paths.cssSource);

  // The first-load card is part of the public shell, so its geometry, themed
  // route loader and exit beat are all gated here rather than left to visuals.
  let splashText = '';
  try { splashText = readFileSync(paths.splashSource, 'utf8'); } catch { splashText = ''; }
  let appSourceText = '';
  try { appSourceText = readFileSync(paths.appSource, 'utf8'); } catch { appSourceText = ''; }
  add('first-load splash source present', nonEmpty(paths.splashSource), paths.splashSource);
  add('centred splash card uses local replaceable artwork',
    splashText.includes('min-h-screen flex items-center justify-center p-4')
      && splashText.includes('px-7 py-6')
      && splashText.includes('rounded-2xl')
      && splashText.includes('ASSETS.branding.logoMark')
      && splashText.includes('ASSETS.icons.busBadge')
      && splashText.includes('applyTheme(readStoredTheme())')
      && !/https?:\/\//.test(splashText),
    paths.splashSource);
  add('splash cross-fades into the resolved screen',
    splashText.includes('ts-splash--leaving')
      && splashText.includes('ts-splash-content--enter')
      && splashText.includes("prefers-reduced-motion: reduce")
      && appSourceText.includes('<LoadingSplash')
      && appSourceText.includes('<SplashTransition')
      && appSourceText.includes('Loading your campus shuttle console…')
      && !appSourceText.includes('<FallbackScreen title={BASE_TITLE}'),
    'splash + route guards');
  add('themed splash styles with route loader and reduced motion',
    cssText.includes('.ts-splash__card')
      && cssText.includes('.ts-splash__orbit')
      && cssText.includes('.ts-splash__route-fill')
      && cssText.includes('.ts-splash__bus')
      && cssText.includes('ts-splash-in 300ms ease-out')
      && cssText.includes('ts-splash-out 260ms')
      && cssText.includes('.dark .ts-splash'),
    paths.cssSource);

  add('no Netlify/Git SPA redirect file', !existsSync(paths.publicRedirects), paths.publicRedirects);

  // 3. Required configuration keys -------------------------------------------
  const env = readEnvFile(paths.serverEnv);
  const requiredKeys = [
    'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER',
    'JWT_SECRET', 'CORS_ORIGINS',
  ];
  const missing = requiredKeys.filter((key) => !String(env[key] ?? '').trim());
  add('database + session configuration', missing.length === 0,
    missing.length ? `missing: ${missing.join(', ')}` : `${requiredKeys.length} keys present`);

  if (String(env.GOOGLE_CLIENT_ID || '').trim()) {
    add('Google OAuth client id', true, 'configured');
  } else {
    add('Google OAuth client id', false,
      'GOOGLE_CLIENT_ID is unset — Google Sign-In would be disabled');
  }

  // 4. Built frontend entry document -----------------------------------------
  add('built client/dist/index.html', nonEmpty(paths.distIndex), paths.distIndex);

  // GitHub Pages needs both files inside client/dist on every clean rebuild.
  let cnameText = '';
  try { cnameText = readFileSync(paths.distCname, 'utf8').trim(); } catch { cnameText = ''; }
  add('GitHub Pages CNAME present in source and build',
    nonEmpty(paths.cnameSource) && cnameText === 'transitsync.me',
    paths.distCname);
  add('GitHub Pages SPA 404 fallback present in source and build',
    nonEmpty(paths.spa404Source) && nonEmpty(paths.dist404),
    paths.dist404);

  let html = '';
  if (existsSync(paths.distIndex)) {
    try { html = readFileSync(paths.distIndex, 'utf8'); } catch { html = ''; }
  }

  // A stale or foreign HTML shell is a classic blank-page cause. Refuse to
  // publish if it points at localhost, a CDN, or an absolute http(s) asset.
  const absoluteRefs = [...html.matchAll(/(?:src|href)="((?:https?:)?\/\/[^"]+)"/g)]
    .map((m) => m[1]);
  add('no absolute/foreign asset URLs', absoluteRefs.length === 0,
    absoluteRefs.length ? absoluteRefs.slice(0, 3).join(', ') : 'all asset URLs are relative');

  // 5. Bundled assets referenced by that index -------------------------------
  const assetRefs = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)]
    .map((m) => m[1]);
  const jsRefs = assetRefs.filter((ref) => ref.endsWith('.js'));
  const cssRefs = assetRefs.filter((ref) => ref.endsWith('.css'));
  add('index references JS + CSS bundles', jsRefs.length > 0 && cssRefs.length > 0,
    `${jsRefs.length} JS, ${cssRefs.length} CSS referenced`);

  const broken = [];
  for (const ref of [...new Set(assetRefs)]) {
    // Editable local artwork carries a `?v=<content-hash>` cache-buster; the
    // query is not part of the on-disk filename.
    const file = path.join(paths.distDir, ref.replace(/^\//, '').split('?')[0]);
    if (!nonEmpty(file)) broken.push(ref);
  }
  add('all referenced assets exist and are non-empty', broken.length === 0,
    broken.length ? `missing/empty: ${broken.slice(0, 4).join(', ')}` : `${assetRefs.length} files verified`);

  // theme.js is a classic script outside /assets and is easy to forget.
  const theme = path.join(paths.distDir, 'theme.js');
  add('theme.js present', nonEmpty(theme), theme);

  // The title guard evicts stale service-worker caches from older deployments.
  add('title guard present in source and build',
    nonEmpty(paths.titleGuardSource) && nonEmpty(paths.distTitleGuard)
      && html.includes('src="/title-guard.js"'),
    paths.distTitleGuard);
  add('no legacy em-dash title in built shell',
    !/[\u2013\u2014]/.test(html) && html.includes('TransitSync | Campus Shuttle Tracking'),
    paths.distIndex);

  // The pre-paint theme bootstrap and canonical storage key must both ship.
  let themeText = '';
  try { themeText = readFileSync(paths.themeSource, 'utf8'); } catch { themeText = ''; }
  add('canonical theme key in pre-paint bootstrap',
    themeText.includes('transitsync-theme')
      && themeText.includes('transitsync.theme')
      && themeText.includes("classList.toggle('dark'"),
    paths.themeSource);
  let libThemeText = '';
  try { libThemeText = readFileSync(paths.libThemeSource, 'utf8'); } catch { libThemeText = ''; }
  add('dark browser theme color anchored to #161616',
    /#161616/i.test(themeText)
      && /#161616/i.test(libThemeText)
      && !/#090D16/i.test(themeText)
      && !/#090D16/i.test(libThemeText),
    'public/theme.js + src/lib/theme.js');
  add('theme bootstrap referenced by built shell', html.includes('src="/theme.js"'), paths.distIndex);
  add('built shell preloads local fonts',
    html.includes('/assets/fonts/inter-latin.woff2')
      && html.includes('/assets/fonts/plus-jakarta-sans-latin.woff2')
      && !/fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(html),
    paths.distIndex);

  // The single themed login card must be present in the shipped bundle, and all
  // legacy light-only/duplicate-portal copy must be gone.
  let loginText = '';
  try { loginText = readFileSync(paths.loginSource, 'utf8'); } catch { loginText = ''; }
  add('unified themed login source',
    loginText.includes('login-shell')
      && loginText.includes('<ThemeToggle')
      && loginText.includes('Or sign in with')
      && loginText.includes('Forgot password?')
      && loginText.includes('GoogleSignInButton'),
    paths.loginSource);
  let googleButtonText = '';
  try { googleButtonText = readFileSync(paths.googleButtonSource, 'utf8'); } catch { googleButtonText = ''; }
  add('single Google option with themed button',
    googleButtonText.includes('Continue with Google')
      && googleButtonText.includes('login-google-button'),
    paths.googleButtonSource);
  add('legacy login copy removed from source',
    !loginText.includes('CAMPUS SHUTTLE OPS')
      && !loginText.includes('Your dashboard is chosen automatically')
      && !/>\s*Live\s*</.test(loginText)
      && !loginText.includes('login-light'),
    paths.loginSource);
  add('role preview removed from login source',
    !loginText.includes('previewEmail')
      && !loginText.includes('emailHint')
      && !loginText.includes('KNOWN_CAMPUS_DOMAINS')
      && !loginText.includes('login-role-preview')
      && !loginText.includes('login-role-dot')
      && !cssText.includes('login-role-preview')
      && !cssText.includes('login-role-dot'),
    'Login.jsx + index.css');
  add('remembered email and live server status in login source',
    loginText.includes("const LAST_EMAIL_KEY = 'transitsync.lastEmail'")
      && loginText.includes('login-last-email__pick')
      && loginText.includes('login-last-email__value')
      && loginText.includes('login-last-email__clear')
      && loginText.includes('clearLastEmail')
      && loginText.includes('login-connection')
      && loginText.includes("api.get('/health'")
      && loginText.includes('rememberLastEmail(')
      && loginText.includes('© 2026 TransitSync. All rights reserved.'),
    paths.loginSource);

  let uiText = '';
  try { uiText = readFileSync(paths.uiSource, 'utf8'); } catch { uiText = ''; }
  add('animated login backdrop source removed',
    !existsSync(paths.loginBackdropSource)
      && !loginText.includes('LoginBackdrop')
      && !uiText.includes('LoginBackdrop')
      && !/(login-backdrop|login-scene|login-bus-drive|login-road-move)/.test(cssText),
    paths.loginBackdropSource);

  const brandBlock = cssBlock(cssText, '.login-brand {');
  const boxedBrand = /(?:^|;)\s*(?:padding|background|border(?:-radius)?|box-shadow|backdrop-filter|-webkit-backdrop-filter)\s*:/.test(brandBlock);
  add('boxed logo mark with unboxed brand wordmark',
    loginText.includes('<BrandLogo className="login-brand" />')
      && brandBlock.includes('position: fixed')
      && /top:/.test(brandBlock)
      && /left:/.test(brandBlock)
      && /color:\s*var\(--login-brand-text(?:,\s*var\(--text-strong\))?\);/.test(cssText)
      && !boxedBrand
      && uiText.includes('brand-logo__box')
      && uiText.includes('brand-logo__glyph')
      && uiText.includes('ASSETS.branding.logoMark')
      && /<span className="login-brand__wordmark">TransitSync<\/span>/.test(uiText)
      && cssText.includes('--brand-box: #2563eb')
      && cssText.includes('--brand-box: #262626')
      && cssText.includes('--brand-glyph: #ffffff')
      && !uiText.includes('rounded-[10px] bg-white')
      && !uiText.includes('shadow-sm ring-1'),
    'boxed mark + plain wordmark');

  const lightPalette = [
    '--login-canvas: #f8fafc',
    '--login-canvas-end: #e8f1ff',
    '--login-card: #ffffff',
    '--login-field: #ffffff',
    '--login-button: #2563eb',
    '--login-google: #ffffff',
    '--login-google-text: #0f172a',
    '--login-brand-text: #0f172a',
  ];
  const darkPalette = [
    '--login-canvas: #161616',
    '--login-canvas-end: #161616',
    '--login-card: #1e1e1e',
    '--login-card-border: #2c2c2c',
    '--login-field: #242424',
    '--login-field-border: #383838',
    '--login-button: #2563eb',
    '--login-button-hover: #3b82f6',
    '--login-google: #ffffff',
    '--login-google-text: #0f172a',
    '--login-brand-text: #f5f5f5',
  ];
  const globalDarkPalette = [
    '--surface: #161616',
    '--surface-raised: #1e1e1e',
    '--surface-sunken: #242424',
    '--surface-input: #242424',
    '--border-subtle: #2c2c2c',
    '--border-input: #383838',
    '--text-strong: #f5f5f5',
    '--text-muted: #a3a3a3',
    '--accent: #2563eb',
    '--accent-hover: #3b82f6',
    '--brand-box: #262626',
    '--brand-box-border: #3a3a3a',
    '--brand-glyph: #ffffff',
  ];
  const legacyDarkColors = /#070b12|#0b101b|#0f1623|#161f30|#243044|#090d16/i;
  const darkGlobalBlock = cssBlock(cssText, '.dark {');
  const hasTokens = (block, tokens) => tokens.every((token) => block.includes(token));
  add('plain canvas and requested dark login palette',
    /background:\s*linear-gradient\(180deg,\s*var\(--login-canvas\)\s*0%,\s*var\(--login-canvas-end\)\s*100%\)/.test(cssText)
      && hasTokens(lightLoginBlock, lightPalette)
      && hasTokens(darkLoginBlock, darkPalette)
      && !legacyDarkColors.test(darkLoginBlock),
    paths.cssSource);
  add('site-wide #161616 dark elevation scale',
    hasTokens(darkGlobalBlock, globalDarkPalette)
      && !legacyDarkColors.test(darkGlobalBlock)
      && !legacyDarkColors.test(darkLoginBlock)
      && cssText.includes('.dark .ts-splash')
      && /\.ts-theme-toggle[\s\S]{0,700}position:\s*fixed/.test(cssText)
      && /\.ts-theme-toggle[\s\S]{0,700}bottom:\s*calc\(1\.25rem/.test(cssText)
      && /\.ts-theme-toggle[\s\S]{0,700}right:\s*calc\(1\.25rem/.test(cssText)
      && /\.ts-theme-toggle[\s\S]{0,700}z-index:\s*50/.test(cssText),
    'global tokens, splash + fixed theme toggle');
  add('white Google button tokens survive dark mode',
    lightLoginBlock.includes('--login-google: #ffffff')
      && lightLoginBlock.includes('--login-google-text: #0f172a')
      && darkLoginBlock.includes('--login-google: #ffffff')
      && darkLoginBlock.includes('--login-google-text: #0f172a')
      && cssText.includes('background: var(--login-google, var(--login-field))')
      && cssText.includes('color: var(--login-google-text, var(--login-text))'),
    paths.cssSource);

  // Local artwork must survive the build and be reachable under its manifest path.
  const distBranding = path.join(paths.distDir, 'assets', 'branding');
  const distIcons = path.join(paths.distDir, 'assets', 'icons');
  const missingDistBranding = requiredBranding.filter((name) =>
    !nonEmpty(path.join(distBranding, name)));
  add('built local branding assets', missingDistBranding.length === 0,
    missingDistBranding.length ? `missing: ${missingDistBranding.join(', ')}` : `${requiredBranding.length} files verified`);

  const missingBuiltReplaceables = missingReplaceable(paths.distAssetsDir);
  add('built replaceable brand artwork', missingBuiltReplaceables.length === 0,
    missingBuiltReplaceables.length
      ? `missing: ${missingBuiltReplaceables.join(', ')}`
      : 'logo-mark + icon-bus-badge verified');

  // The student/RFID emblems are branding files (verified above); these are the
  // shared UI glyphs that must exist in the icons folder itself.
  const keyIcons = ['icon-dashboard.svg', 'icon-bus.svg', 'icon-chevron-down.svg', 'icon-google.svg'];
  const missingDistIcons = keyIcons.filter((name) => !nonEmpty(path.join(distIcons, name)));
  add('built local UI icons', missingDistIcons.length === 0,
    missingDistIcons.length ? `missing: ${missingDistIcons.join(', ')}` : `${keyIcons.length} key icons verified`);

  const missingBuiltFonts = requiredFonts.filter((name) => !nonEmpty(path.join(paths.distFontsDir, name)));
  add('built self-hosted fonts + licenses', missingBuiltFonts.length === 0,
    missingBuiltFonts.length ? `missing: ${missingBuiltFonts.join(', ')}` : `${requiredFonts.length} files verified`);

  // Verify the JS the current index actually ships. `emptyOutDir: false`
  // deliberately retains older hashed chunks for visitors holding stale HTML,
  // so scanning the whole folder would report code that is no longer reachable.
  let builtJs = '';
  try {
    for (const ref of jsRefs) {
      const file = path.join(paths.distDir, ref.replace(/^\//, '').split('?')[0]);
      if (existsSync(file)) builtJs += readFileSync(file, 'utf8');
    }
  } catch { builtJs = ''; }
  add('shipped bundle contains themed login',
    builtJs.includes('© 2026 TransitSync. All rights reserved.')
      && builtJs.includes('Or sign in with')
      && builtJs.includes('Continue with Google')
      && builtJs.includes('login-shell'),
    'login strings in dist JS');
  add('shipped bundle has no legacy login copy',
    !builtJs.includes('CAMPUS SHUTTLE OPS')
      && !builtJs.includes('Your dashboard is chosen automatically')
      && !builtJs.includes('login-light'),
    'dist JS');

  let builtCss = '';
  try {
    for (const ref of cssRefs) {
      const file = path.join(paths.distDir, ref.replace(/^\//, '').split('?')[0]);
      if (existsSync(file)) builtCss += readFileSync(file, 'utf8');
    }
  } catch { builtCss = ''; }
  const builtToken = (name, value) => new RegExp(`${name}\\s*:\\s*${value}`, 'i').test(builtCss);
  add('shipped bundle ships plain unboxed login styling',
    /linear-gradient\(180deg,\s*var\(--login-canvas\)\s*0%,\s*var\(--login-canvas-end\)\s*100%\)/.test(builtCss)
      && builtToken('--login-canvas', '#f8fafc')
      && builtToken('--login-canvas-end', '#e8f1ff')
      && builtToken('--login-canvas', '#161616')
      && builtToken('--login-canvas-end', '#161616')
      && builtToken('--login-card', '#1e1e1e')
      && builtToken('--login-card-border', '#2c2c2c')
      && builtToken('--login-field', '#242424')
      && builtToken('--login-field-border', '#383838')
      && builtToken('--login-brand-text', '#f5f5f5')
      && builtToken('--login-google', '(?:#fff|#ffffff)')
      && /\.dark\s+\.login-shell/.test(builtCss)
      && !/(login-backdrop|login-scene|login-bus-drive|login-road-move)/.test(builtCss)
      && !legacyDarkColors.test(builtCss)
      && builtJs.includes('login-brand')
      && builtJs.includes('brand-logo__box')
      && builtJs.includes('brand-logo__glyph')
      && builtCss.includes('.brand-logo__box')
      && builtToken('--brand-box', '#2563eb')
      && builtToken('--brand-box', '#262626')
      && !builtJs.includes('LoginBackdrop'),
    'current dist JS/CSS only');
  const builtDarkTokens = globalDarkPalette.map((entry) => {
    const split = entry.indexOf(': ');
    const name = entry.slice(0, split);
    const value = entry.slice(split + 2);
    // Lightning CSS shortens #ffffff to #fff in the production stylesheet.
    return [name, name === '--brand-glyph' ? '(?:#fff|#ffffff)' : value];
  });
  add('shipped bundle ships site-wide #161616 dark scale',
    builtDarkTokens.every(([name, value]) => builtToken(name, value))
      && builtCss.includes('.dark .ts-splash')
      && /\.ts-theme-toggle[\s\S]{0,700}position:\s*fixed/.test(builtCss)
      && /\.ts-theme-toggle[\s\S]{0,700}bottom:\s*calc\(1\.25rem/.test(builtCss)
      && /\.ts-theme-toggle[\s\S]{0,700}right:\s*calc\(1\.25rem/.test(builtCss)
      && /\.ts-theme-toggle[\s\S]{0,700}z-index:\s*50/.test(builtCss),
    'current dist CSS');
  add('shipped bundle has no role preview and includes login helpers',
    !builtJs.includes('login-role-preview')
      && !builtJs.includes('login-role-dot')
      && !builtJs.includes('Likely student route')
      && !builtCss.includes('login-role-preview')
      && !builtCss.includes('login-role-dot')
      && builtJs.includes('transitsync.lastEmail')
      && builtJs.includes('Clear remembered email')
      && builtJs.includes('Connected to TransitSync')
      && builtCss.includes('.login-connection')
      && builtCss.includes('.login-last-email__clear'),
    'current dist JS/CSS only');
  add('shipped bundle contains themed first-load splash',
    builtJs.includes('ts-splash__card')
      && builtJs.includes('min-h-screen flex items-center justify-center p-4')
      && builtJs.includes('Loading your campus shuttle console…')
      && builtJs.includes('/assets/logo-mark')
      && builtJs.includes('/assets/icon-bus-badge')
      && builtCss.includes('.ts-splash__bus')
      && builtCss.includes('ts-splash-in')
      && builtCss.includes('.dark .ts-splash'),
    'splash strings + styles in dist JS/CSS');

  const webManifest = path.join(paths.distDir, 'manifest.webmanifest');
  let manifestText = '';
  if (existsSync(webManifest)) {
    try { manifestText = readFileSync(webManifest, 'utf8'); } catch { manifestText = ''; }
  }
  add('web manifest uses local replaceable icon', manifestText.includes('/assets/logo-mark')
    && !manifestText.includes('__WEB_MANIFEST_ICON__'), webManifest);

  // 6. Reverse proxy + tunnel -------------------------------------------------
  add('Caddy binary', nonEmpty(settings.caddy), settings.caddy);

  let caddyText = '';
  try { caddyText = readFileSync(paths.caddyfile, 'utf8'); } catch { caddyText = ''; }
  add('Caddy is an API-only reverse proxy',
    caddyText.includes('handle /api/*')
      && caddyText.includes('reverse_proxy 127.0.0.1:3100')
      && !caddyText.includes('file_server'),
    paths.caddyfile);

  const tunnelNeedsCheck = !settings.localOnly;
  if (tunnelNeedsCheck) {
    add('cloudflared binary', nonEmpty(settings.cloudflared), settings.cloudflared);
    add('tunnel config', nonEmpty(settings.tunnelConfig), settings.tunnelConfig);

    let ingress = '';
    if (existsSync(settings.tunnelConfig)) {
      try { ingress = readFileSync(settings.tunnelConfig, 'utf8'); } catch { ingress = ''; }
    }
    add('tunnel publishes api.transitsync.me to the API-only origin',
      /hostname:\s*(?:api\.)?transitsync\.me/.test(ingress)
        && /service:\s*http:\/\/127\.0\.0\.1:8080/.test(ingress),
      'ingress hostname api.transitsync.me -> 127.0.0.1:8080');
  } else {
    add('public tunnel (skipped: local-only mode)', true, 'TRANSITSYNC_LOCAL_ONLY=1');
  }

  // 7. No legacy edge fallback may remain in any ACTIVE routing config -------
  // GitHub Pages is now the intended frontend host; only the old Worker-style
  // fallback markers are forbidden here.
  const routingFiles = [
    paths.caddyfile,
    paths.workerSource,
    paths.wranglerConfig,
    path.join(root, 'client', 'vite.config.js'),
    settings.tunnelConfig,
  ].filter((file, index, all) => all.indexOf(file) === index);
  const gitRefs = [];
  for (const file of routingFiles) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    const found = text.match(/FALLBACK_ORIGIN|fallback\.transitsync\.me/gi);
    if (found) gitRefs.push(`${path.basename(file)}: ${[...new Set(found)].join(', ')}`);
  }
  add('no legacy Worker fallback in active routing config', gitRefs.length === 0,
    gitRefs.length ? gitRefs.join(' | ') : 'no fallback origin configured');

  const failures = checks.filter((c) => !c.ok);
  return { ok: failures.length === 0, checks, failures };
}

/** Strict health probe: a 200 alone is not enough — MySQL must be up. */
export async function probeHealth(url, label, timeoutMs = 2500) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
    const body = await res.json();
    if (body?.success !== true) return { ok: false, detail: 'success !== true' };
    if (body?.data?.database && body.data.database !== 'up') {
      return { ok: false, detail: `database: ${body.data.database}` };
    }
    return { ok: true, detail: label };
  } catch (err) {
    return {
      ok: false,
      detail: err?.name === 'TimeoutError' ? 'timed out' : (err?.code || err?.message || 'unreachable'),
    };
  }
}

// --- CLI --------------------------------------------------------------------
const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const out = runStaticPreflight((line) => console.log(line));
  if (out.ok) {
    console.log('[preflight] RESULT: PASS — safe to bring the public site online.');
    process.exit(0);
  }
  console.log(`[preflight] RESULT: FAIL — ${out.failures.length} check(s) failed. Public access BLOCKED.`);
  for (const f of out.failures) console.log(`  - ${f.name}: ${f.detail}`);
  process.exit(1);
}
