import { useEffect, useMemo, useState } from 'react';

import { BASE_TITLE, OFFLINE_TITLE, TitleContext } from './title.js';

/** Owns document.title for the whole app, including loading and offline states. */
export function TitleProvider({ children }) {
  const [browserOffline, setBrowserOffline] = useState(
    typeof navigator !== 'undefined' && navigator.onLine === false,
  );
  const [apiUnavailable, setApiUnavailable] = useState(false);

  useEffect(() => {
    const goOffline = () => setBrowserOffline(true);
    const goOnline = () => setBrowserOffline(false);
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);

    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
    };
  }, []);

  const offline = browserOffline || apiUnavailable;

  useEffect(() => {
    document.title = offline ? OFFLINE_TITLE : BASE_TITLE;
  }, [offline]);

  const value = useMemo(
    () => ({ offline, apiUnavailable, setApiUnavailable }),
    [offline, apiUnavailable],
  );

  return <TitleContext.Provider value={value}>{children}</TitleContext.Provider>;
}
