# Project memory

## Product intent & audience

- Virgo Portals Web App: restaurant menu portal (Vite + React) with an admin dashboard (hosts, AI model integrations, default bot settings, usage metrics).
- Host Dashboard lets hosts customize their AI Assistant; Host Settings includes "Reset email ID" (reauth → new email → pending → confirm) and "Change password" (frontend-only).
- Visitor Checkout handles department/event orders (Stripe Hosted Checkout); Host Subscription Checkout out of scope.
- Stripe Connect Gateway: status-driven flows (not_connected, setup_required, pending_verification, action_required, connected).
- **Conversational ordering (planned, not implemented):** Visitor Chat to become a full conversational ordering assistant — real basket operations, guest-info collection, Pay Online / Pay to Staff handshake — without touching the existing manual Basket/Checkout UI or backend flows.

## Brand personality & voice

- Production-grade, clean, non-cookie-cutter UI; polished, reliable admin/host interfaces.
- Navigation strips are pure navigation — no action/utility icons that belong elsewhere.

## Visual design & UX direction

- React + Vite + Tailwind + lucide-react icons; `@/` alias maps to `src/`.
- Host Department/Event nav strip: Details | Menu | Bot | QR | Theme | Printer only.
- Reusable edit/save pattern: read-only → Edit → Save/Cancel → unsaved-changes confirm → success/error indicators → Reset restores last saved value.
- Multi-step flows (email/password change, deactivation) are self-contained components styled like dashboard rows; rows hide while a flow is open; Back exits.
- Deactivation UI: three-step flow (identity check → info → result); deactivated portal shows friendly portal-unavailable card for QR scans.
- Assistant chat overlay: dynamic bubbles; activity events as grey italic text cleared on task completion; typewriter only for new replies; auto-scroll only when at bottom; desktop fixed bottom-right, mobile bottom-anchored ~70% height with `overscroll-contain`; minimize → floating pill; per-resource context.

## Decisions, constraints & rationale

- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" via `adminSaveBotText`; storage logic untouched. User plans to add frontend instructions so the model reliably uses image-status flags.
- Stripe cancel: `pay=cancel` return URL → clear state, open `CheckoutView` via `setOverlay('checkout')`. Visitor basket persists via browser storage; checkout fields are component state.
- Dish image generation: Atlas Cloud `generateImage`, model from admin `model_settings`, low-quality jpeg 1024x1024. Edge function `supabase/functions/dish-image/index.ts` — 1-credit atomic deduction, refund-on-failure, idempotency via `clientRequestId`. Never auto-called by Assistant (proposal-only with explicit click).
- User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a setting is unsupported.
- Auth/ownership: fully ID-based (`resolveSession()` matches `owner_id = user.id`; admin via server-side `admin_users` allowlist). `restaurants.owner_email` UNIQUE NOT NULL with trigger; email sync via service-role edge function.
- Restaurant ID is DB-generated uuid, never rendered in UI (indirect exposure via portal URL on QR screen only).
- Host Deactivation live: `'Deactivated'` distinct from admin `'Blocked'`; password reauth + Restaurant ID server-verified; final order check last; idempotent; archives data; Stripe subscription cancelled immediately; Connect reference preserved; admin reactivation manual only.
- Stripe Connect "Change information": edge function `create_express_dashboard_login_link`; secrets server-side, `verifyUser()` auth, `stripe_account_id` never frontend.
- **Menu Assistant Stage 2/3 COMPLETE.** Edge function `menu-assistant`: auth → ownership → resource-scope validation → scoped menu load → LLM via `chatModel` → strict `{reply, actions, taskComplete}` envelope → backend executes all actions; LLM never touches DB; frontend/LLM IDs never trusted; combos refused. Add-ons are `dishes` rows with `section='add_on'`. History: ≤25 task summaries + 24 recent messages per resource. Credits gated per turn; rate limits 30/min per host, 120/5min per restaurant; 2,000-char cap; tolerant JSON parser + one corrective retry.
- **Deployed:** memory retrieval fix (full `markdown_summary` in task memory; role filtering at query level; system outcomes excluded); category catalog in `src/lib/menuSections.ts` (20) mirrored at `supabase/functions/menu-assistant/menuSections.ts` via `scripts/sync-menu-sections.sh`; read-only Menu Intelligence audit injected into prompt; vision capability (single-dish-with-image messages sent as OpenAI-style multimodal `image_url` parts with real public storage URL, silent text-only fallback on HTTP error, no base64/backend pixel handling).
- Verification style: focused code-level/bundled checks (esbuild bundle + Node run), no Deno in sandbox, avoid live LLM calls unless requested.
- **Variant bug (investigated, awaiting approval — nothing changed):** `set_variant` branch fabricates IDs `${dish.id}:v${i}` after `replaceVariants()`; second `set_variant`/`remove_variant` passes fabricated ID into `.update().eq('id', …)` → Postgres error. Fix: re-read variants from DB after each `replaceVariants()` in `set_variant` and `remove_variant`; `set_serving_option` has same latent pattern.
- **Conversational ordering plan (inspection only, approved direction):** model proposes structured `basketActions` in `visitor-chat`; backend resolves/validates names→scoped IDs (reject ambiguous names, unavailable dishes, invalid options/quantities) and returns canonical data; frontend applies via a shared basket reducer (same merge/line-key rules as manual cards) persisting through `visitorStorage.ts`. Guest info collected conversationally but tracked in a frontend checkout draft (mobile/country code, table/room, confirmation, tip, payment method) validated with `CheckoutView` rules. Pay button routes through existing `createOrder()` + `visitor-orders` (server revalidates prices/totals/availability, owns idempotency); Pay Online reuses Stripe URL + `persistReturnContext()` + verification; Pay to Staff reuses manual handshake. `visitor-chat` prompt currently forbids orders/payments and must be updated. One idempotency key per attempt, disabled Pay during submission, basket freeze, stale-response guards, no new DB tables/migrations in v1.
- Manual flow constraint: Basket/Checkout UI, Pay to Staff behavior, and Stripe integration must remain unchanged — conversational ordering is additive only.

## Open questions & assumptions

- Manual mirror sync for `menuSections.ts` — drift risk if catalog changes without running sync.
- No dedup guard for duplicate actions in one Assistant envelope.
- Variant-bug fix pending user approval.
- Vision: live but unverified against user's configured provider; silent text-only fallback masks failures.
- Provider may fetch public image URLs unreliably — untested.
- Conversational ordering: implementation plan approved in principle but no stage started; `suggestionsOnly` requests must never return executable actions; behavior when basket is edited manually mid-chat-checkout needs final UX decision.