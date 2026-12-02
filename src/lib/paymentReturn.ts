// Return context for the Stripe Checkout redirect. The URL carries only the
// order id and pay state; this context tells VisitorPage which portal scope
// the returning visitor belongs to. Nothing here authorizes anything — the
// backend independently verifies the payment against Stripe.

export interface CheckoutReturnContext {
  orderId: string;
  restaurantId: string;
  resourceType: string;
  resourceId?: string;
}

const KEY = 'vp_pay_return';

export function persistReturnContext(ctx: CheckoutReturnContext): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(ctx));
  } catch {
    // ignore quota errors
  }
}

export function readReturnContext(): CheckoutReturnContext | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CheckoutReturnContext;
    if (!parsed || typeof parsed.orderId !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearReturnContext(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}

export type { CheckoutReturnContext };
