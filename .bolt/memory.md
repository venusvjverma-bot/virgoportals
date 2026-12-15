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
- Visitor chat initial flow: language selector → AI greeting; if chat is empty and selector hidden and not sending, show a small loader ("getting ready") bubble state. Do not redesign welcome experience.

## Decisions, constraints & rationale

- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" via `adminSaveBotText`; storage logic untouched.
- Stripe cancel: `pay=cancel` return URL → clear state, open `CheckoutView` via `setOverlay('checkout')`. Visitor basket persists via browser storage; checkout fields are component state.
- Dish image generation: Atlas Cloud `generateImage`, model from admin `model_settings`, low-quality jpeg 1024x1024. Edge function `supabase/functions/dish-image/index.ts` — 1-credit atomic deduction, refund-on-failure, idempotency via `clientRequestId`. Never auto-called by Assistant (proposal-only with explicit click).
- User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a setting is unsupported.
- Auth/ownership: fully ID-based (`resolveSession()` matches `owner_id = user.id`; admin via server-side `admin_users` allowlist). `restaurants.owner_email` UNIQUE NOT NULL with trigger; email sync via service-role edge function.
- Restaurant ID is DB-generated uuid, never rendered in UI (indirect exposure via portal URL on QR screen only).
- Host Deactivation live: `'Deactivated'` distinct from admin `'Blocked'`; password reauth + Restaurant ID server-verified; final order check last; idempotent; archives data; Stripe subscription cancelled immediately; admin reactivation manual only.
- Stripe Connect "Change information": edge function `create_express_dashboard_login_link`; secrets server-side, `verifyUser()` auth, `stripe_account_id` never frontend.
- Menu Assistant Stages complete. Edge function `menu-assistant`: auth → ownership → resource-scope validation → scoped menu load → LLM via `chatModel` → strict `{reply, actions, taskComplete}` envelope → backend executes all actions; LLM never touches DB; frontend/LLM IDs never trusted; combos refused. History: ≤25 task summaries + 24 recent messages per resource. Credits gated per turn; rate limits 30/min per host, 120/5min per restaurant; 2,000-char cap; tolerant JSON parser + one corrective retry. Vision via multimodal `image_url` parts with silent text-only fallback. Category catalog: `src/lib/menuSections.ts` (20 sections, mirrored via `scripts/sync-menu-sections.sh`).
- Visitor chat backend (`visitor-chat/index.ts`): `extractDirectives` captures `BASKET:`/`CHECKOUT:` lines; `resolveBasketOps` validates ops against real scoped menu + actual basket (sold-out rejected, exact-name wins, ambiguous → clarifying note; backend returns canonical dish data — frontend never depends on cards). Frontend: shared `mergeBasketLine` in `src/lib/basketLine.ts`; `basketForChat` serializer; `applyChatOps` pure computation; handoff flag persisted in `visitorStorage.ts`. Combos protected even from chat "empty basket". Quantities capped at 99.
- Deployed fix — model compliance drift: hardened instructions (basket context authoritative; every change needs its own line) + one-shot corrective retry when a basket change is requested but no directive emitted.
- Deployed fix — intermittent "confirmed but not added" (e.g. Sweet Corn): (1) "none" serving-size value treated as real size name → backend now recognizes "none" as "no size"; (2) false-confirmation safety retry skipped when reply ended in a question mark → now any reply claiming basket success triggers the retry. All 11 behavior checks passed; `replyClaimsBasketSuccess` exported for tests. Awaiting user's live confirmation.
- Diagnosed (no code change yet) — chat text vs basket UI mismatch: two sources of truth; basket UI shows current basket, chat shows verbatim assistant text persisted locally from an earlier moment. Agreed direction: basket is the sole authoritative source; stop displaying stored/model-generated totals as live.
- Resolver hardening: accepts past-tense/gerund phrasings; missing action word defaults to `add`; unrecognized lines become visible clarification notes, never silently dropped.
- Verification style: focused code-level checks, behavioral/live tests; no Deno in sandbox; live multi-turn tests use a throwaway test department (restore archived state, clean up after).
- Known variant bug (fix pending approval): `set_variant` fabricates IDs after `replaceVariants()`; second op passes fabricated ID into update → Postgres error. Planned fix: re-read variants from DB after each `replaceVariants()` (also `set_serving_option`).
- **Diagnosed (no code change yet) — visitor chat greeting dead state:** in `src/components/VisitorPage.tsx`, `handleResetChat` (also called on post-order confirmation close) clears messages/history/language and re-shows the selector but does not reset `chatRestored`; since `handleLanguageSelect` returns early when `chatRestored` is true, re-selecting a language skips `sendGreeting` — leaving messages empty, selector hidden, `sending` false → tiny loader renders. Greeting request never starts; LLM not involved. Became common after chat-driven basket use and post-order resets. Minimal plan: add `setChatRestored(false)` in `handleResetChat`, plus optional defensive guard `if (chatRestored && transcriptRef.current.length > 0) return;` in `handleLanguageSelect`. Awaiting approval.

## Open questions & assumptions

- Manual mirror sync for `menuSections.ts` — drift risk without running sync.
- No dedup guard for duplicate actions in one Assistant envelope.
- Variant-bug fix pending user approval.
- Vision: unverified against user's configured provider; silent text-only fallback masks failures; provider may fetch public image URLs unreliably — untested.
- Visitor chat: live Stripe checkout end-to-end verified only by code review — recommend a Stripe test-mode order.
- Stale chat…