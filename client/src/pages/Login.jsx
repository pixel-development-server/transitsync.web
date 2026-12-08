import { useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';

import { Icon } from '../components/Icon.jsx';
import GoogleSignInButton from '../components/GoogleSignInButton.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { BrandLogo, Spinner } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { getDeviceFingerprint } from '../lib/deviceFingerprint.js';
import { GOOGLE_AUTH_ENABLED } from '../lib/features.js';
import { googleError, googleLog } from '../lib/googleDebug.js';
import { useApi } from '../lib/hooks.js';
import { useToast } from '../lib/toast.jsx';

/** Deliberately loose client-side format gate; the server validates authoritatively. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The account's role decides its landing page; the API also returns this value. */
const dashboardForRole = (role) => (role === 'student' ? '/student/dashboard' : '/');

const LAST_EMAIL_KEY = 'transitsync.lastEmail';

const STEP_COPY = {
  email: {
    title: 'Sign in to TransitSync',
    subtitle: 'Enter your institutional email to access live campus shuttle tracking',
  },
  twofactor: {
    title: "Verify it's you",
    subtitle: 'Enter the one-time code to finish signing in.',
  },
  setup: {
    title: 'Set your password',
    subtitle: 'Create the password you will use from now on.',
  },
  reset: {
    title: 'Create a new password',
    subtitle: 'Your administrator requires a new password before you can sign in.',
  },
};

/** Redaction rules mirroring the server's password policy endpoint. */
function PasswordRules({ value, minLength = 10 }) {
  const rules = [
    { label: `At least ${minLength} characters`, ok: value.length >= minLength },
    { label: 'An uppercase letter', ok: /[A-Z]/.test(value) },
    { label: 'A lowercase letter', ok: /[a-z]/.test(value) },
    { label: 'A number', ok: /\d/.test(value) },
    { label: 'A symbol', ok: /[^\w\s]/.test(value) },
  ];
  const passed = rules.filter((rule) => rule.ok).length;

  return (
    <div className="mt-2">
      <div className="flex items-center gap-1.5">
        {[0, 1, 2, 3, 4].map((index) => (
          <span
            key={index}
            className={`login-rule-track ${index < passed ? 'login-rule-track--passed' : ''}`}
          />
        ))}
      </div>
      <ul className="mt-2 grid grid-cols-1 gap-x-3 gap-y-0.5 sm:grid-cols-2">
        {rules.map((rule) => (
          <li
            key={rule.label}
            className={`login-rule-text ${rule.ok ? 'login-rule-text--passed' : ''}`}
          >
            <Icon name={rule.ok ? 'check' : 'close'} className="h-2.5 w-2.5 shrink-0" />
            {rule.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Shared login-field classes. Theme colours come from `.login-shell`. */
const INPUT_CLASS = 'login-input';
const LABEL_CLASS = 'login-label';
const SUBMIT_CLASS = 'login-primary';

/** Plain themed canvas, unboxed brand and bottom-right switch on every auth view. */
function LoginFrame({ children }) {
  return (
    <div className="login-shell relative min-h-dvh w-full overflow-hidden">
      <BrandLogo className="login-brand" />
      <ThemeToggle />
      {children}
    </div>
  );
}

/**
 * One sign-in card for every role.
 *
 * The address is checked once through the unified `/auth/check-email` endpoint
 * so first-time setup, suspension and roster-backed student accounts keep their
 * authoritative flows. A password — or Google's verified ID token — is then
 * exchanged for a session whose role and redirect come from the server.
 */
export default function Login() {
  const { establishSession, isAuthenticated, mustChangePassword, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();

  const [step, setStep] = useState('email'); // 'email' | 'twofactor' | 'setup' | 'reset'
  // Entrance direction for the animated step swap: forward slides from the right.
  const [slide, setSlide] = useState('right');

  // The setup wizard stashes the email it just created in sessionStorage; read
  // it once and clear it so returning visitors get a blank field.
  const [email, setEmail] = useState(() => {
    if (location.state?.prefillEmail) return location.state.prefillEmail;
    try {
      const saved = sessionStorage.getItem('transitsync.prefillEmail');
      if (saved) sessionStorage.removeItem('transitsync.prefillEmail');
      return saved ?? '';
    } catch {
      return '';
    }
  });
  // A last-used address is a convenience only; no password is ever stored.
  const [lastEmail, setLastEmail] = useState(() => {
    try {
      return localStorage.getItem(LAST_EMAIL_KEY) || '';
    } catch {
      return '';
    }
  });
  const [emailError, setEmailError] = useState(null);
  const [checking, setChecking] = useState(false);
  // Public heartbeat for the small connection dot. "checking" is the initial
  // paint state so the dot never claims a status before the first probe returns.
  const [serverStatus, setServerStatus] = useState('checking');
  // Authoritative hint returned by /auth/check-email: role, redirect and which
  // password-creation endpoint owns this account.
  const [detected, setDetected] = useState(null);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  // The unified card always registers the current browser as a recognised
  // device. Session length is still bounded server-side by the API.
  const rememberMe = true;
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [forgotHint, setForgotHint] = useState(false);
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [progressLabel, setProgressLabel] = useState('Opening your dashboard…');

  // Platform-owner second factor. Once the password is accepted the server
  // returns a short-lived challenge (not a session), and sign-in finishes here.
  const [challenge, setChallenge] = useState(null);
  const [code, setCode] = useState('');
  const [resending, setResending] = useState(false);

  // Forced password rotation. When sign-in is halted because an administrator
  // set `force_password_reset`, the server answers with a short-lived reset
  // token instead of a session. It is kept here while the inline
  // "create a new password" view is on screen, then discarded.
  const [reset, setReset] = useState(null); // { email, resetToken, name } | null

  const emailRef = useRef(null);
  const passwordRef = useRef(null);
  const codeRef = useRef(null);
  // GIS can deliver the credential callback more than once (One Tap + button,
  // or a double click). A ref guards the async exchange, which state alone
  // cannot because setState is not synchronous.
  const googleBusyRef = useRef(false);
  const redirectTimerRef = useRef(null);

  const { data: setup } = useApi('/auth/setup-status');
  const minLength = setup?.passwordPolicy?.minLength ?? 10;
  // Public configuration: the client id is not a secret, and publishing it
  // here keeps the built panel independent of the server's environment file.
  const { data: googleConfig } = useApi(
    GOOGLE_AUTH_ENABLED ? '/auth/google/config' : null,
    { enabled: GOOGLE_AUTH_ENABLED },
  );

  // Public status endpoint (no session required). Polled once on mount; the
  // banner is a courtesy — the server is the authority that actually refuses
  // sign-ins while maintenance mode is on.
  const { data: systemStatus } = useApi('/system/status');
  const globalMaintenanceMode = Boolean(systemStatus?.isMaintenanceMode);
  const globalMaintenanceMessage = systemStatus?.message || 'Server is currently under maintenance';

  // A lightweight, public heartbeat. A degraded database also returns a
  // non-success payload, so both transport errors and DB failures read offline.
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const checkServer = async () => {
      try {
        const response = await api.get('/health', { signal: controller.signal });
        if (active) setServerStatus(response?.data?.database === 'down' ? 'offline' : 'online');
      } catch {
        if (active) setServerStatus('offline');
      }
    };
    checkServer();
    const timer = setInterval(checkServer, 60000);
    return () => {
      active = false;
      controller.abort();
      clearInterval(timer);
    };
  }, []);

  // Tenant-scoped maintenance: once an email is typed, ask the public status
  // endpoint to resolve the address to its campus and report that campus's own
  // switch. Only that campus's users (staff + students) are affected.
  const [campusMaintenance, setCampusMaintenance] = useState(null);
  useEffect(() => {
    if (step !== 'email' || !EMAIL_RE.test(email.trim())) {
      setCampusMaintenance(null);
      return undefined;
    }
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const response = await api.get(
          `/system/status?email=${encodeURIComponent(email.trim().toLowerCase())}`,
        );
        if (active) setCampusMaintenance(response.data ?? null);
      } catch {
        if (active) setCampusMaintenance(null);
      }
    }, 350);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [email, step]);

  const maintenanceMode = globalMaintenanceMode || Boolean(campusMaintenance?.isMaintenanceMode);
  const maintenanceMessage = campusMaintenance?.isMaintenanceMode
    ? campusMaintenance.message
    : globalMaintenanceMessage;
  const maintenanceInstitution = campusMaintenance?.isMaintenanceMode ? campusMaintenance.institutionName : null;

  // Announce an inactivity sign-out exactly once, then strip the flag so a
  // refresh does not repeat it.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('reason') !== 'timeout') return;
    setTimedOut(true);
    toast.warning('Session expired due to 3 minutes of inactivity. Please sign in again.', {
      title: 'Signed out',
    });
    params.delete('reason');
    const query = params.toString();
    navigate(`${location.pathname}${query ? `?${query}` : ''}`, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search]);

  // Move focus into the credential field once Step 2 has settled.
  useEffect(() => {
    if (step === 'email') {
      emailRef.current?.focus();
      return undefined;
    }
    const timer = setTimeout(() => {
      if (step === 'twofactor') codeRef.current?.focus();
      else passwordRef.current?.focus();
    }, 340);
    return () => clearTimeout(timer);
  }, [step]);

  // A pending redirect must not outlive the component if the user navigates away.
  useEffect(() => () => {
    if (redirectTimerRef.current) clearTimeout(redirectTimerRef.current);
  }, []);

  if (loading) {
    return (
      <LoginFrame>
        <div className="relative z-10 grid min-h-dvh place-items-center px-4">
          <div className="login-card flex flex-col items-center gap-3 !py-8 !text-center">
            <Spinner className="h-7 w-7" />
            <p className="login-subtitle text-sm font-medium">Loading TransitSync…</p>
          </div>
        </div>
      </LoginFrame>
    );
  }

  if (isAuthenticated) {
    if (mustChangePassword) return <Navigate to="/change-password" replace />;
    const target = location.state?.from?.pathname ?? detected?.redirectTo ?? '/';
    return <Navigate to={target} replace />;
  }

  const goToEmail = () => {
    setSlide('left');
    setStep('email');
    setError(null);
    setChallenge(null);
    setCode('');
    setReset(null);
    setForgotHint(false);
    setShowPassword(false);
    setShowConfirmPassword(false);
    setCapsLock(false);
    setPassword('');
    setConfirmPassword('');
  };

  /** Remember only the address, never the password or session token. */
  const rememberLastEmail = (value) => {
    const address = value.trim().toLowerCase();
    if (!EMAIL_RE.test(address)) return;
    setLastEmail(address);
    try {
      localStorage.setItem(LAST_EMAIL_KEY, address);
    } catch {
      /* private mode or blocked storage - the chip is simply skipped */
    }
  };

  const clearLastEmail = () => {
    setLastEmail('');
    try {
      localStorage.removeItem(LAST_EMAIL_KEY);
    } catch {
      /* private mode or blocked storage - nothing to clear */
    }
  };

  /**
   * Show a short, GPU-friendly redirect state before handing over to the role's
   * dashboard. Reduced-motion users skip the pause but keep the status message.
   */
  const finishSignIn = (target, message = 'Opening your dashboard…') => {
    setRedirecting(true);
    setProgressLabel(message);
    if (redirectTimerRef.current) clearTimeout(redirectTimerRef.current);
    const delay = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 260;
    redirectTimerRef.current = setTimeout(() => navigate(target, { replace: true }), delay);
  };

  const syncCapsLock = (event) => {
    setCapsLock(Boolean(event.getModifierState?.('CapsLock')));
  };

  /** Exchange a verified email/password pair for a TransitSync session. */
  const signInWithPassword = async (emailAddress, passwordValue) => {
    setSubmitting(true);
    try {
      // No portalType is sent: /auth/login resolves the authoritative role from
      // the account record and returns the matching redirectTo itself.
      const response = await api.post('/auth/login', {
        email: emailAddress,
        password: passwordValue,
        rememberMe,
        deviceFingerprint: getDeviceFingerprint(),
      });
      const data = response.data;

      // The platform owner carries a second factor: the server hands back a
      // short-lived challenge instead of a session, and we finish on Step 3.
      if (data?.twoFactorRequired) {
        setChallenge(data);
        setCode('');
        setSlide('right');
        setStep('twofactor');
        if (data.method === 'EMAIL') {
          toast.info(
            data.delivered
              ? `We emailed a 6-digit code to ${data.email}.`
              : `A 6-digit code was generated for ${data.email} — check the server console.`,
            { title: 'Verification code sent' },
          );
        }
        return;
      }

      const me = await establishSession(data);
      const target = data?.redirectTo || dashboardForRole(me?.role ?? data?.user?.role);

      // A first-ever sign-in from this browser: the server registered the device
      // and, with "Keep me signed in", remembered it.
      if (data?.newDevice) {
        toast.warning(
          data.remembered
            ? 'New device recognised and remembered. You can review or revoke it from your account settings.'
            : 'New device recognised. You can review or revoke it from your account settings.',
          { title: 'New device' },
        );
      }

      rememberLastEmail(emailAddress);
      finishSignIn(target, 'Sign-in complete. Opening your dashboard…');
    } catch (caught) {
      // Forced rotation. The server replies 200 with `success:false` and a
      // `requireNewPassword` flag instead of a session.
      if (caught?.requireNewPassword) {
        setReset({
          email: caught.data?.email ?? emailAddress,
          resetToken: caught.data?.resetToken,
          name: caught.data?.name,
        });
        setPassword('');
        setConfirmPassword('');
        setShowPassword(false);
        setShowConfirmPassword(false);
        setForgotHint(false);
        setError(null);
        setSlide('right');
        setStep('reset');
        toast.info('Your administrator requires a new password before you can sign in.', {
          title: 'Password reset required',
        });
        return;
      }

      setError(caught);
      setPassword('');
    } finally {
      setSubmitting(false);
    }
  };

  /**
   * Check the account once — staff user or roster-backed student — then sign in
   * with the password already typed in the single visible form.
   */
  const onSubmitCredentials = async (event) => {
    event.preventDefault();
    setEmailError(null);
    setError(null);

    const value = email.trim().toLowerCase();
    if (!value) return setEmailError('Enter your email address.');
    if (!EMAIL_RE.test(value)) return setEmailError('Enter a valid email address.');
    if (!password) return setError({ message: 'Enter your password.' });

    setChecking(true);
    try {
      const response = await api.post('/auth/check-email', { email: value });
      const info = response.data ?? {};

      // Defensive only: a server that answers 200 with a NOT_FOUND discriminator.
      if (info.status === 'NOT_FOUND') {
        setEmailError('No account found with this email address.');
        return;
      }

      setDetected({
        role: info.role ?? null,
        redirectTo: info.redirectTo ?? null,
        kind: info.kind ?? 'staff',
        setupEndpoint:
          info.setupEndpoint
          ?? (info.kind === 'student' || info.role === 'student'
            ? '/auth/student-register'
            : '/auth/set-first-password'),
      });
      setEmail(value);

      if (info.status === 'FIRST_TIME_USER') {
        setPassword('');
        setConfirmPassword('');
        setError(null);
        setSlide('right');
        setStep('setup');
        return;
      }
    } catch (caught) {
      // A 404 (no such account) or 403 (suspended) is an ordinary account-check
      // outcome, not a transport failure — surface the server's message inline.
      const message = caught?.message || 'We could not verify that address. Please try again.';
      if (caught?.code === 'NOT_FOUND') {
        setEmailError('No account found with this email address.');
      } else if (['ACCOUNT_SUSPENDED', 'COLLEGE_SUSPENDED', 'STUDENT_INACTIVE', 'ACCOUNT_INACTIVE'].includes(caught?.code)) {
        setError({ message });
      } else {
        setEmailError(message);
      }
      return;
    } finally {
      setChecking(false);
    }

    await signInWithPassword(value, password);
  };

  /**
   * Exchange the Google ID-token credential for a TransitSync session. The
   * server provisions the account with rotation flags already cleared, so this
   * path never hands control to the "create a password" step.
   */
  const onGoogleCredential = async (credential) => {
    // Folded away at build time in Google-free bundles.
    if (!GOOGLE_AUTH_ENABLED) return;
    if (googleBusyRef.current) {
      googleLog('duplicate credential callback ignored - exchange already in flight');
      return;
    }
    googleBusyRef.current = true;
    setGoogleBusy(true);
    setError(null);
    setEmailError(null);

    googleLog('credential callback received', { credentialLength: credential?.length ?? 0 });

    try {
      if (!credential || typeof credential !== 'string') {
        throw new Error('Google did not return a sign-in credential. Please try again.');
      }

      // No portalType: the verified email, campus domain, roster and account
      // record decide the role on the server.
      const response = await api.post('/auth/google', {
        credential,
        rememberMe,
        deviceFingerprint: getDeviceFingerprint(),
      });
      const data = response.data ?? {};
      googleLog('token exchange succeeded', {
        userId: data.user?.id ?? data.user?.userId,
        role: data.user?.role ?? data.role,
        tenantId: data.user?.tenantId ?? data.user?.collegeId,
        tokenPresent: Boolean(data.token),
      });

      if (!data.token) {
        throw new Error('The server did not return a session token. Please try again.');
      }

      // Strictly re-read /auth/me so a broken session probe cannot leave us on
      // the login screen with no visible error.
      const me = await establishSession(data);
      const role = me?.role ?? data.user?.role ?? data.role;
      const target = data.redirectTo || dashboardForRole(role);
      rememberLastEmail(me?.email || me?.emailAddress || data.user?.email || '');
      googleLog('session established, navigating', {
        role,
        target,
        userId: me?.id ?? me?.userId,
      });

      // Google-provisioned accounts have every rotation flag cleared server-side.
      // This is logged rather than acted on: a password screen must never appear
      // after a successful Google sign-in.
      if (me?.mustChangePassword || data.mustChangePassword) {
        googleLog('unexpected password-rotation flag on a Google session - ignoring');
      }

      toast.success(
        `Signed in${me?.fullName || me?.name ? ` as ${me.fullName || me.name}` : ''}.`,
        { title: 'Google Sign-In' },
      );
      finishSignIn(target, 'Google account verified. Opening your dashboard…');
    } catch (caught) {
      googleError('sign-in failed', caught);
      setError(caught);
      toast.error(caught?.message || 'Google Sign-In failed. Please try again.', {
        title: 'Google Sign-In failed',
      });
    } finally {
      googleBusyRef.current = false;
      setGoogleBusy(false);
    }
  };

  const onVerifyCode = async (event) => {
    event.preventDefault();
    setError(null);
    const value = code.trim();
    if (!value) return setError({ message: 'Enter the code from your authenticator or email.' });

    setSubmitting(true);
    try {
      const response = await api.post('/auth/2fa/verify', {
        challengeId: challenge?.challengeId,
        code: value,
      });
      const me = await establishSession(response.data);
      const target = response.data?.redirectTo
        || challenge?.redirectTo
        || dashboardForRole(me?.role ?? response.data?.user?.role);
      toast.success('Two-factor verification complete. Welcome aboard.', {
        title: 'Identity confirmed',
      });
      finishSignIn(target, 'Identity confirmed. Opening your dashboard…');
    } catch (caught) {
      setError(caught);
      setCode('');
      // An expired or superseded challenge cannot be retried — send the user
      // back to the sign-in form rather than letting them hammer a dead id.
      if (caught?.code === 'TWO_FACTOR_EXPIRED' || caught?.code === 'TWO_FACTOR_UNAVAILABLE') {
        setChallenge(null);
        setStep('email');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const onResendCode = async () => {
    if (!challenge) return;
    setResending(true);
    try {
      const response = await api.post('/auth/2fa/resend', { challengeId: challenge.challengeId });
      setChallenge((current) => ({ ...current, delivered: response.data?.delivered ?? false }));
      toast.success(
        response.data?.delivered
          ? 'We sent a fresh code to your email.'
          : 'A fresh code was generated — check the server console.',
        { title: 'Code sent' },
      );
    } catch (caught) {
      toast.error(caught.message);
    } finally {
      setResending(false);
    }
  };

  const onCreatePassword = async (event) => {
    event.preventDefault();
    setError(null);

    if (password.length < minLength) {
      return setError({
        message: `Use at least ${minLength} characters.`,
        details: [{ field: 'password', message: `Use at least ${minLength} characters.` }],
      });
    }
    if (password !== confirmPassword) {
      return setError({
        message: 'Passwords do not match.',
        details: [{ field: 'confirmPassword', message: 'Passwords do not match.' }],
      });
    }

    setSubmitting(true);
    try {
      const setupEndpoint = detected?.setupEndpoint ?? '/auth/set-first-password';
      const response = await api.post(setupEndpoint, { email, password, confirmPassword });
      const me = await establishSession(response.data);
      const target = response.data?.redirectTo || dashboardForRole(me?.role ?? response.data?.user?.role);
      toast.success('Your password is set. Welcome aboard.', { title: 'Account activated' });
      finishSignIn(target, 'Account activated. Opening your dashboard…');
    } catch (caught) {
      setError(caught);
    } finally {
      setSubmitting(false);
    }
  };

  /**
   * Save the password demanded by an administrator-forced reset, then send the
   * user straight back to the standard sign-in state to use it. No session is
   * established here — the server deliberately issues none until the next
   * successful sign-in.
   */
  const onSetNewPassword = async (event) => {
    event.preventDefault();
    setError(null);

    if (password.length < minLength) {
      return setError({
        message: `Use at least ${minLength} characters.`,
        details: [{ field: 'newPassword', message: `Use at least ${minLength} characters.` }],
      });
    }
    if (password !== confirmPassword) {
      return setError({
        message: 'Passwords do not match.',
        details: [{ field: 'confirmPassword', message: 'Passwords do not match.' }],
      });
    }

    setSubmitting(true);
    try {
      await api.post('/auth/set-new-password', {
        email: reset?.email ?? email,
        resetToken: reset?.resetToken,
        newPassword: password,
        confirmPassword,
      });

      const nextEmail = reset?.email ?? email;
      setReset(null);
      setSlide('left');
      setStep('email');
      setEmail(nextEmail);
      setPassword('');
      setConfirmPassword('');
      setShowPassword(false);
      setShowConfirmPassword(false);
      toast.success('Your password has been changed. Sign in with your new password.', {
        title: 'Password updated',
      });
    } catch (caught) {
      setError(caught);
      // The reset token is single-use and short-lived: once it is refused there
      // is nothing left to do here, so start over at the email step.
      if (caught?.code === 'RESET_TOKEN_INVALID') {
        setReset(null);
        setPassword('');
        setConfirmPassword('');
        setSlide('left');
        setStep('email');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const copy = STEP_COPY[step] ?? STEP_COPY.email;

  return (
    <LoginFrame>
      {/* Maintenance warning badge — pinned away from the top-left brand. */}
      {maintenanceMode ? (
        <div
          role="status"
          aria-label="Maintenance notice"
          className="login-notice login-notice--warn fixed top-16 right-4 left-4 z-40 text-[0.8rem] font-semibold shadow-lg sm:top-6 sm:left-auto sm:max-w-sm"
        >
          <Icon name="alert" className="mt-px h-4 w-4 shrink-0" />
          <span className="min-w-0 break-words">
            {maintenanceInstitution ? `${maintenanceInstitution} - under maintenance` : 'Server under maintenance'}
          </span>
        </div>
      ) : null}

      <main className="relative z-10 flex min-h-dvh w-full items-center justify-center px-4 py-20 sm:px-6 sm:py-16">
        <div className="login-card p-6 sm:p-8">
          <div className="login-icon mx-auto">
            <Icon
              name={
                step === 'email'
                  ? 'busBadge'
                  : step === 'twofactor'
                    ? 'shield'
                    : step === 'setup' || step === 'reset'
                      ? 'key'
                      : 'lock'
              }
              className="h-6 w-6"
              strokeWidth={2}
            />
          </div>

          <h1 className="login-title mt-4 text-center">
            {copy.title}
          </h1>
          <p className="login-subtitle mt-2 text-center text-sm leading-relaxed">
            {step === 'twofactor' && challenge?.method === 'EMAIL'
              ? `Enter the 6-digit code we sent to ${challenge.email}.`
              : copy.subtitle}
          </p>

          <div
            className={`login-connection login-connection--${serverStatus}`}
            role="status"
            aria-live="polite"
          >
            <span className="login-connection__dot" aria-hidden="true" />
            <span>
              {serverStatus === 'online'
                ? 'Connected to TransitSync'
                : serverStatus === 'offline'
                  ? 'Server unreachable - sign-in unavailable'
                  : 'Checking server connection'}
            </span>
          </div>

          {maintenanceMode ? (
            <div role="alert" className="login-notice login-notice--warn mt-5">
              <Icon name="alert" className="mt-px h-4 w-4 shrink-0" />
              <p className="min-w-0 flex-1">
                <span className="font-semibold">Maintenance in progress.</span> {maintenanceMessage}{' '}
                {maintenanceInstitution ? 'You cannot sign in right now.' : null}
              </p>
            </div>
          ) : null}

          {timedOut ? (
            <div role="status" className="login-notice login-notice--warn mt-5">
              <Icon name="alert" className="mt-px h-4 w-4 shrink-0" />
              <p className="min-w-0 flex-1">
                Session expired due to 3 minutes of inactivity. Please sign in again.
              </p>
              <button
                type="button"
                onClick={() => setTimedOut(false)}
                className="shrink-0 opacity-70 transition hover:opacity-100"
                aria-label="Dismiss notice"
              >
                <Icon name="close" className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}

          {error ? (
            <div role="alert" className="login-notice login-notice--error mt-5">
              <Icon name="alert" className="mt-px h-4 w-4 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{error.message || 'Sign-in failed.'}</p>
                {Array.isArray(error.details) && error.details.length ? (
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[0.73rem] opacity-90">
                    {error.details.slice(0, 6).map((detail, index) => (
                      <li key={index}>
                        {detail.field ? <span className="font-medium">{detail.field}: </span> : null}
                        {detail.message}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => setError(null)}
                className="shrink-0 opacity-70 transition hover:opacity-100"
                aria-label="Dismiss error"
              >
                <Icon name="close" className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}

          {/* The step panel is keyed so each transition remounts it and replays
              the slide animation in the correct direction. */}
          <div key={step} className={`mt-5 ${step === 'email' ? 'ts-slide-in-left' : `ts-slide-in-${slide}`}`}>
            {step === 'email' ? (
              <form onSubmit={onSubmitCredentials} className="space-y-4" noValidate>
                <div>
                  <label htmlFor="login-email" className={LABEL_CLASS}>
                    Email address
                  </label>
                  {!email && lastEmail && EMAIL_RE.test(lastEmail) ? (
                    <div className="login-last-email">
                      <button
                        type="button"
                        className="login-last-email__pick"
                        onClick={() => {
                          setEmail(lastEmail);
                          emailRef.current?.focus();
                        }}
                        title="Use last signed-in email"
                      >
                        <span className="login-last-email__label">Last signed in</span>
                        <span className="login-last-email__value">{lastEmail}</span>
                      </button>
                      <button
                        type="button"
                        className="login-last-email__clear"
                        onClick={clearLastEmail}
                        aria-label="Clear remembered email"
                        title="Clear remembered email"
                      >
                        <Icon name="close" className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : null}
                  <div className="relative">
                    <Icon name="mail" className="login-input-icon h-4 w-4" />
                    <input
                      id="login-email"
                      ref={emailRef}
                      type="email"
                      name="email"
                      autoComplete="username"
                      placeholder="you@yourcollege.edu"
                      value={email}
                      onChange={(event) => {
                        setEmail(event.target.value);
                        setDetected(null);
                        if (emailError) setEmailError(null);
                      }}
                      disabled={checking || submitting}
                      aria-invalid={Boolean(emailError)}
                      required
                      className={`${INPUT_CLASS} ${emailError ? 'login-input--error' : ''}`}
                    />
                  </div>
                  {emailError ? (
                    <p className="login-inline-error" role="alert">
                      <Icon name="alert" className="h-3.5 w-3.5 shrink-0" />
                      {emailError}
                    </p>
                  ) : null}
                </div>

                <div>
                  <label htmlFor="login-password" className={LABEL_CLASS}>
                    Password
                  </label>
                  <div className="relative">
                    <Icon name="lock" className="login-input-icon h-4 w-4" />
                    <input
                      id="login-password"
                      ref={passwordRef}
                      type={showPassword ? 'text' : 'password'}
                      name="password"
                      autoComplete="current-password"
                      placeholder="Enter your password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      onKeyDown={syncCapsLock}
                      onKeyUp={syncCapsLock}
                      onFocus={syncCapsLock}
                      onBlur={() => setCapsLock(false)}
                      disabled={checking || submitting}
                      required
                      className={INPUT_CLASS}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((visible) => !visible)}
                      className="login-input-action"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      tabIndex={-1}
                    >
                      <Icon name={showPassword ? 'eyeOff' : 'eye'} className="h-4 w-4" />
                    </button>
                  </div>
                  {capsLock ? (
                    <p className="login-caps-warning" role="status">
                      <Icon name="alert" className="h-3.5 w-3.5 shrink-0" />
                      Caps Lock is on
                    </p>
                  ) : null}
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setForgotHint((visible) => !visible)}
                    className="login-link"
                  >
                    Forgot password?
                  </button>
                </div>

                {forgotHint ? (
                  <p className="login-hint rounded-xl px-3 py-2">
                    Password resets are handled by your campus transport office. Contact your administrator with
                    your institutional email address.
                  </p>
                ) : null}

                <div>
                  <button type="submit" disabled={checking || submitting} className={`${SUBMIT_CLASS} mt-1`}>
                    {checking || submitting ? <Spinner className="h-4 w-4" /> : null}
                    <span>{checking ? 'Checking account…' : submitting ? 'Signing in…' : 'Sign In'}</span>
                  </button>
                  {checking || submitting ? (
                    <div className="login-progress mt-2" aria-hidden="true">
                      <span />
                    </div>
                  ) : null}
                  <p className="login-shortcut">
                    Press <kbd>Enter</kbd> to continue
                  </p>
                </div>
              </form>
            ) : (
              <div className="space-y-4">
                {/* Back to email — shows the address that was verified. */}
                <button
                  type="button"
                  onClick={goToEmail}
                  className="login-edit-button"
                >
                  <Icon name="arrowLeft" className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="login-edit-button__label">
                      {step === 'reset' ? 'Resetting password for' : 'Signing in as'}
                    </span>
                    <span className="login-edit-button__value">{email}</span>
                  </span>
                  <span className="login-edit-button__action">
                    <Icon name="edit" className="h-3.5 w-3.5" />
                    Edit
                  </span>
                </button>

                {step === 'twofactor' ? (
                  <form onSubmit={onVerifyCode} className="space-y-4" noValidate>
                    <div role="status" className="login-notice login-notice--info">
                      <Icon name="shield" className="mt-px h-4 w-4 shrink-0" />
                      <p>
                        <span className="font-semibold">Two-factor protection:</span>{' '}
                        {challenge?.method === 'EMAIL'
                          ? `We emailed a one-time code to ${challenge.email}. It expires in a few minutes.`
                          : 'Open your authenticator app and enter the current 6-digit code. A one-time recovery code works here too.'}
                      </p>
                    </div>

                    <div>
                      <label htmlFor="login-code" className={LABEL_CLASS}>
                        Verification code
                      </label>
                      <input
                        id="login-code"
                        ref={codeRef}
                        type="text"
                        name="one-time-code"
                        inputMode="text"
                        autoComplete="one-time-code"
                        autoCapitalize="characters"
                        placeholder="123456"
                        value={code}
                        onChange={(event) => setCode(event.target.value)}
                        disabled={submitting}
                        required
                        className={`${INPUT_CLASS} font-mono tracking-[0.3em]`}
                      />
                    </div>

                    <button type="submit" disabled={submitting} className={SUBMIT_CLASS}>
                      {submitting ? <Spinner className="h-4 w-4" /> : <Icon name="shield" className="h-4 w-4" />}
                      <span>{submitting ? 'Verifying…' : 'Verify & Sign In'}</span>
                    </button>

                    {challenge?.method === 'EMAIL' ? (
                      <button
                        type="button"
                        onClick={onResendCode}
                        disabled={resending || submitting}
                        className={`login-link w-full text-center ${resending ? 'opacity-60' : ''}`}
                      >
                        {resending ? 'Sending a new code…' : 'Resend code'}
                      </button>
                    ) : null}
                  </form>
                ) : step === 'setup' ? (
                  <form onSubmit={onCreatePassword} className="space-y-4" noValidate>
                    <div role="status" className="login-notice login-notice--info">
                      <Icon name="shield" className="mt-px h-4 w-4 shrink-0" />
                      <p>
                        <span className="font-semibold">First-time setup:</span> Please create a secure password
                        for your account.
                      </p>
                    </div>

                    <div>
                      <label htmlFor="setup-password" className={LABEL_CLASS}>
                        New password
                      </label>
                      <div className="relative">
                        <input
                          id="setup-password"
                          ref={passwordRef}
                          type={showPassword ? 'text' : 'password'}
                          name="new-password"
                          autoComplete="new-password"
                          placeholder="Create a strong password"
                          value={password}
                          onChange={(event) => setPassword(event.target.value)}
                          disabled={submitting}
                          required
                          className={`${INPUT_CLASS} pr-12`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((visible) => !visible)}
                          className="login-input-action"
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          tabIndex={-1}
                        >
                          <Icon name={showPassword ? 'eyeOff' : 'eye'} className="h-4 w-4" />
                        </button>
                      </div>
                      <PasswordRules value={password} minLength={minLength} />
                    </div>

                    <div>
                      <label htmlFor="setup-confirm" className={LABEL_CLASS}>
                        Confirm password
                      </label>
                      <div className="relative">
                        <input
                          id="setup-confirm"
                          type={showConfirmPassword ? 'text' : 'password'}
                          name="confirm-password"
                          autoComplete="new-password"
                          placeholder="Re-enter your password"
                          value={confirmPassword}
                          onChange={(event) => setConfirmPassword(event.target.value)}
                          disabled={submitting}
                          required
                          className={`${INPUT_CLASS} pr-12`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowConfirmPassword((visible) => !visible)}
                          className="login-input-action"
                          aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                          tabIndex={-1}
                        >
                          <Icon name={showConfirmPassword ? 'eyeOff' : 'eye'} className="h-4 w-4" />
                        </button>
                      </div>
                      {confirmPassword && confirmPassword !== password ? (
                        <p className="login-inline-error">
                          <Icon name="alert" className="h-3.5 w-3.5 shrink-0" />
                          Passwords do not match.
                        </p>
                      ) : confirmPassword && confirmPassword === password ? (
                        <p className="login-inline-success">
                          <Icon name="check" className="h-3.5 w-3.5 shrink-0" />
                          Passwords match.
                        </p>
                      ) : null}
                    </div>

                    <button type="submit" disabled={submitting} className={SUBMIT_CLASS}>
                      {submitting ? <Spinner className="h-4 w-4" /> : <Icon name="shield" className="h-4 w-4" />}
                      <span>{submitting ? 'Creating account…' : 'Create Password & Sign In'}</span>
                    </button>
                  </form>
                ) : step === 'reset' ? (
                  <form onSubmit={onSetNewPassword} className="space-y-4" noValidate>
                    <div role="status" className="login-notice login-notice--warn">
                      <Icon name="shield" className="mt-px h-4 w-4 shrink-0" />
                      <p>
                        <span className="font-semibold">Password reset required:</span> Your administrator has
                        asked you to choose a new password. Save it below, then sign in with it.
                      </p>
                    </div>

                    <div>
                      <label htmlFor="reset-password" className={LABEL_CLASS}>
                        New password
                      </label>
                      <div className="relative">
                        <input
                          id="reset-password"
                          ref={passwordRef}
                          type={showPassword ? 'text' : 'password'}
                          name="new-password"
                          autoComplete="new-password"
                          placeholder="Create a strong password"
                          value={password}
                          onChange={(event) => setPassword(event.target.value)}
                          disabled={submitting}
                          required
                          className={`${INPUT_CLASS} pr-12`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((visible) => !visible)}
                          className="login-input-action"
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          tabIndex={-1}
                        >
                          <Icon name={showPassword ? 'eyeOff' : 'eye'} className="h-4 w-4" />
                        </button>
                      </div>
                      <PasswordRules value={password} minLength={minLength} />
                    </div>

                    <div>
                      <label htmlFor="reset-confirm" className={LABEL_CLASS}>
                        Confirm new password
                      </label>
                      <div className="relative">
                        <input
                          id="reset-confirm"
                          type={showConfirmPassword ? 'text' : 'password'}
                          name="confirm-password"
                          autoComplete="new-password"
                          placeholder="Re-enter your new password"
                          value={confirmPassword}
                          onChange={(event) => setConfirmPassword(event.target.value)}
                          disabled={submitting}
                          required
                          className={`${INPUT_CLASS} pr-12`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowConfirmPassword((visible) => !visible)}
                          className="login-input-action"
                          aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                          tabIndex={-1}
                        >
                          <Icon name={showConfirmPassword ? 'eyeOff' : 'eye'} className="h-4 w-4" />
                        </button>
                      </div>
                      {confirmPassword && confirmPassword !== password ? (
                        <p className="login-inline-error">
                          <Icon name="alert" className="h-3.5 w-3.5 shrink-0" />
                          Passwords do not match.
                        </p>
                      ) : confirmPassword && confirmPassword === password ? (
                        <p className="login-inline-success">
                          <Icon name="check" className="h-3.5 w-3.5 shrink-0" />
                          Passwords match.
                        </p>
                      ) : null}
                    </div>

                    <button type="submit" disabled={submitting} className={SUBMIT_CLASS}>
                      {submitting ? <Spinner className="h-4 w-4" /> : <Icon name="shield" className="h-4 w-4" />}
                      <span>{submitting ? 'Saving…' : 'Save New Password'}</span>
                    </button>
                  </form>
                ) : null}
              </div>
            )}
          </div>

          {/* Dotted divider + the single OAuth option. Hidden on intermediate
              steps so the credential path stays unambiguous. */}
          {GOOGLE_AUTH_ENABLED && googleConfig?.enabled && step === 'email' ? (
            <div className="mt-5">
              <div className="flex items-center gap-3">
                <span className="login-divider-line" />
                <span className="login-divider-text">Or sign in with</span>
                <span className="login-divider-line" />
              </div>
              <div className="mt-4">
                <GoogleSignInButton
                  clientId={googleConfig.clientId}
                  onCredential={onGoogleCredential}
                  disabled={checking || submitting}
                  busy={googleBusy}
                />
              </div>
            </div>
          ) : null}

          <p className="login-footer">© 2026 TransitSync. All rights reserved.</p>
        </div>
      </main>

      {redirecting ? (
        <div className="login-redirect" role="status" aria-live="polite">
          <div className="login-redirect__panel">
            <div className="login-icon !h-10 !w-10 !rounded-xl">
              <Icon name="busBadge" className="h-5 w-5" />
            </div>
            <p className="login-redirect__title">You’re signed in</p>
            <p className="login-redirect__note">{progressLabel}</p>
            <div className="login-progress" aria-hidden="true">
              <span />
            </div>
          </div>
        </div>
      ) : null}
    </LoginFrame>
  );
}

/** Exported for the change-password page, which reuses the same rule display. */
export { PasswordRules };
