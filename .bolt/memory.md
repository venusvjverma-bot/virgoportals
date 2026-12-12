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
- Auth/ownership: role resolution fully ID-based — `resolveSession()` matches restaurant by `owner_id = user.id`; admin via server-side `admin_users` allowlist; no authorization uses email. `restaurants.owner_email` is UNIQUE NOT NULL with trigger `guard_restaurant_columns_trg` forcing it back on client updates — email sync requires a service-role edge function (implemented, live-verified; old-email security notification not implemented, no email provider).
- Restaurant ID: `restaurants.id uuid`, DB-generated; never rendered in UI; only indirect exposure via visitor portal URL on QR screen.
- **Host Deactivation — implemented (backend live, statically verified; no live E2E):** new `'Deactivated'` status (distinct from admin `'Blocked'`); edge function `host-account` actions `verifyDeactivation` + `deactivateAccount`. Execution order: session identity → password reauth + Restaurant ID server-verified → other validations → final order check (last, immediately before DB write) → status flip + archives. Idempotent/retry-safe; only `completed`/`cancelled` orders allowed. Departments/events bulk-archived (nothing deleted); dish image history archived, not deleted. Stripe subscription cancelled immediately, separate from DB op; no refunds; Connect account reference preserved. Login block reads `Deactivated` from raw status; mid-session blocked at next token refresh. All data preserved (orders, credits, Stripe refs, guest mobiles, image history). Admin-side reactivation excluded (manual). No DB migration needed.
- Pre-existing type errors fixed (minimal): opening-hours checker tolerates missing fields; duplicate checkout export removed; checkout refuses submit on unvalidatable phone.
- **AI Menu Assistant — planned, feasibility CONFIRMED (no code/migrations written; awaiting approval):**
  - Chat overlay in Department/Event Menu for host natural-language menu edits; additive only.
  - Infra verified: `model_settings` rows `chatModel` + `extractModel` are shared credential infra (keys server-side). `menu-extract` fn: `verifyUser()` + ownership, OpenAI-compatible fetch, `providerHeaders()`; writes via RPC `save_extracted_menu_dishes` (extraction-specific — assistant reuses manual write path instead). `visitor-chat` reuses `chatModel` with `consume_rate_limit`, `check_host_credit`, `llm_usage` accounting.
  - Data model: `dishes` (`price` text, `serving`, `abv`, `available`, `section`, exactly one of `department_id`/`event_id`); `dish_serving_options` (`label`, `price`, `quantity`, `unit` cl/ml/oz, `is_active`); `dish_variants`; `dish_removable_ingredients`. Price convention: bare numeric text, currency only at display — never write "40 SEK" into price.
  - Frontend anchors: `ResourceDetail.tsx` → `MenuView` (exclusive departmentId/eventId), `MenuView.onReload()` refreshes Dish Cards.
  - Architecture: new edge function `menu-assistant` (auth → ownership → resource-scope validation → scoped menu load → LLM with dedicated system prompt returning strict JSON `{reply, action?}` → backend validator: fuzzy dish match, field allowlist, type coercion, ambiguity → clarification, no write → RLS-scoped write → backend-confirmed result only). New table `host_chat_messages` (owner-scoped RLS) — the ONLY DB change needed.
  - **Capability confirmation (review only):** 1) Create dish — supported, reuse `createDish` + `replaceServingOptions`/`replaceVariants`/`replaceRemovableIngredients` in `src/lib/portal.ts`; new `create_dish` action; no DB change. 2) Auto-save — supported by design; backend-confirmed write IS the save, no manual step. 3) Full Dish Card control — supported; validator must mirror all `DishCard.handleSave` rules server-side (measured vs named serving modes, variant duplicate rules, removable ingredients, availability boolean, delete with confirmation); file upload N/A (generation covers it); reordering deferred. 4) Image generation — supported, confirmation-gated: assistant can only PROPOSE; mandatory system-prompt rule against unsanctioned generation; frontend calls existing `dish-image` directly after explicit host click, exactly like the "Generate image" button. 5) Menu Upload/Extraction untouched — supported by construction; only shared read-only config.
  - Combos/add-ons out of scope for v1.

## Open questions & assumptions

- Awaiting user approval to implement the AI Menu Assistant stage by stage.
- Whether reordering (sort order) should join v1 later.
- Optional: logging assistant-proposed image generations as message rows in `host_chat_messages`.
- Old-email security notification pending an email provider.