import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CalendarClock,
  CreditCard,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  MailCheck,
  ShieldAlert,
  ShieldCheck,
  UserRoundX,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Notice } from '@/components/ui/Notice';
import { deactivateAccount, verifyDeactivation } from '@/lib/auth';
import {
  changeLoginEmail,
  emailAvailable,
  reauthenticate,
  syncRestaurantEmail,
  updatePassword,
} from '@/lib/auth';
import { supabase } from '@/lib/supabase';

interface SettingRowProps {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
  danger?: boolean;
  onClick?: () => void;
  actionLabel?: string;
}

function SettingRow({ icon: Icon, title, description, danger = false, onClick, actionLabel }: SettingRowProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      className={`group flex w-full items-start gap-4 px-5 py-6 text-left transition-colors sm:gap-5 sm:px-6 ${
        onClick ? 'cursor-pointer hover:bg-cream-50/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-olive-600' : 'cursor-default'
      }`}
    >
      <div
        className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl ${
          danger ? 'bg-error-50 text-error-600' : 'bg-olive-50 text-olive-700'
        }`}
      >
        <Icon className="h-6 w-6" />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <h3 className={`text-base font-semibold ${danger ? 'text-error-700' : 'text-ink'}`}>{title}</h3>
          {actionLabel ? (
            <span className="inline-flex shrink-0 items-center rounded-xl border border-olive-700 px-3.5 py-2 text-xs font-semibold text-olive-700 transition-colors group-hover:bg-olive-50">
              {actionLabel}
            </span>
          ) : !onClick ? (
            <span
              className={`inline-flex shrink-0 items-center rounded-full px-3 py-1.5 text-xs font-medium ${
                danger ? 'bg-error-100/70 text-error-700' : 'bg-cream-100 text-ink-muted'
              }`}
            >
              Coming soon
            </span>
          ) : null}
        </div>
        <p className="mt-1.5 max-w-2xl break-words text-sm leading-relaxed text-ink-muted">{description}</p>
      </div>
    </button>
  );
}
type EmailStep = 'password' | 'new-email' | 'pending';
type PasswordFlowStep = 'password' | 'new' | 'done';
type DeactivateStep = 'confirm' | 'info' | 'done';

export function SettingsView() {
  const [currentEmail, setCurrentEmail] = useState('');
  const [emailStep, setEmailStep] = useState<EmailStep | null>(null);
  const [passwordStep, setPasswordStep] = useState<PasswordFlowStep | null>(null);
  const [deactivateStep, setDeactivateStep] = useState<DeactivateStep | null>(null);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      setCurrentEmail(data.user?.email ?? '');
    });
  }, []);

  function closeFlow() {
    setEmailStep(null);
    supabase.auth.getUser().then(({ data }) => {
      setCurrentEmail(data.user?.email ?? '');
    });
  }

  return (
    <div className="max-w-3xl space-y-8">
      <section className="space-y-3">
        <div>
          <h2 className="font-display text-xl font-semibold tracking-tight text-ink">Account settings</h2>
          <p className="mt-1 text-sm leading-relaxed text-ink-muted">
            Manage the sign-in details used to access your Virgo Portals host account.
          </p>
        </div>

        <div className="overflow-hidden rounded-2xl bg-white shadow-soft ring-1 ring-cream-200/80 divide-y divide-cream-200/80">
          {emailStep !== null ? (
            <EmailChangeFlow
              step={emailStep}
              currentEmail={currentEmail}
              onStep={setEmailStep}
              onBack={closeFlow}
            />
          ) : passwordStep !== null ? (
            <PasswordChangeFlow step={passwordStep} onStep={setPasswordStep} />
          ) : (
            <>
              <SettingRow
                icon={Mail}
                title="Login email"
                description={`Current login email: ${currentEmail || '…'}`}
                onClick={() => setEmailStep('password')}
                actionLabel="Change email"
              />
              <SettingRow
                icon={KeyRound}
                title="Reset password"
                description="Choose a new password for your Host account."
                onClick={() => setPasswordStep('password')}
                actionLabel="Change password"
              />
            </>
          )}
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-5 w-5 text-error-600" />
            <h2 className="font-display text-xl font-semibold tracking-tight text-error-700">Danger zone</h2>
          </div>
          <p className="mt-1 text-sm leading-relaxed text-ink-muted">
            Account actions that can affect your access to Virgo Portals.
          </p>
        </div>

        <div className="overflow-hidden rounded-2xl border border-error-200 bg-error-50/20 shadow-soft">
          {deactivateStep !== null ? (
            <DeactivationFlow step={deactivateStep} onStep={setDeactivateStep} />
          ) : (
            <SettingRow
              icon={UserRoundX}
              title="Deactivate account"
              description="Permanently stop using Virgo Portals for your restaurant. All menus are taken offline and your subscription is cancelled."
              danger
              onClick={() => setDeactivateStep('confirm')}
              actionLabel="Deactivate"
            />
          )}
        </div>
      </section>
    </div>
  );
}

interface EmailChangeFlowProps {
  step: EmailStep;
  currentEmail: string;
  onStep: (step: EmailStep) => void;
  onBack: () => void;
}

function EmailChangeFlow({ step, currentEmail, onStep, onBack }: EmailChangeFlowProps) {
  return (
    <div className="px-5 py-5 sm:px-6">
      <div className="flex items-start justify-between gap-3">
        <StepHeader step={step} currentEmail={currentEmail} />
        <Button variant="ghost" size="sm" type="button" onClick={onBack}>
          <ArrowLeft className="h-4 w-4" />
          Back
        </Button>
      </div>

      {step === 'password' ? <PasswordStep onVerified={() => onStep('new-email')} /> : null}
      {step === 'new-email' ? <NewEmailStep onSubmitted={() => onStep('pending')} /> : null}
      {step === 'pending' ? <PendingStep /> : null}
    </div>
  );
}

function StepHeader({ step, currentEmail }: { step: EmailStep; currentEmail: string }) {
  if (step === 'password') {
    return (
      <div>
        <h3 className="text-sm font-semibold text-ink">Confirm it&apos;s you</h3>
        <p className="mt-1 text-sm leading-relaxed text-ink-muted">
          Enter the current password for {currentEmail || 'your account'} to continue.
        </p>
      </div>
    );
  }
  if (step === 'new-email') {
    return (
      <div>
        <h3 className="text-sm font-semibold text-ink">New email address</h3>
        <p className="mt-1 text-sm leading-relaxed text-ink-muted">
          We&apos;ll send a confirmation link to this address. Your current email stays active until you
          confirm the change.
        </p>
      </div>
    );
  }
  return (
    <div>
      <h3 className="text-sm font-semibold text-ink">Check your new inbox</h3>
      <p className="mt-1 text-sm leading-relaxed text-ink-muted">
        A confirmation link has been sent to your new email address. The change completes once you confirm
        it.
      </p>
    </div>
  );
}

function PasswordStep({ onVerified }: { onVerified: () => void }) {
  const [password, setPassword] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password || checking) return;
    setChecking(true);
    setError(null);
    try {
      await reauthenticate(password);
      onVerified();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That password is not correct.');
    } finally {
      setChecking(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="mt-5 space-y-5">
      <Input
        type="password"
        autoComplete="current-password"
        placeholder="Current password"
        value={password}
        onChange={(event) => {
          setPassword(event.target.value);
          if (error) setError(null);
        }}
      />

      {error ? <Notice tone="error">{error}</Notice> : null}

      <Button type="submit" disabled={!password || checking}>
        {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
        {checking ? 'Checking…' : 'Continue'}
      </Button>
    </form>
  );
}

function NewEmailStep({ onSubmitted }: { onSubmitted: () => void }) {
  const [newEmail, setNewEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = newEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError('Enter a valid email address.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const available = await emailAvailable(email);
      if (!available) {
        setError('That email address is already in use by another account.');
        return;
      }
      await changeLoginEmail(email);
      onSubmitted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The email change could not be started.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="mt-5 space-y-5">
      <Input
        type="email"
        autoComplete="email"
        placeholder="name@restaurant.com"
        value={newEmail}
        onChange={(event) => {
          setNewEmail(event.target.value);
          if (error) setError(null);
        }}
      />

      {error ? <Notice tone="error">{error}</Notice> : null}

      <Button type="submit" disabled={!newEmail || submitting}>
        {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
        {submitting ? 'Sending…' : 'Send confirmation link'}
      </Button>
    </form>
  );
}

function PasswordChangeFlow({
  step,
  onStep,
}: {
  step: PasswordFlowStep;
  onStep: (step: PasswordFlowStep | null) => void;
}) {
  return (
    <div className="px-5 py-5 sm:px-6">
      <div className="flex items-start justify-between gap-3">
        <PasswordStepHeader step={step} />
        {step !== 'done' ? (
          <Button variant="ghost" size="sm" type="button" onClick={() => onStep(null)}>
            <ArrowLeft className="h-4 w-4" />
            Back
          </Button>
        ) : null}
      </div>

      {step === 'password' ? <PasswordStep onVerified={() => onStep('new')} /> : null}
      {step === 'new' ? <NewPasswordStep onSaved={() => onStep('done')} /> : null}
      {step === 'done' ? <PasswordDoneStep onBack={() => onStep(null)} /> : null}
    </div>
  );
}

function PasswordStepHeader({ step }: { step: PasswordFlowStep }) {
  if (step === 'password') {
    return (
      <div>
        <h3 className="text-sm font-semibold text-ink">Confirm it&apos;s you</h3>
        <p className="mt-1 text-sm leading-relaxed text-ink-muted">
          Enter your current password to continue.
        </p>
      </div>
    );
  }
  if (step === 'new') {
    return (
      <div>
        <h3 className="text-sm font-semibold text-ink">Choose a new password</h3>
        <p className="mt-1 text-sm leading-relaxed text-ink-muted">
          Pick something you have not used before. You stay signed in and the new password works right away.
        </p>
      </div>
    );
  }
  return (
    <div>
      <h3 className="text-sm font-semibold text-ink">Password updated</h3>
      <p className="mt-1 text-sm leading-relaxed text-ink-muted">
        Your new password is active. Use it the next time you sign in.
      </p>
    </div>
  );
}

function NewPasswordStep({ onSaved }: { onSaved: () => void }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    if (password.length < 8) {
      setError('Choose a password of at least 8 characters.');
      return;
    }
    if (password !== confirm) {
      setError('The two passwords do not match.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await updatePassword(password);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The password could not be updated. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="mt-5 space-y-5">
      <Input
        type="password"
        autoComplete="new-password"
        placeholder="New password (at least 8 characters)"
        value={password}
        onChange={(event) => {
          setPassword(event.target.value);
          if (error) setError(null);
        }}
      />
      <Input
        type="password"
        autoComplete="new-password"
        placeholder="Confirm new password"
        value={confirm}
        onChange={(event) => {
          setConfirm(event.target.value);
          if (error) setError(null);
        }}
      />

      {error ? <Notice tone="error">{error}</Notice> : null}

      <Button type="submit" disabled={!password || !confirm || saving}>
        {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
        {saving ? 'Saving…' : 'Save new password'}
      </Button>
    </form>
  );
}

function PasswordDoneStep({ onBack }: { onBack: () => void }) {
  return (
    <div className="mt-5 space-y-5">
      <Notice tone="success">
        <span className="flex items-start gap-2">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
          <span>Your password has been changed. You are still signed in.</span>
        </span>
      </Notice>
      <Button type="button" onClick={onBack}>
        Back to settings
      </Button>
    </div>
  );
}

function PendingStep() {
  const [pendingEmail, setPendingEmail] = useState('');

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      setPendingEmail(data.user?.new_email ?? '');
    });
    // The database sync is idempotent and attempted on every visit, so a
    // confirmed change that failed to sync earlier self-heals here.
    syncRestaurantEmail().catch(() => undefined);
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'USER_UPDATED') {
        supabase.auth.getUser().then(({ data: userData }) => {
          setPendingEmail(userData.user?.new_email ?? '');
        });
      }
    });
    return () => data.subscription.unsubscribe();
  }, []);

  return (
    <div className="mt-5 space-y-5">
      <Notice tone="info">
        <span className="flex items-start gap-2">
          <MailCheck className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Until you confirm{pendingEmail ? ` at ${pendingEmail}` : ''}, keep using your current email to
            sign in. If the link has expired, come back here and request a fresh one.
          </span>
        </span>
      </Notice>
    </div>
  );
}

/**
 * Host account deactivation. Step 1 verifies identity (password + Restaurant
 * ID, both checked server-side by the edge function). Step 2 is the full info
 * screen with a separate final confirmation. Step 3 reports the outcome —
 * including an honest warning when Stripe could not confirm the cancellation.
 */
function DeactivationFlow({
  step,
  onStep,
}: {
  step: DeactivateStep;
  onStep: (step: DeactivateStep | null) => void;
}) {
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState<{ subscriptionCanceled: boolean; notice: string | null } | null>(null);
  const [credentials, setCredentials] = useState<{ password: string; restaurantId: string }>({
    password: '',
    restaurantId: '',
  });

  function close() {
    onStep(null);
  }

  async function handleDeactivate() {
    if (working) return;
    setWorking(true);
    setDeactivateError(null);
    try {
      const outcome = await deactivateAccount(credentials.password, credentials.restaurantId);
      if (outcome.alreadyDeactivated) {
        setResult({ subscriptionCanceled: true, notice: null });
      } else {
        setResult({
          subscriptionCanceled: outcome.subscriptionCanceled !== false,
          notice: outcome.notice ?? null,
        });
      }
      onStep('done');
    } catch (err) {
      setDeactivateError(err instanceof Error ? err.message : 'The account could not be deactivated. Please try again.');
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="px-5 py-5 sm:px-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-error-700">
            {step === 'confirm' ? 'Deactivate your account' : step === 'info' ? 'Before you continue' : 'Account deactivated'}
          </h3>
          {step === 'confirm' ? (
            <p className="mt-1 text-sm leading-relaxed text-ink-muted">
              This is a serious action. Verify your identity to continue.
            </p>
          ) : null}
        </div>
        {step !== 'done' ? (
          <Button variant="ghost" size="sm" type="button" onClick={close}>
            <ArrowLeft className="h-4 w-4" />
            Back
          </Button>
        ) : null}
      </div>

      {step === 'confirm' ? (
        <DeactivateVerifyStep
          onError={setVerifyError}
          onVerified={(next) => {
            setCredentials(next);
            onStep('info');
          }}
        />
      ) : null}

      {verifyError ? <Notice tone="error" className="mt-4">{verifyError}</Notice> : null}

      {step === 'info' ? (
        <div className="mt-5 space-y-5">
          <div className="space-y-3 rounded-2xl bg-white p-5 ring-1 ring-cream-200">
            {[
              'You will no longer be able to sign in to your host account.',
              'Your QR menu portals will stop working for visitors immediately.',
              'All departments and events will be archived. Their menus and settings are preserved and can be restored if you reactivate.',
              'Your profile, order history, subscription and top-up history, and credits are all preserved.',
              'Your Stripe Connect details are kept — nothing is disconnected or deleted.',
              'Guest mobile numbers from past orders are preserved and belong to Virgo Portals.',
              'Dish image history is archived, not deleted.',
              'Your subscription is cancelled immediately. The paid period is not refunded. For a refund review, contact Admin.',
              'To reactivate your account later, contact Admin.',
            ].map((line) => (
              <p key={line} className="flex items-start gap-2.5 text-sm leading-relaxed text-ink-soft">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-error-500" />
                <span>{line}</span>
              </p>
            ))}
          </div>

          <Notice tone="info">
            <span className="flex items-start gap-2">
              <CalendarClock className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Tip: deactivate your departments and events yourself about a day before deactivating, so
                guests see the closure coming instead of an unavailable portal.
              </span>
            </span>
          </Notice>

          {deactivateError ? <Notice tone="error">{deactivateError}</Notice> : null}

          <div className="flex flex-col gap-3 sm:flex-row">
            <Button
              type="button"
              variant="ghost"
              onClick={close}
              disabled={working}
              className="sm:order-1"
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleDeactivate}
              disabled={working}
              className="sm:order-2"
            >
              {working ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserRoundX className="h-4 w-4" />}
              {working ? 'Deactivating…' : 'Deactivate my account'}
            </Button>
          </div>
        </div>
      ) : null}

      {step === 'done' && result ? (
        <div className="mt-5 space-y-5">
          {result.subscriptionCanceled ? (
            <Notice tone="success">
              <span className="flex items-start gap-2">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Your account has been deactivated. Your subscription has been cancelled and will not
                  renew.
                </span>
              </span>
            </Notice>
          ) : (
            <Notice tone="error">
              <span className="flex items-start gap-2">
                <CreditCard className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  {result.notice ??
                    'Your account is deactivated, but the subscription could not be cancelled automatically. Please contact Admin so billing can be stopped manually.'}
                </span>
              </span>
            </Notice>
          )}
          <p className="text-sm leading-relaxed text-ink-muted">
            You will now be signed out. To reactivate your account, please contact Admin.
          </p>
          <Button type="button" onClick={() => supabase.auth.signOut()}>
            <Lock className="h-4 w-4" />
            Sign out now
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function DeactivateVerifyStep({
  onVerified,
  onError,
}: {
  onVerified: (credentials: { password: string; restaurantId: string }) => void;
  onError: (message: string | null) => void;
}) {
  const [password, setPassword] = useState('');
  const [restaurantId, setRestaurantId] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password || !restaurantId || checking) return;
    setChecking(true);
    setError(null);
    onError(null);
    try {
      // Both factors are checked server-side before the info screen shows.
      await verifyDeactivation(password, restaurantId.trim());
      onVerified({ password, restaurantId: restaurantId.trim() });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'That password is not correct.';
      setError(message);
      onError(message);
    } finally {
      setChecking(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="mt-5 space-y-5">
      <Input
        type="password"
        autoComplete="current-password"
        placeholder="Current password"
        value={password}
        onChange={(event) => {
          setPassword(event.target.value);
          if (error) setError(null);
        }}
      />
      <Input
        type="text"
        placeholder="Restaurant ID (from your portal link)"
        value={restaurantId}
        onChange={(event) => {
          setRestaurantId(event.target.value);
          if (error) setError(null);
        }}
      />
      <p className="text-xs leading-relaxed text-ink-muted">
        Your Restaurant ID is the long code in your visitor portal link. It is checked server-side, and
        must match the account you are signed in to.
      </p>

      {error ? <Notice tone="error">{error}</Notice> : null}

      <Button type="submit" disabled={!password || !restaurantId || checking}>
        {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
        {checking ? 'Checking…' : 'Continue'}
      </Button>
    </form>
  );
}
