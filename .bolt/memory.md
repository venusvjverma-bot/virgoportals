# Project memory

## Product intent & audience

- Virgo Portals Web App: restaurant menu portal web app with an admin dashboard.
- Admin Dashboard manages hosts, AI model integrations, default bot settings, and usage metrics.
- Host Dashboard lets hosts customize their AI Assistant; Host Settings includes working "Reset email ID" (reauth → new email → pending → confirm) and "Change password" (frontend-only, uses existing `updatePassword`).
- Visitor Checkout handles department and event orders; Host Subscription Checkout is out of scope.
- Hosts connect Stripe via a Connect Gateway page with status-driven flows: not_connected, setup_required, pending_verification, action_required, connected.

## Brand personality & voice

- Production-grade, clean, non-cookie-cutter UI; polished and reliable admin/host interfaces.
- Navigation strips are pure navigation — no action/utility icons that belong elsewhere.

## Visual design & UX direction

- React + Vite + Tailwind CSS + lucide-react icons; `@/` path alias maps to `src/`.
- Admin and Host dashboards share consistent layout/styling conventions.
- Host Department/Event navigation strip: exactly Details | Menu | Bot | QR | Theme | Printer. No action icons.
- Reusable edit/save pattern: read-only display → Edit → Save/Cancel → unsaved-changes confirmation → success/error indicators → Reset changes restores last saved value.
- Multi-step flows (email/password change) are single self-contained components with local step state, styled like dashboard rows; rows hide while a flow is open; Back exits.
- Stripe Hosted Checkout used for visitor payments; cannot be visually customized.
- Connect Gateway connected status: "Change information" button with "Opening Stripe…" loading state, repeat-click blocking, inline error on failure.
- Planned deactivation UI: Settings confirmation flow (password reauth + Restaurant ID entry), login-block screen with exact message "Your account is deactivated. Please contact Admin for more information.", app-shell deactivated state, friendly portal-unavailable screen for QR scans, Connect/subscription pages hidden while deactivated.

## Decisions, constraints & rationale

- Navigation strips remain navigation-only; action controls live in sections.
- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" edit/save via existing `adminSaveBotText` storage path; storage logic untouched.
- Stripe cancel flow: detect `pay=cancel` in return URL, clear state, open `CheckoutView` via `setOverlay('checkout')`. Frontend-only.
- Visitor basket persists via browser storage; checkout fields are component state only.
- Dish image generation: Atlas Cloud, model `openai/gpt-image-2.5-sunburst/text-to-image`, endpoint `https://api.atlascloud.ai/api/v1/model/generateImage`, configured via admin `model_settings`; quality low, jpeg, 1024x1024, background auto. File: `supabase/functions/dish-image/index.ts` (deployed).
- User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a setting is unsupported.
- Stripe Connect "Change information": edge function action `create_express_dashboard_login_link` in `connect-gateway`; service-side secret handling, `verifyUser()` auth, `stripe_account_id` from `restaurant_stripe_accounts` (never frontend), single-use Express Dashboard login link.
- Auth/ownership architecture (verified): role resolution fully ID-based — `resolveSession()` matches restaurant by `owner_id = user.id`; admin via server-side `admin_users` allowlist; no authorization uses email. `restaurants` has `owner_id` (nullable) and `owner_email` (UNIQUE NOT NULL); trigger `guard_restaurant_columns_trg` forces these back on client updates — email sync requires a service-role edge function. Email change implemented and live-verified; old-email security notification not implemented (no email provider configured; success screen shows notice instead).
- **Restaurant ID — verified:** `restaurants.id uuid PRIMARY KEY DEFAULT gen_random_uuid()`, DB-generated; referenced by menus, departments, events, orders, credits, subscriptions, Stripe mappings, print agents. Never rendered in UI; only indirect exposure via visitor portal URL on QR screen.
- **Host Account Deactivation — policies finalized, assessed, NOT implemented (assessment-only request):**
  - Soft deactivation via new `'Deactivated'` status (distinct from admin `'Blocked'`); status-gated visitor portal lookup and order creation already exist. Login is NOT status-aware today — needs server-side or app-shell block with the exact deactivated message. Admin access unaffected (separate allowlist).
  - Confirmation: password reauth (existing `reauthenticate`) + host must enter their Restaurant ID, verified server-side against `restaurants.id` (ID obtainable from Admin; knowing it is not authorization).
  - Departments/Events: existing archive mechanism (`archived` boolean on departments; `'archived'` in events status CHECK) is reversible and excluded from visitor portal + ordering — bulk-archive step needed in deactivation backend; admin "unarchive all" for reactivation.
  - Orders precondition: actual statuses are `new, accepted, completed, cancelled` only (no preparing/ready). Deactivation blocked unless no `new`/`accepted` orders, regardless of payment status; check must run in the same service-role transaction as the status flip.
  - In-flight payments: do not touch Stripe Connect (mapping preserved); online-payment confirmation is server-side and status-independent; a post-deactivation successful payment just records an order (host handles manually — accepted policy). Advise hosts to deactivate departments/events a day early.
  - Subscription: cancel immediately in Stripe via service role (no period-end wait); webhook already records `canceled` locally with history; no refund automation; manual refund requests to Admin only.
  - Data preserved: profile, orders/order items, subscription + top-up history, credits (never reset), Stripe references, guest mobile numbers (visitor data belongs to Virgo Portals), department/event records. Only dish image history (rows + storage images) is deleted at deactivation. Hard delete blocked by schema; no cascade-delete risk from soft deactivation.
  - Reactivation: admin-only status flip back to `'Active'` plus unarchive action; everything returns intact.
  - Recommended safe approach: one atomic service-role edge function (verify identity + Restaurant ID → check orders → cancel Stripe → bulk-archive → delete dish image history → set status), ordering Stripe cancel and archive before status flip; frontend flows listed under Visual design.
- Pre-existing type errors fixed (minimal): opening-hours checker tolerates missing fields; removed duplicate checkout return-type export; restored dish image history type import; checkout refuses submit on unvalidatable phone.

## Open questions & assumptions

- Deactivation implementation awaits user go-ahead; assessment only so far.
- Login block placement undecided: server-side (stricter) vs app-shell block (avoids auth infrastructure changes).
- Stripe cancel must confirm success before status flip — failure semantics (retry vs abort) undecided.
- Restaurant ID exposure in portal URL: acceptable or obfuscate? Still undecided.
- Email provider for old-email security notification: none configured; requires user setup.
- Email-change confirmation-link round-trip and `owner_email` sync after real confirmation unverified against a live inbox; password-change live round-trip untested in browser.
- Assumes `adminSaveBotText` and Host system-prompt save handlers remain stable; no design tokens documented.
- Dish-image JPEG/low-quality change unverified visually; admin `model_settings` could change provider/model at runtime.
- Express Dashboard login-link live redirect unverified against a real Stripe account.