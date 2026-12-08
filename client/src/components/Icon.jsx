/**
 * Local-file icon renderer.
 *
 * Every glyph is an editable SVG file in `client/public/assets/icons/`. The
 * paths are exported by `client/src/config/assets.js`, so replacing a file on
 * disk rebrands every screen that uses that glyph — no component edits needed.
 *
 * A CSS mask is used instead of `<img>` so the SVG keeps inheriting
 * `currentColor` from Tailwind text classes, exactly like the old inline paths.
 */

import { ASSETS } from '../config/assets.js';

/** Render any local SVG as a current-coloured glyph. */
export function AssetGlyph({ src, className = 'h-4 w-4', style, ...rest }) {
  if (!src) return null;

  return (
    <span
      className={`inline-block shrink-0 ${className}`}
      style={{
        backgroundColor: 'currentColor',
        WebkitMaskImage: `url("${src}")`,
        maskImage: `url("${src}")`,
        WebkitMaskRepeat: 'no-repeat',
        maskRepeat: 'no-repeat',
        WebkitMaskPosition: 'center',
        maskPosition: 'center',
        WebkitMaskSize: 'contain',
        maskSize: 'contain',
        ...style,
      }}
      aria-hidden="true"
      focusable="false"
      {...rest}
    />
  );
}

/**
 * The shared UI icon. `name` is a key from the central asset manifest.
 *
 * `strokeWidth` is kept for call-site compatibility; weight now lives in the
 * local SVG file itself and the value is only recorded as a data attribute so
 * it can be inspected in DevTools.
 */
export function Icon({ name, className = 'h-4 w-4', strokeWidth = 1.8, ...rest }) {
  const src = ASSETS.icons[name];
  if (!src) return null;

  return <AssetGlyph src={src} className={className} data-stroke-width={strokeWidth} {...rest} />;
}

export default Icon;
