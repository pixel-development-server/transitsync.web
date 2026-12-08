/**
 * Floating light/dark switch.
 *
 * The icons are the shared local SVG glyphs resolved through `Icon`, so no
 * remote font/CDN is involved. The button is pinned to the viewport, which
 * makes it available on the login screen and on every authenticated page that
 * does not already render a theme control.
 */

import { Icon } from './Icon.jsx';
import { useTheme } from '../lib/theme.js';

export default function ThemeToggle({ className = '' }) {
  const { theme, toggle } = useTheme();
  const nextTheme = theme === 'dark' ? 'light' : 'dark';

  return (
    <button
      type="button"
      onClick={toggle}
      data-theme={theme}
      aria-label={`Switch to ${nextTheme} theme`}
      title={`Switch to ${nextTheme} theme`}
      className={`ts-theme-toggle ${className}`}
    >
      <span className="ts-theme-toggle__glyph" aria-hidden="true">
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} className="h-4 w-4" />
      </span>
    </button>
  );
}
