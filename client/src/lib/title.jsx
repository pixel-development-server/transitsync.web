import { useEffect, useMemo, useState } from 'react';

import { BASE_TITLE, OFFLINE_TITLE, CONNECTION_OFFLINE_TITLE, TitleContext } from './title.js';

/** Owns document.title for the whole app, including loading and offline states. */
export function TitleProvider({ children }) {
  const [browserOffline, setBrowserOffline] = useState(
    typeof navigator !== 'undefined' && navigator.onLine === false,
  );
  const [apiUnavailable, setApiUnavailable] = useState(false);
  const [serverIssue, setServerIssue] = useState(null);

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

  const offline = browserOffline || apiUnavailable || Boolean(serverIssue);

  useEffect(() => {
    document.title = offline ? (serverIssue ? CONNECTION_OFFLINE_TITLE : OFFLINE_TITLE) : BASE_TITLE;
  }, [offline, serverIssue]);

  const value = useMemo(
    () => ({ offline, apiUnavailable, serverIssue, setApiUnavailable, setServerIssue }),
    [offline, apiUnavailable, serverIssue],
  );

  return <TitleContext.Provider value={value}>{children}</TitleContext.Provider>;
}
