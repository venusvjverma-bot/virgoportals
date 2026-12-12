# Project memory

## Product intent & audience

- Virgo Portals Web App: restaurant menu portal web app with an admin dashboard.
- Admin Dashboard manages hosts, AI model integrations, default bot settings, and usage metrics.
- Host Dashboard lets hosts customize their AI Assistant; Host Settings includes "Reset email ID" (reauth → new email → pending → confirm) and "Change password" (frontend-only, uses existing `updatePassword`).
- Visitor Checkout handles department and event orders; Host Subscription Checkout is out of scope.
- Hosts connect Stripe via a Connect Gateway page with status-driven flows: not_connected, setup_required, pending_verification, action_required, connected.

## Brand personality & voice

- Production-grade, clean, non-cookie-cutter UI; polished and reliable admin/host interfaces.
- Navigation strips are pure navigation — no action/utility icons that belong elsewhere.

## Visual design & UX direction

- React + Vite + Tailwind CSS + lucide-react icons; `@/` path alias maps to `src/`.
- Admin and Host dashboards share consistent layout/styling conventions.
- Host Department/Event navigation strip: exactly Details | Menu | Bot | QR | Theme | Printer. No action icons.
- Reusable edit/save pattern: read-only display → Edit → Save/Cancel → unsaved-changes confirmation → success/error indicators → Reset changes restores last saved value.
- Multi-step flows (email/password change, deactivation) are single self-contained components with local step state, styled like dashboard rows; rows hide while a flow is open; Back exits.
- Stripe Hosted Checkout used for visitor payments; cannot be visually customized.
- Connect Gateway connected status: "Change information" button with "Opening Stripe…" loading state, repeat-click blocking, inline error on failure.
- Deactivation UI (implemented): three-step Settings flow — identity check (password + Restaurant ID), info screen with final "Deactivate my account" button, result screen; login/portal screens use the exact deactivated message and a friendly portal-unavailable card for QR scans.

## Decisions, constraints & rationale

- Navigation strips remain navigation-only; action controls live in sections.
- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" edit/save via existing `adminSaveBotText` storage path; storage logic untouched.
- Stripe cancel flow: detect `pay=cancel` in return URL, clear state, open `CheckoutView` via `setOverlay('checkout')`. Frontend-only.
- Visitor basket persists via browser storage; checkout fields are component state only.
- Dish image generation: Atlas Cloud, model `openai/gpt-image-2.5-sunburst/text-to-image`, endpoint `https://api.atlascloud.ai/api/v1/model/generateImage`, configured via admin `model_settings`; quality low, jpeg, 1024x1024, background auto. File: `supabase/functions/dish-image/index.ts` (deployed).
- User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a setting is unsupported.
- Stripe Connect "Change information": edge function action `create_express_dashboard_login_link` in `connect-gateway`; service-side secret handling, `verifyUser()` auth, `stripe_account_id` from `restaurant_stripe_accounts` (never frontend).
- Auth/ownership architecture (verified): role resolution fully ID-based — `resolveSession()` matches restaurant by `owner_id = user.id`; admin via server-side `admin_users` allowlist; no authorization uses email. `restaurants.owner_email` is UNIQUE NOT NULL with a trigger (`guard_restaurant_columns_trg`) forcing it back on client updates — email sync requires a service-role edge function. Email change implemented and live-verified; old-email security notification not implemented (no email provider configured).
- Restaurant ID: `restaurants.id uuid`, DB-generated; never rendered in UI; only indirect exposure via visitor portal URL on QR screen.
- **Host Deactivation — IMPLEMENTED (backend live, statically verified; no live E2E run):**
  - New `'Deactivated'` status (distinct from admin `'Blocked'`); no DB migration needed.
  - Edge function `supabase/functions/host-account/index.ts`: `verifyDeactivation` (pre-flight password + Restaurant ID check) and `deactivateAccount` actions, deployed.
  - Execution order: session identity → password reauth + Restaurant ID server-verified → other validations → final order check (last, immediately before DB write) → status flip + archives. Idempotent/retry-safe. Only `completed`/`cancelled` orders allowed; `new`/`accepted` block with clear host-facing message; payment status irrelevant.
  - Departments/events bulk-archived (`archived` boolean; `'archived'` event status); nothing deleted; all records preserved.
  - Dish image history: ARCHIVED, not deleted (supersedes earlier deletion plan).
  - Stripe: subscription cancelled immediately via Stripe, separate from DB operation (never atomic); no refund automation; Connect account reference preserved, never disconnected; UI reports cancellation failure honestly for manual handling. In-flight payments: host settles manually (accepted gap).
  - Login block: `Deactivated` role read from raw restaurant status; mid-session hosts blocked at next token refresh; admin access unaffected.
  - Data preserved: profile, orders, subscription + top-up history, credits (never reset), Stripe references, guest mobile numbers, department/event records, dish image history + files.
  - Admin-side reactivation UI explicitly excluded (future task); reactivation is manual.
  - Statically verified: incorrect password/Restaurant ID/cross-restaurant attempts blocked; order blocking; archived-not-deleted. Build + type check pass; lint issues pre-existing only.
- Pre-existing type errors fixed (minimal): opening-hours checker tolerates missing fields; duplicate checkout export removed; dish image history type import restored; checkout refuses submit on unvalidatable phone.
- **AI Menu Assistant — PLANNED (inspection report delivered; awaiting approval; NO code/migrations written):**
  - Feature: chat overlay in Department/Event Menu for host natural-language menu edits ("Cappuccino ka price 60 SEK kar do"); additive only — never replaces Dish Card or Menu Extraction.
  - Verified findings: `model_settings` table rows `chatModel` (provider/api_key/model/endpoint/reasoning/tokens) + `extractModel` are the shared credential infra; keys stay server-side. `supabase/functions/menu-extract/index.ts`: `verifyUser()` + ownership via `restaurants .eq('owner_id', userId)`; OpenAI-compatible fetch, `providerHeaders()` (Azure `api-key` vs Bearer, Venice reasoning flag); writes via RPC `save_extracted_menu_dishes`. `supabase/functions/visitor-chat/index.ts` reuses `chatModel` with `consume_rate_limit` RPC, `check_host_credit` gate, `llm_usage` accounting, and scoped dish queries (`.eq('department_id'/event_id', resourceId)`).
  - Data model: `dishes` (`price` text, `serving`, `abv`, `available`, `section`, `department_id`/`event_id` exactly one scope); `dish_serving_options` (`label`, `price` text, `quantity` numeric, `unit` cl/ml/oz, `is_active`); `dish_variants`; `dish_removable_ingredients`. Price convention: bare numeric text, currency only at display via `restaurants.currency` — never write "40 SEK" into price.
  - Frontend: `ResourceDetail.tsx` mounts `MenuView` with exclusive departmentId/eventId (natural overlay home); `MenuView.onReload()` refreshes Dish Cards.
  - Proposed plan: new edge function `menu-assistant` (auth → ownership → resource-scope validation server-side → scoped menu load → LLM with dedicated system prompt returning strict JSON `{reply, action?}` → backend action validator: code-side fuzzy dish match, field allowlist, type coercion, ambiguity → clarification with no write → RLS-scoped write → backend-confirmed result only). New table `host_chat_messages` (per restaurant, resource_type, resource_id, host_user_id) with owner-scoped RLS. Combos/add-ons out of scope for v1.
  - Constraints accep…