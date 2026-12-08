/**
 * Google Sign-In button with a fully local visual mark.
 *
 * The official Google Identity Services script is still the trust path: it
 * opens the account chooser and returns an ID-token to our callback, which the
 * server verifies before minting a TransitSync session. Only the presentation
 * is local — the four-colour "G" ships from `/assets/icons/icon-google.svg`,
 * so the button renders identically even before the GIS script finishes loading.
 * A blocked script flips to a labelled retry button instead of a dead control.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { ASSETS } from '../config/assets.js';
import { googleError, googleLog } from '../lib/googleDebug.js';

const SCRIPT_ID = 'transitsync-google-identity-services';
/** A blocked/slow accounts.google.com must not leave a permanently dead button. */
const SCRIPT_LOAD_TIMEOUT_MS = 8000;

let scriptPromise = null;

function loadGoogleIdentityServices() {
  if (window.google?.accounts?.id) {
    googleLog('gis already available');
    return Promise.resolve(window.google);
  }
  if (scriptPromise) return scriptPromise;

  googleLog('gis script load started', { src: 'https://accounts.google.com/gsi/client' });
  scriptPromise = new Promise((resolve, reject) => {
    // Declared before the element is inserted: a cached script can fire `load`
    // almost immediately, and `settle` must always have a timer to clear.
    let timer;
    let settled = false;
    const settle = (fn) => (detail) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(detail);
    };

    let script = document.getElementById(SCRIPT_ID);
    if (!script) {
      script = document.createElement('script');
      script.id = SCRIPT_ID;
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }

    timer = setTimeout(
      settle(() => {
        document.getElementById(SCRIPT_ID)?.remove();
        googleError('gis script load timed out', new Error(`No response within ${SCRIPT_LOAD_TIMEOUT_MS}ms`));
        reject(new Error('Google Identity Services took too long to load.'));
      }),
      SCRIPT_LOAD_TIMEOUT_MS,
    );

    script.addEventListener(
      'load',
      settle(() => {
        if (window.google?.accounts?.id) {
          googleLog('gis script loaded');
          resolve(window.google);
          return;
        }
        document.getElementById(SCRIPT_ID)?.remove();
        googleError('gis script loaded without accounts.id', new Error('accounts.id missing'));
        reject(new Error('Google Identity Services did not initialise.'));
      }),
      { once: true },
    );
    script.addEventListener(
      'error',
      settle(() => {
        document.getElementById(SCRIPT_ID)?.remove();
        googleError('gis script failed to load', new Error('script error event'));
        reject(new Error('Google Identity Services could not be loaded.'));
      }),
      { once: true },
    );
  }).catch((error) => {
    scriptPromise = null;
    throw error;
  });

  return scriptPromise;
}

export default function GoogleSignInButton({ clientId, onCredential, disabled = false, busy = false }) {
  const callbackRef = useRef(onCredential);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  // Bumped so a failed bootstrap can be retried from the same button.
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    callbackRef.current = onCredential;
  }, [onCredential]);

  useEffect(() => {
    if (!clientId) return undefined;
    let active = true;
    googleLog('initializing GIS', { clientIdSet: true, retryToken });

    loadGoogleIdentityServices()
      .then((google) => {
        if (!active) return;
        google.accounts.id.initialize({
          client_id: clientId,
          // The callback runs in the page context, so onCredential can call the
          // API and navigate normally once the ID-token arrives.
          callback: ({ credential }) => {
            googleLog('GIS credential callback fired', {
              credentialLength: credential?.length ?? 0,
              hasCallback: typeof callbackRef.current === 'function',
            });
            if (credential) callbackRef.current?.(credential);
            else googleError('GIS credential callback had no token', new Error('credential missing'));
          },
          ux_mode: 'popup',
          auto_select: false,
          itp_support: true,
        });
        googleLog('GIS initialized');
        setFailed(false);
        setReady(true);
      })
      .catch((error) => {
        if (active) {
          googleError('GIS initialization failed', error);
          setFailed(true);
          setReady(false);
        }
      });

    return () => {
      active = false;
    };
  }, [clientId, retryToken]);

  const start = useCallback(() => {
    if (disabled || busy) return;

    if (!ready || !window.google?.accounts?.id) {
      googleLog('local Google button retrying GIS bootstrap');
      setFailed(false);
      setReady(false);
      setRetryToken((token) => token + 1);
      return;
    }

    googleLog('local Google button opened account chooser');
    try {
      window.google.accounts.id.prompt((notification) => {
        if (notification?.isNotDisplayed?.()) {
          googleLog('GIS chooser not displayed', { reason: notification.getNotDisplayedReason?.() });
        }
        if (notification?.isSkipped?.()) {
          googleLog('GIS chooser skipped');
        }
      });
    } catch (error) {
      googleError('GIS chooser failed', error);
      setFailed(true);
      setReady(false);
    }
  }, [busy, disabled, ready]);

  if (!clientId) return null;

  return (
    <div className="w-full min-w-0">
      <button
        type="button"
        onClick={start}
        disabled={disabled || busy}
        aria-busy={busy}
        className="login-google-button"
      >
        <img
          src={ASSETS.icons.google}
          alt=""
          width={20}
          height={20}
          decoding="async"
          draggable={false}
          className="h-5 w-5 shrink-0 select-none"
        />
        <span className="truncate">{busy ? 'Connecting to Google…' : 'Continue with Google'}</span>
      </button>
      {failed ? (
        <p role="alert" className="login-notice login-notice--warn mt-1.5 justify-center text-center">
          Google Sign-In is unavailable. Tap the button to retry, or use email and password.
        </p>
      ) : null}
    </div>
  );
}
