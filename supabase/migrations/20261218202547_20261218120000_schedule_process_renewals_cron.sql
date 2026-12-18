/*
# Schedule the subscription renewal expiry sweep

## Purpose
The subscription-api edge function exposes a `process-renewals` route that
expires host subscriptions whose paid period has ended without a renewal
(Stripe owns recurring charging and reports renewals via webhooks; this sweep
only mirrors non-renewal expiry). pg_cron + pg_net were enabled earlier, and
`get_renewal_scheduler_secret()` reads the bearer token from Vault — but no
schedule was ever created, so `cron.job` was empty and the sweep never ran.

1. Scheduled Jobs
- `process-renewals` (fixed jobname): every 15 minutes, POSTs to the deployed
  subscription-api edge function with `Authorization: Bearer <secret>` read
  live from Vault at each run. The route is idempotent, so a repeated or
  missed POST is harmless.
2. Security
- The secret is never stored in the schedule definition; it is read from
  `vault.decrypted_secrets` via the existing SECURITY DEFINER function at
  execution time.
3. Important notes
- Idempotent: any existing `process-renewals` job is unscheduled first, so
  re-running this migration cannot create duplicates.
- The edge function URL is fixed to this project's functions domain.
*/

DO $$
DECLARE
  v_url text := 'https://mnoqtlwafknnxmakghhu.supabase.co/functions/v1/subscription-api/process-renewals';
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'process-renewals') THEN
    PERFORM cron.unschedule('process-renewals');
  END IF;
  PERFORM cron.schedule(
    'process-renewals',
    '*/15 * * * *',
    format(
      $job$SELECT net.http_post(url := %L, headers := jsonb_build_object('Authorization', 'Bearer ' || public.get_renewal_scheduler_secret()))$job$,
      v_url
    )
  );
END $$;
