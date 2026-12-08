/**
 * One realtime connection for the whole authenticated app.
 *
 * Pages and the shell used to call `useEventStream()` themselves, which opened a
 * separate EventSource per mounted component. Every route change therefore tore
 * down one stream and opened another. This provider owns the single connection
 * instead and hands out stable `subscribe` handles; listeners come and go with
 * their components while the underlying stream stays open for the whole tab.
 */

import { createContext, useContext, useMemo } from 'react';

import { useAuth } from './auth.jsx';
import { useEventStream } from './stream.js';

const RealtimeContext = createContext(null);

export function RealtimeProvider({ children }) {
  const { isAuthenticated, mustChangePassword } = useAuth();

  // The password-rotation wall and the login screen must never hold a stream
  // open. Once authenticated, this is the only EventSource in the tab.
  const { status, subscribe, unsubscribe } = useEventStream({
    enabled: isAuthenticated && !mustChangePassword,
  });

  const value = useMemo(
    () => ({ status, subscribe, unsubscribe }),
    [status, subscribe, unsubscribe],
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime() {
  const context = useContext(RealtimeContext);
  if (!context) throw new Error('useRealtime must be used inside <RealtimeProvider>.');
  return context;
}
