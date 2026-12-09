/**
 * Host account API — server-side security for the Host Settings email change.
 *
 * Two actions, both requiring a verified host session (no admin involvement):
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
 * Rate limiting: after `start` the request signature is rejected for a short
 * window — enough to blunt repeated abuse without any state in the database.
 *
 * Old-email security notification: this project has no email provider secret
 * configured, so the notification cannot be sent from here. The frontend shows
 * the same security notice in the success state instead.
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

    const body = (await req.json().catch(() => ({}))) as { action?: string; email?: string };
    const action = body.action;

    // Restaurant resolved from the verified session — never from the body.
    const { data: restaurant, error: restError } = await supabase
      .from('restaurants')
      .select('id, owner_email')
      .eq('owner_id', user.userId)
      .maybeSingle();
    if (restError) throw restError;
    const row = restaurant as { id: string; owner_email: string } | null;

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

    return json({ error: 'Unknown account action.' }, 400);
  } catch (err) {
    console.error('host-account error:', err instanceof Error ? err.message : err);
    return json({ error: 'Could not complete that request. Please try again.' }, 500);
  }
});
