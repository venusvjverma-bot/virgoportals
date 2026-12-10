# Project memory

## Product intent & audience

- Virgo Portals Web App: restaurant menu portal web app with an admin dashboard.
- Admin Dashboard manages hosts, AI model integrations, default bot settings, and usage metrics.
- Host Dashboard lets individual hosts customize their AI Assistant behavior; Host Settings includes "Reset email ID" — a working login email-change flow (reauth → new email → pending → confirm) — and a "Reset password" row currently a "Coming soon" placeholder.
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
- Multi-step flows (email change, proposed password change) built as single self-contained components with local step state, styled consistently with existing dashboard rows.
- "Use admin default" belongs to Host Dashboard only; omitted from Admin "Default bot text" section.
- Stripe Hosted Checkout used for visitor payments; cannot be visually customized.
- Connect Gateway: connected status shows "Change information" button with "Opening Stripe…" loading state, repeat-click blocking, inline error on failure.

## Decisions, constraints & rationale

- Navigation strips must remain navigation-only; action controls live in sections, not nav bars.
- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" edit/save behavior via existing `adminSaveBotText` storage path; storage logic untouched.
- Stripe cancel flow: detect `pay=cancel` in return URL, clear return state, open `CheckoutView` via `setOverlay('checkout')`. Frontend-only; payment parameters unchanged.
- Visitor basket persists via browser storage; checkout fields are component state only — field loss on cancel accepted.
- Dish image generation: Atlas Cloud, model `openai/gpt-image-2.5-sunburst/text-to-image`, endpoint `https://api.atlascloud.ai/api/v1/model/generateImage`, configured via admin `model_settings`; quality low, jpeg, 1024x1024, background auto. File: `supabase/functions/dish-image/index.ts` (deployed).
- User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a setting is unsupported.
- Stripe Connect "Change information": edge function action `create_express_dashboard_login_link` in `connect-gateway`; service-side secret handling, `verifyUser()` auth, `stripe_account_id` from `restaurant_stripe_accounts` (never frontend), single-use Express Dashboard login link, same-tab redirect.
- Auth/ownership architecture (verified): role resolution is fully ID-based — `resolveSession()` matches restaurant by `owner_id = user.id`; admin via server-side `admin_users` allowlist. No authorization uses email; email fields are display/contact only.
- `restaurants` has `owner_id` (nullable) and `owner_email` (UNIQUE NOT NULL) — uniqueness double-enforced (DB constraint + `createHost`).
- Trigger `guard_restaurant_columns_trg` forces `owner_id`/`owner_email` back on client updates; only service-role roles can change them — email sync must go through a service-role edge function.
- **Host login email change — implemented and live-verified** (Host Settings → Reset email ID): password reauth via `signInWithPassword` → new email (format + server-side duplicate check) → `updateUser({ email })` → pending; old email active until confirmation; not dependent on Secure Email Change toggle. Auth rejects `example.com` (`email_address_invalid`). Service-role edge function syncs `restaurants.owner_email` post-confirmation, idempotent/self-healing, keyed to verified `auth.uid()`. Request cooldown, generic errors, no secret logging. Edge function deployed; typecheck/lint/build pass; full confirmation-link round-trip untested (no real inbox).
- **Old-email security notification NOT implemented:** no email-delivery provider configured (secrets check verified — only Stripe/Supabase keys). Success screen shows security notice to host instead.
- **Host password change — investigated, pending decision (investigation only, no code changed):**
  - Auth library already has both required pieces: `updatePassword` (works for any signed-in session, not tied to recovery flow) and `reauthenticate` (reused from email-change step 1).
  - "Reset password" Settings row is a placeholder with no click action; same pattern as email row before its flow was built.
  - Recommended flow: Step 1 reauth (current password) → Step 2 new password + confirm (≥8 chars, match — same rules as reset screen) → existing `updatePassword`; host stays signed in, immediate effect. Frontend-only: new flow component + row click action; no backend/DB/email changes, no pending state (no confirmation link), independent of the missing email provider.
  - Caveat noted: relies on auth service's built-in attempt limits, consistent with sign-in and email flows.

## Open questions & assumptions

- Awaiting user decision on implementing the host password-change flow per findings above.
- Email provider for old-email security notification: none configured; requires user setup (e.g. Resend SMTP) + DB claim per Bolt flow.
- Confirmation-link round-trip and `restaurants.owner_email` sync after real confirmation unverified against a live inbox.
- Assumes `adminSaveBotText` and Host system-prompt save handlers remain stable.
- No design tokens documented; styling inherited from existing dashboard components. Confirm before adding icons to navigation strips.
- Dish-image JPEG/low-quality change unverified visually; admin `model_settings` could change provider/model at runtime.
- Express Dashboard login-link live redirect unverified against a real connected Stripe account.