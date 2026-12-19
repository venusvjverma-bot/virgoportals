import { useEffect, useRef, useState, lazy, Suspense, Component, type ReactNode } from 'react';
import { Loader2, UserRoundX } from 'lucide-react';
import { AdminDashboard } from '@/components/admin/AdminDashboard';
import { HostDashboard } from '@/components/host/HostDashboard';
import { HostHome } from '@/components/HostHome';
import { ForgotPasswordPage } from '@/components/ForgotPasswordPage';
import { HostSignupPage } from '@/components/HostSignupPage';
import { LoginPage } from '@/components/LoginPage';
import { LoginSuccessOverlay } from '@/components/LoginSuccessOverlay';
import { AnimatePresence, motion } from 'motion/react';
import { ResetPasswordPage } from '@/components/ResetPasswordPage';
import { VisitorPage } from '@/components/VisitorPage';

const PresentationPage = lazy(() =>
  import('@/components/presentation/PresentationPage').then((m) => ({ default: m.PresentationPage })),
);
import {
  clearRecoveryHash,
  onAuthChange,
  readRecoveryState,
  resolveSession,
  signIn,
  syncRestaurantEmail,
  signOut,
} from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { readPortalIdFromUrl, readVisitorParamsFromUrl } from '@/lib/links';
import type { Session } from '@/types';

type RecoveryState = 'recovery' | 'error' | null;

/**
 * App-level safety net: a render error inside any screen (e.g. the 3D viewer on a
 * device with flaky WebGL) must degrade to a message, never unmount the whole app
 * into a blank page.
 */
class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error('Screen failed to render:', error);
  }
  render() {
    if (this.state.failed) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-cream-100 px-6 text-center">
          <p className="max-w-sm text-sm text-ink-soft">
            Something went wrong while showing this page. Please go back and try again.
          </p>
          <button
            onClick={() => window.location.reload()}
            className="rounded-full bg-olive-700 px-5 py-2 text-sm font-semibold text-white shadow-soft transition-colors hover:bg-olive-800"
          >
            Reload
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

/**
 * Shown instead of any host screen once the restaurant's status is
 * 'Deactivated'. Mid-session: the next token refresh re-resolves the session
 * and lands the host here.
 */
function DeactivatedScreen({ onLogout }: { onLogout: () => void }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-cream-100 px-6 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-error-50 text-error-600">
        <UserRoundX className="h-7 w-7" />
      </span>
      <h1 className="mt-4 font-display text-xl font-semibold tracking-tight text-ink">Account deactivated</h1>
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-ink-soft">
        Your account is deactivated. Please contact Admin for more information.
      </p>
      <button
        onClick={onLogout}
        className="mt-6 rounded-full bg-olive-700 px-5 py-2 text-sm font-semibold text-white shadow-soft transition-colors hover:bg-olive-800"
      >
        Sign out
      </button>
    </div>
  );
}

function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [recovery, setRecovery] = useState<RecoveryState>(() => readRecoveryState());
  const [showForgot, setShowForgot] = useState(
    () => (window.history.state as { screen?: string } | null)?.screen === 'forgot',
  );
  const [showSignup, setShowSignup] = useState(
    () => (window.history.state as { screen?: string } | null)?.screen === 'signup',
  );
  const [showPresentation, setShowPresentation] = useState(
    () => (window.history.state as { screen?: string } | null)?.screen === 'presentation',
  );
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);
  const [showWelcome, setShowWelcome] = useState(false);
  const [loginNotice, setLoginNotice] = useState<string | null>(null);
  const [portalId] = useState<string | null>(() => readPortalIdFromUrl());
  const [resourceParams] = useState(() => readVisitorParamsFromUrl());
  const signedOutRef = useRef(false);
  // True only between a manual sign-in submit and its session arriving, so
  // the welcome overlay plays on fresh logins, never on session restore.
  const freshLoginRef = useRef(false);

  useEffect(() => {
    let active = true;

    (async () => {
      try {
        const next = await resolveSession();
        if (active) setSession(next);
      } catch {
        if (active) setSession(null);
      } finally {
        if (active) setReady(true);
      }
    })();

    // A reset link lands on this page with a recovery token in the URL. The
    // client exchanges it for a short-lived session and raises this event, which
    // is what switches the screen to "choose a new password".
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY' && active) setRecovery('recovery');
    });

    const unsubscribe = onAuthChange((next) => {
      if (!active || signedOutRef.current) return;
      setSession(next);
      setReady(true);
      if (next && freshLoginRef.current) {
        freshLoginRef.current = false;
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if ((next.role === 'admin' || next.role === 'host') && !reduceMotion) {
          setShowWelcome(true);
        }
      }
    });

    // Sync React navigation state with browser back/forward. When the user
    // presses Back or Forward, read which screen that history entry represents
    // and update showSignup/showForgot accordingly.
    function handlePopState(event: PopStateEvent) {
      const screen = (event.state as { screen?: string } | null)?.screen;
      setShowSignup(screen === 'signup');
      setShowForgot(screen === 'forgot');
      setShowPresentation(screen === 'presentation');
    }
    window.addEventListener('popstate', handlePopState);

    return () => {
      active = false;
      unsubscribe();
      data.subscription.unsubscribe();
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  // Replace the current history entry once authenticated so pressing Back does
  // not resurrect a stale login/signup/forgot screen over the dashboard.
  useEffect(() => {
    if (session) {
      window.history.replaceState({ screen: 'authed' }, '');
    }
  }, [session]);

  // Keep the restaurant register's owner_email in step with the verified
  // login email. A confirmed email change otherwise only syncs if the host
  // revisits the email-change screen, leaving admin showing the old address.
  // Background and best-effort: failure never blocks the dashboard and the
  // next login retries.
  const emailSyncedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!session || session.role !== 'host') return;
    if (emailSyncedForRef.current === session.email) return;
    emailSyncedForRef.current = session.email;
    syncRestaurantEmail().catch(() => {
      emailSyncedForRef.current = null;
    });
  }, [session]);

  // Dismiss the welcome overlay once the check has drawn and been seen;
  // AnimatePresence plays the exit while the dashboard finishes revealing.
  useEffect(() => {
    if (!showWelcome) return;
    const timer = window.setTimeout(() => setShowWelcome(false), 950);
    return () => window.clearTimeout(timer);
  }, [showWelcome]);

  function goToPresentation() {
    window.history.pushState({ screen: 'presentation' }, '');
    setShowPresentation(true);
    setLoginError(null);
    setLoginNotice(null);
  }

  function backFromPresentation() {
    window.history.back();
  }

  function goToSignup() {
    window.history.pushState({ screen: 'signup' }, '');
    setShowPresentation(false);
    setShowSignup(true);
    setShowForgot(false);
    setLoginError(null);
    setLoginNotice(null);
  }

  function goToForgot() {
    window.history.pushState({ screen: 'forgot' }, '');
    setShowForgot(true);
    setShowSignup(false);
    setLoginError(null);
    setLoginNotice(null);
  }

  function backToLogin() {
    window.history.back();
  }

  async function handleLogin(email: string, password: string) {
    if (loginBusy) return;
    signedOutRef.current = false;
    freshLoginRef.current = true;
    setLoginBusy(true);
    try {
      await signIn(email, password);
      setLoginError(null);
      setLoginNotice(null);
      // Busy stays on: the session swap unmounts the login screen, and
      // resetting here could flash the idle button before it does.
    } catch (error) {
      freshLoginRef.current = false;
      setLoginBusy(false);
      setLoginError(error instanceof Error ? error.message : 'Unable to sign in.');
    }
  }

  async function handleLogout() {
    signedOutRef.current = true;
    freshLoginRef.current = false;
    setShowWelcome(false);
    setLoginBusy(false);
    setSession(null);
    setLoginError(null);
    setLoginNotice(null);
    setShowForgot(false);
    setShowSignup(false);
    window.history.replaceState({ screen: 'login' }, '');
    await signOut();
  }

  function leaveRecovery(notice: string | null) {
    clearRecoveryHash();
    setRecovery(null);
    setSession(null);
    setLoginNotice(notice);
    setLoginError(null);
    setShowForgot(false);
    setShowSignup(false);
    window.history.replaceState({ screen: 'login' }, '');
  }

  async function finishRecovery() {
    // The recovery link leaves the browser holding a short-lived session. Ending
    // it means the new password must actually be used, and keeps the message on
    // the sign-in screen truthful.
    await signOut();
    leaveRecovery('Your password was updated. Sign in with your new password.');
  }

  return (
    <AppErrorBoundary>
      {resourceParams ? (
        <VisitorPage resourceId={resourceParams.resourceId} resourceType={resourceParams.resourceType} />
      ) : portalId ? (
        <VisitorPage portalId={portalId} />
      ) : recovery ? (
        <ResetPasswordPage
          expired={recovery === 'error'}
          onDone={finishRecovery}
          onCancel={() => leaveRecovery(null)}
        />
      ) : !ready ? (
        <div className="flex min-h-screen items-center justify-center bg-cream-100">
          <div className="flex items-center gap-3 text-sm text-ink-muted">
            <Loader2 className="h-5 w-5 animate-spin text-olive-600" />
            Loading…
          </div>
        </div>
      ) : !session ? (
        showPresentation ? (
          <Suspense
            fallback={
              <div className="flex min-h-screen items-center justify-center bg-cream-100">
                <div className="flex items-center gap-3 text-sm text-ink-muted">
                  <Loader2 className="h-5 w-5 animate-spin text-olive-600" />
                  Loading…
                </div>
              </div>
            }
          >
            <PresentationPage onBack={backFromPresentation} onBecomeHost={goToSignup} />
          </Suspense>
        ) : showSignup ? (
          <HostSignupPage onBack={backToLogin} />
        ) : showForgot ? (
          <ForgotPasswordPage onBack={backToLogin} />
        ) : (
          <LoginPage
            busy={loginBusy}
            onSubmit={handleLogin}
            error={loginError}
            notice={loginNotice}
            clearError={() => {
              setLoginError(null);
              setLoginNotice(null);
            }}
            onForgotPassword={goToForgot}
            onBecomeHost={goToSignup}
            onOpenPresentation={goToPresentation}
          />
        )
      ) : session.role === 'admin' ? (
        <motion.div
          initial={showWelcome ? { opacity: 0, y: 16 } : false}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.55, delay: showWelcome ? 0.5 : 0, ease: [0.22, 1, 0.36, 1] }}
        >
          <AdminDashboard onLogout={handleLogout} />
        </motion.div>
      ) : session.role === 'host' ? (
        <motion.div
          initial={showWelcome ? { opacity: 0, y: 16 } : false}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.55, delay: showWelcome ? 0.5 : 0, ease: [0.22, 1, 0.36, 1] }}
        >
          <HostDashboard onLogout={handleLogout} />
        </motion.div>
      ) : session.role === 'deactivated-host' ? (
        <DeactivatedScreen onLogout={handleLogout} />
      ) : (
        <HostHome email={session.email} onLogout={handleLogout} />
      )}
      <AnimatePresence>
        {showWelcome ? <LoginSuccessOverlay key="welcome" /> : null}
      </AnimatePresence>
    </AppErrorBoundary>
  );
}

export default App;
