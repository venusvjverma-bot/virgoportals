import { supabase } from '@/lib/supabase';
import { callFunction } from '@/lib/functions';
import { adminWhoami } from '@/lib/adminApi';
import type { Session } from '@/types';

/**
 * Reads the persisted session, retrying briefly on a transient failure. A
 * momentary storage or network error must not be mistaken for "signed out",
 * which would drop a still-valid user back to the sign-in screen on an ordinary
 * page load or when returning with the Back button.
 */
async function readStoredSession() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { data, error } = await supabase.auth.getSession();
    if (!error) return data.session;
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return null;
}

/**
 * Role resolution is server-authoritative:
 * - `admin` is decided by the `admin_users` allowlist, checked by the admin-api
 *   edge function against the verified access token.
 * - `host` is decided by whether the signed-in account owns a restaurant row,
 *   which row level security only returns for the owner.
 * Neither can be set from the browser.
 */
export async function resolveSession(): Promise<Session | null> {
  const stored = await readStoredSession();
  const user = stored?.user;
  if (!user) return null;

  const email = user.email ?? '';

  const { data: owned } = await supabase
    .from('restaurants')
    .select('id, status')
    .eq('owner_id', user.id)
    .maybeSingle();

  // Raw status, not the visitor-facing mapping: a deactivated host must not be
  // coerced back into the normal host role by the display fallback.
  if (owned) {
    const status = (owned as { id: string; status: string | null }).status;
    return { userId: user.id, email, role: status === 'Deactivated' ? 'deactivated-host' : 'host' };
  }

  try {
    if (await adminWhoami()) {
      return { userId: user.id, email, role: 'admin' };
    }
  } catch {
    // A failure here must not grant admin.
  }

  return { userId: user.id, email, role: 'no-portal' };
}

export async function signIn(email: string, password: string): Promise<void> {
  const normalized = email.trim().toLowerCase();
  if (!normalized || !password) {
    throw new Error('Enter your email and password to continue.');
  }
  const { error } = await supabase.auth.signInWithPassword({
    email: normalized,
    password,
  });
  if (error) {
    throw new Error('That email or password is not correct.');
  }
}

/**
 * Marks this host's restaurant email record as synchronized with the verified
 * Auth email. Runs through a service-role edge function because the database
 * guard deliberately blocks hosts from editing this column. Safe to call
 * repeatedly — a missed sync self-heals on the next call.
 */
export async function syncRestaurantEmail(): Promise<void> {
  await callFunction('host-account', { action: 'completeEmailChange' });
}

/** True when no other account already uses the requested email address. */
export async function emailAvailable(email: string): Promise<boolean> {
  const result = await callFunction<{ available: boolean }>('host-account', {
    action: 'checkEmailAvailable',
    email,
  });
  return result.available === true;
}

export async function signOut(): Promise<void> {
  await supabase.auth.signOut();
}

/**
 * Always resolves without revealing whether the address has an account, so the
 * caller cannot use this screen to enumerate users.
 */
export async function sendPasswordReset(email: string): Promise<void> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) {
    throw new Error('Enter your email address first.');
  }
  await supabase.auth.resetPasswordForEmail(normalized, {
    redirectTo: `${window.location.origin}${window.location.pathname}`,
  });
}

/**
 * A bounded wait, so a request that never settles surfaces a clear message
 * instead of leaving the "Saving…" state on screen forever.
 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('That took too long. Check your connection and try again.')),
      ms
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function updatePassword(password: string): Promise<void> {
  const { error } = await withTimeout(
    supabase.auth.updateUser({ password }),
    15000
  );
  if (error) throw new Error(error.message);
}

export async function reauthenticate(password: string): Promise<void> {
  const { data: userData } = await supabase.auth.getUser();
  const email = userData.user?.email;
  if (!email) throw new Error('You are signed out. Please sign in again.');
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw new Error('That password is not correct.');
}

export interface DeactivationResult {
  ok: boolean;
  alreadyDeactivated?: boolean;
  subscriptionCanceled?: boolean;
  notice?: string | null;
}

/**
 * Pre-flight check for the deactivation flow: password and Restaurant ID are
 * both verified server-side before the final confirmation screen is shown.
 * The full check runs again inside deactivateAccount, immediately before the
 * database change.
 */
export async function verifyDeactivation(password: string, restaurantId: string): Promise<void> {
  await callFunction('host-account', {
    action: 'verifyDeactivation',
    password,
    restaurantId,
  });
}

/**
 * Host self-deactivation. Every check — password, Restaurant ID, outstanding
 * orders — runs server-side; the browser only collects the inputs. The result
 * reports subscription cancellation honestly: `subscriptionCanceled: false`
 * means Stripe did not confirm and Admin must handle billing manually.
 */
export async function deactivateAccount(password: string, restaurantId: string): Promise<DeactivationResult> {
  return callFunction<DeactivationResult>('host-account', {
    action: 'deactivateAccount',
    password,
    restaurantId,
  });
}

/**
 * Starts the login email change. Supabase sends a confirmation link to the NEW
 * email only; the old address stays the active login until it is confirmed.
 */
export async function changeLoginEmail(newEmail: string): Promise<void> {
  const { error } = await withTimeout(
    supabase.auth.updateUser({ email: newEmail.trim().toLowerCase() }),
    15000
  );
  if (error) {
    if (error.message === 'AuthApiError' || (error as { code?: string }).code === 'email_address_invalid') {
      throw new Error('That email address was not accepted. Try a different address.');
    }
    throw new Error('The email change could not be started. Please try again.');
  }
}

/** True when the current URL carries a Supabase recovery redirect. */
export function readRecoveryState(): 'recovery' | 'error' | null {
  const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
  if (!hash) return null;
  const params = new URLSearchParams(hash);
  if (params.get('type') === 'recovery' || params.get('error_code') === 'otp_expired') {
    return params.get('error') ? 'error' : 'recovery';
  }
  if (params.get('error_code')) return 'error';
  return null;
}

export function clearRecoveryHash(): void {
  const url = `${window.location.origin}${window.location.pathname}${window.location.search}`;
  window.history.replaceState({}, '', url);
}

export function onAuthChange(callback: (session: Session | null) => void): () => void {
  const { data } = supabase.auth.onAuthStateChange((_event, session) => {
    (async () => {
      if (!session) {
        callback(null);
        return;
      }
      callback(await resolveSession());
    })();
  });
  return () => data.subscription.unsubscribe();
}
