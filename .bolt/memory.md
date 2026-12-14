# Project memory

## Product intent & audience

- Virgo Portals Web App: restaurant menu portal (Vite + React) with an admin dashboard (hosts, AI model integrations, default bot settings, usage metrics).
- Host Dashboard lets hosts customize their AI Assistant; Host Settings includes "Reset email ID" (reauth → new email → pending → confirm) and "Change password" (frontend-only).
- Visitor Checkout handles department and event orders; Host Subscription Checkout out of scope. Stripe Hosted Checkout used for visitor payments (not visually customizable).
- Stripe Connect Gateway page with status-driven flows: not_connected, setup_required, pending_verification, action_required, connected.

## Brand personality & voice

- Production-grade, clean, non-cookie-cutter UI; polished and reliable admin/host interfaces.
- Navigation strips are pure navigation — no action/utility icons that belong elsewhere.

## Visual design & UX direction

- React + Vite + Tailwind CSS + lucide-react icons; `@/` path alias maps to `src/`.
- Host Department/Event navigation strip: exactly Details | Menu | Bot | QR | Theme | Printer. No action icons.
- Reusable edit/save pattern: read-only display → Edit → Save/Cancel → unsaved-changes confirmation → success/error indicators → Reset changes restores last saved value.
- Multi-step flows (email/password change, deactivation) are single self-contained components with local step state, styled like dashboard rows; rows hide while a flow is open; Back exits.
- Deactivation UI: three-step flow (identity check → info screen → result); login/portal screens use exact deactivated message and a friendly portal-unavailable card for QR scans.
- Assistant chat overlay (Stage 3): dynamic message bubbles; activity events as subtle grey italic text cleared on task completion; typewriter only for new replies; auto-scroll only when already at bottom; desktop fixed bottom-right, mobile bottom-anchored ~70% height with `overscroll-contain` and keyboard-aware input; minimize → floating pill; per-resource conversation context.

## Decisions, constraints & rationale

- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" via existing `adminSaveBotText` path; storage logic untouched.
- Stripe cancel flow: `pay=cancel` in return URL → clear state, open `CheckoutView` via `setOverlay('checkout')`. Visitor basket persists via browser storage; checkout fields are component state only.
- Dish image generation: Atlas Cloud `generateImage` endpoint, model from admin `model_settings`, low quality jpeg 1024x1024. Edge function `supabase/functions/dish-image/index.ts` — 1-credit atomic deduction, refund-on-failure, idempotency via `clientRequestId`. Never auto-called by Assistant (proposal-only with explicit click).
- User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a setting is unsupported.
- Auth/ownership: role resolution fully ID-based (`resolveSession()` matches `owner_id = user.id`; admin via server-side `admin_users` allowlist; no email-based authz). `restaurants.owner_email` UNIQUE NOT NULL with trigger; email sync requires service-role edge function (implemented; old-email security notification not implemented).
- Restaurant ID is DB-generated uuid, never rendered in UI; only indirect exposure via visitor portal URL on QR screen.
- Host Deactivation live (no live E2E): `'Deactivated'` status distinct from admin `'Blocked'`; `host-account` actions `verifyDeactivation` + `deactivateAccount`; password reauth + Restaurant ID server-verified; final order check last; idempotent; archives departments/events/dish-image history; Stripe subscription cancelled immediately; Connect reference preserved; admin reactivation manual only.
- Stripe Connect "Change information": edge function `create_express_dashboard_login_link` in `connect-gateway`; secrets server-side, `verifyUser()` auth, `stripe_account_id` never frontend.
- **AI Menu Assistant Stage 2 (backend) and Stage 3 (chat overlay UI) COMPLETE.**
  - Backend: edge function `menu-assistant`; auth → ownership → resource-scope validation (departments `archived` boolean, events `'archived'` status) → scoped menu load → LLM via existing `chatModel` config → strict `{reply, actions, taskComplete}` envelope → backend executes all actions; LLM never touches DB; frontend/LLM IDs never trusted for writes; combos refused.
  - Add-ons are `dishes` rows with `section='add_on'` sharing the Dish Card save path. Delete = backend handshake (confirm envelope + re-verified confirm call).
  - History: ≤25 backend-confirmed task summaries + 24 recent messages per resource; tables `host_chat_messages` + `host_chat_tasks`. Activity events streamed, never persisted.
  - Credits: gate before turn, tokens ÷ 900,000. Rate limits: 30/min per host, 120/5min per restaurant; 2,000-char message cap. Tolerant JSON parser + one corrective retry. Known gap: no dedup guard for duplicate actions in one envelope.
  - Frontend client: `src/lib/menuAssistant.ts`; chat UI in `src/components/host/assistant/MenuAssistantOverlay.tsx` + `AssistantMarkdown.tsx`; integrated in `ResourceDetail.tsx` Menu tab only.
- **Memory retrieval fix in `loadMemory()` (COMPLETE, deployed):** task memory includes full `markdown_summary`; 24-message limit filters `host`/`assistant` roles at query level; system action-outcome records persist but excluded from LLM conversation history.
- **Category access fix (COMPLETE, deployed):** canonical categories in `src/lib/menuSections.ts` (20 categories); byte-identical mirror at `supabase/functions/menu-assistant/menuSections.ts` synced manually via `scripts/sync-menu-sections.sh`; `validSectionCategory()` + `buildCategoryInventory()` in system prompt.
- **Menu Intelligence audit (COMPLETE, deployed) — read-only extension of menu-assistant:**
  - New deterministic audit engine module inside the function folder; runs on the same complete scoped menu the Assistant already receives (not UI-visible subset). Scoped menu query now also fetches `image_url` so missing-image findings use real data.
  - Checks: missing descriptions/allergy info/prices/images; wide price spread across serving sizes/variants; duplicates (identical, near-identical incl. one-letter typos e.g. "Cappucino", similar names within same category); empty categories summarised per section (noise-tightened, not long lists); other quality flags (drinks missing alcohol %, sold-out items).
  - Findings ranked high/medium/low, injected into LLM prompt context; instructions require clear separation of confirmed issues vs recommendations, conversational explanation, follow-up Q&A. Fix offers route through the normal action flow with host approval.
  - Strictly read-only: no new write actions or permissions; all existing Assistant behaviour untouched.
- Pre-existing type errors fixed minimally (opening-hours tolerance, duplicate checkout export, phone validation refusal).
- Verification style: focused, code-level/bundled checks (esbuild bundle + Node run); no Deno in sandbox; avoid live LLM calls unless requested.
- **Variant bug investigation (COMPLETE, awaiting approval — nothing changed):** root cause is in-memory refresh in `menu-assistant/index.ts` `set_variant` branch (~line 1408): after `replaceVariants()` saves, inserted variants get fabricated IDs `` `${dish.id}:v${i}` `` (not real uuids). Second `set_variant`/`remove_variant` passes fabricated ID into `.update().eq('id', …)` → Postgres error → generic "The assistant failed to finish." via `streamResponse` catch (~line 694). Recommended fix: re-read variants from DB for real IDs after each `replaceVariants()` (pattern at lines ~1456–1464), applied to `set_variant` and `remove_variant`; `set_serving_option` (~line 1357) has same latent pattern. Fix not yet implemented — pending user approval.

## Open questions & assumptions

- Mirror sync for `menuSections.ts` is manual — drift risk if catalog changes without running sync script.
- Live Assistant co…