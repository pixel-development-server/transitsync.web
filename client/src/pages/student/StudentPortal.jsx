/**
 * Student portal.
 *
 * Route-centric and read-only: the rider browses every active campus route —
 * code, schedule, pickup stops and the shuttle running it — with no booking,
 * assignment or pass administration here. Those live in the operations
 * console.
 *
 * Operational status is time-based. A route only reads "Live" when the current
 * Nepal Standard Time (UTC+5:45) sits inside its departure→arrival window;
 * otherwise it reads "Offline" (window not open yet) or "Completed" (window
 * closed). The badge is re-evaluated on a timer and agrees with the API.
 *
 * The route list itself is an accordion: every card starts collapsed with just
 * its header (code, name, schedule, status) and expands on click to reveal its
 * pickup stops and buses while the other cards stay folded.
 */

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { AssetGlyph, Icon } from '../../components/Icon.jsx';
import { ASSETS } from '../../config/assets.js';
import {
  Badge,
  BrandMark,
  EmptyState,
  ErrorState,
  OccupancyBar,
  PageHeader,
  Panel,
  Spinner,
  StatusBadge,
} from '../../components/ui.jsx';
import { useAuth } from '../../lib/auth.jsx';
import { useApi } from '../../lib/hooks.js';
import { api } from '../../lib/api.js';
import { useToast } from '../../lib/toast.jsx';
import { formatDateTime } from '../../lib/format.js';
import { evaluateBusStatus, useBusStatusClock } from '../../utils/busStatus.js';

function Row({ label, value, mono = false }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5">
      <dt className="shrink-0 text-[0.75rem] text-mist-500">{label}</dt>
      <dd className={`min-w-0 text-right text-[0.82rem] font-medium text-mist-100 ${mono ? 'font-mono' : ''}`}>
        {value ?? '—'}
      </dd>
    </div>
  );
}

function Stat({ icon, asset, label, value, sub, accent = false }) {
  return (
    <div className={`card flex items-center gap-3 p-3.5 ${accent ? 'ring-1 ring-sky-500/30' : ''}`}>
      <span
        className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ring-1 ${
          accent ? 'bg-sky-500/20 text-sky-300 ring-sky-400/40' : 'bg-sky-500/12 text-sky-400 ring-sky-500/25'
        }`}
      >
        {asset ? <AssetGlyph src={asset} className="h-5 w-5" /> : <Icon name={icon} className="h-5 w-5" />}
      </span>
      <div className="min-w-0">
        <p className="truncate text-[0.7rem] font-semibold tracking-wider text-mist-500 uppercase">{label}</p>
        <p className={`truncate font-bold ${accent ? 'font-mono text-[1rem] text-sky-300' : 'text-[0.9rem] text-mist-100'}`}>
          {value}
        </p>
        {sub ? <p className="truncate text-[0.72rem] text-mist-500">{sub}</p> : null}
      </div>
    </div>
  );
}

/** Branded route/bus indicator: the local bus emblem framed as a chip. */
function BusMark({ size = 30, className = '' }) {
  return <BrandMark size={size} rounded="rounded-lg" className={className} alt="" />;
}

/**
 * Time-based operational badge. `state` comes from the shared
 * `evaluateBusStatus()` classifier (Fleet / Live Monitor use the same one), so
 * a route only reads "Live" while the current NPT sits inside its window.
 */
const SCHEDULE_BADGE = {
  ACTIVE: { tone: 'good', label: 'Live' },
  COMPLETED: { tone: 'info', label: 'Completed' },
  UPCOMING: { tone: 'neutral', label: 'Offline' },
  SCHEDULED: { tone: 'neutral', label: 'Offline' },
  UNKNOWN: { tone: 'neutral', label: 'Offline' },
};

function ScheduleBadge({ state }) {
  const { tone, label } = SCHEDULE_BADGE[state] ?? SCHEDULE_BADGE.UNKNOWN;
  return (
    <Badge tone={tone} dot>
      {label}
    </Badge>
  );
}

/** One shuttle on a route: number, driver, occupancy and schedule state. */
function BusCard({ bus, state }) {
  return (
    <div className="rounded-xl bg-[var(--surface-raised)] p-3 ring-1 ring-[var(--border-subtle)]">
      <div className="flex items-center gap-2.5">
        <BusMark size={30} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate font-mono text-[0.82rem] font-bold text-mist-100">{bus.code}</p>
            <StatusBadge status={bus.status} />
            {state && state !== 'ACTIVE' ? <ScheduleBadge state={state} /> : null}
          </div>
          <p className="truncate text-[0.72rem] text-mist-500">
            {bus.name ?? 'Campus shuttle'}
            {bus.registrationNo ? ` · ${bus.registrationNo}` : ''}
          </p>
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.72rem] text-mist-400">
        <span className="inline-flex min-w-0 items-center gap-1">
          <Icon name="user" className="h-3 w-3 shrink-0 text-mist-500" />
          <span className="truncate">{bus.driverName ?? 'No driver on file'}</span>
        </span>
        {bus.driverPhone ? (
          <a
            href={`tel:${bus.driverPhone}`}
            className="inline-flex items-center gap-1 text-sky-400 transition hover:text-sky-300"
          >
            <Icon name="phone" className="h-3 w-3" />
            <span className="tabular">{bus.driverPhone}</span>
          </a>
        ) : null}
      </div>

      <OccupancyBar occupancy={bus.occupancy} capacity={bus.seatCapacity} className="mt-2.5" />

      {bus.lastSeenAt ? (
        <div className="mt-2 flex items-center justify-end border-t border-[var(--border-subtle)] pt-2">
          <span className="shrink-0 text-[0.68rem] text-mist-500">Seen {formatDateTime(bus.lastSeenAt)}</span>
        </div>
      ) : null}
    </div>
  );
}

const COMPLAINT_CATEGORIES = [
  { value: 'BUS_DELAY', label: 'Bus delay' },
  { value: 'OVERCROWDING', label: 'Overcrowding' },
  { value: 'RUDE_BEHAVIOR', label: 'Rude behavior' },
  { value: 'CARD_SCAN_ISSUE', label: 'Card scan issue' },
  { value: 'ROUTE_STOP_ISSUE', label: 'Route / stop issue' },
  { value: 'SAFETY', label: 'Safety' },
  { value: 'GENERAL_FEEDBACK', label: 'General feedback' },
  { value: 'OTHER', label: 'Other' },
];

function complaintStatusTone(status) {
  if (status === 'OPEN') return 'warn';
  if (status === 'IN_PROGRESS') return 'info';
  if (status === 'RESOLVED') return 'good';
  return 'neutral';
}

export default function StudentPortal() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const { data, error, loading, reload } = useApi('/student/me');
  const { data: scheduleData, error: scheduleError, loading: scheduleLoading, reload: reloadSchedule } =
    useApi('/student/routes');
  const { data: myComplaintsData, reload: reloadComplaints } = useApi('/student/complaints/mine');
  const [complaint, setComplaint] = useState({ category: 'BUS_DELAY', subject: '', description: '', routeId: '', busId: '', isAnonymous: false });
  const [savingComplaint, setSavingComplaint] = useState(false);
  const [complaintError, setComplaintError] = useState(null);

  // The route board and the rider's own state refresh quietly; occupancy moves
  // as Students scan on and off.
  useEffect(() => {
    const timer = setInterval(() => {
      reload({ silent: true });
      reloadSchedule({ silent: true });
    }, 20000);
    return () => clearInterval(timer);
  }, [reload, reloadSchedule]);

  // A route must flip Live→Completed the minute its window closes, so the NPT
  // clock is re-read on its own cadence rather than only on a data refresh.
  const { now } = useBusStatusClock();

  // One route open at a time (accordion); `null` = all collapsed.
  const [openRouteId, setOpenRouteId] = useState(null);
  const [shiftByRoute, setShiftByRoute] = useState({});

  const handleSignOut = useCallback(async () => {
    await signOut();
    navigate('/login', { replace: true });
  }, [signOut, navigate]);

  const routes = scheduleData?.routes ?? [];
  const myComplaints = myComplaintsData?.tickets ?? [];
  const routeOptions = (routes || []).map((r) => ({ value: String(r.id), label: `${r.code} - ${r.name}` }));
  const busOptions = (() => { const seen = new Set(); const out = []; for (const r of routes || []) for (const b of (r.buses||[])) { if (seen.has(b.id)) continue; seen.add(b.id); out.push({ value:String(b.id), label:`${b.code}${b.name ? ` - ${b.name}` : ''}` }); } return out; })();

  // NPT-aware shift selection for double-shift routes (Morning / Day-Evening).
  const nptNow = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kathmandu' }));
  const nptMinutes = nptNow.getHours() * 60 + nptNow.getMinutes();
  const defaultShift = nptMinutes >= (12 * 60 + 30) ? 'DAY' : 'MORNING';
  const getShiftKey = (route) => {
    const chosen = shiftByRoute[route.id];
    if (chosen === 'MORNING' || chosen === 'DAY') return chosen;
    const hasDefault = defaultShift === 'DAY' ? (route?.shifts?.day?.stops?.length || route?.shifts?.day?.pickupTime) : (route?.shifts?.morning?.stops?.length || route?.shifts?.morning?.pickupTime);
    if (hasDefault) return defaultShift;
    if (route?.shifts?.day?.stops?.length || route?.shifts?.day?.pickupTime) return 'DAY';
    return 'MORNING';
  };
  const getShift = (route) => {
    const key = getShiftKey(route);
    const s = key === 'DAY' ? route?.shifts?.day : route?.shifts?.morning;
    const fallbackStops = route?.stops ?? [];
    const stops = (s?.stops && s.stops.length ? s.stops : (key === 'MORNING' ? fallbackStops : []));
    return {
      key,
      label: key === 'DAY' ? 'Day / Evening' : 'Morning',
      pickupTime: s?.pickupTime || (key === 'MORNING' ? route?.departureTime : null) || route?.departureTime || null,
      dropTime: s?.dropTime || (key === 'DAY' ? route?.arrivalTime : null) || route?.arrivalTime || null,
      stops: stops.length ? stops : (key === 'DAY' ? (route?.shifts?.morning?.stops ?? fallbackStops) : fallbackStops),
    };
  };

  if (loading && !data) {
    return (
      <div className="grid min-h-dvh place-items-center bg-[var(--surface)]">
        <Spinner className="h-6 w-6 text-sky-400" />
      </div>
    );
  }

  const student = data?.student;
  const assignedRoute = data?.route;
  const pass = data?.pass;
  const live = data?.live;


  async function submitComplaint(e) {
    e.preventDefault();
    setComplaintError(null);
    if (!complaint.subject.trim() || !complaint.description.trim()) { setComplaintError('Subject and description are required.'); return; }
    setSavingComplaint(true);
    try {
      await api.post('/student/complaints', {
        category: complaint.category,
        subject: complaint.subject.trim(),
        description: complaint.description.trim(),
        routeId: complaint.routeId ? Number(complaint.routeId) : null,
        busId: complaint.busId ? Number(complaint.busId) : null,
        isAnonymous: Boolean(complaint.isAnonymous),
      });
      toast.success(complaint.isAnonymous ? 'Anonymous complaint submitted.' : 'Complaint submitted.');
      setComplaint({ category: 'BUS_DELAY', subject: '', description: '', routeId: '', busId: '', isAnonymous: false });
      await reloadComplaints();
    } catch (err) { setComplaintError(err?.message || 'Could not submit complaint.'); }
    finally { setSavingComplaint(false); }
  }
  const statusOf = (route) => {
    const s = getShift(route);
    return evaluateBusStatus(
      { departureTime: s?.pickupTime || route?.departureTime, arrivalTime: s?.dropTime || route?.arrivalTime },
      now,
    );
  };
  const liveCount = routes.filter((route) => statusOf(route).state === 'ACTIVE').length;
  const busCount = routes.reduce((sum, route) => sum + (route.buses?.length ?? 0), 0);
  const riderCount = routes.reduce(
    (sum, route) => sum + (route.buses?.reduce((n, b) => n + (b.occupancy ?? 0), 0) ?? 0),
    0,
  );
  const assignedState = assignedRoute ? statusOf(assignedRoute).state : null;

  return (
    <div className="min-h-dvh bg-[var(--surface)]">
      <div className="aurora" aria-hidden="true" />

      {/* Top bar */}
      <header className="relative z-10 border-b border-[var(--border-subtle)] bg-[var(--surface-raised)]/80 backdrop-blur">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <BrandMark size={36} rounded="rounded-xl" />
            <div className="leading-tight">
              <p className="text-[0.9rem] font-extrabold tracking-tight text-mist-100">TransitSync</p>
              <p className="text-[0.68rem] font-medium tracking-wide text-mist-500 uppercase">Students portal</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="hidden text-right sm:block">
              <p className="text-[0.8rem] font-semibold text-mist-100">{user?.fullName ?? student?.fullName}</p>
              <p className="text-[0.68rem] text-mist-500">{student?.studentCode ?? 'Student'}</p>
            </div>
            <button type="button" onClick={handleSignOut} className="btn btn-ghost !px-3 !py-2 text-[0.78rem]">
              <Icon name="logout" className="h-4 w-4" />
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-4xl space-y-5 px-4 py-6">
        {error ? (
          <ErrorState error={error} onRetry={() => reload()} />
        ) : (
          <>
            <PageHeader
              title={`Hello, ${user?.fullName?.split(' ')[0] ?? student?.fullName?.split(' ')[0] ?? 'Student'}`}
              subtitle={data?.college?.name ? `${data.college.name} · campus shuttle` : 'Campus shuttle'}
              breadcrumb="Student portal"
              actions={
                assignedRoute && live?.state !== 'ON_BOARD' ? (
                  <ScheduleBadge state={assignedState} />
                ) : live ? (
                  <Badge tone={live.tone ?? 'neutral'} dot>
                    {live.label}
                  </Badge>
                ) : null
              }
            />

            {/* Essential metrics only: the rider's identity and the route board
                roll-up. No "not assigned" placeholders. */}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Stat
                accent
                asset={ASSETS.branding.iconStudent}
                label="Student ID"
                value={student?.studentCode ?? '?'}
                sub={pass ? `Pass ? ${pass.cardStatus ?? 'Issued'}` : (student?.program ?? undefined)}
              />
              <Stat
                icon="route"
                label="Routes"
                value={scheduleData ? String(routes.length) : '?'}
                sub={scheduleData ? `${liveCount} live now` : 'Loading?'}
              />
              <Stat
                icon="bus"
                label="Shuttles"
                value={scheduleData ? String(busCount) : '?'}
                sub="on campus routes"
              />
              <Stat
                icon="activity"
                label="Riders aboard"
                value={scheduleData ? String(riderCount) : '?'}
                sub="scanned on now"
              />
            </div>

            {/* Campus routes & buses — a collapsed-by-default accordion. Header
                rows show code, name, schedule and the NPT-aware status badge;
                clicking one expands its stops and buses and folds the rest. */}
            <Panel
              title="Campus Routes & Buses"
              subtitle="Every active campus route. Tap a route to see its pickup stops and the shuttle running it."
              icon="route"
              actions={
                <Badge tone="accent" dot>
                  {routes.length} routes
                </Badge>
              }
            >
              {scheduleLoading && !scheduleData ? (
                <div className="flex justify-center py-10">
                  <Spinner className="h-6 w-6 text-sky-400" />
                </div>
              ) : scheduleError ? (
                <ErrorState error={scheduleError} onRetry={reloadSchedule} />
              ) : routes.length ? (
                <div className="space-y-3">
                  {routes.map((route) => {
                    const shift = getShift(route);
                    const state = statusOf(route).state;
                    const open = openRouteId === route.id;
                    const displayStops = shift.stops?.length ? shift.stops : (route.stops || []);
                    return (
                      <article key={route.id} className="card overflow-hidden">
                        <button
                          type="button"
                          onClick={() => setOpenRouteId(open ? null : route.id)}
                          aria-expanded={open}
                          className="flex w-full items-center gap-3 p-4 text-left transition hover:bg-[var(--surface-raised)]"
                        >
                          <BusMark size={34} />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-[0.8rem] font-bold tracking-wide text-sky-400 uppercase">
                                {route.code}
                              </span>
                              {route.isMine ? <Badge tone="accent">Your route</Badge> : null}
                              {String(route.shift || '').toUpperCase() === 'BOTH' ? <Badge tone="neutral">Morning + Day</Badge> : null}
                            </div>
                            <p className="truncate text-[0.9rem] font-semibold text-mist-100">{route.name}</p>
                            <p className="mt-0.5 truncate text-[0.72rem] text-mist-500">
                              {shift.label}
                              <span className="mx-1.5 text-mist-500">?</span>
                              {shift.pickupTime || route.departureTime} ? {shift.dropTime || route.arrivalTime}
                              <span className="mx-1.5 text-mist-500">?</span>
                              {displayStops.length || route.stopCount || 0} stops
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <ScheduleBadge state={state} />
                            <Icon
                              name={open ? 'chevronUp' : 'chevronDown'}
                              className="h-4 w-4 text-mist-500"
                            />
                          </div>
                        </button>

                        <div
                          className={`grid transition-all duration-150 ease-out ${
                            open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
                          }`}
                          aria-hidden={!open}
                        >
                          <div className="overflow-hidden">
                            <div className="border-t border-[var(--border-subtle)] p-4">
                              <p className="mb-3 text-[0.74rem] text-mist-500">
                                {route.startPoint} ? {route.endPoint}
                                {route.description ? (
                                  <>
                                    <span className="mx-1.5 text-mist-500">?</span>
                                    {route.description}
                                  </>
                                ) : null}
                              </p>

                              <div className="mb-3 flex flex-wrap items-center gap-2">
                                <span className="text-[0.68rem] font-semibold tracking-wider text-mist-500 uppercase">Shift</span>
                                <div className="inline-flex rounded-lg border border-white/10 bg-white/5 p-0.5">
                                  {['MORNING','DAY'].map((k) => {
                                    const active = shift.key === k;
                                    const label = k === 'MORNING' ? 'Morning' : 'Day / Evening';
                                    return (
                                      <button
                                        key={k}
                                        type="button"
                                        onClick={() => setShiftByRoute((m) => ({ ...m, [route.id]: k }))}
                                        className={`rounded-md px-2.5 py-1 text-[0.72rem] font-medium transition ${active ? 'bg-sky-500/20 text-sky-200' : 'text-mist-400 hover:text-mist-200'}`}
                                      >
                                        {label}
                                      </button>
                                    );
                                  })}
                                </div>
                                <span className="text-[0.7rem] text-mist-500">(auto: {defaultShift === 'DAY' ? 'Day / Evening' : 'Morning'} by NPT)</span>
                              </div>

                              <div className="grid gap-4 sm:grid-cols-2">
                                <div>
                                  <div className="mb-1.5 flex items-center justify-between gap-2">
                                    <p className="text-[0.68rem] font-semibold tracking-wider text-mist-500 uppercase">Pickup stops</p>
                                    <span className="text-[0.68rem] text-mist-500">{shift.pickupTime || '?'} ? {shift.dropTime || '?'}</span>
                                  </div>
                                  {displayStops.length ? (
                                    <ol className="space-y-1">
                                      {displayStops.map((stop) => (
                                        <li
                                          key={`${shift.key}-${stop.sequence}-${stop.name}`}
                                          className="flex items-center gap-2 text-[0.8rem] text-mist-300"
                                        >
                                          <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-sky-500/12 text-[0.62rem] font-bold text-sky-400">
                                            {stop.sequence}
                                          </span>
                                          <span className="min-w-0 flex-1 truncate">{stop.name}</span>
                                          {stop.scheduledTime ? (
                                            <span className="shrink-0 font-mono text-[0.72rem] text-mist-500">
                                              {stop.scheduledTime}
                                            </span>
                                          ) : null}
                                        </li>
                                      ))}
                                    </ol>
                                  ) : (
                                    <p className="text-[0.78rem] text-mist-500">No stops recorded for this shift.</p>
                                  )}
                                </div>

                                <div>
                                  <p className="mb-1.5 text-[0.68rem] font-semibold tracking-wider text-mist-500 uppercase">
                                    Buses on this route
                                  </p>
                                  {route.buses?.length ? (
                                    <div className="space-y-2.5">
                                      {route.buses.map((bus) => (
                                        <BusCard key={bus.id} bus={bus} state={state} />
                                      ))}
                                    </div>
                                  ) : (
                                    <p className="text-[0.78rem] text-mist-500">
                                      No bus assigned to this route right now.
                                    </p>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <EmptyState
                  icon="route"
                  title="No active routes right now"
                  message="Routes will appear here once the transport office provisions them."
                />
              )}
            </Panel>

            <Panel title="Live status" icon="wifi">
              <div className="flex items-center gap-2">
                {live ? (
                  <Badge tone={live.tone ?? 'neutral'} dot>
                    {live.label}
                  </Badge>
                ) : null}
                {live?.since ? (
                  <span className="text-[0.75rem] text-mist-500">as of {formatDateTime(live.since)}</span>
                ) : null}
              </div>
              {live?.lastScan ? (
                <dl className="mt-3 divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                  <Row label="Last scan" value={formatDateTime(live.lastScan.at)} />
                  <Row label="Direction" value={live.lastScan.direction} />
                  <Row label="Outcome" value={live.lastScan.outcome} />
                  <Row
                    label="Bus"
                    value={live.lastScan.busCode ?? live.lastScan.busName ?? null}
                    mono={Boolean(live.lastScan.busCode)}
                  />
                  {live.lastScan.gate ? <Row label="Gate" value={live.lastScan.gate} /> : null}
                </dl>
              ) : (
                <p className="mt-2 flex items-center gap-2 text-[0.8rem] text-mist-500">
                  <AssetGlyph src={ASSETS.branding.iconRfid} className="h-4 w-4 shrink-0" />
                  No boarding activity recorded yet. Tap your card at the gate to begin.
                </p>
              )}
            </Panel>

            <Panel
              title="Report an issue / complaint"
              subtitle="Submit a complaint to your college transport/admin team. You can choose to submit anonymously."
              icon="alert"
            >
              <form onSubmit={submitComplaint} className="space-y-3">
                {complaintError ? <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">{complaintError}</p> : null}
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block text-sm">
                    <span className="mb-1 block text-mist-300">Category</span>
                    <select className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm" value={complaint.category} onChange={(e)=>setComplaint((c)=>({...c,category:e.target.value}))}>
                      {COMPLAINT_CATEGORIES.map((o)=><option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </label>
                  <label className="block text-sm">
                    <span className="mb-1 block text-mist-300">Related route (optional)</span>
                    <select className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm" value={complaint.routeId} onChange={(e)=>setComplaint((c)=>({...c,routeId:e.target.value}))}>
                      <option value="">No specific route</option>
                      {routeOptions.map((o)=><option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </label>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block text-sm">
                    <span className="mb-1 block text-mist-300">Related bus (optional)</span>
                    <select className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm" value={complaint.busId} onChange={(e)=>setComplaint((c)=>({...c,busId:e.target.value}))}>
                      <option value="">No specific bus</option>
                      {busOptions.map((o)=><option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </label>
                  <label className="block text-sm">
                    <span className="mb-1 block text-mist-300">Subject</span>
                    <input className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm" value={complaint.subject} onChange={(e)=>setComplaint((c)=>({...c,subject:e.target.value}))} maxLength={200} placeholder="Brief issue summary" required />
                  </label>
                </div>
                <label className="block text-sm">
                  <span className="mb-1 block text-mist-300">Description</span>
                  <textarea className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm" rows={4} value={complaint.description} onChange={(e)=>setComplaint((c)=>({...c,description:e.target.value}))} maxLength={4000} placeholder="Describe what happened..." required />
                </label>
                <label className="flex items-start gap-2 text-sm text-mist-200">
                  <input type="checkbox" className="mt-1" checked={complaint.isAnonymous} onChange={(e)=>setComplaint((c)=>({...c,isAnonymous:e.target.checked}))} />
                  <span>
                    Submit anonymously
                    <span className="block text-xs text-mist-500">Your name, email, college ID, and student record will not be shown to admins for this ticket.</span>
                  </span>
                </label>
                <div className="flex justify-end">
                  <button type="submit" className="btn btn-primary" disabled={savingComplaint}>{savingComplaint ? 'Submitting...' : 'Submit complaint'}</button>
                </div>
              </form>
            </Panel>

            <Panel title="My tickets" subtitle="Track the status of complaints you submitted." icon="chat">
              {myComplaints.length === 0 ? (
                <EmptyState icon="chat" title="No tickets yet" message="Complaints you submit will appear here with status updates." />
              ) : (
                <div className="space-y-3">
                  {myComplaints.map((t) => (
                    <div key={t.id} className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-mist-100">#{t.id} {t.subject}</span>
                            <Badge tone={complaintStatusTone(t.status)}>{t.status.replace('_',' ')}</Badge>
                            {t.isAnonymous ? <Badge tone="neutral">Anonymous</Badge> : null}
                          </div>
                          <p className="mt-1 text-xs text-mist-500">{COMPLAINT_CATEGORIES.find((c)=>c.value===t.category)?.label || t.category} ? {formatDateTime(t.createdAt)}{t.routeCode ? ` ? Route ${t.routeCode}` : ''}{t.busCode ? ` ? Bus ${t.busCode}` : ''}</p>
                        </div>
                      </div>
                      <p className="mt-2 whitespace-pre-wrap text-sm text-mist-300">{t.description}</p>
                      {t.adminResponse ? (
                        <div className="mt-3 rounded-lg border border-sky-500/20 bg-sky-500/5 p-3">
                          <p className="text-xs font-semibold uppercase tracking-wide text-sky-300">Admin response</p>
                          <p className="mt-1 whitespace-pre-wrap text-sm text-mist-200">{t.adminResponse}</p>
                        </div>
                      ) : null}
                      {t.resolutionNotes ? (
                        <p className="mt-2 text-xs text-mist-500">Resolution notes: {t.resolutionNotes}</p>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          </>
        )}
      </main>
    </div>
  );
}
