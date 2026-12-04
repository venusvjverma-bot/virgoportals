/**
 * Connect Gateway — Stripe Accounts v2 recipient onboarding (Module 2).
 *
 * One dedicated Stripe connected account per restaurant, created through the
 * Accounts v2 API with the Recipient configuration and Express dashboard, then
 * onboarded via a Stripe-hosted v2 Account Link. Status snapshots are stored in
 * restaurant_stripe_accounts (Module 1); hosts can read their own row but only
 * this function (service role) writes it.
 *
 * Isolation: this function deliberately does NOT share code with
 * subscription-api and never touches subscription/top-up tables or logic.
 * The classic v1 "type: express" flow is not used — Recipient configuration
 * exists only on Accounts v2.
 *
 * Retry safety: account creation carries a STABLE Stripe idempotency key
 * derived from the restaurant id ("connect-recipient-<restaurant_id>"). Two
 * concurrent requests therefore both resolve to the SAME Stripe account (Stripe
 * serialises identical keys and replays the first response), and a retry after
 * a Stripe success followed by a database failure recovers that same account
 * instead of creating another one. The database unique constraint on
 * restaurant_id is the second layer: a losing insert adopts the winning row.
 * (Stripe replays idempotency keys for 24h; beyond that the mapping-row check
 * covers reuse, since the row exists whenever a previous attempt completed.)
 *
 * Secrets used (never exposed to the frontend):
 * - STRIPE_SECRET_KEY (shared with subscription-api, read-only here)
 * - STRIPE_CONNECT_API_VERSION (optional override of the v2 Stripe-Version)
 */

import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}

type Db = ReturnType<typeof createClient>;

// ── Stripe Accounts v2 (raw HTTP — the pinned v1 SDK has no v2 surface) ─────

function stripeV2Version(): string {
  // v2 endpoints require a v2 Stripe-Version header, distinct from the v1
  // '2024-04-10' pin used by subscription-api. Overridable per environment.
  return Deno.env.get('STRIPE_CONNECT_API_VERSION') ?? '2026-10-28.preview';
}

class StripeError extends Error {
  readonly detail: string;
  constructor(detail: string) {
    super('Payment provider request failed.');
    this.detail = detail;
  }
}

async function stripeV2Request(
  path: string,
  body: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<Record<string, unknown>> {
  const key = Deno.env.get('STRIPE_SECRET_KEY');
  if (!key) throw new Error('Stripe is not configured.');
  const response = await fetch(`https://api.stripe.com${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Stripe-Version': stripeV2Version(),
      'Content-Type': 'application/json',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    const err = (data?.error ?? {}) as { message?: string; code?: string };
    throw new StripeError(`${res_status(response.status)} ${err.code ?? ''} ${err.message ?? 'unknown error'}`.trim());
  }
  return data ?? {};
}

function res_status(status: number): string {
  return `HTTP ${status}`;
}

// ── Auth + ownership ────────────────────────────────────────────────────────

async function verifyUser(supabase: Db, req: Request): Promise<{ userId: string; email: string | null } | null> {
  const header = req.headers.get('Authorization') ?? '';
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user) return null;
  return { userId: data.user.id, email: data.user.email ?? null };
}

// ── Status synchronisation (kept identical to connect-webhook) ──────────────
// The manual refresh and the webhook must derive status from the SAME fields
// with the SAME rules, so they can never produce conflicting statuses.
// Mapping rules (in order):
//   1. past_due non-empty OR disabled_reasons non-empty OR disabled_reason →
//      'action_required'
//   2. transfers capability 'active' AND no pending requirement arrays →
//      'connected'
//   3. transfers capability 'pending' OR currently_due non-empty →
//      'pending_verification'
//   4. transfers capability 'restricted'/'unsupported'/'rejected' →
//      'action_required'
//   5. otherwise → null (leave the stored status untouched; never guess)

interface DerivedStatus {
  status: string | null;
  payoutsEnabled: boolean | null;
  disabledReason: string | null;
  requirements: Record<string, unknown>;
}

function readArray(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String) : [];
}

function deriveStatus(account: Record<string, unknown>): DerivedStatus {
  const config = (account.configuration ?? {}) as Record<string, unknown>;
  const recipient = (config.recipient ?? {}) as Record<string, unknown>;
  const capabilities = (recipient.capabilities ?? {}) as Record<string, unknown>;
  const balance = (capabilities.stripe_balance ?? {}) as Record<string, unknown>;
  const transfers = (balance.stripe_transfers ?? {}) as Record<string, unknown>;
  const capStatus = typeof transfers.status === 'string' ? transfers.status : null;
  const payouts = (balance.payouts ?? {}) as Record<string, unknown>;
  const payoutsStatus = typeof payouts.status === 'string' ? payouts.status : null;

  const reqs = (recipient.requirements ?? {}) as Record<string, unknown>;
  const currentlyDue = readArray(reqs.currently_due);
  const pastDue = readArray(reqs.past_due);
  const disabledReasons = readArray(reqs.disabled_reasons);
  const disabledReason =
    typeof account.disabled_reason === 'string'
      ? account.disabled_reason
      : disabledReasons.length > 0
        ? disabledReasons.join(', ')
        : null;

  const requirements: Record<string, unknown> = { capability_status: capStatus };
  if (payoutsStatus !== null) requirements.payouts_status = payoutsStatus;
  if (Array.isArray(reqs.currently_due)) requirements.currently_due = currentlyDue;
  if (Array.isArray(reqs.past_due)) requirements.past_due = pastDue;
  if (Array.isArray(reqs.disabled_reasons)) requirements.disabled_reasons = disabledReasons;

  let status: string | null = null;
  if (pastDue.length > 0 || disabledReasons.length > 0 || disabledReason) {
    status = 'action_required';
  } else if (currentlyDue.length > 0 || capStatus === 'pending') {
    status = 'pending_verification';
  } else if (capStatus === 'active') {
    status = 'connected';
  } else if (capStatus === 'restricted' || capStatus === 'unsupported' || capStatus === 'rejected') {
    status = 'action_required';
  }

  // Payouts follow the dedicated payouts capability; null when Stripe does not
  // report one (preserving the existing stored value semantics).
  const payoutsEnabled =
    payoutsStatus === 'active' ? true : payoutsStatus === null ? null : false;
  return { status, payoutsEnabled, disabledReason, requirements };
}

/** GET a connected account; null when Stripe does not know the id (404). */
async function fetchStripeAccount(accountId: string): Promise<Record<string, unknown> | null> {
  const key = Deno.env.get('STRIPE_SECRET_KEY');
  if (!key) throw new Error('Stripe is not configured.');
  // Accounts v2 omits configuration.* and requirements unless requested via the
  // include parameter — without it the derivation would see no capabilities and
  // never leave the stored status.
  const response = await fetch(
    `https://api.stripe.com/v2/core/accounts/${accountId}?include[0]=configuration.recipient&include[1]=requirements`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': stripeV2Version() },
    },
  );
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new StripeError(`HTTP ${response.status} retrieving account status.`);
  }
  return (await response.json()) as Record<string, unknown>;
}

interface SyncResult {
  status: string;
  payoutsEnabled: boolean | null;
  updatedAt: string | null;
}

/** Fetches the account from Stripe and persists the verified snapshot. */
async function syncMappingRow(
  supabase: Db,
  restaurantId: string,
  accountId: string,
  storedStatus: string,
): Promise<SyncResult> {
  const account = await fetchStripeAccount(accountId);
  if (!account) {
    throw new StripeError('Stripe does not recognise the connected account for this restaurant.');
  }
  const derived = deriveStatus(account);
  const nextStatus = derived.status ?? storedStatus;
  const { data: updated, error: updError } = await supabase
    .from('restaurant_stripe_accounts')
    .update({
      onboarding_status: nextStatus,
      payouts_enabled: derived.payoutsEnabled,
      disabled_reason: derived.disabledReason,
      requirements: derived.requirements,
    })
    .eq('restaurant_id', restaurantId)
    .select('onboarding_status, payouts_enabled, updated_at')
    .maybeSingle();
  if (updError) throw updError;
  return {
    status: (updated?.onboarding_status as string | undefined) ?? nextStatus,
    payoutsEnabled: (updated?.payouts_enabled as boolean | null | undefined) ?? derived.payoutsEnabled,
    updatedAt: (updated?.updated_at as string | null | undefined) ?? null,
  };
}

/**
 * v1 Login Links open the Express dashboard of an EXISTING connected account
 * (single-use URL). Deliberately v1, not the v2 account_dashboard flow, and
 * never routed through the onboarding account-link logic.
 */
async function createLoginLink(accountId: string): Promise<string | null> {
  const key = Deno.env.get('STRIPE_SECRET_KEY');
  if (!key) throw new Error('Stripe is not configured.');
  const response = await fetch(`https://api.stripe.com/v1/accounts/${accountId}/login_links`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: '',
  });
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    const err = (data?.error ?? {}) as { message?: string; code?: string };
    throw new StripeError(
      `${res_status(response.status)} ${err.code ?? ''} ${err.message ?? 'unknown error'}`.trim(),
    );
  }
  return typeof data?.url === 'string' ? data.url : null;
}

// ── Return/refresh URLs for Stripe-hosted onboarding ────────────────────────

function getOrigin(req: Request): string {
  const origin = req.headers.get('Origin');
  if (origin) return origin;
  const referer = req.headers.get('Referer');
  if (referer) {
    try {
      return new URL(referer).origin;
    } catch {
      // fall through
    }
  }
  return Deno.env.get('CONNECT_RETURN_ORIGIN') ?? new URL(req.url).origin;
}

// ── Status helpers ──────────────────────────────────────────────────────────

/** Statuses where onboarding is still possible; 'connected' is terminal here. */
function canOnboard(status: string): boolean {
  return status !== 'connected';
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  try {
    const user = await verifyUser(supabase, req);
    if (!user) return json({ error: 'Sign in to manage your payment connection.' }, 401);

    // Restaurant resolved from the verified session — never from the request body.
    const { data: restaurant, error: restError } = await supabase
      .from('restaurants')
      .select('id, name')
      .eq('owner_id', user.userId)
      .maybeSingle();
    if (restError) throw restError;
    if (!restaurant) return json({ error: 'No restaurant is linked to this account.' }, 403);

    const body = (await req.json().catch(() => ({}))) as { action?: string };

    const row = restaurant as { id: string; name: string | null };

    const { data: existing, error: mapError } = await supabase
      .from('restaurant_stripe_accounts')
      .select('stripe_account_id, onboarding_status')
      .eq('restaurant_id', row.id)
      .maybeSingle();
    if (mapError) throw mapError;

    // Manual refresh: re-verify the mapped account directly with Stripe. Only
    // ever reads the account for THIS restaurant's stored mapping — no account
    // creation, no browser-supplied ids.
    if (body.action === 'sync_status') {
      if (!existing) {
        return json({ status: 'not_connected', payoutsEnabled: null, updatedAt: null });
      }
      const verified = await syncMappingRow(
        supabase,
        row.id,
        (existing as { stripe_account_id: string }).stripe_account_id,
        (existing as { onboarding_status: string }).onboarding_status,
      );
      return json(verified);
    }

    // Express Dashboard login link: opens the host's OWN already-connected
    // account dashboard. Placed BEFORE the generic onboarding path so this
    // action can never create or replace an account; the id comes only from
    // this restaurant's stored mapping, never from the request body.
    if (body.action === 'create_express_dashboard_login_link') {
      if (!existing) {
        return json({ error: 'Stripe is not connected for this restaurant yet.' }, 404);
      }
      const map = existing as { stripe_account_id: string; onboarding_status: string };
      if (map.onboarding_status !== 'connected') {
        return json(
          { error: 'Your Stripe connection is not fully set up yet, so there is no dashboard to open.' },
          409,
        );
      }
      const loginUrl = await createLoginLink(map.stripe_account_id);
      if (!loginUrl) {
        throw new StripeError('Stripe returned no dashboard URL.');
      }
      return json({ url: loginUrl });
    }

    let accountId: string;
    let status: string;

    if (existing) {
      accountId = (existing as { stripe_account_id: string }).stripe_account_id;
      status = (existing as { onboarding_status: string }).onboarding_status;
      // Re-verify with Stripe before deciding whether onboarding is finished:
      // a stored status can be stale (missed webhook, return from onboarding).
      // Best-effort verification only — a Stripe failure here must never block
      // the onboarding link itself (that was the pre-verification regression
      // where a failed GET aborted the whole setup-button request).
      try {
        const verified = await syncMappingRow(supabase, row.id, accountId, status);
        status = verified.status;
      } catch (syncErr) {
        console.warn(
          'connect-gateway pre-link sync failed (continuing):',
          syncErr instanceof Error ? syncErr.message : syncErr,
        );
      }
      if (!canOnboard(status)) {
        return json({ connected: true, status, onboardingUrl: null });
      }
    } else {
      // Stable idempotency key per restaurant: Stripe replays the first
      // response for concurrent/duplicate requests, so every path converges on
      // one connected account even before the database constraint is consulted.
      const account = await stripeV2Request(
        '/v2/core/accounts',
        {
        contact_email: user.email,
        display_name: row.name ?? 'Virgo Portals restaurant',
        dashboard: 'express',
        identity: { country: 'SE', entity_type: 'company' },
        configuration: {
          recipient: {
            capabilities: {
              stripe_balance: { stripe_transfers: { requested: true } },
            },
          },
        },
        defaults: {
          responsibilities: { fees_collector: 'application', losses_collector: 'application' },
        },
        metadata: { restaurant_id: row.id },
        },
        `connect-recipient-${row.id}`,
      );
      accountId = String(account.id ?? '');
      if (!accountId.startsWith('acct_')) {
        throw new StripeError('Stripe returned an unexpected account id.');
      }

      const { error: insertError } = await supabase.from('restaurant_stripe_accounts').insert({
        restaurant_id: row.id,
        stripe_account_id: accountId,
        onboarding_status: 'setup_required',
      });
      if (insertError) {
        if ((insertError as { code?: string }).code === '23505') {
          // Concurrent request or a previous Stripe-success/DB-failure retry:
          // the existing mapping always wins; never create a second account.
          const { data: winner, error: winnerError } = await supabase
            .from('restaurant_stripe_accounts')
            .select('stripe_account_id, onboarding_status')
            .eq('restaurant_id', row.id)
            .maybeSingle();
          if (winnerError || !winner) throw winnerError ?? new Error('Mapping vanished during race.');
          accountId = (winner as { stripe_account_id: string }).stripe_account_id;
          status = (winner as { onboarding_status: string }).onboarding_status;
          if (!canOnboard(status)) {
            return json({ connected: true, status, onboardingUrl: null });
          }
        } else {
          throw insertError;
        }
      } else {
        status = 'setup_required';
      }
    }

    // Stripe-hosted onboarding link (v2 Account Links, Recipient configuration).
    // A redirect back to the return URL is never treated as proof of completion;
    // status stays a snapshot updated only by later status-verification work.
    const origin = getOrigin(req);
    // configurations is response-only since 2026-11-18.endive — sending it
    // fails with 400 invalid_fields (use_case.account_onboarding.configurations:
    // Unknown field). The link's configuration is derived from the account.
    const link = await stripeV2Request('/v2/core/account_links', {
      account: accountId,
      use_case: {
        type: 'account_onboarding',
        account_onboarding: {
          return_url: `${origin}/?connect=return`,
          refresh_url: `${origin}/?connect=refresh`,
        },
      },
    });
    const onboardingUrl = typeof link.url === 'string' ? link.url : null;
    if (!onboardingUrl) {
      throw new StripeError('Stripe returned no onboarding URL.');
    }

    return json({ connected: false, status, onboardingUrl });
  } catch (err) {
    if (err instanceof StripeError) {
      console.error('connect-gateway Stripe error:', err.detail);
      return json({ error: 'Stripe rejected the request. Please try again shortly.' }, 502);
    }
    console.error('connect-gateway error:', err instanceof Error ? err.message : err);
    return json({ error: 'Could not start the payment connection. Please try again.' }, 500);
  }
});
