import { useEffect, useState } from 'react';

import { API_BASE, API_HEALTH_URL, api } from '../lib/api.js';
import { Icon } from './Icon.jsx';

const HEALTH_URL = API_HEALTH_URL;

function formatCheckedAt(value) {
  if (!value) return 'Not checked yet';
  try {
    return new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return 'Not checked yet';
  }
}

function statusLabel(details) {
  if (!details) return 'Unknown';
  if (details.ok) return `HTTP ${details.status} OK`;
  if (details.status > 0) return `HTTP ${details.status}`;
  return details.code || 'Network error';
}

/**
 * Full-screen offline fallback shown when the TransitSync API cannot be reached.
 * It never throws; the retry action is delegated to the caller.
 */
export default function ServerOfflineScreen({
  onRetry,
  checking = false,
  details = null,
  title = 'TransitSync | Connection Offline',
  message = 'Sign-in and live transit updates are temporarily unavailable while we restore the server.',
}) {
  const [showStatus, setShowStatus] = useState(false);
  const [localChecking, setLocalChecking] = useState(false);
  const [localDetails, setLocalDetails] = useState(details);

  useEffect(() => {
    setLocalDetails(details);
  }, [details]);

  const activeDetails = localDetails || details;
  const busy = checking || localChecking;

  async function handleRetry() {
    if (busy) return;
    setLocalChecking(true);
    const checkedAt = new Date().toISOString();
    try {
      const result = await api.get('/health');
      const next = {
        ok: true,
        status: 200,
        code: 'OK',
        message: result?.data?.status || result?.status || 'healthy',
        checkedAt,
        url: HEALTH_URL,
      };
      setLocalDetails(next);
      await onRetry?.({ source: 'health-check', ok: true, result: next });
    } catch (error) {
      const next = {
        ok: false,
        status: Number(error?.status ?? 0),
        code: String(error?.code ?? 'NETWORK_UNAVAILABLE'),
        message: String(error?.message ?? 'Cannot reach the TransitSync server.'),
        checkedAt,
        url: HEALTH_URL,
      };
      setLocalDetails(next);
      // Do not restore the app on a failed health check; keep the status visible.
      await onRetry?.({ source: 'health-check', ok: false, error, result: next });
    } finally {
      setLocalChecking(false);
    }
  }

  return (
    <main
      className="ts-offline"
      role="alert"
      aria-live="polite"
      style={{
        minHeight: '100dvh',
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        background: '#0b0d10',
        color: '#f1f5f9',
        fontFamily: "'Inter', 'Plus Jakarta Sans', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
      }}
    >
      <section
        className="ts-offline__card"
        style={{
          width: '100%',
          maxWidth: '420px',
          padding: '30px',
          borderRadius: '11px',
          background: '#14171c',
          border: '1px solid rgba(255, 255, 255, 0.08)',
          boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
          textAlign: 'center',
        }}
      >
        <div
          aria-hidden="true"
          style={{
            width: '38px',
            height: '38px',
            margin: '0 auto',
            borderRadius: '8px',
            background: '#20242c',
            border: '1px solid rgba(255, 255, 255, 0.06)',
            display: 'grid',
            placeItems: 'center',
            color: '#e5a93c',
          }}
        >
          <Icon name="serverOff" className="h-[18px] w-[18px]" strokeWidth={1.5} />
        </div>

        <p
          style={{
            margin: '12px 0 0',
            fontSize: '11px',
            fontWeight: 500,
            letterSpacing: '0.08em',
            color: '#e5a93c',
            textTransform: 'uppercase',
          }}
        >
          SERVER OFFLINE
        </p>

        <h1
          style={{
            margin: '14px 0 0',
            fontSize: '19px',
            lineHeight: 1.25,
            fontWeight: 600,
            color: '#f1f5f9',
          }}
        >
          {title}
        </h1>

        <p
          style={{
            margin: '10px auto 0',
            maxWidth: '320px',
            fontSize: '14px',
            lineHeight: 1.5,
            fontWeight: 400,
            color: '#94a3b8',
          }}
        >
          {message}
        </p>

        <button
          type="button"
          onClick={handleRetry}
          disabled={busy}
          className="ts-offline__retry"
          style={{
            marginTop: '22px',
            width: '100%',
            height: '40px',
            borderRadius: '7px',
            border: 'none',
            background: busy ? '#1d4ed8' : '#2563eb',
            color: '#ffffff',
            fontSize: '14px',
            fontWeight: 500,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
            cursor: busy ? 'default' : 'pointer',
            opacity: busy ? 0.85 : 1,
          }}
          onMouseEnter={(e) => { if (!busy) e.currentTarget.style.background = '#3b82f6'; }}
          onMouseLeave={(e) => { if (!busy) e.currentTarget.style.background = '#2563eb'; }}
          onMouseDown={(e) => { if (!busy) e.currentTarget.style.background = '#1d4ed8'; }}
          onMouseUp={(e) => { if (!busy) e.currentTarget.style.background = '#3b82f6'; }}
        >
          <Icon
            name="refreshCw"
            className={`h-[14px] w-[14px] ${busy ? 'animate-spin' : ''}`}
            strokeWidth={1.5}
          />
          {busy ? 'Trying again...' : 'Try again'}
        </button>

        <div style={{ marginTop: '14px' }}>
          <button
            type="button"
            onClick={() => setShowStatus((v) => !v)}
            style={{
              background: 'transparent',
              border: 'none',
              padding: 0,
              margin: 0,
              color: '#94a3b8',
              fontSize: '13px',
              lineHeight: 1.4,
              cursor: 'pointer',
              textDecoration: showStatus ? 'underline' : 'none',
            }}
            onMouseEnter={(e) => { e.currentTarget.style.color = '#cbd5e1'; e.currentTarget.style.textDecoration = 'underline'; }}
            onMouseLeave={(e) => { e.currentTarget.style.color = '#94a3b8'; e.currentTarget.style.textDecoration = showStatus ? 'underline' : 'none'; }}
            aria-expanded={showStatus}
            aria-controls="ts-offline-status"
          >
            View status
          </button>
        </div>

        {showStatus ? (
          <div
            id="ts-offline-status"
            style={{
              marginTop: '14px',
              padding: '12px 12px',
              borderRadius: '8px',
              background: '#101318',
              border: '1px solid rgba(255, 255, 255, 0.06)',
              textAlign: 'left',
            }}
          >
            <StatusRow label="API endpoint" value={API_BASE} mono />
            <StatusRow label="Health check" value={activeDetails?.url || HEALTH_URL} mono />
            <StatusRow label="Last checked" value={formatCheckedAt(activeDetails?.checkedAt)} />
            <StatusRow label="Status" value={statusLabel(activeDetails)} />
            {activeDetails?.message ? <StatusRow label="Detail" value={activeDetails.message} /> : null}
            <a
              href={HEALTH_URL}
              target="_blank"
              rel="noreferrer"
              style={{ display: 'inline-block', marginTop: '10px', fontSize: '12px', color: '#94a3b8', textDecoration: 'underline' }}
            >
              Open health endpoint
            </a>
          </div>
        ) : null}

        <p style={{ margin: '8px 0 0', fontSize: '12px', lineHeight: 1.4, color: '#64748b' }}>
          If this persists, wait a moment and try again.
        </p>
      </section>
    </main>
  );
}

function StatusRow({ label, value, mono = false }) {
  return (
    <div style={{ display: 'flex', gap: '10px', justifyContent: 'space-between', padding: '4px 0', fontSize: '12px', lineHeight: 1.45 }}>
      <span style={{ color: '#64748b', flexShrink: 0 }}>{label}</span>
      <span
        style={{
          color: '#cbd5e1',
          textAlign: 'right',
          wordBreak: 'break-word',
          fontFamily: mono ? "ui-monospace, 'Cascadia Code', Menlo, monospace" : 'inherit',
          fontSize: mono ? '11px' : '12px',
        }}
      >
        {value}
      </span>
    </div>
  );
}
