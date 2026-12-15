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
- Chat checkout handoff: "Go to checkout" button rendered on the latest assistant reply when offered and basket has items; opens existing checkout page only.

## Decisions, constraints & rationale

- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" via `adminSaveBotText`; storage logic untouched.
- Stripe cancel: `pay=cancel` return URL → clear state, open `CheckoutView` via `setOverlay('checkout')`. Visitor basket persists via browser storage; checkout fields are component state.
- Dish image generation: Atlas Cloud `generateImage`, model from admin `model_settings`, low-quality jpeg 1024x1024. Edge function `supabase/functions/dish-image/index.ts` — 1-credit atomic deduction, refund-on-failure, idempotency via `clientRequestId`. Never auto-called by Assistant (proposal-only with explicit click).
- User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a setting is unsupported.
- Auth/ownership: fully ID-based (`resolveSession()` matches `owner_id = user.id`; admin via server-side `admin_users` allowlist). `restaurants.owner_email` UNIQUE NOT NULL with trigger; email sync via service-role edge function.
- Restaurant ID is DB-generated uuid, never rendered in UI (indirect exposure via portal URL on QR screen only).
- Host Deactivation live: `'Deactivated'` distinct from admin `'Blocked'`; password reauth + Restaurant ID server-verified; final order check last; idempotent; archives data; Stripe subscription cancelled immediately; admin reactivation manual only.
- Stripe Connect "Change information": edge function `create_express_dashboard_login_link`; secrets server-side, `verifyUser()` auth, `stripe_account_id` never frontend.
- Menu Assistant Stages complete. Edge function `menu-assistant`: auth → ownership → resource-scope validation → scoped menu load → LLM via `chatModel` → strict `{reply, actions, taskComplete}` envelope → backend executes all actions; LLM never touches DB; frontend/LLM IDs never trusted; combos refused. History: ≤25 task summaries + 24 recent messages per resource. Credits gated per turn; rate limits 30/min per host, 120/5min per restaurant; 2,000-char cap; tolerant JSON parser + one corrective retry. Deployed fixes: memory retrieval, category catalog (`src/lib/menuSections.ts`, 20 sections, mirrored via `scripts/sync-menu-sections.sh`), Menu Intelligence audit in prompt, vision via multimodal `image_url` parts with silent text-only fallback.
- Visitor chat basket-mod implemented and deployed. Backend (`visitor-chat/index.ts`): `extractDirectives` captures `BASKET:`/`CHECKOUT:` lines; `resolveBasketOps` validates ops against real scoped menu + actual basket (sold-out rejected, exact-name wins, ambiguous → clarifying note; backend returns canonical dish data — frontend never depends on cards). Frontend: shared `mergeBasketLine` in `src/lib/basketLine.ts` (manual + chat reuse); `basketForChat` shared serializer; `applyChatOps` pure computation; handoff flag persisted in `visitorStorage.ts`. Combos protected even from chat "empty basket". Quantities capped at 99.
- **Deployed fix (visitor chat multi-add bug):** resolver previously silently dropped `BASKET:` lines whose action word wasn't exactly add/set/remove/clear (`else { continue; }`) — past-tense drift ("added") or missing action word vanished while the reply still confirmed success, so only the first add landed. Fix: accept past-tense/gerund phrasings, default missing action word to `add`, and never drop silently — unrecognized lines become a visible clarification note. Verified via behavioral resolver tests (esbuild bundle + Node run); chat backend redeployed; no frontend/checkout/payment changes.
- Verification style: focused code-level/bundled checks, behavioral test suites for resolver logic, no Deno in sandbox, avoid live LLM calls unless requested.
- Variant bug investigated, nothing changed: `set_variant` fabricates IDs after `replaceVariants()`; second op passes fabricated ID into update → Postgres error. Fix planned: re-read variants from DB after each `replaceVariants()` (also `set_serving_option`).

## Open questions & assumptions

- Manual mirror sync for `menuSections.ts` — drift risk without running sync.
- No dedup guard for duplicate actions in one Assistant envelope.
- Variant-bug fix pending user approval.
- Vision: unverified against user's configured provider; silent text-only fallback masks failures; provider may fetch public image URLs unreliably — untested.
- Visitor chat: live Stripe checkout/payment end-to-end verified only by code review — recommend a Stripe test-mode order.
- Stale chat actions if visitor manually edits basket mid-conversation — needs final UX decision.
- Multi-add fix deployed but not yet user-confirmed live; worth verifying LLM directive phrasing drift doesn't surface other unhandled formats.