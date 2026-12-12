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
- Deactivation UI: three-step flow — identity check, info screen with final button, result screen; login/portal screens use the exact deactivated message and a friendly portal-unavailable card for QR scans.
- Assistant chat overlay (Stage 3): message bubbles grow dynamically, no fixed heights; activity events as subtle grey italic text cleared on task completion; typewriter animation only for new replies (never for history); auto-scroll only when already at bottom.

## Decisions, constraints & rationale

- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" via existing `adminSaveBotText` path; storage logic untouched.
- Stripe cancel flow: detect `pay=cancel` in return URL, clear state, open `CheckoutView` via `setOverlay('checkout')`. Frontend-only. Visitor basket persists via browser storage; checkout fields are component state only.
- Dish image generation: Atlas Cloud, endpoint `https://api.atlascloud.ai/api/v1/model/generateImage`, model from admin `model_settings`; quality low, jpeg, 1024x1024. `supabase/functions/dish-image/index.ts` — 1-credit atomic deduction, refund-on-failure, idempotency via `clientRequestId`.
- User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a setting is unsupported.
- Stripe Connect "Change information": edge function `create_express_dashboard_login_link` in `connect-gateway`; secrets server-side, `verifyUser()` auth, `stripe_account_id` never frontend.
- Auth/ownership: role resolution fully ID-based (`resolveSession()` matches `owner_id = user.id`; admin via server-side `admin_users` allowlist; no email-based authz). `restaurants.owner_email` UNIQUE NOT NULL with trigger; email sync requires service-role edge function (implemented, live-verified; old-email security notification not implemented).
- Restaurant ID: `restaurants.id uuid`, DB-generated; never rendered in UI; only indirect exposure via visitor portal URL on QR screen.
- Host Deactivation implemented (backend live; no live E2E): `'Deactivated'` status distinct from admin `'Blocked'`; `host-account` actions `verifyDeactivation` + `deactivateAccount`; password reauth + Restaurant ID server-verified; final order check last (only completed/cancelled allowed); idempotent; archives departments/events/dish-image history; Stripe subscription cancelled immediately, no refunds; Connect reference preserved; login block reads raw status; all data preserved; admin reactivation manual only.
- Pre-existing type errors fixed minimally (opening-hours tolerance, duplicate checkout export, phone validation refusal).
- **AI Menu Assistant Stage 2 (backend) COMPLETE** (live-tested) and **Stage 3 (chat overlay UI) COMPLETE**; no further stages started.
  - Backend: edge function `menu-assistant`; auth → ownership → resource-scope validation (departments use `archived` boolean, events use `'archived'` status — separate checks) → scoped menu load → LLM via existing `chatModel` config → strict `{reply, actions, taskComplete}` envelope → backend executes all actions; LLM never touches DB; IDs from frontend/LLM never trusted for writes; combos refused.
  - Add-ons are `dishes` rows with `section='add_on'` (categories `food_add_ons`/`drink_add_ons`/`add_ons`) sharing the Dish Card save path. Full Dish Card op set supported (bare-number prices, serving options, variants, removable ingredients). Delete = backend handshake (confirm envelope + re-verified confirm call).
  - History: ≤25 backend-confirmed task summaries + 24 recent messages per resource; tables `host_chat_messages` + `host_chat_tasks` (sequential `task_number`); summaries deterministically backend-generated. Activity events streamed, never persisted; fallback to final result on stream failure.
  - Credits: gate before turn, tokens ÷ 900,000, logged only after successful model call. Rate limits: 30/min per host, 120/5min per restaurant; 2,000-char message cap. Tolerant JSON parser + one corrective retry. Known gap: no dedup guard for duplicate actions in one envelope.
  - Frontend client: `src/lib/menuAssistant.ts` (streamed turns, history, delete confirm). Dish-image never auto-called (proposal-only).
- **Stage 3 implementation:** new `src/components/host/assistant/MenuAssistantOverlay.tsx` + `AssistantMarkdown.tsx` (chat renderer with nested lists, inline code, multilingual/Devanagari/Urdu support, auto text direction). Integrated in `ResourceDetail.tsx` Menu tab only: existing `MenuView` untouched inside a positioning wrapper; launcher + overlay are fixed layers. Overlay per-resource context — switching department/event resets conversation and loads that resource's history. Mobile: bottom-anchored panel capped ~70% height, menu visible/scrollable behind, `overscroll-contain` isolates scrolling, keyboard-aware input. Desktop: fixed bottom-right, no menu resize. Minimize → floating pill (spinner while streaming); expand → larger but never full-screen. Delete confirmations show exact dish with Confirm/Cancel; image proposals state 1-credit cost and require explicit click before calling existing `dish-image` function (same credit/idempotency behaviour).
- **Category capability audit (read-only, code-verified):**
  - Selector source of truth: `src/lib/menuSections.ts` (`SECTIONS`, `categoriesForSection()`) → `src/components/host/DishCard.tsx` (`currentCategoryOptions`); 20 categories (8 food, 9 drink, 3 add-on), values + labels.
  - Edge function `supabase/functions/menu-assistant/index.ts` maintains a **separate hard-coded `SECTIONS` copy** (values only, no labels) — currently in sync but can drift; does not import/query `menuSections.ts`.
  - Assistant CAN select categories on create/update: `create_dish` (section+category), `update_dish` (`category`/`section` in `DISH_FIELDS`), validated by `validSectionCategory()` against the duplicated list.
  - Assistant CANNOT dynamically retrieve the selector catalog or identify empty categories: `loadScopedMenu()` reads only `dishes` rows; `menuContextText()` exposes only categories present on existing dish rows — no catalog enumeration, counts, or zero-dish categories in LLM context.
  - DishCard `handleSectionChange()` auto-switches category to first of new section on section change.
  - Agreed remediation path (not yet implemented): shared canonical category catalog (values + labels) for both Dish Card and edge function; add category inventory (per-section counts incl. zero) into menu context via helper (e.g. `buildCategoryInventory()`); v…