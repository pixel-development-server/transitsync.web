/**
 * First-paint splash and its cross-fade gate.
 *
 * The pre-paint `public/theme.js` has already put `.dark` on <html> before this
 * component mounts, so the splash opens in the saved theme with no white flash.
 * `SplashTransition` keeps the splash mounted for one short exit beat after
 * `active` flips false, which lets the box fade/slide away while the resolved
 * screen fades in underneath instead of jumping.
 *
 * Artwork is strictly local: the replaceable logo mark sits in the badge and
 * the replaceable bus badge rides the animated route bar.
 */

import { useEffect, useLayoutEffect, useState } from 'react';

import { ASSETS } from '../config/assets.js';
import { applyTheme, readStoredTheme } from '../lib/theme.js';

const EXIT_MS = 260;

/** Slim route bar with a bus badge travelling along it. No spinner or CDN. */
export function RouteLoader() {
  return (
    <div className="ts-splash__loader" aria-hidden="true">
      <span className="ts-splash__route">
        <span className="ts-splash__route-fill" />
        <img
          src={ASSETS.icons.busBadge}
          alt=""
          width={18}
          height={18}
          decoding="async"
          draggable={false}
          className="ts-splash__bus"
        />
      </span>
    </div>
  );
}

/** The centred first-load card. Geometry lives in CSS so both themes agree. */
export function LoadingSplash({ title, message, leaving = false }) {
  // The head bootstrap normally wins this race. Re-applying in a layout effect
  // guarantees the saved theme is on <html> before this card's first paint,
  // even if the classic script was delayed by a slow edge hop or cold cache.
  useLayoutEffect(() => {
    applyTheme(readStoredTheme());
  }, []);

  return (
    <main
      className={`ts-splash fixed inset-0 z-[100] min-h-screen flex items-center justify-center p-4${leaving ? ' ts-splash--leaving' : ''}`}
      role="status"
      aria-live="polite"
    >
      <div className="ts-splash__card w-full max-w-sm rounded-2xl border px-7 py-6 text-center">
        <div className="ts-splash__badge">
          <span className="ts-splash__orbit" />
          <img
            src={ASSETS.branding.logoMark}
            alt=""
            width={38}
            height={38}
            decoding="async"
            draggable={false}
            className="ts-splash__logo"
          />
        </div>

        <h1 className="ts-splash__title">{title}</h1>
        <p className="ts-splash__message">{message}</p>
        <RouteLoader />
      </div>
    </main>
  );
}

/**
 * Show `children` only once loading has finished, but keep the splash visible
 * for a final 260ms so the hand-off is a cross-fade rather than a hard cut.
 * Reduced-motion users skip the exit delay (the global CSS flattens the moves).
 */
export function SplashTransition({ active, title, message, children }) {
  const [mounted, setMounted] = useState(Boolean(active));
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (active) {
      setMounted(true);
      setLeaving(false);
      return undefined;
    }
    if (!mounted) return undefined;

    setLeaving(true);
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const timer = setTimeout(() => {
      setMounted(false);
      setLeaving(false);
    }, reduceMotion ? 0 : EXIT_MS);
    return () => clearTimeout(timer);
  }, [active, mounted]);

  const showContent = mounted && !leaving ? null : (
    <div className={`ts-splash-content${leaving ? ' ts-splash-content--enter' : ''}`}>
      {children}
    </div>
  );

  return (
    <>
      {showContent}
      {mounted ? <LoadingSplash title={title} message={message} leaving={leaving} /> : null}
    </>
  );
}
