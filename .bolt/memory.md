# Project memory

## Product intent & audience

- Virgo Portals Web App: restaurant menu portal (Vite + React) with an admin dashboard (hosts, AI model integrations, default bot settings, usage metrics).
- Host Dashboard lets hosts customize their AI Assistant; Host Settings includes "Reset email ID" (reauth → new email → pending → confirm) and "Change password" (frontend-only).
- Visitor Checkout handles department/event orders; Host Subscription Checkout out of scope. Stripe Hosted Checkout used for visitor payments.
- Stripe Connect Gateway page with status-driven flows: not_connected, setup_required, pending_verification, action_required, connected.

## Brand personality & voice

- Production-grade, clean, non-cookie-cutter UI; polished, reliable admin/host interfaces.
- Navigation strips are pure navigation — no action/utility icons that belong elsewhere.

## Visual design & UX direction

- React + Vite + Tailwind + lucide-react icons; `@/` alias maps to `src/`.
- Host Department/Event nav strip: Details | Menu | Bot | QR | Theme | Printer only.
- Reusable edit/save pattern: read-only display → Edit → Save/Cancel → unsaved-changes confirmation → success/error indicators → Reset restores last saved value.
- Multi-step flows (email/password change, deactivation) are self-contained components styled like dashboard rows; rows hide while a flow is open; Back exits.
- Deactivation UI: three-step flow (identity check → info → result); deactivated login/portal uses exact message + friendly portal-unavailable card for QR scans.
- Assistant chat overlay: dynamic bubbles; activity events as grey italic text cleared on task completion; typewriter only for new replies; auto-scroll only when at bottom; desktop fixed bottom-right, mobile bottom-anchored ~70% height with `overscroll-contain`; minimize → floating pill; per-resource context.

## Decisions, constraints & rationale

- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" via `adminSaveBotText`; storage logic untouched.
- Stripe cancel: `pay=cancel` return URL → clear state, open `CheckoutView` via `setOverlay('checkout')`. Visitor basket persists via browser storage; checkout fields are component state.
- Dish image generation: Atlas Cloud `generateImage`, model from admin `model_settings`, low-quality jpeg 1024x1024. Edge function `supabase/functions/dish-image/index.ts` — 1-credit atomic deduction, refund-on-failure, idempotency via `clientRequestId`. Never auto-called by Assistant (proposal-only with explicit click).
- User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a setting is unsupported.
- Auth/ownership: fully ID-based (`resolveSession()` matches `owner_id = user.id`; admin via server-side `admin_users` allowlist). `restaurants.owner_email` UNIQUE NOT NULL with trigger; email sync via service-role edge function (old-email security notification not implemented).
- Restaurant ID is DB-generated uuid, never rendered in UI (indirect exposure via portal URL on QR screen only).
- Host Deactivation live: `'Deactivated'` distinct from admin `'Blocked'`; password reauth + Restaurant ID server-verified; final order check last; idempotent; archives departments/events/dish-image history; Stripe subscription cancelled immediately; Connect reference preserved; admin reactivation manual only.
- Stripe Connect "Change information": edge function `create_express_dashboard_login_link` in `connect-gateway`; secrets server-side, `verifyUser()` auth, `stripe_account_id` never frontend.
- **Menu Assistant Stage 2/3 COMPLETE.** Edge function `menu-assistant`: auth → ownership → resource-scope validation → scoped menu load → LLM via `chatModel` → strict `{reply, actions, taskComplete}` envelope → backend executes all actions; LLM never touches DB; frontend/LLM IDs never trusted; combos refused. Add-ons are `dishes` rows with `section='add_on'`; delete via backend handshake. History: ≤25 task summaries + 24 recent messages per resource (tables `host_chat_messages`, `host_chat_tasks`). Credits gated per turn (tokens ÷ 900,000); rate limits 30/min per host, 120/5min per restaurant; 2,000-char cap; tolerant JSON parser + one corrective retry. Known gap: no dedup guard for duplicate actions in one envelope. Frontend: `src/lib/menuAssistant.ts`, `src/components/host/assistant/MenuAssistantOverlay.tsx`, `AssistantMarkdown.tsx`; integrated in `ResourceDetail.tsx` Menu tab only.
- **Memory retrieval fix (deployed):** task memory includes full `markdown_summary`; 24-message limit filters host/assistant roles at query level; system action-outcome records excluded from LLM conversation history.
- **Category access fix (deployed):** canonical categories in `src/lib/menuSections.ts` (20 categories); byte-identical mirror at `supabase/functions/menu-assistant/menuSections.ts` synced via `scripts/sync-menu-sections.sh`; `validSectionCategory()` + `buildCategoryInventory()` in system prompt.
- **Menu Intelligence audit (deployed, read-only):** deterministic audit module inside the function folder; runs on full scoped menu. Checks: missing descriptions/allergy info/prices/images; wide price spread; duplicates; empty categories per section. Findings ranked high/medium/low, injected into LLM prompt; confirmed issues vs recommendations separated; fix offers route through normal action flow.
- **Image status in LLM context (deployed):** per-dish lines include `image: yes/no` from truthiness of `image_url` only (no storage/reachability check).
- **Image-status inspection (no changes made):** verified deployed backend selects `dishes.image_url`, computes `hasImage = Boolean(image_url)`, includes `image: yes/no` per dish line, and sends full menu context to the model — no errors. Conclusion: backend data is present; the model sometimes ignores it and claims it can't see image status, because there's no deterministic image-summary path and the audit only lists dishes *missing* images (no counts/lists of dishes with images). Vision attachment logic only fires when a message names exactly one dish.
- **Vision capability DEPLOYED:** when host message names exactly one dish that has an image, the request uses OpenAI-style multimodal format (text + image part with the dish's real `image_url` from public storage bucket). Automatic text-only fallback: on HTTP error from image-included request, silently retries once without the image part. Multi-dish / no-dish / imageless-dish messages stay plain text. No prompt, DB, or UI changes; credits handle higher image-token cost automatically. Real vision quality + model image support untested live in sandbox.
- Pre-existing type errors fixed minimally; verification style: focused code-level/bundled checks (esbuild bundle + Node run), no Deno in sandbox, avoid live LLM calls unless requested.
- **Variant bug (investigated, awaiting approval — nothing changed):** `set_variant` branch in `menu-assistant/index.ts` (~line 1408) fabricates IDs `${dish.id}:v${i}` after `replaceVariants()`; second `set_variant`/`remove_variant` passes fabricated ID into `.update().eq('id', …)` → Postgres error → generic failure via `streamResponse` catch (~line 694). Recommended fix: re-read variants from DB after each `replaceVariants()` (~lines 1456–1464 pattern) in `set_variant` and `remove_variant`; `set_serving_option` (~line 1357) has same latent pattern. Not implemented.

## Open questions & assumptions

- Mirror sync for `menuSections.ts` is manual — drift risk if catalog changes without running sync.
- No dedup guard for duplicate actions in one Assistant envelope.
- Variant-bug fix pending user approval.
- Vision feature is live but unverified with a real model — user should confirm in chat whether their configured model accepts images (text-only fallback masks failures); no image-support check configured.
- Image-status reliability: backend flag confirmed present/deployed, but model may ignore it; whether to add a deterministic image-status summar…