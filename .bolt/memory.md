# Project memory

## Product intent & audience

- Virgo Portals Web App: restaurant menu portal (Vite + React) with an admin dashboard (hosts, AI model integrations, default bot settings, usage metrics).
- Host Dashboard lets hosts customize their AI Assistant; Host Settings includes "Reset email ID" (reauth → new email → pending → confirm) and "Change password" (frontend-only).
- Visitor Checkout handles department/event orders (Stripe Hosted Checkout); Host Subscription Checkout out of scope.
- Stripe Connect Gateway: status-driven flows (not_connected, setup_required, pending_verification, action_required, connected).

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

- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" via `adminSaveBotText`; storage logic untouched. User plans to add frontend instructions so the model reliably uses image-status flags (system prompt change, no backend edit).
- Stripe cancel: `pay=cancel` return URL → clear state, open `CheckoutView` via `setOverlay('checkout')`. Visitor basket persists via browser storage; checkout fields are component state.
- Dish image generation: Atlas Cloud `generateImage`, model from admin `model_settings`, low-quality jpeg 1024x1024. Edge function `supabase/functions/dish-image/index.ts` — 1-credit atomic deduction, refund-on-failure, idempotency via `clientRequestId`. Never auto-called by Assistant (proposal-only with explicit click).
- User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a setting is unsupported.
- Auth/ownership: fully ID-based (`resolveSession()` matches `owner_id = user.id`; admin via server-side `admin_users` allowlist). `restaurants.owner_email` UNIQUE NOT NULL with trigger; email sync via service-role edge function (old-email security notification not implemented).
- Restaurant ID is DB-generated uuid, never rendered in UI (indirect exposure via portal URL on QR screen only).
- Host Deactivation live: `'Deactivated'` distinct from admin `'Blocked'`; password reauth + Restaurant ID server-verified; final order check last; idempotent; archives data; Stripe subscription cancelled immediately; Connect reference preserved; admin reactivation manual only.
- Stripe Connect "Change information": edge function `create_express_dashboard_login_link`; secrets server-side, `verifyUser()` auth, `stripe_account_id` never frontend.
- **Menu Assistant Stage 2/3 COMPLETE.** Edge function `menu-assistant`: auth → ownership → resource-scope validation → scoped menu load → LLM via `chatModel` → strict `{reply, actions, taskComplete}` envelope → backend executes all actions; LLM never touches DB; frontend/LLM IDs never trusted; combos refused. Add-ons are `dishes` rows with `section='add_on'`. History: ≤25 task summaries + 24 recent messages per resource. Credits gated per turn (tokens ÷ 900,000); rate limits 30/min per host, 120/5min per restaurant; 2,000-char cap; tolerant JSON parser + one corrective retry.
- **Memory retrieval fix (deployed):** task memory includes full `markdown_summary`; role filtering at query level; system action-outcome records excluded from LLM history.
- **Category access fix (deployed):** canonical categories in `src/lib/menuSections.ts` (20); byte-identical mirror at `supabase/functions/menu-assistant/menuSections.ts` synced via `scripts/sync-menu-sections.sh`.
- **Menu Intelligence audit (deployed, read-only):** deterministic audit on full scoped menu — missing descriptions/allergy/prices/images, price spread, duplicates, empty categories; ranked findings injected into prompt; confirmed issues vs recommendations separated.
- **Vision capability DEPLOYED:** when host message names exactly one dish that has an image, request uses OpenAI-style multimodal format (text + `image_url` part with dish's real public storage URL). Automatic silent text-only fallback on HTTP error. Multi-dish / no-dish / imageless-dish messages stay plain text. Backend does NOT download pixels/base64 — provider fetches the URL.
- **Vision config inspection (no changes made):** no separate "vision function," tool, or toggle is needed — images are input content, not function calling. Requirements: chat model must support vision AND endpoint must accept the OpenAI-compatible multimodal format; native Anthropic/Google endpoints would need a different request format. Image-generation model setting is unrelated. No vision toggle exists in admin model settings. Silent fallback means provider-accepts-but-ignores-image is undetectable.
- Verification style: focused code-level/bundled checks (esbuild bundle + Node run), no Deno in sandbox, avoid live LLM calls unless requested.
- **Variant bug (investigated, awaiting approval — nothing changed):** `set_variant` branch (~line 1408) fabricates IDs `${dish.id}:v${i}` after `replaceVariants()`; second `set_variant`/`remove_variant` passes fabricated ID into `.update().eq('id', …)` → Postgres error. Fix: re-read variants from DB after each `replaceVariants()` in `set_variant` and `remove_variant`; `set_serving_option` has same latent pattern.

## Open questions & assumptions

- Manual mirror sync for `menuSections.ts` — drift risk if catalog changes without running sync.
- No dedup guard for duplicate actions in one Assistant envelope.
- Variant-bug fix pending user approval.
- Vision: live but unverified against the user's actual configured provider — endpoint/model vision support unknown; silent text-only fallback masks failures; no image-support check configured.
- Provider may fetch public image URLs unreliably (network/IP restrictions) — untested.