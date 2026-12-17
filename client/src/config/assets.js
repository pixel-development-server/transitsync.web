/**
 * Central local asset manifest.
 *
 * Every logo, favicon, portal emblem and UI glyph the console renders is
 * resolved from this file. Files live under client/public/assets/ so replacing
 * one updates the login screen, navbar, dashboards and browser tab without any
 * component code changes. Only local paths belong here — never remote URLs.
 *
 * Each URL carries a build-time content version. The Vite build replaces
 * `__ASSET_VERSION__` with a hash of every file in the local asset folders, so
 * swapping a logo produces a brand-new URL and instantly bypasses the CDN's
 * static cache without needing any manual cache purge.
 */

const BRANDING = '/assets/branding';
const ICONS = '/assets/icons';
const FONTS = '/assets/fonts';

/** Stamped by Vite; falls back to a readable value for Node-side tooling. */
// Vite's `define` supplies this global at build time; lint reads the raw source.
// eslint-disable-next-line no-undef
export const ASSET_VERSION = typeof __ASSET_VERSION__ === 'undefined' ? 'dev' : __ASSET_VERSION__;

/**
 * Optional local login video. Vite only injects URLs for files that actually
 * exist, so a missing video never produces a 404 request — the animated vector
 * scene is used instead. Drop `bg-bus-loop.webm` / `.mp4` into
 * `client/public/assets/` and rebuild to switch the background over.
 */
// Vite's `define` supplies this global at build time; lint reads the raw source.
// eslint-disable-next-line no-undef
export const LOGIN_VIDEO_SOURCES = typeof __LOGIN_VIDEO_SOURCES__ === 'undefined' ? [] : __LOGIN_VIDEO_SOURCES__;

const local = (path) => `${path}?v=${ASSET_VERSION}`;

/**
 * Replaceable brand files.
 *
 * Vite resolves these from `client/public/assets/` at build time. Dropping in a
 * new `logo-mark.svg`/`.png` or `icon-bus-badge.svg`/`.png` is therefore enough
 * to rebrand every screen; components only ever reference these manifest keys.
 * The fallbacks keep plain Node tooling (preflight, Vite config) working.
 */
/* eslint-disable no-undef */
export const BRAND_MARK_URL = typeof __BRAND_MARK_URL__ === 'undefined'
  ? local('/assets/logo-mark.svg')
  : __BRAND_MARK_URL__;
export const BUS_BADGE_URL = typeof __BUS_BADGE_URL__ === 'undefined'
  ? local('/assets/icon-bus-badge.svg')
  : __BUS_BADGE_URL__;
/* eslint-enable no-undef */

/** Brand artwork: swap any file on disk to rebrand the whole console. */
export const BRANDING_ASSETS = Object.freeze({
  logoMain: local(`${BRANDING}/logo-main.svg`),
  logoMark: BRAND_MARK_URL,
  favicon: local(`${BRANDING}/favicon.svg`),
  faviconIco: local(`${BRANDING}/favicon.ico`),
  appleTouchIcon: local(`${BRANDING}/apple-touch-icon.png`),
  iconBus: local(`${BRANDING}/icon-bus.svg`),
  iconStudent: local(`${BRANDING}/icon-student.svg`),
  iconStaff: local(`${BRANDING}/icon-staff.svg`),
  iconRfid: local(`${BRANDING}/icon-rfid.svg`),
  busScene: local(`${BRANDING}/bus-scene.svg`),
});

/** UI glyphs. Keys match the `name` prop accepted by <Icon>. */
export const ICON_ASSETS = Object.freeze({
  activity: local(`${ICONS}/icon-activity.svg`),
  alert: local(`${ICONS}/icon-alert.svg`),
  alerts: local(`${ICONS}/icon-alerts.svg`),
  arrowLeft: local(`${ICONS}/icon-arrow-left.svg`),
  arrowRight: local(`${ICONS}/icon-arrow-right.svg`),
  arrowUpDown: local(`${ICONS}/icon-arrow-up-down.svg`),
  attendance: local(`${ICONS}/icon-attendance.svg`),
  bell: local(`${ICONS}/icon-bell.svg`),
  building: local(`${ICONS}/icon-building.svg`),
  /* The badge is reserved for the login/splash lockup; dashboards use the
     refreshed line glyph from /assets/icons/icon-bus.svg. */
  bus: local(`${ICONS}/icon-bus.svg`),
  busBadge: BUS_BADGE_URL,
  card: local(`${ICONS}/icon-card.svg`),
  check: local(`${ICONS}/icon-check.svg`),
  chevronDown: local(`${ICONS}/icon-chevron-down.svg`),
  chevronLeft: local(`${ICONS}/icon-chevron-left.svg`),
  chevronRight: local(`${ICONS}/icon-chevron-right.svg`),
  chevronUp: local(`${ICONS}/icon-chevron-up.svg`),
  clock: local(`${ICONS}/icon-clock.svg`),
  close: local(`${ICONS}/icon-close.svg`),
  copyCheck: local(`${ICONS}/icon-copy-check.svg`),
  copy: local(`${ICONS}/icon-copy.svg`),
  dashboard: local(`${ICONS}/icon-dashboard.svg`),
  database: local(`${ICONS}/icon-database.svg`),
  download: local(`${ICONS}/icon-download.svg`),
  edit: local(`${ICONS}/icon-edit.svg`),
  externalLink: local(`${ICONS}/icon-external-link.svg`),
  eyeOff: local(`${ICONS}/icon-eye-off.svg`),
  eye: local(`${ICONS}/icon-eye.svg`),
  filter: local(`${ICONS}/icon-filter.svg`),
  google: local(`${ICONS}/icon-google.svg`),
  graduationCap: local(`${ICONS}/icon-graduation-cap.svg`),
  history: local(`${ICONS}/icon-history.svg`),
  info: local(`${ICONS}/icon-info.svg`),
  key: local(`${ICONS}/icon-key.svg`),
  lock: local(`${ICONS}/icon-lock.svg`),
  logout: local(`${ICONS}/icon-logout.svg`),
  mail: local(`${ICONS}/icon-mail.svg`),
  mapPin: local(`${ICONS}/icon-map-pin.svg`),
  menu: local(`${ICONS}/icon-menu.svg`),
  moon: local(`${ICONS}/icon-moon.svg`),
  phone: local(`${ICONS}/icon-phone.svg`),
  platform: local(`${ICONS}/icon-platform.svg`),
  plus: local(`${ICONS}/icon-plus.svg`),
  qr: local(`${ICONS}/icon-qr.svg`),
  refresh: local(`${ICONS}/icon-refresh.svg`),
  refreshCw: local(`${ICONS}/icon-refresh-cw.svg`),
  roles: local(`${ICONS}/icon-roles.svg`),
  route: local(`${ICONS}/icon-route.svg`),
  search: local(`${ICONS}/icon-search.svg`),
  serverOff: local(`${ICONS}/icon-server-off.svg`),
  settings: local(`${ICONS}/icon-settings.svg`),
  shield: local(`${ICONS}/icon-shield.svg`),
  simulator: local(`${ICONS}/icon-simulator.svg`),
  sliders: local(`${ICONS}/icon-sliders.svg`),
  students: local(`${ICONS}/icon-students.svg`),
  sun: local(`${ICONS}/icon-sun.svg`),
  trash: local(`${ICONS}/icon-trash.svg`),
  trendingDown: local(`${ICONS}/icon-trending-down.svg`),
  trendingUp: local(`${ICONS}/icon-trending-up.svg`),
  upload: local(`${ICONS}/icon-upload.svg`),
  user: local(`${ICONS}/icon-user.svg`),
  users: local(`${ICONS}/icon-users.svg`),
  wifi: local(`${ICONS}/icon-wifi.svg`),
  zap: local(`${ICONS}/icon-zap.svg`),
});

/** Self-hosted variable fonts. CSS loads these same local paths. */
export const FONT_ASSETS = Object.freeze({
  display: local(`${FONTS}/plus-jakarta-sans-latin.woff2`),
  body: local(`${FONTS}/inter-latin.woff2`),
});

export const ASSETS = Object.freeze({
  branding: BRANDING_ASSETS,
  icons: ICON_ASSETS,
  fonts: FONT_ASSETS,
});

export default ASSETS;
