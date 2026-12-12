/*
# Trim residual table privileges on the new host chat tables

1. Short description
Completes the previous grants-tightening migration: `authenticated` and
`service_role` still held the table-level TRUNCATE, REFERENCES and TRIGGER
privileges that Supabase grants by default. The combo tables received the same
cleanup in migration 20261103154653.

2. Security changes
- `host_chat_tasks` and `host_chat_messages`: REVOKE TRUNCATE, REFERENCES,
  TRIGGER from `authenticated` and `service_role`. SELECT/INSERT/UPDATE/DELETE
  are unchanged: authenticated keeps SELECT (RLS owner-scoped), service_role
  keeps full CRUD for the Stage 2 edge function.
*/

REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.host_chat_tasks FROM authenticated, service_role;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.host_chat_messages FROM authenticated, service_role;
