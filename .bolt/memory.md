# Project memory

## Product intent & audience

- Virgo Portals Web App: restaurant menu portal (Vite + React) with an admin dashboard (hosts, AI model integrations, default bot settings, usage metrics).
- Host Dashboard lets hosts customize their AI Assistant; Host Settings includes "Reset email ID" (reauth → new email → pending → confirm) and "Change password" (frontend-only, uses existing `updatePassword`).
- Visitor Checkout handles department and event orders; Host Subscription Checkout is out of scope.
- Hosts connect Stripe via a Connect Gateway page with status-driven flows: not_connected, setup_required, pending_verification, action_required, connected.

## Brand personality & voice

- Production-grade, clean, non-cookie-cutter UI; polished and reliable admin/host interfaces.
- Navigation strips are pure navigation — no action/utility icons that belong elsewhere.

## Visual design & UX direction

- React + Vite + Tailwind CSS + lucide-react icons; `@/` path alias maps to `src/`.
- Host Department/Event navigation strip: exactly Details | Menu | Bot | QR | Theme | Printer. No action icons.
- Reusable edit/save pattern: read-only display → Edit → Save/Cancel → unsaved-changes confirmation → success/error indicators → Reset changes restores last saved value.
- Multi-step flows (email/password change, deactivation) are single self-contained components with local step state, styled like dashboard rows; rows hide while a flow is open; Back exits.
- Stripe Hosted Checkout used for visitor payments; cannot be visually customized.
- Connect Gateway connected status: "Change information" button with "Opening Stripe…" loading state, repeat-click blocking, inline error on failure.
- Deactivation UI: three-step Settings flow — identity check (password + Restaurant ID), info screen with final button, result screen; login/portal screens use the exact deactivated message and a friendly portal-unavailable card for QR scans.

## Decisions, constraints & rationale

- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" edit/save via existing `adminSaveBotText` storage path; storage logic untouched.
- Stripe cancel flow: detect `pay=cancel` in return URL, clear state, open `CheckoutView` via `setOverlay('checkout')`. Frontend-only. Visitor basket persists via browser storage; checkout fields are component state only.
- Dish image generation: Atlas Cloud, model `openai/gpt-image-2.5-sunburst/text-to-image`, endpoint `https://api.atlascloud.ai/api/v1/model/generateImage`, configured via admin `model_settings`; quality low, jpeg, 1024x1024. File: `supabase/functions/dish-image/index.ts` (deployed) — 1-credit atomic deduction, refund-on-failure, idempotency via `clientRequestId`.
- User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a setting is unsupported.
- Stripe Connect "Change information": edge function action `create_express_dashboard_login_link` in `connect-gateway`; secrets server-side, `verifyUser()` auth, `stripe_account_id` from `restaurant_stripe_accounts` (never frontend).
- Auth/ownership: role resolution fully ID-based — `resolveSession()` matches restaurant by `owner_id = user.id`; admin via server-side `admin_users` allowlist; no authorization uses email. `restaurants.owner_email` is UNIQUE NOT NULL with trigger forcing it back on client updates — email sync requires a service-role edge function (implemented, live-verified; old-email security notification not implemented).
- Restaurant ID: `restaurants.id uuid`, DB-generated; never rendered in UI; only indirect exposure via visitor portal URL on QR screen.
- **Host Deactivation — implemented (backend live, statically verified; no live E2E):** new `'Deactivated'` status (distinct from admin `'Blocked'`); edge function `host-account` actions `verifyDeactivation` + `deactivateAccount`. Execution order: session identity → password reauth + Restaurant ID server-verified → other validations → final order check last → status flip + archives. Idempotent/retry-safe; only `completed`/`cancelled` orders allowed. Departments/events bulk-archived; dish image history archived. Stripe subscription cancelled immediately; no refunds; Connect reference preserved. Login block reads `Deactivated` from raw status; mid-session blocked at next token refresh. All data preserved. Admin-side reactivation excluded (manual). No DB migration needed.
- Pre-existing type errors fixed (minimal): opening-hours checker tolerates missing fields; duplicate checkout export removed; checkout refuses submit on unvalidatable phone.
- **AI Menu Assistant — planned, feasibility CONFIRMED including two follow-up features (no code/migrations written; awaiting approval):**
  - Chat overlay in Department/Event Menu for host natural-language menu edits; additive only.
  - Infra verified: `model_settings` rows `chatModel` + `extractModel` shared credential infra (keys server-side). `visitor-chat` reuses `chatModel` with `consume_rate_limit`, `check_host_credit`, `llm_usage` accounting.
  - Data model: `dishes` (`price` text, `serving`, `abv`, `available`, `section`, exactly one of `department_id`/`event_id`); `dish_serving_options`; `dish_variants`; `dish_removable_ingredients`. Price convention: bare numeric text, currency only at display.
  - Frontend anchors: `ResourceDetail.tsx` → `MenuView` (exclusive departmentId/eventId), `MenuView.onReload()` refreshes Dish Cards.
  - Architecture: new edge function `menu-assistant` (auth → ownership → resource-scope validation → scoped menu load → LLM with dedicated system prompt returning strict JSON `{reply, action?}` → backend validator: fuzzy dish match, field allowlist, type coercion, ambiguity → clarification, no write → RLS-scoped write → backend-confirmed result only).
  - **Confirmed capabilities:** 1) Create dish — reuse `createDish` + replace helpers in `src/lib/portal.ts`; new `create_dish` action; no DB change. 2) Auto-save — backend-confirmed write IS the save. 3) Full Dish Card control — validator must mirror all `DishCard.handleSave` rules server-side; reordering deferred. 4) Image generation — proposal-only, confirmation-gated; frontend calls existing `dish-image` after explicit host click. 5) Menu Upload/Extraction untouched (shared read-only config only).
  - **Persistent task-based chat memory — PARTIALLY supported as originally proposed:** single `host_chat_messages` table insufficient for task numbering/grouping. Revised design adds table `host_chat_tasks` (id, restaurant_id, resource_type, resource_id, task_number, title, markdown_summary, outcome, created_at) + nullable `task_id` column on `host_chat_messages`; task_number sequential per resource scope. Markdown summaries generated deterministically from backend-confirmed action results (never LLM-authored). Retrieval: all task summaries (compact) + last N raw messages injected into system prompt as working memory; token budget conscious. Isolation via same restaurant+resource filters. Memory is per Department/Event by design; no cross-resource recall.
  - **Live task activity display — FULLY supported, no DB change:** edge function streams SSE-style `activity` events (via Deno `ReadableStream`) from actual backend execution steps (not LLM narration), ending with final `{reply, action}` envelope. Overlay renders activity lines in light-grey within the in-progress bubble; ephemeral only — never persisted. Errors arrive as final stream events; fallback generic "Working…" state on stream break. One label per backend step; no fine-grained LLM sub-steps promised.
  - Total DB changes: `host_chat_messages` + `host_chat_tasks` only. Combos/add-ons out of scope for v1.

## Open questions & assumptions

- Awaiting user approval to implement the AI Menu Assistant stage by stage (architecture finalized pending sign-off).
- Whether reordering (sort order) should join v1 later.
- Optional: logging assistant-proposed image generations as message rows in `host_chat_messages…