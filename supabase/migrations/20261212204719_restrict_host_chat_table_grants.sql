/*
# Trim grants on the new host chat tables

1. Short description
The Supabase project grants every new table full privileges to anon,
authenticated and service_role by default (same situation the combo tables hit
in migration 20261103154653). This migration narrows the grants on the two new
AI Menu Assistant tables to the intended access model.

2. Security changes
- `host_chat_tasks` and `host_chat_messages`: REVOKE all privileges from `anon`
  (no anon policy exists; the frontend never touches these tables directly) and
  from `authenticated` except SELECT (the only verb its policies allow).
  service_role keeps full CRUD for the Stage 2 edge function.
- No RLS policy, table or column changes.
*/

REVOKE ALL ON public.host_chat_tasks FROM anon;
REVOKE ALL ON public.host_chat_messages FROM anon;

REVOKE INSERT, UPDATE, DELETE ON public.host_chat_tasks FROM authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.host_chat_messages FROM authenticated;
