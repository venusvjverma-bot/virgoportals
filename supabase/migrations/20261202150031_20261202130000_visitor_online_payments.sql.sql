/*
# Visitor online payments (Stripe Connect Checkout)

1. Short descriptive title
   Order lifecycle support for verified online payments via Stripe Checkout.

2. Plain-English explanation
   Visitors can already pay staff in person ("pay_to_staff") or place test
   orders ("test_unpaid"). This migration adds the two states needed for real
   online payment through each restaurant's existing Stripe connected account:

   - `payment_pending`  — an internal order record created when the visitor
     chooses Pay Online, BEFORE payment completes. Not yet paid; the customer
     must never see a success confirmation in this state.
   - `paid`             — set ONLY after Stripe verifies the payment
     (authenticated webhook or a server-side session re-check). Only then is
     the customer-facing confirmation shown.

   A nullable `stripe_checkout_session_id` column stores the Stripe Checkout
   Session created for a pending order, so retries reuse the same session and
   delayed verification can re-fetch it server-side. The value comes only from
   the backend's own Stripe calls — never from the browser.

3. Modified tables
   - `orders`
     - `payment_status` CHECK widened from ('test_unpaid','pay_to_staff') to
       also allow ('payment_pending','paid'). Existing rows and values are
       untouched; no data is modified or removed.
     - NEW nullable column `stripe_checkout_session_id` (text) with a partial
       unique index (one session per order; NULL rows exempt).

4. Security changes
   - None. Row Level Security, policies and grants are unchanged. The new
     column is written only by the service role inside Edge Functions.

5. Important notes
   - Pay to Staff lifecycle is unchanged.
   - Safe to re-run: constraint is dropped/re-added by name; column and index
     use IF NOT EXISTS.
*/

-- Widen the payment_status lifecycle (no existing data is changed).
ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_payment_status_check;
ALTER TABLE public.orders ADD CONSTRAINT orders_payment_status_check
  CHECK (payment_status IN ('test_unpaid', 'pay_to_staff', 'payment_pending', 'paid'));

-- Checkout Session reference for pending online payments (service-role writes only).
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS stripe_checkout_session_id text;

CREATE UNIQUE INDEX IF NOT EXISTS orders_stripe_checkout_session_id_key
  ON public.orders (stripe_checkout_session_id)
  WHERE stripe_checkout_session_id IS NOT NULL;
