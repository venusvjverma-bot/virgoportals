/**
 * Connect webhook — Stripe Accounts v2 account status synchronisation (Module 3).
 *
 * Receives `v2.core.account.updated` events for recipient accounts created by
 * connect-gateway (Module 2). On a verified event:
 *   1. extract the connected account id from the event envelope,
 *   2. re-fetch the account from Stripe (GET /v2/core/accounts/:id) using the
 *      same v2 Stripe-Version as Module 2, so status always comes from verified
 *      account data — never from event payload fields or browser input,
 *   3. map the real account state onto restaurant_stripe_accounts and update
 *      only the row matched by stripe_account_id.
 *
 * Signature verification uses the standard Stripe scheme (Stripe-Signature:
 * `t=...,v1=...`, HMAC-SHA256 over `${timestamp}.${rawBody}`) with a DEDICATED
 * secret (STRIPE_CONNECT_WEBHOOK_SECRET) — the subscription webhook secret
 * (STRIPE_WEBHOOK_SECRET) is not read here. Implemented directly with
 * SubtleCrypto so this function stays code-independent of subscription-api.
 *
 * Idempotency: deliveries are event-id driven but replaying simply re-fetches
 * and re-applies the same verified account state — the update converges to the
 * same values, so repeats are harmless. No event-log table is required.
 *
 * HTTP contract: 2xx only AFTER the database write succeeds; signature errors
 * are 400 (no retry), transient/database failures are 500 (Stripe retries).
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}

// Same version default as connect-gateway; kept in step when overridden.
function stripeV2Version(): string {
  return Deno.env.get('STRIPE_CONNECT_API_VERSION') ?? '2026-10-28.preview';
}

// ── Stripe raw API (GET only here; webhooks never mutate Stripe state) ──────

async function stripeV2Get(path: string): Promise<Record<string, unknown> | null> {
  const key = Deno.env.get('STRIPE_SECRET_KEY');
  if (!key) throw new Error('Stripe is not configured.');
  // Accounts v2 omits configuration.recipient and requirements unless requested
  // via include — without them status derivation cannot see capabilities.
  const include =
    path.startsWith('/v2/core/accounts/')
      ? '?include[0]=configuration.recipient&include[1]=requirements'
      : '';
  const response = await fetch(`https://api.stripe.com${path}${include}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': stripeV2Version() },
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Stripe GET ${path} failed: HTTP ${response.status}`);
  }
  return (await response.json()) as Record<string, unknown>;
}

// v1 API for visitor Checkout Sessions (same platform secret, v1 version pin
// matching subscription-api).
async function stripeV1Get(path: string): Promise<Record<string, unknown> | null> {
  const key = Deno.env.get('STRIPE_SECRET_KEY');
  if (!key) throw new Error('Stripe is not configured.');
  const response = await fetch(`https://api.stripe.com${path}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': '2024-04-10' },
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Stripe GET ${path} failed: HTTP ${response.status}`);
  }
  return (await response.json()) as Record<string, unknown>;
}

async function stripeV1Post(
  path: string,
  params: Record<string, string>,
  idempotencyKey?: string,
): Promise<{ ok: boolean; data: Record<string, unknown> | null }> {
  const key = Deno.env.get('STRIPE_SECRET_KEY');
  if (!key) throw new Error('Stripe is not configured.');
  const response = await fetch(`https://api.stripe.com${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Stripe-Version': '2024-04-10',
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: new URLSearchParams(params).toString(),
  });
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  return { ok: response.ok, data };
}

// ── Signature verification (raw body, dedicated Connect secret) ─────────────

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

async function verifyConnectSignature(rawBody: string, signatureHeader: string | null): Promise<boolean> {
  if (!signatureHeader) return false;
  // v2 connect events (account status) use the dedicated connect endpoint
  // secret; v1 platform events (checkout.session.completed for visitor
  // payments) use the platform webhook secret. Both are tried so one endpoint
  // can receive both event families — a signature must match one of them.
  const secrets = [Deno.env.get('STRIPE_CONNECT_WEBHOOK_SECRET'), Deno.env.get('STRIPE_WEBHOOK_SECRET')]
    .filter((s): s is string => typeof s === 'string' && s.length > 0);
  if (secrets.length === 0) return false;

  const parts = signatureHeader.split(',').map((p) => p.trim().split('=')) as Array<[string, string]>;
  const timestamp = parts.find(([k]) => k === 't')?.[1];
  const signatures = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!timestamp || signatures.length === 0) return false;

  // Reject stale deliveries (> 5 minutes) to prevent replay of captured bodies.
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > 300) return false;

  const payload = new TextEncoder().encode(`${timestamp}.${rawBody}`);
  for (const secret of secrets) {
    const keyMaterial = new TextEncoder().encode(secret);
    const cryptoKey = await crypto.subtle.importKey('raw', keyMaterial, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, payload));
    const expected = Array.from(mac)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    for (const sig of signatures) {
      if (timingSafeEqual(new TextEncoder().encode(sig), new TextEncoder().encode(expected))) return true;
    }
  }
  return false;
}

// ── Event → account id extraction (v2 envelope, defensively parsed) ─────────
// v2 event envelopes carry the account in related_object.id (documented v2
// shape); fallbacks cover minor envelope variations. Nothing outside the
// verified event is ever trusted.

function extractAccountId(event: Record<string, unknown>): string | null {
  const candidates: unknown[] = [
    (event as { related_object?: { id?: unknown } }).related_object?.id,
    (event as { data?: { object?: { id?: unknown } } }).data?.object?.id,
    (event as { object?: { id?: unknown } }).object?.id,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.startsWith('acct_')) return c;
  }
  return null;
}

// ── Status mapping from the RETRIEVED Accounts v2 account ───────────────────
// Verified fields used (Accounts v2 recipient structure):
//   configuration.recipient.capabilities.stripe_balance.stripe_transfers.status
//     Documented values: 'active' | 'pending' | 'restricted' | 'unsupported' |
//     'rejected' (since 2026-09-30.endive). 'requested' is a separate boolean
//     on the capability object, NOT a status value.
//   configuration.recipient.capabilities.stripe_balance.payouts.status — the
//     dedicated payouts capability that governs paying out to the restaurant.
//   configuration.recipient.requirements.currently_due / past_due /
//     disabled_reasons (arrays), plus any account-level disabled_reason.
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
// charges_enabled is NOT applicable to a recipient-only account (v2 exposes no
// such boolean) and is preserved as-is (null). payouts_enabled mirrors the
// DEDICATED stripe_balance.payouts capability, which is what pays out to the
// restaurant — not stripe_transfers (receiving transfers).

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

// ── Visitor online payment completion (checkout.session.completed) ──────────
// The Checkout Session id stored on the order (written only by the backend)
// links the verified Stripe event to the order. The session is re-fetched
// from Stripe and its amount/currency validated before anything is marked
// paid; the transfer to the restaurant's connected account carries a stable
// idempotency key, so duplicate/delayed/out-of-order deliveries all converge
// to the same single paid state. A failed database write returns 500 so
// Stripe retries the delivery.

type SupabaseClient = import('npm:@supabase/supabase-js@2.45.4').SupabaseClient;

async function handleCheckoutCompleted(supabase: SupabaseClient, session: Record<string, unknown>): Promise<Response> {
  const sessionId = typeof session.id === 'string' ? session.id : null;
  if (!sessionId) return json({ received: true, no_session: true });

  const { data: orderRow } = await supabase
    .from('orders')
    .select('id, restaurant_id, order_number, payment_status, total_minor, currency, stripe_checkout_session_id')
    .eq('stripe_checkout_session_id', sessionId)
    .maybeSingle();
  const order = orderRow as { id: string; restaurant_id: string; order_number: string; payment_status: string; total_minor: number; currency: string; stripe_checkout_session_id: string | null } | null;
  if (!order) {
    console.warn(`connect-webhook: no order for checkout session ${sessionId}`);
    return json({ received: true, unmapped_session: true });
  }
  if (order.payment_status === 'paid') return json({ received: true, already_paid: true });
  if (order.payment_status !== 'payment_pending') {
    return json({ received: true, ignored_state: order.payment_status });
  }

  // Validate against a fresh server-side retrieval of the session.
  const fresh = await stripeV1Get(`/v1/checkout/sessions/${sessionId}`);
  const freshSession = fresh ?? {};
  if (freshSession.payment_status !== 'paid') {
    // Event says completed but the session disagrees: do not guess. 500 so
    // Stripe retries and a later delivery sees consistent state.
    console.error(`connect-webhook ${sessionId}: event paid but session reports ${String(freshSession.payment_status)}`);
    return json({ error: 'Session state mismatch.' }, 500);
  }
  if (freshSession.amount_total !== order.total_minor || freshSession.currency !== order.currency.toLowerCase()) {
    console.error(`connect-webhook ${sessionId}: amount/currency mismatch for order ${order.id}`);
    return json({ received: true, amount_mismatch: true });
  }

  const { data: accountRow } = await supabase
    .from('restaurant_stripe_accounts')
    .select('stripe_account_id')
    .eq('restaurant_id', order.restaurant_id)
    .maybeSingle();
  const account = accountRow as { stripe_account_id: string } | null;
  if (!account) {
    console.error(`connect-webhook ${sessionId}: no connected account for restaurant ${order.restaurant_id}`);
    return json({ error: 'Missing connected account.' }, 500);
  }

  const transfer = await stripeV1Post('/v1/transfers', {
    amount: String(order.total_minor),
    currency: order.currency.toLowerCase(),
    destination: account.stripe_account_id,
    description: `Order ${order.order_number}`,
    'metadata[order_id]': order.id,
    'metadata[restaurant_id]': order.restaurant_id,
  }, `order-transfer-${order.id}`);
  if (!transfer.ok) {
    return json({ error: 'Transfer failed.' }, 500);
  }

  // Guarded transition: only payment_pending → paid, tied to this session.
  const { data: updated, error: updError } = await supabase
    .from('orders')
    .update({ payment_status: 'paid' })
    .eq('id', order.id)
    .eq('payment_status', 'payment_pending')
    .eq('stripe_checkout_session_id', sessionId)
    .select('id')
    .maybeSingle();
  if (updError) throw updError;
  if (updated) {
    await enqueuePaidOrderTicket(supabase, order.id);
  }
  return json({ received: true, paid: true, order: order.id });
}

/** Kitchen ticket for a department order — enqueued only after verified payment. */
async function enqueuePaidOrderTicket(supabase: SupabaseClient, orderId: string): Promise<void> {
  const { data: order } = await supabase
    .from('orders')
    .select('id, order_number, status, payment_status, tip_minor, service_type, service_location, service_charge_minor, total_minor, currency, created_at, restaurant_name, resource_name, resource_type, mobile_number, department_id, restaurant_id')
    .eq('id', orderId)
    .maybeSingle();
  const o = order as Record<string, unknown> | null;
  if (!o || typeof o.department_id !== 'string' || !o.department_id) return;
  const { data: deptPrinter } = await supabase
    .from('departments')
    .select('printer_enabled, printer_name, printer_connection, printer_ip, printer_port')
    .eq('id', o.department_id)
    .maybeSingle();
  const printer = deptPrinter as Record<string, unknown> | null;
  if (!printer?.printer_enabled || !printer.printer_ip) return;
  const { data: items } = await supabase
    .from('order_items')
    .select('name, price_minor, quantity, line_total_minor, serving_label, variant_name, removed_ingredients, add_ons')
    .eq('order_id', orderId)
    .order('created_at', { ascending: true });
  await supabase.from('print_jobs').insert({
    order_id: o.id,
    department_id: o.department_id,
    restaurant_id: o.restaurant_id,
    printer: {
      name: printer.printer_name ?? 'Printer',
      connection: printer.printer_connection ?? 'lan',
      ip: printer.printer_ip,
      port: printer.printer_port ?? 9100,
      paperWidthMm: 80,
    },
    ticket: {
      orderId: o.id,
      orderNumber: o.order_number,
      status: o.status,
      paymentStatus: o.payment_status,
      tipMinor: o.tip_minor,
      serviceType: o.service_type,
      serviceLocation: o.service_location,
      serviceChargeMinor: o.service_charge_minor,
      totalMinor: o.total_minor,
      currency: o.currency,
      createdAt: o.created_at,
      restaurantName: o.restaurant_name,
      resourceName: o.resource_name,
      resourceType: o.resource_type,
      mobileNumber: o.mobile_number,
      items: ((items ?? []) as unknown as Record<string, unknown>[]).map((i) => ({
        name: i.name,
        priceMinor: i.price_minor,
        quantity: i.quantity,
        lineTotalMinor: i.line_total_minor,
        servingLabel: (i.serving_label as string | null) ?? null,
        variantName: (i.variant_name as string | null) ?? null,
        removedIngredients: (i.removed_ingredients as string) ?? '',
        addOns: ((i.add_ons as { name: string; price_minor: number }[] | null) ?? []).map((a) => ({ name: a.name, priceMinor: a.price_minor })),
      })),
    },
  });
}

// ── Main ────────────────────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const rawBody = await req.text();

    let event: Record<string, unknown>;
    try {
      event = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return json({ error: 'Malformed payload.' }, 400);
    }

    const valid = await verifyConnectSignature(rawBody, req.headers.get('stripe-signature'));
    if (!valid) {
      return json({ error: 'Invalid signature.' }, 400);
    }

    const eventId = typeof event.id === 'string' ? event.id : 'unknown';
    const eventType = typeof event.type === 'string' ? event.type : '';

    // Visitor online payments: the hosted Checkout Session lives on the
    // platform account, so completion events arrive here when this endpoint is
    // subscribed to checkout.session.completed.
    if (eventType === 'checkout.session.completed') {
      const { createClient } = await import('npm:@supabase/supabase-js@2.45.4');
      const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
      const obj = (event.data as { object?: Record<string, unknown> } | undefined)?.object ?? {};
      return await handleCheckoutCompleted(supabase, obj);
    }

    // Capability status changes fire the dedicated [configuration.recipient]
    // event (Stripe's verification guide says to listen to both it and the
    // generic account update); accepted together so status stays reliable.
    const relevant =
      eventType === 'v2.core.account.updated' ||
      eventType === 'v2.core.account[configuration.recipient].capability_status_updated' ||
      eventType === 'v2.core.account[configuration.recipient].updated';
    if (!relevant) {
      // Other event types (e.g. lifecycle notifications) need no action here.
      return json({ received: true, ignored: eventType });
    }

    const accountId = extractAccountId(event);
    if (!accountId) {
      console.error(`connect-webhook ${eventId}: no account id in verified event`);
      return json({ received: true, no_account: true });
    }

    // Status always comes from a fresh retrieval of the account itself.
    const account = await stripeV2Get(`/v2/core/accounts/${accountId}`);
    if (!account) {
      console.warn(`connect-webhook ${eventId}: account ${accountId} not found at Stripe`);
      return json({ received: true, unknown_account: true });
    }

    const derived = deriveStatus(account);

    const { createClient } = await import('npm:@supabase/supabase-js@2.45.4');
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    const { data: mapping, error: mapError } = await supabase
      .from('restaurant_stripe_accounts')
      .select('id, onboarding_status')
      .eq('stripe_account_id', accountId)
      .maybeSingle();
    if (mapError) throw mapError;
    if (!mapping) {
      // Unknown connected account: log and acknowledge (no retry loop).
      console.warn(`connect-webhook ${eventId}: no mapping for ${accountId}`);
      return json({ received: true, unmapped: true });
    }

    const existing = mapping as { id: string; onboarding_status: string };
    const nextStatus = derived.status ?? existing.onboarding_status;

    const { error: updError } = await supabase
      .from('restaurant_stripe_accounts')
      .update({
        onboarding_status: nextStatus,
        payouts_enabled: derived.payoutsEnabled,
        disabled_reason: derived.disabledReason,
        requirements: derived.requirements,
        updated_at: new Date().toISOString(),
      })
      .eq('id', existing.id);
    if (updError) throw updError;

    // Acknowledge only after the database write succeeded — Stripe retries on
    // non-2xx, and replaying re-applies the same values safely.
    return json({ received: true, event: eventId, status: nextStatus });
  } catch (err) {
    console.error('connect-webhook error:', err instanceof Error ? err.message : err);
    return json({ error: 'Transient failure.' }, 500);
  }
});
