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
- Deactivation UI: three-step Settings flow — identity check, info screen with final button, result screen; login/portal screens use the exact deactivated message and a friendly portal-unavailable card for QR scans.

## Decisions, constraints & rationale

- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" edit/save via existing `adminSaveBotText` storage path; storage logic untouched.
- Stripe cancel flow: detect `pay=cancel` in return URL, clear state, open `CheckoutView` via `setOverlay('checkout')`. Frontend-only. Visitor basket persists via browser storage; checkout fields are component state only.
- Dish image generation: Atlas Cloud, model `openai/gpt-image-2.5-sunburst/text-to-image`, endpoint `https://api.atlascloud.ai/api/v1/model/generateImage`, configured via admin `model_settings`; quality low, jpeg, 1024x1024. File: `supabase/functions/dish-image/index.ts` (deployed) — 1-credit atomic deduction, refund-on-failure, idempotency via `clientRequestId`.
- User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a setting is unsupported.
- Stripe Connect "Change information": edge function action `create_express_dashboard_login_link` in `connect-gateway`; secrets server-side, `verifyUser()` auth, `stripe_account_id` from `restaurant_stripe_accounts` (never frontend).
- Auth/ownership: role resolution fully ID-based — `resolveSession()` matches restaurant by `owner_id = user.id`; admin via server-side `admin_users` allowlist; no authorization uses email. `restaurants.owner_email` is UNIQUE NOT NULL with trigger forcing it back on client updates — email sync requires a service-role edge function (implemented, live-verified; old-email security notification not implemented).
- Restaurant ID: `restaurants.id uuid`, DB-generated; never rendered in UI; only indirect exposure via visitor portal URL on QR screen.
- **Host Deactivation — implemented (backend live; no live E2E):** new `'Deactivated'` status (distinct from admin `'Blocked'`); edge function `host-account` actions `verifyDeactivation` + `deactivateAccount`. Order: identity → password reauth + Restaurant ID server-verified → validations → final order check last → status flip + archives. Idempotent; only `completed`/`cancelled` orders allowed. Bulk archives departments/events/dish image history; Stripe subscription cancelled immediately, no refunds; Connect reference preserved. Login block reads raw status; mid-session blocked at next token refresh. All data preserved; no DB migration; admin reactivation excluded (manual).
- Pre-existing type errors fixed (minimal): opening-hours checker tolerates missing fields; duplicate checkout export removed; checkout refuses submit on unvalidatable phone.
- **AI Menu Assistant — Stage 2 (backend) COMPLETE, verified with live tests; Stage 3 (chat overlay UI) NOT built, awaiting explicit approval.**
  - New edge function `menu-assistant`: auth → ownership → resource-scope validation (department/event, not archived; departments use `archived` boolean, events use `'archived'` status value — separate checks required) → scoped menu load → LLM via existing `chatModel` config (no new settings) → strict `{reply, actions, taskComplete}` envelope → backend executes all actions → backend-confirmed results only; LLM never touches DB.
  - Dish/add-on references resolved by name against scoped menu; frontend/LLM IDs never trusted for writes. Combos refused. **Food/Drinks Add-ons are `dishes` rows with `section='add_on'`** (categories `food_add_ons`/`drink_add_ons`/`add_ons`) sharing the Dish Card save path — one action set covers all.
  - Full Dish Card operation set supported: create/edit/delete dishes, all fields (bare-number prices), serving options, variants, removable ingredients. Deletion is a backend handshake: LLM emits delete action → backend "confirm?" envelope → separate confirm call re-verifies scope before delete.
  - Working memory: up to 25 backend-confirmed task summaries + 24 most recent messages, per resource only. Tables: `host_chat_messages` + `host_chat_tasks` (task_number sequential per resource); summaries generated deterministically from backend-confirmed results (never LLM-authored).
  - Activity events streamed (Deno `ReadableStream`) from real backend execution steps only, never persisted; stream failure falls back to accurate final result.
  - Credits: gate before turn, tokens ÷ 900,000, usage logged only after successful model call (retries don't double-charge; retry tokens billed separately). Rate limits: 30/min per host, 120/5min per restaurant; message cap 2,000 chars (boundary verified).
  - Robustness: tolerant JSON parser (strip fences, balanced-object extract) + one corrective retry when the model replies in prose instead of the JSON envelope. Known gaps: no dedup guard for duplicate actions in one envelope; delete-instruction fix stress-tested only once.
  - Prompt: outdated seeded default text corrected via guarded DB update (only applied if seed text unchanged; admin customizations untouched).
  - Frontend boundary: `src/lib/menuAssistant.ts` (send turn with streamed activity, load history, confirm delete). No UI changes; MenuView/Dish Card untouched; dish-image never auto-called (proposal-only).

## Open questions & assumptions

- Awaiting explicit approval to build Stage 3 (chat overlay UI) per confirmed architecture.
- Whether dish reordering (sort order) should join a later stage.
- Optional: log assistant-proposed image generations as message rows.
- Test data (throwaway restaurant, department with open task, event, dishes, tasks, messages) remains inert in the DB; user may request removal.
- Unused test-account/credit infrastructure from verification may need cleanup if user confirms.