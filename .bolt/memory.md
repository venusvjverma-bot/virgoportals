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
- Multi-step flows (email/password change, deactivation) are single self-contained components with local step state, styled like dashboard rows; rows hide while a flow is open; Back exits.
- Stripe Hosted Checkout used for visitor payments; cannot be visually customized.
- Connect Gateway connected status: "Change information" button with "Opening Stripe…" loading state, repeat-click blocking, inline error on failure.
- Deactivation UI (implemented): three-step Settings flow — identity check (password + Restaurant ID, server pre-verified before info screen), info screen with final "Deactivate my account" button (plus advisory tip to close departments/events a day early), result screen; login/portal screens use the exact deactivated message and a friendly portal-unavailable card for QR scans.

## Decisions, constraints & rationale

- Navigation strips remain navigation-only; action controls live in sections.
- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" edit/save via existing `adminSaveBotText` storage path; storage logic untouched.
- Stripe cancel flow: detect `pay=cancel` in return URL, clear state, open `CheckoutView` via `setOverlay('checkout')`. Frontend-only.
- Visitor basket persists via browser storage; checkout fields are component state only.
- Dish image generation: Atlas Cloud, model `openai/gpt-image-2.5-sunburst/text-to-image`, endpoint `https://api.atlascloud.ai/api/v1/model/generateImage`, configured via admin `model_settings`; quality low, jpeg, 1024x1024, background auto. File: `supabase/functions/dish-image/index.ts` (deployed).
- User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a setting is unsupported.
- Stripe Connect "Change information": edge function action `create_express_dashboard_login_link` in `connect-gateway`; service-side secret handling, `verifyUser()` auth, `stripe_account_id` from `restaurant_stripe_accounts` (never frontend).
- Auth/ownership architecture (verified): role resolution fully ID-based — `resolveSession()` matches restaurant by `owner_id = user.id`; admin via server-side `admin_users` allowlist; no authorization uses email. `restaurants.owner_email` is UNIQUE NOT NULL with a trigger (`guard_restaurant_columns_trg`) forcing it back on client updates — email sync requires a service-role edge function. Email change implemented and live-verified; old-email security notification not implemented (no email provider configured).
- Restaurant ID: `restaurants.id uuid`, DB-generated; never rendered in UI; only indirect exposure via visitor portal URL on QR screen.
- **Host Deactivation — IMPLEMENTED (backend live, statically verified; no live E2E run):**
  - New `'Deactivated'` status (distinct from admin `'Blocked'`); no DB migration needed — status column unconstrained, all written columns exist, service-role access verified.
  - Edge function `supabase/functions/host-account/index.ts`: added `verifyDeactivation` (pre-flight password + Restaurant ID check before info screen) and `deactivateAccount` actions, deployed.
  - Execution order: identity/ownership from session → password reauth + Restaurant ID server-verified → other validations → final order check (last, immediately before DB write) → status flip + archives. Every step idempotent/retry-safe. Order condition: only `completed`/`cancelled` allowed; `new`/`accepted` block with a clear host-facing message; payment status irrelevant; no extra order/payment conditions.
  - Departments/events: bulk-archived via existing archive mechanisms (`archived` boolean; `'archived'` event status); nothing deleted, all dish/combo/prompt/settings/session records preserved.
  - Dish image history: ARCHIVED, not deleted (supersedes earlier deletion plan) — rows and storage image files preserved.
  - Stripe: subscription cancelled immediately via Stripe, separate from the Supabase DB operation (never described as atomic); no refund automation; Stripe Connect account reference preserved, never disconnected; UI reports cancellation failure honestly for manual handling. In-flight payments: host settles manually (accepted gap).
  - Login block: `Deactivated` role read from raw restaurant status; mid-session hosts blocked at next token refresh; admin access unaffected.
  - Data preserved: profile, orders/order items, subscription + top-up history, credits (never reset), Stripe references, guest mobile numbers (visitor data belongs to Virgo Portals), department/event records, dish image history + files.
  - Admin-side reactivation UI explicitly excluded (future task); reactivation is manual.
  - Tests performed: incorrect password / incorrect Restaurant ID / cross-restaurant attempts blocked; `new`/`accepted` orders block; archived-not-deleted behavior; all verified statically; build + type check pass; lint issues pre-existing only.
- Pre-existing type errors fixed (minimal): opening-hours checker tolerates missing fields; removed duplicate checkout return-type export; restored dish image history type import; checkout refuses submit on unvalidatable phone; one incidental type tightening (dish-image history raw row typed to match DB CHECK values).

## Open questions & assumptions

- Live end-to-end deactivation never run (no real account deactivated); all verification static.
- Mid-session deactivation visibility lags until token refresh — accepted for now.
- Stripe cancellation failure handling is manual by Admin; retry semantics for a partially completed deactivation flow untested live.
- Restaurant ID exposure in portal URL: acceptable or obfuscate? Still undecided.
- Email provider for old-email security notification: none configured; requires user setup.
- Email-change confirmation-link round-trip and `owner_email` sync after real confirmation unverified against a live inbox; password-change live round-trip untested in browser.
- Assumes `adminSaveBotText` and Host system-prompt save handlers remain stable; no design tokens documented.
- Dish-image JPEG/low-quality change unverified visually; admin `model_settings` could change provider/model at runtime.
- Express Dashboard login-link live redirect unverified against a real Stripe account.
- Stripe remains in testing phase; gateway improvements to continue step by step.