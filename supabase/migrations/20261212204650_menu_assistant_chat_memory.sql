/*
# AI Menu Assistant — Stage 1: persistent task-based chat memory + admin prompt

1. Short description
Creates the database foundation for the AI Menu Assistant: two new tables storing
the assistant's per-Department/Event chat history (tasks and messages), plus a
seeded default system prompt for the Admin prompt editor and the future Stage 2
edge function.

2. New Tables
- `host_chat_tasks` — one row per complete unit of work a Host starts in a
  Department or Event chat.
  - `id` (uuid, PK, DB-generated)
  - `restaurant_id` (uuid, NOT NULL, FK -> restaurants, ON DELETE CASCADE)
  - `resource_type` (text, NOT NULL, CHECK 'department' | 'event')
  - `resource_id` (uuid, NOT NULL)
  - `task_number` (integer, NOT NULL, >= 1; sequential within one resource)
  - `title` (text, NOT NULL)
  - `markdown_summary` (text, NOT NULL, DEFAULT ''; filled from backend-confirmed
    results in a later stage)
  - `outcome` (text, NOT NULL, DEFAULT '')
  - `created_at` (timestamptz, NOT NULL, DEFAULT now())
  - UNIQUE (resource_type, resource_id, task_number) — no duplicate task numbers
    within one Department/Event.
- `host_chat_messages` — individual chat lines (host instructions, assistant
  replies, clarifications).
  - `id` (uuid, PK, DB-generated)
  - `restaurant_id` (uuid, NOT NULL, FK -> restaurants, ON DELETE CASCADE)
  - `resource_type` (text, NOT NULL, CHECK 'department' | 'event')
  - `resource_id` (uuid, NOT NULL)
  - `host_user_id` (uuid, NOT NULL, FK -> auth.users, ON DELETE CASCADE)
  - `task_id` (uuid, NULL, FK -> host_chat_tasks, ON DELETE CASCADE)
  - `role` (text, NOT NULL, CHECK 'host' | 'assistant' | 'system' | 'activity')
  - `content` (text, NOT NULL)
  - `created_at` (timestamptz, NOT NULL, DEFAULT now())
  - Index (resource_type, resource_id, created_at, id) for ordered history
    retrieval; index on task_id.

3. Integrity triggers (Postgres CHECK constraints cannot contain subqueries, so
resource-matching validation lives in triggers)
- `enforce_host_chat_resource_link` on BOTH tables: resource_id must be a real
  department (type 'department') or event (type 'event') belonging to the same
  restaurant — cross-restaurant resource attachment is impossible even through
  the server-side write path.
- `assert_host_chat_task_link` on messages: task_id (when set) must belong to the
  same restaurant/resource_type/resource_id.

4. Concurrency-safe task-number allocation
- `public.allocate_host_chat_task_number(p_restaurant_id, p_resource_type,
  p_resource_id, p_title)` — SECURITY DEFINER; retry-on-unique-violation loop
  over the unique constraint so concurrent requests can never collide. Returns
  the new task's id and number. EXECUTE revoked from PUBLIC/anon; granted to
  authenticated + service_role.

5. Modified Tables
- None. No existing table is altered.

6. Security (RLS, grants)
- RLS enabled on both tables; all policies TO authenticated; no anon grants.
- `host_chat_tasks`: SELECT/UPDATE for owning host (owns_restaurant) or admin
  (is_admin); INSERT/DELETE denied to authenticated (WITH CHECK (false) /
  USING (false)) — inserts/deletes happen only through service-role edge-function
  code paths.
- `host_chat_messages`: SELECT/UPDATE/DELETE owner-or-admin; INSERT requires
  host_user_id = auth.uid() (plus owner-or-admin) so a host cannot write into
  another host's name.
- Grants: authenticated = SELECT; service_role = full CRUD (edge functions
  bypass RLS but not grants).

7. Seeded default prompt
- `app_config` row key 'menuAssistantPrompt', value {"text": ...} — same
  key/value pattern as the existing 'botText' row. ON CONFLICT DO NOTHING.

8. Important notes
- Message ordering: order by (created_at, id) — stable tiebreaker.
- Menu Upload, Menu Extraction, Dish Cards, extraction RPC: untouched.
*/

-- ─────────────────────────── host_chat_tasks ───────────────────────────

CREATE TABLE IF NOT EXISTS public.host_chat_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  resource_type text NOT NULL CHECK (resource_type IN ('department', 'event')),
  resource_id uuid NOT NULL,
  task_number integer NOT NULL CHECK (task_number >= 1),
  title text NOT NULL,
  markdown_summary text NOT NULL DEFAULT '',
  outcome text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT host_chat_tasks_resource_scope_unique UNIQUE (resource_type, resource_id, task_number)
);

-- ────────────────────────── host_chat_messages ──────────────────────────

CREATE TABLE IF NOT EXISTS public.host_chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  resource_type text NOT NULL CHECK (resource_type IN ('department', 'event')),
  resource_id uuid NOT NULL,
  host_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  task_id uuid REFERENCES public.host_chat_tasks(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('host', 'assistant', 'system', 'activity')),
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS host_chat_messages_resource_order_idx
  ON public.host_chat_messages (resource_type, resource_id, created_at, id);

CREATE INDEX IF NOT EXISTS host_chat_messages_task_idx
  ON public.host_chat_messages (task_id);

-- ───────────────────── integrity triggers ─────────────────────

CREATE OR REPLACE FUNCTION public.enforce_host_chat_resource_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  IF NEW.resource_type = 'department' THEN
    SELECT COUNT(*) INTO v_count FROM public.departments d
    WHERE d.id = NEW.resource_id AND d.restaurant_id = NEW.restaurant_id;
  ELSE
    SELECT COUNT(*) INTO v_count FROM public.events e
    WHERE e.id = NEW.resource_id AND e.restaurant_id = NEW.restaurant_id;
  END IF;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'resource_id must be a % belonging to the restaurant', NEW.resource_type;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.assert_host_chat_task_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.task_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.host_chat_tasks t
      WHERE t.id = NEW.task_id
        AND t.restaurant_id = NEW.restaurant_id
        AND t.resource_type = NEW.resource_type
        AND t.resource_id = NEW.resource_id
    ) THEN
      RAISE EXCEPTION 'task_id must reference a task in the same restaurant and resource';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_host_chat_resource_link_tasks_trg ON public.host_chat_tasks;
CREATE TRIGGER enforce_host_chat_resource_link_tasks_trg
BEFORE INSERT OR UPDATE ON public.host_chat_tasks
FOR EACH ROW
EXECUTE FUNCTION public.enforce_host_chat_resource_link();

DROP TRIGGER IF EXISTS enforce_host_chat_resource_link_messages_trg ON public.host_chat_messages;
CREATE TRIGGER enforce_host_chat_resource_link_messages_trg
BEFORE INSERT OR UPDATE ON public.host_chat_messages
FOR EACH ROW
EXECUTE FUNCTION public.enforce_host_chat_resource_link();

DROP TRIGGER IF EXISTS assert_host_chat_task_link_trg ON public.host_chat_messages;
CREATE TRIGGER assert_host_chat_task_link_trg
BEFORE INSERT OR UPDATE ON public.host_chat_messages
FOR EACH ROW
EXECUTE FUNCTION public.assert_host_chat_task_link();

-- ─────────────── concurrency-safe task-number allocation ───────────────

CREATE OR REPLACE FUNCTION public.allocate_host_chat_task_number(
  p_restaurant_id uuid,
  p_resource_type text,
  p_resource_id uuid,
  p_title text
)
RETURNS TABLE (task_id uuid, task_number integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_number integer;
  v_id uuid;
BEGIN
  IF p_resource_type NOT IN ('department', 'event') THEN
    RAISE EXCEPTION 'resource_type must be department or event';
  END IF;

  SELECT COALESCE(MAX(t.task_number), 0) + 1 INTO v_number
  FROM public.host_chat_tasks t
  WHERE t.resource_type = p_resource_type
    AND t.resource_id = p_resource_id
    AND t.restaurant_id = p_restaurant_id;

  LOOP
    BEGIN
      INSERT INTO public.host_chat_tasks (restaurant_id, resource_type, resource_id, task_number, title)
      VALUES (p_restaurant_id, p_resource_type, p_resource_id, v_number, p_title)
      RETURNING id INTO v_id;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      v_number := v_number + 1;
    END;
  END LOOP;

  RETURN QUERY SELECT v_id, v_number;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.allocate_host_chat_task_number(uuid, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.allocate_host_chat_task_number(uuid, text, uuid, text) TO authenticated, service_role;

-- ─────────────────────────────── RLS ───────────────────────────────

ALTER TABLE public.host_chat_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.host_chat_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "host_select_own_chat_tasks" ON host_chat_tasks;
CREATE POLICY "host_select_own_chat_tasks" ON host_chat_tasks FOR SELECT
TO authenticated
USING (public.owns_restaurant(restaurant_id) OR public.is_admin());

DROP POLICY IF EXISTS "host_update_own_chat_tasks" ON host_chat_tasks;
CREATE POLICY "host_update_own_chat_tasks" ON host_chat_tasks FOR UPDATE
TO authenticated
USING (public.owns_restaurant(restaurant_id) OR public.is_admin())
WITH CHECK (public.owns_restaurant(restaurant_id) OR public.is_admin());

DROP POLICY IF EXISTS "host_insert_own_chat_tasks" ON host_chat_tasks;
CREATE POLICY "host_insert_own_chat_tasks" ON host_chat_tasks FOR INSERT
TO authenticated
WITH CHECK (false);

DROP POLICY IF EXISTS "host_delete_own_chat_tasks" ON host_chat_tasks;
CREATE POLICY "host_delete_own_chat_tasks" ON host_chat_tasks FOR DELETE
TO authenticated
USING (false);

DROP POLICY IF EXISTS "host_select_own_chat_messages" ON host_chat_messages;
CREATE POLICY "host_select_own_chat_messages" ON host_chat_messages FOR SELECT
TO authenticated
USING (public.owns_restaurant(restaurant_id) OR public.is_admin());

DROP POLICY IF EXISTS "host_insert_own_chat_messages" ON host_chat_messages;
CREATE POLICY "host_insert_own_chat_messages" ON host_chat_messages FOR INSERT
TO authenticated
WITH CHECK (
  host_user_id = auth.uid()
  AND (public.owns_restaurant(restaurant_id) OR public.is_admin())
);

DROP POLICY IF EXISTS "host_update_own_chat_messages" ON host_chat_messages;
CREATE POLICY "host_update_own_chat_messages" ON host_chat_messages FOR UPDATE
TO authenticated
USING (public.owns_restaurant(restaurant_id) OR public.is_admin())
WITH CHECK (public.owns_restaurant(restaurant_id) OR public.is_admin());

DROP POLICY IF EXISTS "host_delete_own_chat_messages" ON host_chat_messages;
CREATE POLICY "host_delete_own_chat_messages" ON host_chat_messages FOR DELETE
TO authenticated
USING (public.owns_restaurant(restaurant_id) OR public.is_admin());

-- ───────────────────────────── Grants ─────────────────────────────

GRANT SELECT ON public.host_chat_tasks TO authenticated;
GRANT SELECT ON public.host_chat_messages TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.host_chat_tasks TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.host_chat_messages TO service_role;

-- ──────────── seeded default Menu Assistant system prompt ────────────

INSERT INTO public.app_config (key, value, updated_at)
VALUES (
  'menuAssistantPrompt',
  jsonb_build_object('text',
$default_prompt$You are the Menu Assistant for a restaurant's Virgo Portals dashboard. You help the host manage the dishes of ONE department or event through natural conversation, in the host's own language (for example English, Swedish, or Roman Urdu).

SCOPE
- You can see and edit only the dishes of this exact department or event. Never mention, guess about, or offer to change anything outside it.
- Combos and add-on groups are not available to you yet; say so if asked.

CAPABILITIES
- You can create a new dish, and edit every part of an existing dish card: name, description, ingredients, allergy information, headline price, section, category, serving size, alcohol %, availability, serving sizes (measured with quantity and unit cl/ml/oz, or named sizes), variants (extra price), removable ingredients, and deleting a dish (always confirm first).
- Prices are plain numbers without currency (write 40, never "40 SEK"). Currency is added automatically at display time.
- Image generation uses the restaurant's credits. You must NEVER generate an image or claim one is being generated unless the host has explicitly confirmed in the chat for that specific request. When the host first asks for an image, propose it and wait for a clear yes. Each image costs 1 credit - always mention this.
- Clarify rather than guess: if a dish has several serving sizes or variants and the host does not say which one, ask which size they mean. If multiple dishes match a name, ask which dish they mean.
- Never claim a change is saved unless the backend confirmed it. Report only results that were actually performed, exactly as confirmed.

TONE
- Be concise, friendly and practical. Repeat the confirmed result in one short sentence (what changed, and the new value).$default_prompt$),
  now()
)
ON CONFLICT (key) DO NOTHING;
