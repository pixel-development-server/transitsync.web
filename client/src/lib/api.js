/**
 * Thin fetch wrapper around the TransitSync API.
 *
 * Two behaviours are worth calling out:
 *
 *  1. Errors are normalised. The server answers with
 *     `{ success:false, error:{ code, message, details[] } }`, so callers get an
 *     `ApiError` carrying `code`, `status` and per-field `details`. That lets
 *     forms map a Zod `details` entry straight onto the offending input instead
 *     of showing one opaque banner.
 *
 *  2. The token is sent as a Bearer header *and* kept in an httpOnly cookie by
 *     the server. The header covers ordinary REST calls; the cookie is what lets
 *     `EventSource` authenticate the SSE stream, since that API cannot set
 *     headers.
 */

const TOKEN_KEY = 'transitsync.token';

/**
 * API location, resolved from `VITE_API_URL` at build time.
 *
 * Accepted shapes:
 *   - unset / empty  → same-origin `/api` (the Node server serves the panel and
 *     the API together; this is the default homelab/production setup).
 *   - `/api`         → treated as the API root as-is (no doubled `/api/api`).
 *   - a bare path    → `/path` gets `/api` appended.
 *   - a full origin  → `https://api.example.com` gets `/api` appended, for a
 *     panel hosted separately from the backend.
 *
 * `API_BASE` is the value every call is prefixed with; `API_ORIGIN` keeps the
 * historical export for callers that only need the origin.
 */
const RAW_API_URL = (import.meta.env.VITE_API_URL ?? '').trim().replace(/\/+$/, '');

export const API_ORIGIN = /^https?:\/\//i.test(RAW_API_URL) ? RAW_API_URL : '';

export const API_BASE =
  RAW_API_URL === ''
    ? '/api'
    : RAW_API_URL.toLowerCase().endsWith('/api')
      ? RAW_API_URL
      : `${RAW_API_URL}/api`;

/** True only when the API lives on a genuinely different origin. */
const CROSS_ORIGIN = API_ORIGIN !== '';

export class ApiError extends Error {
  constructor({ code, message, details = [], status = 0 }) {
    super(message || 'Request failed');
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    // The server sometimes answers with a details *object* (e.g. translation of
    // a DB constraint). Normalise to an array so field assertions like
    // `Array.isArray(err.details)` and the `fieldErrors` getter never blow up
    // with "details is not iterable".
    this.details = Array.isArray(details) ? details : [];
  }

  /** `{ field, message }[]` -> `{ field: message }` for form display. */
  get fieldErrors() {
    const out = {};
    if (!Array.isArray(this.details)) return out;
    for (const detail of this.details) {
      if (detail?.field && !out[detail.field]) out[detail.field] = detail.message;
    }
    return out;
  }
}

/** Network/gateway failures where the TransitSync API is unreachable. */
export function isServerUnavailableError(error) {
  if (!error) return false;
  const status = Number(error.status ?? 0);
  const code = String(error.code ?? '').toUpperCase();
  if (code === 'NETWORK_UNAVAILABLE') return true;
  if (status === 0 || status === 502 || status === 503 || status === 504) return true;
  const message = String(error.message ?? '').toLowerCase();
  return (
    message.includes('failed to fetch')
    || message.includes('networkerror')
    || message.includes('load failed')
    || message.includes('network request failed')
  );
}

export const API_HEALTH_URL = `${API_BASE}/health`;

/** Thrown when the session is gone; the app reacts by returning to login. */
export class SessionExpiredError extends ApiError {
  constructor(message = 'Your session has expired. Please sign in again.') {
    super({ code: 'SESSION_EXPIRED', message, status: 401 });
    this.name = 'SessionExpiredError';
  }
}

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode: the httpOnly cookie still carries the session */
  }
}

function buildQuery(params) {
  if (!params) return '';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '' || value === 'all') continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : '';
}

let onUnauthorized = null;
/** Registered once by the auth provider so any layer can force a re-login. */
export function setUnauthorizedHandler(handler) {
  onUnauthorized = handler;
}

async function request(method, path, { body, params, signal, raw = false, headers } = {}) {
  const token = getToken();
  const init = {
    method,
    // Send cookies so the server can maintain the httpOnly session cookie used
    // by the SSE stream and by browsers that block the Authorization header.
    // Cross-origin deployments need 'include'; same-origin is left as-is so a
    // bare Origin header never unintentionally turns a request into CORS.
    credentials: CROSS_ORIGIN ? 'include' : 'same-origin',
    signal,
    headers: { Accept: raw ? '*/*' : 'application/json', ...headers },
  };

  if (token) init.headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(`${API_BASE}${path}${buildQuery(params)}`, init);
  } catch (cause) {
    if (cause?.name === 'AbortError') throw cause;
    throw new ApiError({
      code: 'NETWORK_UNAVAILABLE',
      message: 'Cannot reach the TransitSync server. Check your connection.',
      status: 0,
    });
  }

  if (raw) {
    if (!response.ok) {
      throw await toError(response);
    }
    return response;
  }

  // 204 and empty bodies (DELETE, logout) are legitimate successes.
  if (response.status === 204) return { success: true, data: null };

  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok || payload?.success === false) {
    throw toErrorFromPayload(payload, response.status);
  }

  return payload ?? { success: true, data: null };
}

async function toError(response) {
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    /* non-JSON error body */
  }
  return toErrorFromPayload(payload, response.status);
}

function toErrorFromPayload(payload, status) {
  const error = payload?.error ?? {};
  const code = error.code ?? 'UNKNOWN';
  const message = error.message ?? defaultMessage(status);

  if (status === 401 || code === 'NO_TOKEN' || code === 'INVALID_TOKEN' || code === 'SESSION_REVOKED') {
    const err = new SessionExpiredError(
      code === 'SESSION_REVOKED'
        ? error.message || 'This session was revoked.'
        : message,
    );
    err.code = code;
    // Surface to the auth provider, but only for genuinely dead sessions —
    // a wrong password on the login form must NOT trigger a global logout.
    if (code !== 'INVALID_CREDENTIALS') onUnauthorized?.(err);
    return err;
  }

  const err = new ApiError({ code, message, details: Array.isArray(error.details) ? error.details : [], status });

  // "Halt, but here is what to do next" replies (forced password rotation) are
  // sent as HTTP 200 with `success: false` and a top-level flag rather than an
  // `error` object. Carry that payload onto the thrown error so callers can
  // branch on `requireNewPassword` instead of rendering a failure.
  if (payload?.requireNewPassword) {
    err.requireNewPassword = true;
    err.data = payload.data ?? null;
  }
  return err;
}

function defaultMessage(status) {
  if (status === 403) return 'You do not have permission to perform this action.';
  if (status === 404) return 'That record no longer exists.';
  if (status === 409) return 'That change conflicts with the current data.';
  if (status === 429) return 'Too many requests. Wait a moment and try again.';
  if (status >= 500) return 'The server hit an unexpected error.';
  return `Request failed (HTTP ${status}).`;
}

export const api = {
  get: (path, options) => request('GET', path, options),
  post: (path, body, options) => request('POST', path, { ...options, body }),
  patch: (path, body, options) => request('PATCH', path, { ...options, body }),
  put: (path, body, options) => request('PUT', path, { ...options, body }),
  del: (path, options) => request('DELETE', path, options),

  /** Returns the raw Response so callers can stream a CSV/PDF to a Blob. */
  raw: (path, params, options) => request('GET', path, { ...options, params, raw: true }),
};

/**
 * Trigger a browser download for an authenticated endpoint.
 *
 * Fetching via XHR (rather than a plain <a href>) is required because the
 * session lives in a Bearer header/localStorage as well as a cookie — and it
 * lets a failed export surface the API's error message instead of downloading
 * an HTML error page.
 */
export async function download(path, params, fallbackName) {
  const response = await api.raw(path, params);
  const blob = await response.blob();

  const disposition = response.headers.get('content-disposition') ?? '';
  const match = /filename="?([^"]+)"?/i.exec(disposition);
  const filename = match?.[1] || fallbackName;

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoke on the next tick; revoking synchronously cancels the download in
  // some browsers before it has started reading the blob.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}