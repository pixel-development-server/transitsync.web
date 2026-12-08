/**
 * Routing and route guards.
 *
 * Three guards, all client-side conveniences that mirror server behaviour:
 *
 *  - `SetupGate` sends a never-initialised deployment to /system-setup.
 *  - `Protected` keeps unauthenticated visitors on /login.
 *  - `PermissionGate` renders a 403-style notice instead of a page whose every
 *    API call would fail. The server is still the authority — a user who reaches
 *    the API without the permission gets a real 403 regardless of this check.
 */

import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import {
  BrowserRouter,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom';

import Layout from './components/Layout.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import { Icon } from './components/Icon.jsx';
import { LoadingSplash, SplashTransition } from './components/LoadingSplash.jsx';
import SessionTimeout from './components/SessionTimeout.jsx';
import { EmptyState, Spinner } from './components/ui.jsx';
import { AuthProvider, useAuth } from './lib/auth.jsx';
import { useApi } from './lib/hooks.js';
import { RealtimeProvider } from './lib/stream-context.jsx';
import { ToastProvider } from './lib/toast.jsx';
import { BASE_TITLE, OFFLINE_TITLE, useTitle } from './lib/title.js';
import { TitleProvider } from './lib/title.jsx';

// The auth pages are eagerly imported: they are the first paint for most
// sessions, and a lazy chunk there would trade a blank screen for a spinner.
import Login from './pages/Login.jsx';
import Setup from './pages/Setup.jsx';
import ChangePassword from './pages/ChangePassword.jsx';

const Dashboard = lazy(() => import('./pages/Dashboard.jsx'));
const LiveMonitor = lazy(() => import('./pages/LiveMonitor.jsx'));
const Students = lazy(() => import('./pages/Students.jsx'));
const StudentDetail = lazy(() => import('./pages/StudentDetail.jsx'));
const Alerts = lazy(() => import('./pages/Alerts.jsx'));
const Fleet = lazy(() => import('./pages/Fleet.jsx'));
const Users = lazy(() => import('./pages/Users.jsx'));
const Roles = lazy(() => import('./pages/Roles.jsx'));
const Settings = lazy(() => import('./pages/Settings.jsx'));
const Profile = lazy(() => import('./pages/Profile.jsx'));
const StudentManagement = lazy(() => import('./pages/StudentManagement.jsx'));
const Colleges = lazy(() => import('./pages/super-admin/Colleges.jsx'));
const PlatformSystem = lazy(() => import('./pages/super-admin/SystemPanel.jsx'));
const StudentPortal = lazy(() => import('./pages/student/StudentPortal.jsx'));

const SPLASH_TITLE = BASE_TITLE;
const SPLASH_MESSAGE = 'Loading your campus shuttle console…';

/**
 * Full-screen fallback used while the app is loading or when the API is down.
 * It always shows a real title and message, so a slow tunnel hop or a dead
 * origin can never leave a blank tab. TitleProvider owns document.title.
 */
function FallbackScreen({ title, message, busy = false, onRetry }) {
  return (
    <main className="grid min-h-dvh place-items-center bg-[var(--surface)] px-6">
      <div className="card w-full max-w-md text-center">
        <div className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-xl bg-sky-500/10 text-sky-500">
          {busy && !onRetry ? (
            <Spinner className="h-6 w-6" />
          ) : (
            <Icon name={title === OFFLINE_TITLE ? 'wifi' : 'bus'} className="h-6 w-6" />
          )}
        </div>
        <h1 className="text-base font-semibold">{title}</h1>
        <p className="mt-2 text-sm text-mist-500">{message}</p>
        {onRetry ? (
          <button type="button" className="btn btn-primary mt-5" onClick={onRetry} disabled={busy}>
            {busy ? 'Retrying…' : 'Try again'}
          </button>
        ) : null}
      </div>
    </main>
  );
}

function FullPageSpinner() {
  return <LoadingSplash title={SPLASH_TITLE} message={SPLASH_MESSAGE} />;
}

function PageFallback() {
  return (
    <div className="grid min-h-[60vh] place-items-center text-center">
      <div>
        <Spinner className="mx-auto h-6 w-6 text-sky-400" />
        <p className="mt-3 text-sm font-medium">{BASE_TITLE}</p>
        <p className="mt-1 text-xs text-mist-500">Loading this view…</p>
      </div>
    </div>
  );
}

/** Requires a session; sends the rotation wall ahead of every other route. */
function Protected() {
  const { isAuthenticated, mustChangePassword, loading } = useAuth();
  const location = useLocation();

  let content = <Outlet />;
  if (!isAuthenticated) {
    content = <Navigate to="/login" replace state={{ from: location }} />;
  } else if (mustChangePassword) {
    content = <Navigate to="/change-password" replace />;
  }

  return (
    <SplashTransition active={loading} title={SPLASH_TITLE} message={SPLASH_MESSAGE}>
      {content}
    </SplashTransition>
  );
}

/** Wraps a page with a permission check and a readable 403 state. */
function PermissionGate({ permission, children }) {
  const { can } = useAuth();

  if (permission && !can(permission)) {
    return (
      <EmptyState
        icon="lock"
        title="You do not have access to this view"
        message={`This page requires the "${permission}" permission, which is not part of your role. Ask an administrator to grant it.`}
        className="min-h-[50vh]"
      />
    );
  }

  return children;
}

/** PLATFORM MASTER surface — reserved for the Level 200 Super Administrator. */
function SuperAdminGate({ children }) {
  const { user } = useAuth();

  if (Number(user?.roleLevel ?? user?.level ?? 0) < 200) {
    return (
      <EmptyState
        icon="lock"
        title="Platform access only"
        message="This area is reserved for the Platform Super Administrator (Level 200)."
        className="min-h-[50vh]"
      />
    );
  }

  return children;
}

/** Read-only rider portal — reserved for the STUDENT role. */
function StudentGate({ children }) {
  const { user } = useAuth();

  if (user?.role !== 'student') {
    return <Navigate to="/" replace />;
  }

  return children;
}

/**
 * Keeps a signed-in student out of the operations console. Students reach the
 * app shell only to be redirected to their own portal.
 */
function StaffOnly() {
  const { user } = useAuth();
  if (user?.role === 'student') return <Navigate to="/student/dashboard" replace />;
  return <Outlet />;
}

/**
 * First-run routing gate.
 *
 * A deployment with no `system_admin` account has nobody who could sign in, so
 * every route — /login included — is dead ends until the master account exists.
 * This gate sends such a deployment to /system-setup, and sends a deployment
 * that is already initialised back to /login if someone bookmarks the wizard.
 *
 * An unreachable API is deliberately treated as "already initialised": a
 * transient outage must not strand the user on a setup screen that cannot work.
 * The following request surfaces the real error.
 */
function SetupGate({ children }) {
  const { data, error, loading, refreshing, reload } = useApi('/auth/setup-status');
  const { offline, apiUnavailable, setApiUnavailable } = useTitle();
  const location = useLocation();
  const [rechecking, setRechecking] = useState(false);
  const wasOffline = useRef(offline);

  const bootstrapped = data?.bootstrapped !== false;
  const atSetup = location.pathname === '/system-setup';

  // Re-check setup status whenever a not-yet-initialised deployment asks for a
  // route other than the wizard (for example /login right after setup finished).
  // Without this the gate keeps its stale "not bootstrapped" answer and bounces
  // the user back to the wizard, which remounts, refetches, and loops forever.
  useEffect(() => {
    if (bootstrapped) return; // already initialised — nothing to re-check
    if (atSetup) return; // the wizard is the correct place — nothing to bounce
    let active = true;
    setRechecking(true);
    reload({ silent: true }).finally(() => {
      if (active) setRechecking(false);
    });
    return () => {
      active = false;
    };
    // bootstrapped/atSetup are read from the latest render; only the route
    // change triggers the re-check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  // The only state that flips the tab to the offline title. A successful
  // setup-status response (including after a manual retry) clears it again.
  useEffect(() => {
    // useApi keeps the last successful payload on a failed refresh, so a stale
    // `data` must not mask a fresh setup-status error.
    setApiUnavailable(Boolean(error));
  }, [error, setApiUnavailable]);

  // A stale error from the offline period must not keep the fallback up after
  // connectivity returns. Re-probe once; the title clears as soon as offline
  // is false, and the screen clears once the probe succeeds.
  useEffect(() => {
    if (wasOffline.current && !offline && error) reload({ silent: true });
    wasOffline.current = offline;
  }, [offline, error, reload]);

  if (offline || apiUnavailable || error) {
    return (
      <FallbackScreen
        title={OFFLINE_TITLE}
        message="The server is offline. Sign-in and live data are temporarily unavailable."
        busy={refreshing}
        onRetry={() => reload({ silent: true })}
      />
    );
  }

  let content = children;
  if (!bootstrapped && !atSetup) content = <Navigate to="/system-setup" replace />;
  else if (bootstrapped && atSetup) content = <Navigate to="/login" replace />;

  // Keep the splash through the final check so the first resolved screen fades
  // in underneath instead of replacing the card in one abrupt frame.
  return (
    <SplashTransition
      active={loading || rechecking}
      title={SPLASH_TITLE}
      message={SPLASH_MESSAGE}
    >
      {content}
    </SplashTransition>
  );
}

function Shell() {
  const { mustChangePassword } = useAuth();

  // The rotation wall must not be reachable behind the app shell.
  if (mustChangePassword) return <Navigate to="/change-password" replace />;

  return (
    <Suspense fallback={<PageFallback />}>
      <Outlet />
    </Suspense>
  );
}

function AppRoutes() {
  const { user } = useAuth() || {};
  const isSuperAdmin = Number(user?.roleLevel ?? user?.level ?? 0) >= 200 || user?.role === 'super_admin';

  return (
    <Routes>
      <Route path="/system-setup" element={<Setup />} />
      <Route path="/login" element={<Login />} />
      <Route path="/change-password" element={<ChangePassword />} />

      <Route element={<Protected />}>
        {/* Read-only rider portal — its own chrome, no operations console. */}
        <Route
          path="/student/dashboard"
          element={
            <StudentGate>
              <Suspense fallback={<FullPageSpinner />}>
                <StudentPortal />
              </Suspense>
            </StudentGate>
          }
        />

        <Route element={<Shell />}>
          <Route element={<Layout />}>
            <Route element={<StaffOnly />}>
              <Route index element={<Dashboard />} />

            <Route
              path="live-monitor"
              element={
                <PermissionGate permission="dashboard:read">
                  <LiveMonitor />
                </PermissionGate>
              }
            />
            <Route path="live" element={<Navigate to="/live-monitor" replace />} />

            <Route
              path="students"
              element={
                <PermissionGate permission="students:read">
                  {isSuperAdmin ? (
                    <Navigate to="/admin/colleges" replace />
                  ) : (
                    <Students />
                  )}
                </PermissionGate>
              }
            />
            <Route
              path="students/:id"
              element={
                <PermissionGate permission="students:read">
                  {isSuperAdmin ? (
                    <Navigate to="/admin/colleges" replace />
                  ) : (
                    <StudentDetail />
                  )}
                </PermissionGate>
              }
            />
            <Route
              path="alerts"
              element={
                <PermissionGate permission="alerts:read">
                  <Alerts />
                </PermissionGate>
              }
            />
            <Route
              path="buses-routes"
              element={
                <PermissionGate permission="fleet:read">
                  {isSuperAdmin ? (
                    <Navigate to="/super-admin/colleges" replace />
                  ) : (
                    <Fleet />
                  )}
                </PermissionGate>
              }
            />
            <Route path="fleet" element={<Navigate to="/buses-routes" replace />} />

            <Route
              path="users"
              element={
                <PermissionGate permission="users:read">
                  <Users />
                </PermissionGate>
              }
            />
            <Route
              path="student-accounts"
              element={
                <PermissionGate permission="users:read">
                  <StudentManagement />
                </PermissionGate>
              }
            />
            <Route
              path="admin/student-accounts"
              element={<Navigate to="/student-accounts" replace />}
            />
            <Route
              path="roles"
              element={
                <PermissionGate permission="roles:read">
                  <Roles />
                </PermissionGate>
              }
            />
            <Route
              path="settings"
              element={
                <PermissionGate permission="settings:read">
                  <Settings />
                </PermissionGate>
              }
            />
            <Route path="profile" element={<Profile />} />

            <Route
              path="super-admin/colleges"
              element={
                <SuperAdminGate>
                  <Colleges />
                </SuperAdminGate>
              }
            />
            <Route
              path="super-admin/system"
              element={
                <SuperAdminGate>
                  <PlatformSystem />
                </SuperAdminGate>
              }
            />
            <Route path="super-admin" element={<Navigate to="/super-admin/colleges" replace />} />
            <Route path="/admin/colleges" element={<Navigate to="/super-admin/colleges" replace />} />

            {/* Unknown paths fall back to the Dashboard instead of a dead-end
                "Page not found", so stale bookmarks and typos still show the app. */}
            <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Route>
        </Route>
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <TitleProvider>
        <ToastProvider>
          <AuthProvider>
            <RealtimeProvider>
              <SessionTimeout />
              <SetupGate>
                <ErrorBoundary><AppRoutes /></ErrorBoundary>
              </SetupGate>
            </RealtimeProvider>
          </AuthProvider>
        </ToastProvider>
      </TitleProvider>
    </BrowserRouter>
  );
}

/** Shared icon re-export so pages import from one place. */
export { Icon };



