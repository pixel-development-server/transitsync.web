/**
 * Theme bootstrap.
 *
 * Runs before the first paint (classic script in <head>, no defer) so a reload
 * in dark mode never flashes the light background. Light is the default; only
 * a saved dark choice opts in. The canonical storage key is `transitsync-theme`;
 * the old dotted key is migrated once for returning sessions.
 *
 * This lives in an external file rather than an inline <script> on purpose: the
 * server sends a strict `script-src 'self'` Content-Security-Policy, which blocks
 * inline scripts outright. An inline block would silently fail in production
 * while working fine under the Vite dev server.
 */
(function () {
  try {
    var canonical = localStorage.getItem('transitsync-theme');
    var legacy = localStorage.getItem('transitsync.theme');
    var theme = canonical === 'dark' || canonical === 'light'
      ? canonical
      : (legacy === 'dark' ? 'dark' : 'light');
    var isDark = theme === 'dark';

    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.setAttribute('data-theme', theme);

    if (isDark || legacy) {
      localStorage.setItem('transitsync-theme', theme);
      localStorage.removeItem('transitsync.theme');
    }

    var scheme = document.querySelector('meta[name="color-scheme"]');
    if (scheme) scheme.setAttribute('content', theme);
    var browserColor = document.querySelector('meta[name="theme-color"]');
    if (browserColor) browserColor.setAttribute('content', isDark ? '#161616' : '#F8FAFC');
  } catch {
    /* private mode or blocked storage — keep the light default */
  }
})();
