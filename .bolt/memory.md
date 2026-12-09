# Project memory

## Product intent & audience

- Virgo Portals Web App: restaurant menu portal web app with an admin dashboard.
- Admin Dashboard manages hosts, AI model integrations, default bot settings, and usage metrics.
- Host Dashboard lets individual hosts customize their AI Assistant behavior; Host Settings includes "Reset email ID" — now a working login email-change flow (reauth → new email → pending → confirm).
- Visitor Checkout handles department and event orders; Host Subscription Checkout is separate and out of scope.
- Hosts connect Stripe via a Connect Gateway page with status-driven flows: not_connected, setup_required, pending_verification, action_required, connected.

## Brand personality & voice

- Production-grade, clean, non-cookie-cutter UI; admin interface should feel polished and reliable.
- Navigation strips are pure navigation — do not clutter with action/utility icons that belong elsewhere.

## Visual design & UX direction

- React + Vite + Tailwind CSS + lucide-react icons; `@/` path alias maps to `src/`.
- Admin and Host dashboards share consistent layout/styling conventions.
- Host Department/Event navigation strip: exactly Details | Menu | Bot | QR | Theme | Printer. No action icons here.
- Reusable edit/save pattern: read-only display → Edit → Save/Cancel → unsaved-changes confirmation → success/error indicators → Reset changes restores last saved value.
- Multi-step flows (e.g. email change) built as single self-contained components with local step state, styled consistently with existing dashboard rows.
- "Use admin default" belongs to Host Dashboard only; omitted from Admin "Default bot text" section.
- Stripe Hosted Checkout used for visitor payments; cannot be visually customized.
- Connect Gateway: connected status shows "Change information" button with "Opening Stripe…" loading state, repeat-click blocking, inline error on failure.

## Decisions, constraints & rationale

- Navigation strips must remain navigation-only; action controls live in sections, not nav bars.
- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" edit/save behavior via existing `adminSaveBotText` storage path; storage logic untouched.
- Stripe cancel flow: detect `pay=cancel` in return URL, clear return state, open `CheckoutView` via `setOverlay('checkout')`. Frontend-only; all payment parameters unchanged.
- Visitor basket persists via browser storage; checkout fields are component state only — field loss on cancel accepted.
- Dish image generation: Atlas Cloud, model `openai/gpt-image-2.5-sunburst/text-to-image`, endpoint `https://api.atlascloud.ai/api/v1/model/generateImage`, configured via admin `model_settings`; quality low, jpeg, 1024x1024, background auto. File: `supabase/functions/dish-image/index.ts` (deployed).
- User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a setting is unsupported.
- Stripe Connect "Change information": edge function action `create_express_dashboard_login_link` in `connect-gateway`; service-side secret handling, `verifyUser()` auth, `stripe_account_id` from `restaurant_stripe_accounts` (never frontend), single-use Express Dashboard login link, same-tab redirect. Express Dashboard is the only mechanism for hosts to manage personal/payout info.
- Auth/ownership architecture (verified): role resolution is fully ID-based — `resolveSession()` matches restaurant by `owner_id = user.id`; admin via server-side `admin_users` allowlist. No authorization uses email; email fields are display/contact only.
- `restaurants` has `owner_id` (nullable) and `owner_email` (UNIQUE NOT NULL) — email uniqueness double-enforced (DB constraint + app code in `createHost`).
- Trigger `guard_restaurant_columns_trg` forces `owner_id`/`owner_email` back on client updates; only service-role roles can change them — email sync must go through a service-role edge function. No migrations/RLS/trigger changes needed.
- **Host login email change — implemented** (entry point: Host Settings → Reset email ID):
  - Flow: show current email → password reauth via Supabase Auth (`signInWithPassword`) → new email (format + server-side duplicate check against hosts/admins) → `updateUser({ email })` → pending message; old email stays active login until confirmation.
  - Verified live (throwaway test accounts, deleted afterwards): `updateUser({ email })` enters pending state; old email still signs in, new one doesn't — new-email-only confirmation is the actual behavior; feature NOT dependent on the Secure Email Change toggle. Auth rejects `example.com` addresses (`email_address_invalid`); real provider domains work. Duplicate sign-up rejected.
  - Service-role edge function syncs `restaurants.owner_email` only after Auth confirmation, matched to verified `auth.uid()`; idempotent — runs on settings visit and after update event, so failed syncs self-heal. Ownership/menus/orders/subscriptions/Stripe mappings untouched (all ID-keyed).
  - Security: identity from verified session, server-side duplicate/ownership checks, request cooldown for rate limiting, generic error messages, no logging of passwords/tokens/links.
  - **Old-email security notification NOT implemented:** project has no email-delivery provider configured (secrets check verified — only Stripe/Supabase keys). Success screen shows the security notice to the host instead. Requires setting up a provider (e.g. Resend SMTP) + DB claim per Bolt setup flow.
  - Verification status: typecheck/lint/build pass; edge function deployed. Full confirmation-link round-trip untested (needs real inbox); everything up to confirmation verified live.

## Open questions & assumptions

- Email provider for the old-email security notification: none configured; awaiting user decision to set one up (requires DB claim).
- Confirmation-link round-trip and `restaurants.owner_email` sync after a real confirmation remain unverified against a live inbox.
- Assumes `adminSaveBotText` and Host system-prompt save handlers remain stable.
- No design tokens documented; styling inherited from existing dashboard components. Confirm before adding icons to navigation strips.
- Dish-image JPEG/low-quality change unverified visually; admin `model_settings` could change provider/model at runtime.
- Express Dashboard login-link live redirect unverified against a real connected Stripe account.