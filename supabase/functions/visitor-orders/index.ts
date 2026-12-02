import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import {
  MAX_REQUEST_CHARS,
  MAX_REQUEST_WORDS,
  parsePriceMinor,
  type DishRow,
  type RemovableIngredientRow,
  type ServingOptionRow,
  type VariantRow,
} from './pricing.ts';
import {
  listCombosForScope,
  priceComboLine,
  type ComboGroupRow,
  type ComboRow,
  type ComboSelectionInput,
  type ComboSelectionSnapshot,
  type ResourceScope,
} from './combo.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
};

interface IncomingItem {
  dishId?: string;
  comboId?: string;
  quantity: number;
  servingOptionId?: string | null;
  variantId?: string | null;
  addOnIds?: string[];
  additionalRequest?: string;
  selections?: ComboSelectionInput[];
}

interface TipInput {
  option?: string;
  customMinor?: number;
}

interface ServiceInput {
  type?: string;
  location?: string;
}

interface OrderPayload {
  action: 'create' | 'status' | 'payment_status';
  idempotencyKey: string;
  paymentMethod?: string;
  tip?: TipInput;
  restaurantId: string;
  resourceId?: string;
  resourceType?: string;
  items?: IncomingItem[];
  orderId?: string;
  newStatus?: string;
  mobileNumber?: string;
  service?: ServiceInput;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

/**
 * Whether the department's saved opening window contains the current moment,
 * evaluated in the restaurant's saved IANA timezone. Blank fields keep the
 * existing "Always open" meaning; a single saved bound splits the day at that
 * bound; both bounds with closing earlier than opening span midnight
 * (e.g. 18:00–02:00). Unparseable values fall open rather than silently
 * closing an active department.
 */
function isWithinDepartmentHours(
  openTime: string | null,
  closeTime: string | null,
  timeZone: string
): boolean {
  const parse = (value: string | null): number | null => {
    if (!value) return null;
    const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return null;
    const h = Number(match[1]);
    const m = Number(match[2]);
    if (h > 23 || m > 59) return null;
    return h * 60 + m;
  };
  const open = parse(openTime);
  const close = parse(closeTime);
  if (open === null && close === null) return true;

  const nowFmt = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = nowFmt.formatToParts(new Date());
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? NaN);
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hour = get('hour') % 24;
  const minute = get('minute');
  if ([year, month, day, hour, minute].some((n) => Number.isNaN(n))) return true;
  const minuteOfDay = hour * 60 + minute;

  if (open !== null && close !== null) {
    if (open === close) return true;
    if (open < close) return minuteOfDay >= open && minuteOfDay < close;
    // Overnight window (e.g. 18:00–02:00).
    return minuteOfDay >= open || minuteOfDay < close;
  }
  if (open !== null) return minuteOfDay >= open;
  return minuteOfDay < close!;
}

const TIP_PERCENTS = new Map<string, number>([['5', 5], ['10', 10], ['13', 13], ['20', 20]]);
const MAX_CUSTOM_TIP_MINOR = 1_000_000;
const MAX_SERVICE_LOCATION_CHARS = 20;

interface ResolvedService {
  serviceType: 'table' | 'room';
  serviceLocation: string;
  serviceChargeMinor: number;
}

function resolveService(
  service: ServiceInput | undefined,
  resourceType: string,
  resourceRow: { table_service_enabled: boolean; table_service_charge: number; room_service_enabled: boolean; room_service_charge: number } | null,
): ResolvedService | { error: string } {
  if (!service) return { serviceType: 'table', serviceLocation: '', serviceChargeMinor: 0 } as ResolvedService;
  if (service.type !== 'table' && service.type !== 'room') {
    return { error: 'Please choose a valid service option.' };
  }
  if (resourceType !== 'department' && resourceType !== 'event') {
    return { error: 'This service option is not available here.' };
  }
  if (!resourceRow) {
    return { error: 'This service option is not available here.' };
  }
  const enabled = service.type === 'table' ? resourceRow.table_service_enabled : resourceRow.room_service_enabled;
  if (!enabled) {
    return { error: 'This service option is no longer available. Please review your order.' };
  }
  const rawLocation = service.location;
  if (typeof rawLocation !== 'string') {
    return { error: service.type === 'table' ? 'Please enter your table number.' : 'Please enter your room number.' };
  }
  const location = rawLocation.trim();
  if (!location || location.length > MAX_SERVICE_LOCATION_CHARS) {
    return { error: service.type === 'table' ? 'Please enter your table number (up to 20 characters).' : 'Please enter your room number (up to 20 characters).' };
  }
  return {
    serviceType: service.type,
    serviceLocation: location,
    serviceChargeMinor: service.type === 'table' ? resourceRow.table_service_charge : resourceRow.room_service_charge,
  };
}

function resolveTip(
  tip: TipInput | undefined,
  subtotalMinor: number,
): { tipOption: string; tipMinor: number } | { error: string } {
  const option = tip?.option ?? 'none';
  if (option === 'none') return { tipOption: 'none', tipMinor: 0 };
  const percent = TIP_PERCENTS.get(option);
  if (percent !== undefined) {
    return { tipOption: option, tipMinor: Math.round((subtotalMinor * percent) / 100) };
  }
  if (option === 'custom') {
    const amount = tip?.customMinor;
    if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 0 || amount > MAX_CUSTOM_TIP_MINOR) {
      return { error: 'Please enter a valid tip amount.' };
    }
    return { tipOption: 'custom', tipMinor: amount };
  }
  return { error: 'Invalid tip option.' };
}

// ─── Online payment (Stripe Checkout + transfer to the connected account) ───
// The restaurant's connected account uses the Recipient configuration
// (Accounts v2): it receives funds via transfers from the platform balance,
// NOT via direct charges. So the charge is taken on the platform account
// through a hosted Stripe Checkout Session, and after Stripe VERIFIES the
// payment the amount is transferred to the restaurant's account. Connected
// accounts are never created here; the account id is resolved server-side
// from the restaurant_stripe_accounts mapping, never from the browser.
// The browser redirect is never treated as proof of payment: the order is
// marked paid only after the Checkout Session is re-fetched from Stripe and
// its amount, currency and payment status are validated server-side.

type Db = ReturnType<typeof createClient>;

interface OrderRefRow {
  id: string;
  restaurant_id: string;
  order_number: string;
  restaurant_name: string;
  resource_name: string | null;
  payment_status: string;
  total_minor: number;
  currency: string;
  stripe_checkout_session_id?: string | null;
  resource_type?: string;
  department_id?: string | null;
  event_id?: string | null;
}

/** Builds the visitor portal URL the browser returns to after Stripe.
 * Cross-origin Referer is stripped to its origin by the browser, so the
 * visitor's resource context (department/event/restaurant) can never be
 * recovered from it — instead it is rebuilt from the order row itself, so a
 * successful payment always lands back on the same visitor portal, never on
 * a bare origin (which would show the host dashboard or the login page). */
function buildReturnBase(req: Request, order: OrderRefRow): string {
  let origin = req.headers.get('Origin');
  let pathname = '/';
  const referer = req.headers.get('Referer');
  if (referer) {
    try {
      const url = new URL(referer);
      origin = origin ?? url.origin;
      pathname = url.pathname || '/';
    } catch {
      // fall through
    }
  }
  if (!origin) origin = Deno.env.get('CONNECT_RETURN_ORIGIN') ?? new URL(req.url).origin;
  const resourceType = order.resource_type ?? 'restaurant';
  const resourceId =
    resourceType === 'department'
      ? order.department_id
      : resourceType === 'event'
        ? order.event_id
        : order.restaurant_id;
  const params = new URLSearchParams();
  if (resourceId) {
    params.set('resource', resourceId);
    params.set('type', resourceType);
  }
  const query = params.toString();
  return `${origin}${pathname}${query ? `?${query}` : ''}`;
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

async function stripeV1Get(path: string): Promise<{ ok: boolean; data: Record<string, unknown> | null }> {
  const key = Deno.env.get('STRIPE_SECRET_KEY');
  if (!key) throw new Error('Stripe is not configured.');
  const response = await fetch(`https://api.stripe.com${path}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': '2024-04-10' },
  });
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  return { ok: response.ok, data };
}

async function getConnectedAccount(
  supabase: Db,
  restaurantId: string,
): Promise<{ stripe_account_id: string; onboarding_status: string } | null> {
  // A transient database failure here must not break live checkouts for a
  // correctly connected restaurant — retry briefly before surfacing an error.
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
    }
    const { data, error } = await supabase
      .from('restaurant_stripe_accounts')
      .select('stripe_account_id, onboarding_status')
      .eq('restaurant_id', restaurantId)
      .maybeSingle();
    if (!error) {
      return (data as { stripe_account_id: string; onboarding_status: string } | null) ?? null;
    }
    lastError = error;
  }
  console.error('visitor-orders: failed to load restaurant Stripe account mapping:', lastError);
  throw new Error('Could not verify the restaurant payment connection. Please try again.');
}

/** Creates the hosted Checkout Session for a pending order and stores its id. */
async function createCheckoutSession(
  supabase: Db,
  order: OrderRefRow,
  base: string,
  idempotencyKey: string,
): Promise<string> {
  const sep = base.includes('?') ? '&' : '?';
  const result = await stripeV1Post('/v1/checkout/sessions', {
    mode: 'payment',
    success_url: `${base}${sep}pay=return&order=${order.id}`,
    cancel_url: `${base}${sep}pay=cancel&order=${order.id}`,
    client_reference_id: order.id,
    'metadata[order_id]': order.id,
    'metadata[restaurant_id]': order.restaurant_id,
    'payment_intent_data[description]': `${order.restaurant_name} order ${order.order_number}`,
    'payment_intent_data[metadata][order_id]': order.id,
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': order.currency.toLowerCase(),
    'line_items[0][price_data][unit_amount]': String(order.total_minor),
    'line_items[0][price_data][product_data][name]': order.resource_name
      ? `${order.restaurant_name} — ${order.resource_name}`
      : `${order.restaurant_name} — Order`,
  }, idempotencyKey);
  const session = result.data ?? {};
  if (!result.ok || typeof session.id !== 'string' || typeof session.url !== 'string') {
    throw new Error('Could not start the online payment. Please try again.');
  }
  await supabase
    .from('orders')
    .update({ stripe_checkout_session_id: session.id })
    .eq('id', order.id)
    .eq('payment_status', 'payment_pending');
  return session.url;
}

/** Ensures a pending order has a usable Checkout Session; returns its URL.
 * Replays reuse the stored session; an expired one is replaced via a stable
 * retry idempotency key, so retries can never duplicate sessions or orders. */
async function ensurePendingPaymentSession(
  supabase: Db,
  order: OrderRefRow,
  req: Request,
): Promise<{ url?: string; paid?: boolean; error?: string }> {
  const base = buildReturnBase(req, order);
  const account = await getConnectedAccount(supabase, order.restaurant_id);
  if (!account || account.onboarding_status !== 'connected') {
    return { error: 'Online payment is not available for this restaurant yet. Please pay the staff instead.' };
  }
  if (order.stripe_checkout_session_id) {
    const res = await stripeV1Get(`/v1/checkout/sessions/${order.stripe_checkout_session_id}`);
    const session = res.data ?? {};
    if (res.ok && typeof session.id === 'string') {
      if (session.payment_status === 'paid') {
        const outcome = await finalizeVerifiedPayment(supabase, order.id);
        if (outcome.paid) return { paid: true };
        return { paid: false, error: outcome.message ?? 'Payment needs verification. Please check again shortly.' };
      }
      if (session.status === 'open' && typeof session.url === 'string') {
        return { url: session.url };
      }
    }
    return { url: await createCheckoutSession(supabase, order, base, `order-checkout-retry-${order.id}`) };
  }
  return { url: await createCheckoutSession(supabase, order, base, `order-checkout-${order.id}`) };
}

/**
 * Server-side payment verification and finalization. Re-fetches the Checkout
 * Session from Stripe (never trusting the browser), validates amount,
 * currency and order association, transfers the funds to the restaurant's
 * connected account (idempotency key prevents double transfers across
 * webhook retries and concurrent verifications), then flips
 * payment_pending → paid with a guarded update. Duplicate, delayed and
 * out-of-order verifications all converge to the same single paid state.
 */
async function finalizeVerifiedPayment(
  supabase: Db,
  orderId: string,
): Promise<{ paid: boolean; pending?: boolean; message?: string | null }> {
  const { data: orderRow } = await supabase
    .from('orders')
    .select('id, restaurant_id, department_id, order_number, restaurant_name, resource_name, status, payment_status, total_minor, currency, stripe_checkout_session_id')
    .eq('id', orderId)
    .maybeSingle();
  const order = orderRow as OrderRefRow | null;
  if (!order) return { paid: false, pending: false, message: 'Order not found.' };
  if (order.payment_status === 'paid') return { paid: true };
  if (order.payment_status !== 'payment_pending') {
    return { paid: false, pending: false, message: 'This order is not awaiting online payment.' };
  }
  if (!order.stripe_checkout_session_id) {
    return { paid: false, pending: true, message: null };
  }

  const res = await stripeV1Get(`/v1/checkout/sessions/${order.stripe_checkout_session_id}`);
  const session = res.data ?? {};
  if (!res.ok || typeof session.id !== 'string') {
    return { paid: false, pending: true, message: 'Could not reach the payment provider. Please check again shortly.' };
  }
  const paymentStatus = typeof session.payment_status === 'string' ? session.payment_status : null;
  const amountTotal = typeof session.amount_total === 'number' ? session.amount_total : null;
  const sessionCurrency = typeof session.currency === 'string' ? session.currency : null;
  if (paymentStatus !== 'paid') {
    if (session.status === 'expired') {
      return { paid: false, pending: false, message: 'The payment session expired. Please review your order and try again.' };
    }
    return { paid: false, pending: true, message: null };
  }
  if (amountTotal !== order.total_minor || sessionCurrency !== order.currency.toLowerCase()) {
    return { paid: false, pending: false, message: 'The payment amount does not match this order. Please contact the restaurant.' };
  }

  const account = await getConnectedAccount(supabase, order.restaurant_id);
  if (!account || account.onboarding_status !== 'connected') {
    return { paid: false, pending: true, message: 'Payment received, but the restaurant payment account is not ready to receive the transfer. Please check again shortly.' };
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
    return { paid: false, pending: true, message: 'Payment received — finalizing the transfer to the restaurant. Please check again shortly.' };
  }

  const { data: updated, error: updError } = await supabase
    .from('orders')
    .update({ payment_status: 'paid' })
    .eq('id', order.id)
    .eq('payment_status', 'payment_pending')
    .eq('stripe_checkout_session_id', order.stripe_checkout_session_id)
    .select('id')
    .maybeSingle();
  if (updError) {
    return { paid: false, pending: true, message: 'Finalizing the order. Please check again shortly.' };
  }
  if (updated) {
    // Online orders only reach the kitchen ticket queue after verified payment.
    await enqueueDepartmentTicket(supabase, order.id);
  }
  return { paid: true };
}

interface OrderItemSnapRow {
  name: string;
  price_minor: number;
  quantity: number;
  line_total_minor: number;
  serving_label: string | null;
  variant_name: string | null;
  removed_ingredients: string;
  add_ons: { name: string; price_minor: number }[] | null;
}

/** Builds the customer-facing confirmation payload for a verified paid order. */
async function buildConfirmedPayload(supabase: Db, orderId: string): Promise<Record<string, unknown> | null> {
  const { data: order } = await supabase
    .from('orders')
    .select('id, order_number, status, subtotal_minor, tip_option, tip_minor, service_type, service_location, service_charge_minor, total_minor, currency, item_count, created_at, restaurant_name, resource_name, resource_type, mobile_number')
    .eq('id', orderId)
    .maybeSingle();
  const o = order as Record<string, unknown> | null;
  if (!o) return null;
  const { data: items } = await supabase
    .from('order_items')
    .select('name, price_minor, quantity, line_total_minor, serving_label, variant_name, removed_ingredients, add_ons')
    .eq('order_id', orderId)
    .order('created_at', { ascending: true });
  return {
    orderId: o.id,
    orderNumber: o.order_number,
    status: o.status,
    paymentStatus: 'paid',
    serviceType: o.service_type,
    serviceLocation: o.service_location,
    serviceChargeMinor: o.service_charge_minor ?? 0,
    subtotalMinor: o.subtotal_minor,
    tipOption: o.tip_option,
    tipMinor: o.tip_minor,
    totalMinor: o.total_minor,
    currency: o.currency,
    itemCount: o.item_count,
    createdAt: o.created_at,
    restaurantName: o.restaurant_name,
    resourceName: o.resource_name,
    resourceType: o.resource_type,
    mobileNumber: o.mobile_number ?? '',
    items: ((items ?? []) as OrderItemSnapRow[]).map((i) => ({
      name: i.name,
      priceMinor: i.price_minor,
      quantity: i.quantity,
      lineTotalMinor: i.line_total_minor,
      servingLabel: i.serving_label,
      variantName: i.variant_name,
      removedIngredients: i.removed_ingredients,
      addOns: (i.add_ons ?? []).map((a) => ({ name: a.name, priceMinor: a.price_minor })),
    })),
  };
}

/** Action handler for the returning browser's verification poll. */
async function verifyOnlinePayment(supabase: Db, orderId: string): Promise<Record<string, unknown>> {
  const outcome = await finalizeVerifiedPayment(supabase, orderId);
  if (outcome.paid) {
    const payload = await buildConfirmedPayload(supabase, orderId);
    if (payload) return { paid: true, pending: false, ...payload };
    return { paid: true, pending: false };
  }
  return { paid: false, pending: outcome.pending ?? true, message: outcome.message ?? null };
}

/** Prints the department kitchen ticket — for online orders this runs only
 * after verified payment, so the kitchen never prepares an unpaid order. */
async function enqueueDepartmentTicket(supabase: Db, orderId: string): Promise<void> {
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

interface ResourceRow {
  resource_name: string;
  resource_type: string;
  restaurant_name: string;
  restaurant_id: string;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const body = (await req.json().catch(() => null)) as OrderPayload | null;
    if (!body) return json({ error: 'Invalid request body.' }, 400);

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, serviceKey);

    // ─── Action: create order ───
    if (body.action === 'create') {
      const { idempotencyKey, restaurantId, items } = body;

      if (!idempotencyKey || typeof idempotencyKey !== 'string') {
        return json({ error: 'Missing idempotency key.' }, 400);
      }
      if (!restaurantId) return json({ error: 'Missing restaurant.' }, 400);
      if (!items || !Array.isArray(items) || items.length === 0) {
        return json({ error: 'Your basket is empty.' }, 400);
      }
      if (items.length > 100) {
        return json({ error: 'Too many items in the basket.' }, 400);
      }

      // ── Validate mobile number (E.164 format required) ──
      const mobileNumber = body.mobileNumber;
      if (!mobileNumber || typeof mobileNumber !== 'string') {
        return json({ error: 'A mobile number is required to place an order.' }, 400);
      }
      if (!/^\+[1-9][0-9]{5,14}$/.test(mobileNumber)) {
        return json({ error: 'Please enter a valid mobile number in international format.' }, 400);
      }

      if (body.paymentMethod !== 'pay_to_staff' && body.paymentMethod !== 'pay_online') {
        return json({ error: 'Please choose a payment method.' }, 400);
      }
      const paymentStatus = body.paymentMethod === 'pay_to_staff' ? 'pay_to_staff' : 'payment_pending';

      // Validate quantities
      for (const item of items) {
        if (item.comboId !== undefined) {
          if (typeof item.comboId !== 'string' || !Array.isArray(item.selections) || item.selections.length > 50) {
            return json({ error: 'Invalid combo in basket.' }, 400);
          }
        } else if (!item.dishId || typeof item.dishId !== 'string') {
          return json({ error: 'Invalid item in basket.' }, 400);
        }
        if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 999) {
          return json({ error: 'Invalid quantity for an item.' }, 400);
        }
      }

      // ── Idempotency check: if an order already exists with this key, return it ──
      const { data: existing } = await supabase
        .from('orders')
        .select('id, restaurant_id, order_number, status, payment_status, total_minor, subtotal_minor, tip_option, tip_minor, currency, item_count, created_at, restaurant_name, resource_name, resource_type, department_id, event_id, mobile_number, service_type, service_location, service_charge_minor, stripe_checkout_session_id')
        .eq('idempotency_key', idempotencyKey)
        .maybeSingle();

      if (existing) {
        // Return the existing order with its items
        const { data: existingItems } = await supabase
          .from('order_items')
          .select('name, price_minor, quantity, line_total_minor, serving_label, variant_name, removed_ingredients, add_ons')
          .eq('order_id', existing.id)
          .order('created_at', { ascending: true });

        const replay = {
          orderId: existing.id,
          orderNumber: existing.order_number,
          status: existing.status,
          paymentStatus: existing.payment_status,
          totalMinor: existing.total_minor,
          subtotalMinor: existing.subtotal_minor,
          tipOption: existing.tip_option,
          tipMinor: existing.tip_minor,
          currency: existing.currency,
          itemCount: existing.item_count,
          createdAt: existing.created_at,
          restaurantName: existing.restaurant_name,
          resourceName: existing.resource_name,
          resourceType: existing.resource_type,
          serviceType: existing.service_type,
          serviceLocation: existing.service_location,
          serviceChargeMinor: existing.service_charge_minor,
          mobileNumber: existing.mobile_number ?? mobileNumber!,
          items: (existingItems ?? []).map((i: { name: string; price_minor: number; quantity: number; line_total_minor: number; serving_label: string | null; variant_name: string | null; removed_ingredients: string; add_ons: { name: string; price_minor: number }[] | null }) => ({
            name: i.name,
            priceMinor: i.price_minor,
            quantity: i.quantity,
            lineTotalMinor: i.line_total_minor,
            servingLabel: i.serving_label,
            variantName: i.variant_name,
            removedIngredients: i.removed_ingredients,
            addOns: (i.add_ons ?? []).map((a) => ({ name: a.name, priceMinor: a.price_minor })),
          })),
          idempotent: true,
        };
        // Visitor switched to Pay to Staff while an online payment was still
        // pending: the unpaid pending order simply becomes a staff-paid order.
        if (existing.payment_status === 'payment_pending' && body.paymentMethod === 'pay_to_staff') {
          await supabase
            .from('orders')
            .update({ payment_status: 'pay_to_staff' })
            .eq('id', existing.id)
            .eq('payment_status', 'payment_pending');
          return json({ ...replay, paymentStatus: 'pay_to_staff' });
        }
        // Retry of an online payment: reuse the same order and session —
        // never create a second order.
        if (existing.payment_status === 'payment_pending' && body.paymentMethod === 'pay_online') {
          const pay = await ensurePendingPaymentSession(
            supabase,
            existing as unknown as OrderRefRow,
            req,
          );
          if (pay.error) return json({ error: pay.error }, 400);
          if (pay.paid) {
            const payload = await buildConfirmedPayload(supabase, existing.id);
            if (payload) return json(payload);
          }
          return json({ ...replay, checkoutUrl: pay.url });
        }
        return json(replay);
      }

      // ── Verify restaurant exists and is Active ──
      const { data: restaurant, error: restError } = await supabase
        .from('restaurants')
        .select('id, name, status, currency, timezone')
        .eq('id', restaurantId)
        .maybeSingle();

      if (restError) throw restError;
      if (!restaurant || restaurant.status !== 'Active') {
        return json({ error: 'This restaurant is not available.' }, 400);
      }

      const orderCurrency = restaurant.currency ?? 'SEK';

      // ── Resolve resource and validate ──
      const resourceType = body.resourceType ?? 'restaurant';
      const resourceId = body.resourceId ?? restaurantId;
      let resourceName = restaurant.name;
      let departmentId: string | null = null;
      let eventId: string | null = null;
      let resourceServiceRow: {
        table_service_enabled: boolean;
        table_service_charge: number;
        room_service_enabled: boolean;
        room_service_charge: number;
      } | null = null;

      if (resourceType === 'department' && resourceId) {
        const { data: dept } = await supabase
          .from('departments')
          .select('id, name, restaurant_id, is_active, schedule_available, open_time, close_time, archived, table_service_enabled, table_service_charge, room_service_enabled, room_service_charge')
          .eq('id', resourceId)
          .maybeSingle();
        if (!dept || dept.restaurant_id !== restaurantId) {
          return json({ error: 'Invalid department for this restaurant.' }, 400);
        }
        if (dept.archived || !dept.is_active) {
          return json({ error: 'This department is not currently active.' }, 400);
        }
        // ── Automatic schedule-based availability ──
        // Independent of the manual is_active status (which is still checked
        // above and always takes priority). Only applies when the host enabled
        // the schedule for this department. Times are evaluated in the
        // restaurant's saved timezone, never the server's or visitor's zone.
        if (dept.schedule_available) {
          if (!isWithinDepartmentHours(dept.open_time, dept.close_time, restaurant.timezone ?? 'Europe/Stockholm')) {
            return json({ error: `We're closed for today. See you at ${dept.open_time ?? 'our next opening time'}.` }, 403);
          }
        }
        resourceName = dept.name;
        departmentId = dept.id;
        resourceServiceRow = dept;
      } else if (resourceType === 'event' && resourceId) {
        const { data: evt } = await supabase
          .from('events')
          .select('id, name, restaurant_id, status, table_service_enabled, table_service_charge, room_service_enabled, room_service_charge')
          .eq('id', resourceId)
          .maybeSingle();
        if (!evt || evt.restaurant_id !== restaurantId) {
          return json({ error: 'Invalid event for this restaurant.' }, 400);
        }
        if (evt.status === 'archived') {
          return json({ error: 'This event is no longer available.' }, 400);
        }
        resourceName = evt.name;
        eventId = evt.id;
        resourceServiceRow = evt;
      } else if (resourceType !== 'restaurant') {
        return json({ error: 'Invalid resource type.' }, 400);
      }

      // ── Validate the selected serving service against the saved host ──
      // configuration for this exact resource. The charge is taken from the
      // database, never from the request.
      const serviceResult = resolveService(body.service, resourceType, resourceServiceRow);
      if ('error' in serviceResult) {
        return json({ error: serviceResult.error }, 400);
      }
      const serviceType: 'table' | 'room' | null = body.service ? serviceResult.serviceType : null;
      const serviceLocation = serviceType ? serviceResult.serviceLocation : null;
      const serviceChargeMinor = serviceType ? serviceResult.serviceChargeMinor : 0;

      // ── Validate all dish IDs belong to this restaurant ──
      const dishIds = [...new Set([
        ...items.filter((i) => i.dishId).map((i) => i.dishId!),
        ...items.flatMap((i) => (i.selections ?? []).map((s) => s.dishId)),
        ...items.flatMap((i) => (Array.isArray(i.addOnIds) ? i.addOnIds : [])),
      ])];
      let dishes: DishRow[] = [];
      if (dishIds.length > 0) {
        const { data, error: dishError } = await supabase
          .from('dishes')
          .select('id, name, price, available, restaurant_id, section, category, department_id, event_id')
          .in('id', dishIds);
        if (dishError) throw dishError;
        dishes = (data ?? []) as DishRow[];
      }
      if (dishes.length !== dishIds.length) {
        return json({ error: 'One or more items could not be found. Please review your basket.' }, 400);
      }

      const comboIds = [...new Set(items.filter((i) => i.comboId).map((i) => i.comboId!))];
      const comboMap = new Map<string, ComboRow>();
      const groupsByCombo = new Map<string, ComboGroupRow[]>();
      if (comboIds.length > 0) {
        const { data: combos, error: comboError } = await supabase
          .from('combos')
          .select('id, restaurant_id, department_id, event_id, name, price, is_active')
          .in('id', comboIds);
        if (comboError) throw comboError;
        for (const c of (combos ?? []) as ComboRow[]) comboMap.set(c.id, c);

        const { data: groups, error: groupError } = await supabase
          .from('combo_groups')
          .select('id, combo_id, section, category, required_count, sort_order')
          .in('combo_id', comboIds);
        if (groupError) throw groupError;
        for (const g of (groups ?? []) as ComboGroupRow[]) {
          const list = groupsByCombo.get(g.combo_id) ?? [];
          list.push(g);
          groupsByCombo.set(g.combo_id, list);
        }
      }

      const dishMap = new Map<string, DishRow>();
      for (const d of dishes) {
        if (d.restaurant_id !== restaurantId) {
          return json({ error: 'One or more items do not belong to this restaurant.' }, 400);
        }
        if (!d.available) {
          return json({ error: `"${d.name}" is no longer available. Please review your basket.` }, 400);
        }
        dishMap.set(d.id, d);
      }

      // ── Fetch serving options for dishes that reference them ──
      const optionIds = [...new Set([
        ...items.filter((i) => i.servingOptionId).map((i) => i.servingOptionId!),
        ...items.flatMap((i) => (i.selections ?? []).filter((s) => s.servingOptionId).map((s) => s.servingOptionId!)),
      ])];
      const optionMap = new Map<string, ServingOptionRow>();
      if (optionIds.length > 0) {
        const { data: options, error: optError } = await supabase
          .from('dish_serving_options')
          .select('id, dish_id, label, price, is_active')
          .in('id', optionIds);
        if (optError) throw optError;
        for (const opt of (options ?? []) as ServingOptionRow[]) {
          optionMap.set(opt.id, opt);
        }
      }

      // ── Fetch removable ingredients for dishes that reference them ──
      const allRemovedIds = [...new Set(items.flatMap((i) => [
        ...(i.removedIngredientIds ?? []),
        ...(i.selections ?? []).flatMap((s) => s.removedIngredientIds ?? []),
      ]))];
      const variantMap = new Map<string, VariantRow>();
      const variantsByDish = new Map<string, VariantRow[]>();
      if (dishIds.length > 0) {
        const { data: variants, error: variantError } = await supabase
          .from('dish_variants')
          .select('id, dish_id, name, additional_price, is_active')
          .in('dish_id', dishIds);
        if (variantError) throw variantError;
        for (const v of (variants ?? []) as VariantRow[]) {
          variantMap.set(v.id, v);
          const list = variantsByDish.get(v.dish_id) ?? [];
          list.push(v);
          variantsByDish.set(v.dish_id, list);
        }
      }

      const ingredientMap = new Map<string, RemovableIngredientRow>();
      if (allRemovedIds.length > 0) {
        const { data: ingredients, error: ingError } = await supabase
          .from('dish_removable_ingredients')
          .select('id, dish_id, label, is_active')
          .in('id', allRemovedIds);
        if (ingError) throw ingError;
        for (const ing of (ingredients ?? []) as RemovableIngredientRow[]) {
          ingredientMap.set(ing.id, ing);
        }
      }

      // ── Server-side price calculation ──
      let totalMinor = 0;
      let itemCount = 0;
      const orderItems: {
        dish_id: string | null;
        combo_id?: string;
        selections?: ComboSelectionSnapshot[];
        name: string;
        price_minor: number;
        quantity: number;
        line_total_minor: number;
        serving_option_id: string | null;
        serving_label: string | null;
        removed_ingredients: string;
        additional_request: string;
        variant_id?: string | null;
        variant_name?: string | null;
        variant_additional_minor?: number | null;
        add_ons?: { id: string; name: string; price_minor: number }[];
      }[] = [];

      for (const item of items) {
        if (item.comboId) {
          const combo = comboMap.get(item.comboId);
          if (!combo) {
            return json({ error: 'One of the combos in your basket is no longer available. Please review your basket.' }, 400);
          }
          for (const selection of item.selections ?? []) {
            if ((variantsByDish.get(selection.dishId) ?? []).some((v) => v.is_active)) {
              return json({ error: 'A dish with options cannot be added to a combo yet. Please review your basket.' }, 400);
            }
          }
          const pricing = priceComboLine({
            combo,
            groups: groupsByCombo.get(combo.id) ?? [],
            selections: item.selections ?? [],
            additionalRequest: item.additionalRequest,
            dishes: dishMap,
            options: optionMap,
            ingredients: ingredientMap,
            scope: { departmentId, eventId } satisfies ResourceScope,
          });
          if (!pricing.ok) return json({ error: pricing.error }, 400);
          const comboLineTotal = pricing.unitMinor * item.quantity;
          totalMinor += comboLineTotal;
          itemCount += item.quantity;
          orderItems.push({
            dish_id: null,
            combo_id: combo.id,
            name: combo.name,
            price_minor: pricing.unitMinor,
            quantity: item.quantity,
            line_total_minor: comboLineTotal,
            serving_option_id: null,
            serving_label: null,
            removed_ingredients: '',
            additional_request: pricing.additionalRequest,
            selections: pricing.selections,
          });
          continue;
        }

        const dish = item.dishId ? dishMap.get(item.dishId) : undefined;
        if (!dish) {
          return json({ error: 'Invalid item in basket.' }, 400);
        }

        let priceMinor: number | null;
        let servingLabel: string | null = null;
        let servingOptionId: string | null = null;
        let removedIngredientsText = '';
        let additionalRequest = '';

        if (item.servingOptionId) {
          const opt = optionMap.get(item.servingOptionId);
          if (!opt) {
            return json({ error: `The selected serving option for "${dish.name}" is no longer available.` }, 400);
          }
          if (opt.dish_id !== item.dishId) {
            return json({ error: 'Invalid serving option for this item.' }, 400);
          }
          if (!opt.is_active) {
            return json({ error: `The serving option "${opt.label}" for "${dish.name}" is no longer available.` }, 400);
          }
          priceMinor = parsePriceMinor(opt.price);
          servingLabel = opt.label;
          servingOptionId = opt.id;
        } else {
          priceMinor = parsePriceMinor(dish.price);
        }

        const dishVariants = (variantsByDish.get(dish.id) ?? []).filter((v) => v.is_active);
        let selectedVariant: VariantRow | null = null;
        let variantAdditionalMinor: number | null = null;
        if (dishVariants.length > 0 || item.variantId) {
          if (!item.variantId) {
            return json({ error: `Please choose an option for "${dish.name}".` }, 400);
          }
          const variant = variantMap.get(item.variantId);
          if (!variant || variant.dish_id !== dish.id) {
            return json({ error: `The selected option for "${dish.name}" is not valid. Please review your basket.` }, 400);
          }
          if (!variant.is_active) {
            return json({ error: `The option "${variant.name}" for "${dish.name}" is no longer available.` }, 400);
          }
          const extraMinor = parsePriceMinor(variant.additional_price);
          if (extraMinor === null) {
            return json({ error: `The price for the option "${variant.name}" is not valid.` }, 400);
          }
          selectedVariant = variant;
          variantAdditionalMinor = extraMinor;
          if (priceMinor !== null) priceMinor += extraMinor;
        }

        if (item.addOnIds !== undefined && (!Array.isArray(item.addOnIds) || item.addOnIds.length > 50)) {
          return json({ error: 'Invalid add-ons for an item.' }, 400);
        }
        const expectedAddOnCategory = dish.section === 'drinks' ? 'drink_add_ons' : 'food_add_ons';
        const addOnRows: { id: string; name: string; price_minor: number }[] = [];
        for (const addOnId of item.addOnIds ?? []) {
          const addOn = dishMap.get(addOnId);
          if (!addOn || addOn.section !== 'add_on' || addOn.category !== expectedAddOnCategory) {
            return json({ error: `One of the add-ons for "${dish.name}" is no longer available. Please review your basket.` }, 400);
          }
          const addOnPriceMinor = parsePriceMinor(addOn.price);
          if (addOnPriceMinor === null) {
            return json({ error: `The price for the add-on "${addOn.name}" is not valid.` }, 400);
          }
          addOnRows.push({ id: addOn.id, name: addOn.name, price_minor: addOnPriceMinor });
          if (priceMinor !== null) priceMinor += addOnPriceMinor;
        }

        // ── Validate removable ingredient IDs ──
        const removedIds = item.removedIngredientIds ?? [];
        if (removedIds.length > 0) {
          const validatedLabels: string[] = [];
          for (const ingId of removedIds) {
            const ing = ingredientMap.get(ingId);
            if (!ing) {
              return json({ error: `One of the selected removals for "${dish.name}" is no longer available.` }, 400);
            }
            if (ing.dish_id !== item.dishId) {
              return json({ error: 'Invalid removable ingredient for this item.' }, 400);
            }
            if (!ing.is_active) {
              return json({ error: `The removal option "${ing.label}" for "${dish.name}" is no longer available.` }, 400);
            }
            validatedLabels.push(`no ${ing.label}`);
          }
          removedIngredientsText = validatedLabels.join(', ');
        }

        if (item.additionalRequest !== undefined && item.additionalRequest !== null) {
          if (typeof item.additionalRequest !== 'string') {
            return json({ error: 'Invalid request for an item.' }, 400);
          }
          additionalRequest = item.additionalRequest.trim();
          if (additionalRequest.length > MAX_REQUEST_CHARS || additionalRequest.split(/\s+/).filter(Boolean).length > MAX_REQUEST_WORDS) {
            return json({ error: `The request for "${dish.name}" can be at most ${MAX_REQUEST_WORDS} words.` }, 400);
          }
        }

        if (priceMinor === null) {
          return json({ error: `Could not determine the price for "${dish.name}".` }, 400);
        }
        const lineTotal = priceMinor * item.quantity;
        totalMinor += lineTotal;
        itemCount += item.quantity;
        orderItems.push({
          dish_id: dish.id,
          name: dish.name,
          price_minor: priceMinor,
          quantity: item.quantity,
          line_total_minor: lineTotal,
          serving_option_id: servingOptionId,
          serving_label: servingLabel,
          removed_ingredients: removedIngredientsText,
          additional_request: additionalRequest,
          variant_id: selectedVariant?.id ?? null,
          variant_name: selectedVariant?.name ?? null,
          variant_additional_minor: variantAdditionalMinor,
          add_ons: addOnRows,
        });
      }

      const tipResult = resolveTip(body.tip, totalMinor);
      if ('error' in tipResult) {
        return json({ error: tipResult.error }, 400);
      }
      const subtotalMinor = totalMinor;
      const finalTotalMinor = subtotalMinor + tipResult.tipMinor + serviceChargeMinor;

      // Check online-payment readiness before inserting an order. The later
      // session check repeats this guard in case the account status changes.
      if (body.paymentMethod === 'pay_online') {
        const account = await getConnectedAccount(supabase, restaurantId);
        if (!account || account.onboarding_status !== 'connected') {
          return json({ error: 'Online payment is not available for this restaurant yet. Please pay the staff instead.' }, 400);
        }
      }

      // ── Generate unique order number ──
      let orderNumber = '';
      let attempts = 0;
      while (attempts < 5) {
        const candidate = await supabase.rpc('generate_order_number');
        if (candidate.error) throw candidate.error;
        orderNumber = candidate.data as string;
        const { data: conflict } = await supabase
          .from('orders')
          .select('id')
          .eq('order_number', orderNumber)
          .maybeSingle();
        if (!conflict) break;
        attempts++;
      }
      if (!orderNumber) {
        return json({ error: 'Could not generate a unique order number. Please try again.' }, 500);
      }

      // ── Insert order ──
      const { data: order, error: orderError } = await supabase
        .from('orders')
        .insert({
          order_number: orderNumber,
          restaurant_id: restaurantId,
          department_id: departmentId,
          event_id: eventId,
          resource_type: resourceType,
          resource_name: resourceName,
          restaurant_name: restaurant.name,
          status: 'new',
          payment_status: paymentStatus,
          subtotal_minor: subtotalMinor,
          tip_option: tipResult.tipOption,
          tip_minor: tipResult.tipMinor,
          service_type: serviceType,
          service_location: serviceLocation,
          service_charge_minor: serviceChargeMinor,
          total_minor: finalTotalMinor,
          currency: orderCurrency,
          idempotency_key: idempotencyKey,
          item_count: itemCount,
          mobile_number: mobileNumber,
        })
        .select('id, restaurant_id, order_number, status, payment_status, total_minor, subtotal_minor, tip_option, tip_minor, currency, item_count, created_at, restaurant_name, resource_name, resource_type, department_id, event_id, mobile_number, service_type, service_location, service_charge_minor')
        .single();

      if (orderError) {
        // If it's a unique constraint violation on idempotency_key, a duplicate
        // request raced us — re-query and return the existing order.
        if (orderError.code === '23505') {
          const { data: raced } = await supabase
            .from('orders')
            .select('id, restaurant_id, order_number, status, payment_status, total_minor, subtotal_minor, tip_option, tip_minor, currency, item_count, created_at, restaurant_name, resource_name, resource_type, department_id, event_id, mobile_number, service_type, service_location, service_charge_minor')
            .eq('idempotency_key', idempotencyKey)
            .maybeSingle();
          if (raced) {
            const { data: racedItems } = await supabase
              .from('order_items')
              .select('name, price_minor, quantity, line_total_minor, serving_label, variant_name, removed_ingredients, add_ons')
              .eq('order_id', raced.id);
            return json({
              orderId: raced.id,
              orderNumber: raced.order_number,
              status: raced.status,
              paymentStatus: raced.payment_status,
              totalMinor: raced.total_minor,
              subtotalMinor: raced.subtotal_minor,
              tipOption: raced.tip_option,
              tipMinor: raced.tip_minor,
              currency: raced.currency,
              itemCount: raced.item_count,
              createdAt: raced.created_at,
              restaurantName: raced.restaurant_name,
              resourceName: raced.resource_name,
              resourceType: raced.resource_type,
              serviceType: raced.service_type,
              serviceLocation: raced.service_location,
              serviceChargeMinor: raced.service_charge_minor,
              mobileNumber: raced.mobile_number ?? mobileNumber!,
              items: (racedItems ?? []).map((i: { name: string; price_minor: number; quantity: number; line_total_minor: number; serving_label: string | null; variant_name: string | null; removed_ingredients: string; add_ons: { name: string; price_minor: number }[] | null }) => ({
                name: i.name,
                priceMinor: i.price_minor,
                quantity: i.quantity,
                lineTotalMinor: i.line_total_minor,
                servingLabel: i.serving_label,
                variantName: i.variant_name,
                removedIngredients: i.removed_ingredients,
                addOns: (i.add_ons ?? []).map((a) => ({ name: a.name, priceMinor: a.price_minor })),
              })),
              idempotent: true,
            });
          }
        }
        throw orderError;
      }

      // ── Insert order items ──
      const itemsToInsert = orderItems.map((i) => ({
        order_id: order!.id,
        dish_id: i.dish_id,
        combo_id: i.combo_id ?? null,
        selections: i.selections ?? null,
        name: i.name,
        price_minor: i.price_minor,
        quantity: i.quantity,
        line_total_minor: i.line_total_minor,
        serving_option_id: i.serving_option_id ?? null,
        serving_label: i.serving_label ?? null,
        removed_ingredients: i.removed_ingredients,
        additional_request: i.additional_request,
        variant_id: i.variant_id ?? null,
        variant_name: i.variant_name ?? null,
        variant_additional_minor: i.variant_additional_minor ?? null,
        add_ons: i.add_ons ?? [],
      }));

      const { error: itemsError } = await supabase
        .from('order_items')
        .insert(itemsToInsert);

      if (itemsError) throw itemsError;

      // ── Online payment: start the hosted Stripe Checkout Session ──
      let checkoutUrl: string | null = null;
      if (body.paymentMethod === 'pay_online') {
        const pay = await ensurePendingPaymentSession(
          supabase,
          order as unknown as OrderRefRow,
          req,
        );
        if (pay.error) return json({ error: pay.error }, 400);
        if (pay.paid) {
          const payload = await buildConfirmedPayload(supabase, order!.id);
          if (payload) return json(payload);
        }
        checkoutUrl = pay.url ?? null;
      }

      // ── Enqueue department ticket for the local print agent (best effort) ──
      // Online orders print only after verified payment (see finalizeVerifiedPayment).
      if (departmentId && body.paymentMethod !== 'pay_online') {
        const { data: deptPrinter } = await supabase
          .from('departments')
          .select('printer_enabled, printer_name, printer_connection, printer_ip, printer_port')
          .eq('id', departmentId)
          .maybeSingle();
        if (deptPrinter?.printer_enabled && deptPrinter.printer_ip) {
          await supabase.from('print_jobs').insert({
            order_id: order!.id,
            department_id: departmentId,
            restaurant_id: restaurantId,
            printer: {
              name: deptPrinter.printer_name ?? 'Printer',
              connection: deptPrinter.printer_connection ?? 'lan',
              ip: deptPrinter.printer_ip,
              port: deptPrinter.printer_port ?? 9100,
              paperWidthMm: 80,
            },
            ticket: {
              orderId: order!.id,
              orderNumber: order!.order_number,
              status: order!.status,
              paymentStatus: order!.payment_status,
              tipMinor: order!.tip_minor,
              serviceType: order!.service_type,
              serviceLocation: order!.service_location,
              serviceChargeMinor: order!.service_charge_minor,
              totalMinor: order!.total_minor,
              currency: orderCurrency,
              createdAt: order!.created_at,
              restaurantName: order!.restaurant_name,
              resourceName: order!.resource_name,
              resourceType: order!.resource_type,
              mobileNumber: order!.mobile_number,
              items: orderItems.map((i) => ({
                name: i.name,
                priceMinor: i.price_minor,
                quantity: i.quantity,
                lineTotalMinor: i.line_total_minor,
                servingLabel: i.serving_label ?? null,
                variantName: i.variant_name ?? null,
                removedIngredients: i.removed_ingredients,
                addOns: (i.add_ons ?? []).map((a) => ({ name: a.name, priceMinor: a.price_minor })),
              })),
            },
          });
        }
      }

      // ── Log initial status ──
      await supabase
        .from('order_status_log')
        .insert({
          order_id: order!.id,
          from_status: null,
          to_status: 'new',
          changed_by: null,
        });

      return json({
        orderId: order!.id,
        orderNumber: order!.order_number,
        status: order!.status,
        paymentStatus: order!.payment_status,
        totalMinor: order!.total_minor,
        subtotalMinor: order!.subtotal_minor,
        tipOption: order!.tip_option,
        tipMinor: order!.tip_minor,
        serviceType: order!.service_type,
        serviceLocation: order!.service_location,
        serviceChargeMinor: order!.service_charge_minor,
        currency: order!.currency,
        itemCount: order!.item_count,
        createdAt: order!.created_at,
        restaurantName: order!.restaurant_name,
        resourceName: order!.resource_name,
        resourceType: order!.resource_type,
        mobileNumber: order!.mobile_number ?? mobileNumber!,
        items: orderItems.map((i) => ({
          name: i.name,
          priceMinor: i.price_minor,
          quantity: i.quantity,
          lineTotalMinor: i.line_total_minor,
          addOns: (i.add_ons ?? []).map((a) => ({ name: a.name, priceMinor: a.price_minor })),
          servingLabel: i.serving_label,
          variantName: i.variant_name,
          removedIngredients: i.removed_ingredients,
        })),
        checkoutUrl: checkoutUrl ?? undefined,
        idempotent: false,
      });
    }

    // ─── Action: list combos for a visitor resource ───
    if (body.action === 'combos') {
      if (!body.restaurantId) return json({ error: 'Missing restaurant.' }, 400);
      const scope: ResourceScope = {
        departmentId: body.resourceType === 'department' ? body.resourceId ?? null : null,
        eventId: body.resourceType === 'event' ? body.resourceId ?? null : null,
      };
      const combos = await listCombosForScope(supabase, body.restaurantId, scope);
      return json({ combos });
    }

    // ─── Action: update status (host) ───
    if (body.action === 'status') {
      // The RPC's ownership check resolves auth.uid(), so the caller's verified
      // JWT must be forwarded. The service-role client alone has no user
      // identity and would reject every legitimate host.
      const authHeader = req.headers.get('Authorization') ?? '';
      const callerToken = authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : '';
      if (!callerToken) {
        return json({ error: 'Please sign in to continue.' }, 401);
      }

      const authed = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: `Bearer ${callerToken}` } },
      });
      const { data: userData, error: userError } = await authed.auth.getUser(callerToken);
      if (userError || !userData?.user) {
        return json({ error: 'Your session has expired. Please sign in again.' }, 401);
      }

      const { orderId, newStatus } = body;
      if (!orderId || !newStatus) {
        return json({ error: 'Missing order ID or status.' }, 400);
      }
      if (!['accepted', 'completed', 'cancelled'].includes(newStatus)) {
        return json({ error: 'Invalid status.' }, 400);
      }

      const { data, error } = await authed.rpc('update_order_status', {
        p_order_id: orderId,
        p_new_status: newStatus,
      });

      if (error) {
        return json({ error: error.message }, 400);
      }

      return json({ success: true });
    }

    // ─── Action: verify an online payment (called when the visitor returns) ───
    if (body.action === 'payment_status') {
      if (!body.orderId) return json({ error: 'Missing order.' }, 400);
      return json(await verifyOnlinePayment(supabase, body.orderId));
    }

    return json({ error: 'Unknown action.' }, 400);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'An unexpected error occurred.' }, 500);
  }
});
