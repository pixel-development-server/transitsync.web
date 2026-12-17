/**
 * Single source of truth for the browser tab title.
 *
 * Every screen, loading state and offline fallback uses one of these two
 * strings. Keeping them here means a future branding change is a one-line edit
 * instead of a hunt through pages and route guards. No em-dashes, no bullet
 * separators: the live title is always a clean pipe-separated label.
 */

import { createContext, useContext } from 'react';

export const BASE_TITLE = 'TransitSync | Campus Shuttle Tracking';
export const OFFLINE_TITLE = 'TransitSync | Server Offline';
export const CONNECTION_OFFLINE_TITLE = 'TransitSync | Connection Offline';

export const TitleContext = createContext(null);

export function useTitle() {
  const context = useContext(TitleContext);
  if (!context) throw new Error('useTitle must be used inside <TitleProvider>.');
  return context;
}
