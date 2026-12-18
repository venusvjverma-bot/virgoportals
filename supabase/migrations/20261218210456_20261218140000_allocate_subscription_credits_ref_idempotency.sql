/*
# Ref-based idempotency for allocate_subscription_credits

## Purpose
Two confirmed bugs in the purchase/renewal flow, both caused by idempotency
keyed on (subscription_id, cycle_number) instead of the payment identity:

1. Re-purchase after expiry granted no credits: the checkout webhook always
   passed p_cycle_number = 1, and the subscription's old succeeded cycle-1
   payment row made the function return allocated = false even though the
   new Stripe charge had a different payment reference. The host paid and
   got nothing; the row stayed incomplete.
2. Double allocation on one renewal: Stripe sends both invoice.paid and
   invoice.payment_succeeded for the same invoice. The two events have
   different event ids, so the webhook-event claim passed twice, and each
   pass computed a different next cycle number — the cycle-based check never
   recognized the duplicate. One charge, credits twice, period +2 months.

## Change
- `allocate_subscription_credits(uuid, uuid, integer, text)` now checks
  idempotency by provider_payment_ref FIRST: if a payment row with the same
  reference already exists (any status), the payment was already processed —
  return allocated = false. The reference (`in_<invoice id>` for renewals)
  is the stable payment identity shared by both invoice event types.
- The cycle-based check remains only as a fallback for callers without a
  reference and to keep declining previously failed cycles.
- The pending-reservation behavior is unchanged: a 'pending' row created by
  process_subscription_renewal (which has no reference yet) is still
  confirmed by this call, whether matched by reference-after-update or by
  (subscription_id, cycle_number).
- The existing partial unique index `uq_subscription_payments_provider_ref`
  on provider_payment_ref (non-null) already guarantees one row per payment
  identity; no new index is required.
- Callers in the checkout webhook now compute the initial cycle as
  max(existing) + 1 (same as renewals), so a fresh subscription still gets
  cycle 1 while a re-purchase continues the sequence instead of colliding
  with the old cycle-1 row.

## Security
Unchanged: SECURITY DEFINER, search_path = public, EXECUTE revoked from
PUBLIC/anon/authenticated and granted to service_role only.
*/

CREATE OR REPLACE FUNCTION public.allocate_subscription_credits(
  p_restaurant_id uuid,
  p_package_id uuid,
  p_cycle_number integer,
  p_provider_payment_ref text
)
RETURNS TABLE(allocated boolean, new_balance numeric(12,6), period_end timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_subscription host_subscriptions;
  v_package subscription_packages;
  v_existing subscription_payments;
  v_balance numeric(12,6);
  v_new_balance numeric(12,6);
  v_new_period_end timestamptz;
  v_target_year integer;
  v_target_month integer;
  v_last_day integer;
BEGIN
  IF p_cycle_number < 1 THEN
    RAISE EXCEPTION 'Cycle number must be positive';
  END IF;

  SELECT * INTO v_subscription FROM host_subscriptions
    WHERE restaurant_id = p_restaurant_id FOR UPDATE;
  IF v_subscription.id IS NULL THEN
    RAISE EXCEPTION 'Subscription not found';
  END IF;

  SELECT * INTO v_package FROM subscription_packages WHERE id = p_package_id;
  IF v_package.id IS NULL THEN
    RAISE EXCEPTION 'Package not found';
  END IF;

  -- Idempotency, pass 1 — payment identity. The provider payment reference
  -- (e.g. 'in_<invoice id>') is identical across event types and replays for
  -- the same charge. Any existing row with this reference means the payment
  -- was already confirmed (or declined and recorded): never allocate again.
  -- Exception: a pending reservation for this exact subscription+cycle that
  -- already carries the reference is the row this call confirms.
  IF p_provider_payment_ref IS NOT NULL AND p_provider_payment_ref <> '' THEN
    SELECT * INTO v_existing FROM subscription_payments
      WHERE provider_payment_ref = p_provider_payment_ref;
    IF v_existing.id IS NOT NULL THEN
      IF v_existing.status = 'pending'
         AND v_existing.subscription_id = v_subscription.id
         AND v_existing.cycle_number = p_cycle_number THEN
        NULL; -- fall through: this call confirms the reserved cycle
      ELSE
        RETURN QUERY SELECT false,
          (SELECT balance FROM host_credits WHERE restaurant_id = p_restaurant_id),
          v_subscription.period_end;
        RETURN;
      END IF;
    END IF;
  END IF;

  -- Idempotency, pass 2 — cycle fallback (only when no reference was given
  -- or the reference was new). A succeeded or failed row for this cycle
  -- without our reference means the cycle was already claimed by a
  -- different payment and must not be double-counted.
  IF v_existing.id IS NULL THEN
    SELECT * INTO v_existing FROM subscription_payments
      WHERE subscription_id = v_subscription.id
        AND cycle_number = p_cycle_number;
    IF v_existing.id IS NOT NULL AND v_existing.status <> 'pending' THEN
      RETURN QUERY SELECT false,
        (SELECT balance FROM host_credits WHERE restaurant_id = p_restaurant_id),
        v_subscription.period_end;
      RETURN;
    END IF;
  END IF;

  IF v_existing.id IS NOT NULL THEN
    UPDATE subscription_payments
      SET status = 'succeeded',
          provider_payment_ref = p_provider_payment_ref,
          paid_at = now()
    WHERE id = v_existing.id;
  ELSE
    -- No reservation exists (direct webhook confirmation path): create the
    -- succeeded row exactly as before.
    INSERT INTO subscription_payments (
      subscription_id, package_id, cycle_number, amount_cents, currency,
      status, provider, provider_payment_ref, paid_at
    ) VALUES (
      v_subscription.id, p_package_id, p_cycle_number, v_package.price_cents, 'SEK',
      'succeeded', v_subscription.provider, p_provider_payment_ref, now()
    );
  END IF;

  -- Add to the existing wallet (never reset). Creates a zero row if missing.
  INSERT INTO host_credits (restaurant_id, balance)
  VALUES (p_restaurant_id, 0)
  ON CONFLICT (restaurant_id) DO NOTHING;

  SELECT balance INTO v_balance FROM host_credits
    WHERE restaurant_id = p_restaurant_id FOR UPDATE;

  v_new_balance := v_balance + v_package.credits;

  UPDATE host_credits
  SET balance = v_new_balance, updated_at = now()
  WHERE restaurant_id = p_restaurant_id;

  INSERT INTO host_credit_adjustments (
    restaurant_id, operation, amount, previous_balance, resulting_balance
  )
  VALUES (
    p_restaurant_id, 'subscription', v_package.credits, v_balance, v_new_balance
  );

  -- Advance the period by one month from the anchor, clamped to month end
  -- (e.g. anchor 31 Jan → 28/29 Feb → 31 Mar). No drift.
  v_target_year := EXTRACT(YEAR FROM now());
  v_target_month := EXTRACT(MONTH FROM now()) + 1;
  IF v_target_month > 12 THEN
    v_target_month := 1;
    v_target_year := v_target_year + 1;
  END IF;
  v_last_day := EXTRACT(DAY FROM
    (date_trunc('month', make_date(v_target_year, v_target_month, 1)) + interval '1 month - 1 day')::date);
  v_new_period_end := make_timestamptz(
    v_target_year, v_target_month, LEAST(v_subscription.billing_anchor_day, v_last_day),
    EXTRACT(HOUR FROM v_subscription.period_end)::int, 0, 0, 'UTC'
  );

  UPDATE host_subscriptions
  SET period_start = v_subscription.period_end,
      period_end = v_new_period_end,
      package_id = coalesce(scheduled_package_id, package_id),
      scheduled_package_id = NULL,
      status = 'active',
      updated_at = now()
  WHERE id = v_subscription.id;

  RETURN QUERY SELECT true, v_new_balance, v_new_period_end;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.allocate_subscription_credits(uuid, uuid, integer, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.allocate_subscription_credits(uuid, uuid, integer, text) TO service_role;
