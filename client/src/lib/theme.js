/**
 * Shared theme state.
 *
 * The pre-paint bootstrap in `public/theme.js` applies the saved choice before
 * React loads. This hook is the in-app source of truth: it keeps the `<html>`
 * class, the `data-theme` attribute and browser chrome colours in sync, and
 * persists under the canonical `transitsync-theme` key. A legacy key is read
 * once so existing sessions do not snap back to light.
 */

import { useCallback, useEffect, useState } from 'react';

export const THEME_KEY = 'transitsync-theme';
export const LEGACY_THEME_KEY = 'transitsync.theme';

export function readStoredTheme() {
  try {
    const canonical = localStorage.getItem(THEME_KEY);
    if (canonical === 'dark' || canonical === 'light') return canonical;
    const legacy = localStorage.getItem(LEGACY_THEME_KEY);
    return legacy === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function applyTheme(theme) {
  const isDark = theme === 'dark';
  const root = document.documentElement;

  root.classList.toggle('dark', isDark);
  root.setAttribute('data-theme', isDark ? 'dark' : 'light');

  const scheme = document.querySelector('meta[name="color-scheme"]');
  if (scheme) scheme.setAttribute('content', isDark ? 'dark' : 'light');

  const browserColor = document.querySelector('meta[name="theme-color"]');
  if (browserColor) browserColor.setAttribute('content', isDark ? '#161616' : '#F8FAFC');
}

/** Write the canonical key and clear the old one when storage is available. */
function persistTheme(theme) {
  try {
    localStorage.setItem(THEME_KEY, theme);
    localStorage.removeItem(LEGACY_THEME_KEY);
  } catch {
    /* private mode or blocked storage — the in-memory choice still applies */
  }
}

export function useTheme() {
  const [theme, setTheme] = useState(() => {
    if (typeof window === 'undefined') return 'light';
    return readStoredTheme();
  });

  useEffect(() => {
    applyTheme(theme);
    persistTheme(theme);
  }, [theme]);

  // Keep other tabs in step without a reload.
  useEffect(() => {
    const onStorage = (event) => {
      if (event.key !== THEME_KEY && event.key !== LEGACY_THEME_KEY) return;
      const next = readStoredTheme();
      setTheme(next);
      applyTheme(next);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const toggle = useCallback(
    () => setTheme((current) => (current === 'dark' ? 'light' : 'dark')),
    [],
  );

  return { theme, setTheme, toggle };
}
