/**
 * TransitSync title guard.
 *
 * A small same-origin classic script loaded before the app. Older deployments
 * and stale service workers may have cached an offline shell with a legacy
 * em-dash title. This guard normalizes that title immediately, unregisters any
 * old service worker registrations, and clears stale origin caches so the next
 * navigation comes from the live primary server.
 *
 * There is no service worker in the current build. The cache cleanup exists
 * only to evict registrations/caches left behind by previous deployments.
 */

(function () {
  'use strict';

  var GUARD_VERSION = 2;
  var BASE_TITLE = 'TransitSync | Campus Shuttle Tracking';
  var OFFLINE_TITLE = 'TransitSync | Server Offline';

  // Written with escapes so the legacy em dash never appears in source files.
  var LEGACY_OFFLINE_TITLE = new RegExp('TransitSync\\s*[\\u2013\\u2014-]\\s*Offline', 'i');
  var ANY_EM_OR_EN_DASH = /[\u2013\u2014]/;

  function normalizeTitle() {
    var current = document.title || '';
    if (LEGACY_OFFLINE_TITLE.test(current)) {
      document.title = OFFLINE_TITLE;
    } else if (ANY_EM_OR_EN_DASH.test(current)) {
      document.title = BASE_TITLE;
    }
  }

  function clearLegacyCaches() {
    if (typeof caches === 'undefined' || typeof caches.keys !== 'function') return;
    caches.keys().then(function (names) {
      names.forEach(function (name) {
        // This origin hosts only TransitSync, so every cached response is stale
        // by definition once this guard ships.
        caches.delete(name).catch(function () {});
      });
    }).catch(function () {});
  }

  function unregisterServiceWorkers() {
    if (!('serviceWorker' in navigator)) return;
    if (typeof navigator.serviceWorker.getRegistrations !== 'function') return;
    navigator.serviceWorker.getRegistrations().then(function (registrations) {
      registrations.forEach(function (registration) {
        registration.unregister().catch(function () {});
      });
    }).catch(function () {});
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.__TRANSITSYNC_TITLE_GUARD__ = GUARD_VERSION;
    normalizeTitle();
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', normalizeTitle);
    }
    unregisterServiceWorkers();
    clearLegacyCaches();
  }
})();
