# Project memory

## Product intent & audience

- Virgo Portals Web App: restaurant menu portal (Vite + React) with an admin dashboard (hosts, AI model integrations, default bot settings, usage metrics).
- Host Dashboard lets hosts customize their AI Assistant; Host Settings includes "Reset email ID" (reauth → new email → pending → confirm) and "Change password" (frontend-only).
- Visitor Checkout handles department/event orders (Stripe Hosted Checkout); Host Subscription Checkout out of scope.
- Stripe Connect Gateway: status-driven flows (not_connected, setup_required, pending_verification, action_required, connected).
- Visitor chat scope: basket add/update/remove/serving-size/option changes plus checkout handoff only — no checkout, payment, guest details, or order creation in chat. Combos manual-only.

## Brand personality & voice

- Production-grade, clean, non-cookie-cutter UI; polished, reliable admin/host interfaces.
- Navigation strips are pure navigation — no action/utility icons that belong elsewhere.

## Visual design & UX direction

- React + Vite + Tailwind + lucide-react icons; `@/` alias maps to `src/`.
- Host Department/Event nav strip: Details | Menu | Bot | QR | Theme | Printer only.
- Reusable edit/save pattern: read-only → Edit → Save/Cancel → unsaved-changes confirm → success/error indicators → Reset restores last saved value.
- Multi-step flows (email/password change, deactivation) are self-contained components styled like dashboard rows; rows hide while a flow is open; Back exits.
- Deactivation UI: three-step flow; deactivated portal shows friendly portal-unavailable card for QR scans.
- Assistant chat overlay: dynamic bubbles; activity events as grey italic text cleared on task completion; typewriter only for new replies; auto-scroll only when at bottom; desktop fixed bottom-right, mobile bottom-anchored ~70% height with `overscroll-contain`; minimize → floating pill; per-resource context.
- Chat checkout handoff: "Go to checkout" button on latest assistant reply when offered and basket has items; opens existing checkout page only.
- Visitor chat initial flow: language selector → AI greeting; small "getting ready" loader bubble while idle. Do not redesign welcome experience.

## Decisions, constraints & rationale

- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" via `adminSaveBotText`; storage logic untouched.
- Stripe cancel: `pay=cancel` return URL → clear state, open `CheckoutView` via `setOverlay('checkout')`. Visitor basket persists via browser storage; checkout fields are component state.
- Dish image generation: Atlas Cloud `generateImage`, model from admin `model_settings`, low-quality jpeg 1024x1024. Edge function `supabase/functions/dish-image/index.ts` — 1-credit atomic deduction, refund-on-failure, idempotency via `clientRequestId`. Never auto-called by Assistant (proposal-only with explicit click).
- User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a setting is unsupported.
- Auth/ownership: fully ID-based (`resolveSession()` matches `owner_id = user.id`; admin via server-side `admin_users` allowlist). `restaurants.owner_email` UNIQUE NOT NULL with trigger; email sync via service-role edge function.
- Restaurant ID is DB-generated uuid, never rendered in UI (indirect exposure via portal URL on QR screen only).
- Host Deactivation live: `'Deactivated'` distinct from admin `'Blocked'`; password reauth + Restaurant ID server-verified; final order check last; idempotent; archives data; Stripe subscription cancelled immediately; admin reactivation manual only.
- Stripe Connect "Change information": edge function `create_express_dashboard_login_link`; secrets server-side, `verifyUser()` auth, `stripe_account_id` never frontend.
- Menu Assistant complete. Edge function `menu-assistant`: auth → ownership → resource-scope validation → scoped menu load → LLM via `chatModel` → strict `{reply, actions, taskComplete}` envelope → backend executes all actions; LLM never touches DB; frontend/LLM IDs never trusted; combos refused. History: ≤25 task summaries + 24 recent messages per resource. Credits gated per turn; rate limits 30/min per host, 120/5min per restaurant; 2,000-char cap; tolerant JSON parser + one corrective retry. Vision via multimodal `image_url` parts with silent text-only fallback. Category catalog: `src/lib/menuSections.ts` (20 sections, mirrored via `scripts/sync-menu-sections.sh`).
- Visitor chat backend (`visitor-chat/index.ts`): `extractDirectives` captures `BASKET:`/`CHECKOUT:` lines; `resolveBasketOps` validates ops against real scoped menu + actual basket (sold-out rejected, exact-name wins, ambiguous → clarifying note; backend returns canonical dish data — frontend never depends on cards). Frontend: shared `mergeBasketLine` (`src/lib/basketLine.ts`), `basketForChat` serializer, `applyChatOps` pure computation; handoff flag persisted in `visitorStorage.ts`. Combos protected even from chat "empty basket". Quantities capped at 99.
- Deployed basket-integrity fixes (model was NOT the root cause): hardened instructions (basket context authoritative; every change needs its own line); one-shot corrective retry when a basket change is requested but no directive emitted; "none" serving-size treated as "no size"; false-confirmation safety retry (`replyClaimsBasketSuccess`, exported for tests); resolver accepts past-tense/gerund phrasings, missing action word defaults to `add`, unrecognized lines become visible clarification notes.
- **Deployed fix — follow-up confirmations dropped:** confirmation replies now trigger basket validation when a prior add/remove was offered; assistant can't claim success without an accepted basket op; frontend sends freshest basket and rewrites false success messages when applying an op fails. Typecheck/build passed; live add/remove verification pending.
- Greeting dead-state fix (deployed): in `VisitorPage.tsx`, `handleResetChat` calls `setChatRestored(false)` before clearing history; `handleLanguageSelect` guard skips greeting only for genuinely restored history. Awaiting live confirmation.
- Basket is the sole authoritative source; stored/model-generated totals should never be displayed as live (diagnosed, no code change yet).
- Verification style: focused code-level checks + behavioral tests; no Deno in sandbox; live multi-turn tests use a throwaway test department (restore archived state, clean up after).
- Known variant bug (fix pending approval): `set_variant` fabricates IDs after `replaceVariants()`; second op passes fabricated ID → Postgres error. Planned fix: re-read variants from DB after each `replaceVariants()` (also `set_serving_option`).
- **Subscription package-change fix (deployed):** in `subscription-api/index.ts` action `changePackage`, `payment_behavior` was invalid (`pending_if_required` — not a real Stripe value) causing "Stripe update failed" on scheduling a next-period package change. Corrected to `pending_if_incomplete`; `proration_behavior: 'none'`, billing anchor, and Stripe-first ordering (scheduled_package_id written only after Stripe accepts) unchanged. Redeployed; typecheck/build passed. Live Stripe scheduling test not verified (no test-mode host/Stripe clock access).

## Open questions & assumptions

- Live confirmation needed: add/remove now updates basket immediately without chat reset; greeting appears on reset/post-order flows.
- No dedup guard for duplicate actions in one Assistant envelope.
- Variant-bug fix pending user approval.
- Vision: unverified against user's configured provider; silent text-only fallback masks failures — untested.
- Visitor chat: Stripe checkout end-to-end verified only by code review — recommend a Stripe test-mode order.
- Manual mirror sync for `menuSections.ts` — drift risk without running sync.
- Subscription package-change: verify live by scheduling a change from an active paid host — confirm no error, dashboard shows scheduled change, Str…