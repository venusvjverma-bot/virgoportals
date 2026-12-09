# Project memory

## Product intent & audience

- Virgo Portals Web App: restaurant menu portal web app with an admin dashboard.
- Admin Dashboard manages hosts, AI model integrations, default bot settings, and usage metrics.
- Host Dashboard lets individual hosts customize their AI Assistant behavior; Host Settings section exists (includes placeholder "Reset email ID" row).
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
- Stripe Connect "Change information": edge function action `create_express_dashboard_login_link` in `connect-gateway`; service-side secret handling, `verifyUser()` auth, `stripe_account_id` from `restaurant_stripe_accounts` (never frontend), single-use Express Dashboard login link, same-tab redirect. Express Dashboard is the only mechanism for hosts to manage personal/payout info — no in-app forms.
- Auth/ownership architecture (verified): role resolution is fully ID-based — `resolveSession()` matches restaurant by `owner_id = user.id`; admin via server-side `admin_users` allowlist. **No policy, function, or app check uses email for authorization**; email fields are display/contact only (invoices, admin host list, subscription `owner_email`, Stripe `contact_email`).
- `restaurants` has `owner_id` (nullable) and `owner_email` (UNIQUE NOT NULL) — email uniqueness double-enforced (DB constraint + app code in `createHost`).
- Trigger `guard_restaurant_columns_trg` forces `owner_id`/`owner_email` back on client updates; only `service_role`/`postgres`/`supabase_admin`/`is_admin()` can change them. Email sync must go through a service-role edge function. No migrations/RLS/trigger changes needed for email change.
- Host email change (investigated, not yet implemented): recommended flow = password reauthentication (`signInWithPassword`) → `updateUser({ email })` with Supabase "Secure email change" ON (both old+new confirmation links) → after completion, service-role edge function syncs `restaurants.owner_email` where `owner_id` matches verified user. Old email remains active login until confirmations complete; `auth.uid()` preserved; failure of DB sync is cosmetic only (stale display email) and self-heals via idempotent reconciliation.

## Open questions & assumptions

- Supabase Auth settings (`secure_email_change_enabled`, mailer) not readable via available tools on the Bolt-hosted project — user must confirm the "Secure email change" toggle in the Supabase dashboard before implementation.
- Email-change implementation plan awaits explicit approval: `SettingsView.tsx` UI, `changeLoginEmail()` in `src/lib/auth.ts`, new service-role edge action for `owner_email` sync.
- Assumes `adminSaveBotText` and Host system-prompt save handlers remain stable.
- No design tokens documented; styling inherited from existing dashboard components. Confirm before adding icons to navigation strips.
- Dish-image JPEG/low-quality change unverified visually; admin `model_settings` could change provider/model at runtime.
- Express Dashboard login-link live redirect unverified against a real connected Stripe account (typecheck/lint/build pass; function deployed).