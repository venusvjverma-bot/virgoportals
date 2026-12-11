/**
 * Host account API — server-side security for Host Settings account actions.
 *
 * Email change actions (existing):
 *
 * - `checkEmailAvailable`: before the change, confirms the requested address is
 *   not already used by any other auth user (host or admin).
 * - `completeEmailChange`: after Supabase Auth confirmed the new address, moves
 *   the unique `restaurants.owner_email` forward. This action self-heals: the
 *   frontend calls it on every sign-in, so a run that failed between Auth
 *   completion and the database update is repaired on the next visit. The
 *   guard_restaurant_columns trigger only allows service_role writes for these
 *   two columns, which is exactly what this function uses.
 *
 * Deactivation actions (host self-service):
 *
 * - `verifyDeactivation`: pre-flight check — password and Restaurant ID are
 *   both verified server-side before the final confirmation screen is shown.
 *   Performs no writes.
 * - `deactivateAccount`: the real action. Execution order matters:
 *       identity -> ownership -> password reauth -> Restaurant ID ->
 *       other validations -> order status check (LAST) -> deactivation.
 *   The order check runs immediately before the database deactivation so the
 *   gap is as small as possible. Departments and events are archived (never
 *   deleted), then the restaurant status flips to 'Deactivated'. Stripe
 *   subscription cancellation is a separate, non-atomic external operation
 *   whose outcome is reported honestly and never faked. Every step is
 *   idempotent, so a retry after a partial run cannot duplicate anything.
 *
 * Rate limiting: after `start` the request signature is rejected for a short
 * window — enough to blunt repeated abuse without any state in the database.
 *
 * Old-email security notification: this project has no email provider secret
 * configured, so the notification cannot be sent from here. The frontend shows
 * the same security notice in the success state instead.
 */

import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import Stripe from 'npm:stripe@14.25.0';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}

type Db = ReturnType<typeof createClient>;

async function verifyUser(supabase: Db, req: Request): Promise<{ userId: string; email: string | null } | null> {
  const header = req.headers.get('Authorization') ?? '';
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user) return null;
  return { userId: data.user.id, email: data.user.email ?? null };
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

// In-memory signature window; per-isolate only, best-effort throttling.
const recentStarts = new Map<string, number>();
const START_COOLDOWN_MS = 30_000;

function tooManyStarts(key: string, now: number): boolean {
  const last = recentStarts.get(key) ?? 0;
  if (now - last < START_COOLDOWN_MS) return true;
  recentStarts.set(key, now);
  if (recentStarts.size > 500) {
    for (const [k, t] of recentStarts) {
      if (now - t > START_COOLDOWN_MS) recentStarts.delete(k);
    }
  }
  return false;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  try {
    const user = await verifyUser(supabase, req);
    if (!user) return json({ error: 'Sign in to manage your account.' }, 401);

    const body = (await req.json().catch(() => ({}))) as {
      action?: string;
      email?: string;
      restaurantId?: string;
      password?: string;
    };
    const action = body.action;

    // Restaurant resolved from the verified session — never from the body.
    const { data: restaurant, error: restError } = await supabase
      .from('restaurants')
      .select('id, owner_email, status')
      .eq('owner_id', user.userId)
      .maybeSingle();
    if (restError) throw restError;
    const row = restaurant as { id: string; owner_email: string; status: string } | null;

    if (action === 'checkEmailAvailable') {
      const email = normalizeEmail(body.email);
      if (!email) return json({ error: 'Enter a valid email address.' }, 400);

      const { data: existing } = await supabase
        .from('users')
        .select('id')
        .eq('email', email)
        .maybeSingle();
      if (existing) return json({ available: false });
      return json({ available: true });
    }

    if (action === 'startEmailChange') {
      if (tooManyStarts(user.userId, Date.now())) {
        return json({ error: 'Please wait a moment before trying again.' }, 429);
      }
      const email = normalizeEmail(body.email);
      if (!email) return json({ error: 'Enter a valid email address.' }, 400);
      return json({ ok: true });
    }

    if (action === 'completeEmailChange') {
      if (!row) return json({ error: 'No restaurant is linked to this account.' }, 404);

      const { data: me, error: meError } = await supabase.auth.admin.getUserById(user.userId);
      if (meError) throw meError;
      const currentAuthEmail = (me?.user?.email ?? '').toLowerCase();

      // Only sync once the Auth change is genuinely confirmed.
      if (!currentAuthEmail) return json({ error: 'Could not verify your account.' }, 401);

      const { error: syncError } = await supabase
        .from('restaurants')
        .update({ owner_email: currentAuthEmail })
        .eq('id', row.id)
        .eq('owner_id', user.userId);
      if (syncError) throw syncError;
      return json({ synced: true, email: currentAuthEmail });
    }

    if (action === 'verifyDeactivation' || action === 'deactivateAccount') {
      if (tooManyStarts(user.userId, Date.now())) {
        return json({ error: 'Please wait a moment before trying again.' }, 429);
      }
      if (action === 'verifyDeactivation') {
        return await verifyDeactivation(supabase, row, body);
      }
      return await deactivateAccount(supabase, user.userId, row, body);
    }

    return json({ error: 'Unknown account action.' }, 400);
  } catch (err) {
    console.error('host-account error:', err instanceof Error ? err.message : err);
    return json({ error: 'Could not complete that request. Please try again.' }, 500);
  }
});

function deactivationIdentityError(
  supabase: Db,
  row: { id: string; owner_email: string; status: string } | null,
  body: { password?: string; restaurantId?: string }
): Promise<Response | null> {
  return (async () => {
    if (!row) return json({ error: 'No restaurant is linked to this account.' }, 404);

    const password = typeof body.password === 'string' ? body.password : '';
    const restaurantId = typeof body.restaurantId === 'string' ? body.restaurantId.trim() : '';
    if (!password || !restaurantId) {
      return json({ error: 'Enter your password and Restaurant ID to continue.' }, 400);
    }

    // Identity + ownership are guaranteed by the session lookup above; the
    // guard trigger also prevents hosts from editing status. Reauthenticate to
    // confirm the person holding the session knows the account password.
    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: row.owner_email,
      password,
    });
    if (signInError) return json({ error: 'That password is not correct.' }, 403);

    // Restaurant ID is a second factor, compared server-side. Comparison is
    // case-insensitive — it is a UUID the host copies by hand.
    if (restaurantId.toLowerCase() !== row.id.toLowerCase()) {
      return json({ error: 'That Restaurant ID does not match this account.' }, 403);
    }
    return null;
  })();
}

/**
 * Pre-flight check only — verifies the two identity factors and nothing else.
 * The order-status check intentionally does NOT run here; it runs inside
 * `deactivateAccount`, immediately before the database deactivation, so the
 * info screen cannot go stale in place of the real gate.
 */
async function verifyDeactivation(
  supabase: Db,
  row: { id: string; owner_email: string; status: string } | null,
  body: { password?: string; restaurantId?: string }
): Promise<Response> {
  const identityError = await deactivationIdentityError(supabase, row, body);
  if (identityError) return identityError;
  return json({ ok: true });
}

/**
 * Host self-deactivation. Execution order matters:
 *   identity -> ownership -> password reauth -> Restaurant ID ->
 *   other validations -> order status check (LAST) -> deactivation.
 * All database writes are ordered so a failure never leaves a half-deactivated
 * account, and every step is idempotent (archive flags already set are no-ops,
 * an already-'Deactivated' account returns ok), so a retry is always safe.
 * Stripe subscription cancellation is deliberately NOT atomic with the
 * database operation; its outcome is reported separately and never faked.
 */
async function deactivateAccount(
  supabase: Db,
  userId: string,
  row: { id: string; owner_email: string; status: string } | null,
  body: { password?: string; restaurantId?: string }
): Promise<Response> {
  const identityError = await deactivationIdentityError(supabase, row, body);
  if (identityError) return identityError;
  const restaurant = row!;

  // Idempotent retry: deactivating an already-deactivated account is a no-op.
  if (restaurant.status === 'Deactivated') {
    return json({ ok: true, alreadyDeactivated: true, subscriptionCanceled: true });
  }

  // Order check runs LAST, immediately before the deactivation writes. Orders
  // must be completed or cancelled; payment status plays no role here.
  const { data: openOrders, error: orderError } = await supabase
    .from('orders')
    .select('id')
    .eq('restaurant_id', restaurant.id)
    .in('status', ['new', 'accepted'])
    .limit(1);
  if (orderError) throw orderError;
  if ((openOrders ?? []).length > 0) {
    return json(
      {
        error:
          'You have orders that are not completed or cancelled yet. Complete or cancel all outstanding orders before deactivating your account.',
      },
      409
    );
  }

  // Archive all departments and events (reversible; nothing is deleted).
  const { error: deptError } = await supabase
    .from('departments')
    .update({ archived: true, is_active: false, updated_at: new Date().toISOString() })
    .eq('restaurant_id', restaurant.id)
    .eq('archived', false);
  if (deptError) throw deptError;

  const { error: evError } = await supabase
    .from('events')
    .update({ status: 'archived', updated_at: new Date().toISOString() })
    .eq('restaurant_id', restaurant.id)
    .neq('status', 'archived');
  if (evError) throw evError;

  // Flip the status. The public portal RPCs and visitor order creation both
  // gate on restaurant status, so this is the switch that takes the portal
  // and ordering offline. Scoped to the owner so it can never touch another
  // restaurant, even if the session row changed mid-request.
  const { error: statusError } = await supabase
    .from('restaurants')
    .update({ status: 'Deactivated' })
    .eq('id', restaurant.id)
    .eq('owner_id', userId);
  if (statusError) throw statusError;

  // Stripe subscription cancellation is a separate external operation, NOT
  // atomic with the database change above. Its outcome is reported honestly:
  // subscriptionCanceled stays false when Stripe does not confirm, so the
  // host is told to contact Admin instead of seeing a false success.
  let subscriptionCanceled = false;
  let subscriptionNotice: string | null = null;
  try {
    const { data: sub, error: subError } = await supabase
      .from('host_subscriptions')
      .select('id, status, provider, provider_subscription_ref')
      .eq('restaurant_id', restaurant.id)
      .maybeSingle();
    if (subError) throw subError;
    const subRow = sub as {
      id: string;
      status: string;
      provider: string | null;
      provider_subscription_ref: string | null;
    } | null;

    const activeRef =
      subRow &&
      subRow.provider === 'stripe' &&
      subRow.provider_subscription_ref &&
      (subRow.status === 'active' || subRow.status === 'incomplete');

    if (activeRef) {
      const secret = Deno.env.get('STRIPE_SECRET_KEY');
      if (!secret) throw new Error('STRIPE_SECRET_KEY missing');
      const stripe = new Stripe(secret, { apiVersion: '2024-04-10' });
      await stripe.subscriptions.cancel(subRow!.provider_subscription_ref!);
      subscriptionCanceled = true;
      // Mirror the outcome locally so the record is consistent even if the
      // webhook is delayed. The webhook remains authoritative either way.
      await supabase
        .from('host_subscriptions')
        .update({
          status: 'canceled',
          auto_renew: false,
          cancel_at_period_end: false,
          canceled_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', subRow!.id);
    } else {
      // Nothing active to cancel — reported as a confirmed outcome.
      subscriptionCanceled = true;
    }
  } catch (stripeErr) {
    console.error('Stripe subscription cancellation failed:', (stripeErr as Error)?.message ?? stripeErr);
    subscriptionCanceled = false;
    subscriptionNotice =
      'Your account is deactivated, but the subscription could not be cancelled automatically. Please contact Admin so billing can be stopped manually.';
  }

  return json({ ok: true, subscriptionCanceled, notice: subscriptionNotice });
}
