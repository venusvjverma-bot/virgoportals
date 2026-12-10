# Project memory

## Product intent & audience

- Virgo Portals Web App: restaurant menu portal web app with an admin dashboard.
- Admin Dashboard manages hosts, AI model integrations, default bot settings, and usage metrics.
- Host Dashboard lets hosts customize their AI Assistant; Host Settings includes working "Reset email ID" (reauth → new email → pending → confirm) and a working "Reset password" flow.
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
- Multi-step flows (email change, password change) are single self-contained components with local step state, styled consistently with dashboard rows; rows hide while a flow is open; Back exits the flow.
- "Use admin default" belongs to Host Dashboard only; omitted from Admin "Default bot text" section.
- Stripe Hosted Checkout used for visitor payments; cannot be visually customized.
- Connect Gateway: connected status shows "Change information" button with "Opening Stripe…" loading state, repeat-click blocking, inline error on failure.

## Decisions, constraints & rationale

- Navigation strips remain navigation-only; action controls live in sections, not nav bars.
- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" edit/save behavior via existing `adminSaveBotText` storage path; storage logic untouched.
- Stripe cancel flow: detect `pay=cancel` in return URL, clear return state, open `CheckoutView` via `setOverlay('checkout')`. Frontend-only; payment parameters unchanged.
- Visitor basket persists via browser storage; checkout fields are component state only — field loss on cancel accepted.
- Dish image generation: Atlas Cloud, model `openai/gpt-image-2.5-sunburst/text-to-image`, endpoint `https://api.atlascloud.ai/api/v1/model/generateImage`, configured via admin `model_settings`; quality low, jpeg, 1024x1024, background auto. File: `supabase/functions/dish-image/index.ts` (deployed).
- User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a setting is unsupported.
- Stripe Connect "Change information": edge function action `create_express_dashboard_login_link` in `connect-gateway`; service-side secret handling, `verifyUser()` auth, `stripe_account_id` from `restaurant_stripe_accounts` (never frontend), single-use Express Dashboard login link, same-tab redirect.
- Auth/ownership architecture (verified): role resolution fully ID-based — `resolveSession()` matches restaurant by `owner_id = user.id`; admin via server-side `admin_users` allowlist. No authorization uses email; email fields are display/contact only.
- `restaurants` has `owner_id` (nullable) and `owner_email` (UNIQUE NOT NULL); trigger `guard_restaurant_columns_trg` forces these back on client updates — email sync must go through a service-role edge function.
- **Host login email change — implemented and live-verified**: password reauth → new email (format + server-side duplicate check) → `updateUser({ email })` → pending; old email active until confirmation. Service-role edge function syncs `restaurants.owner_email` post-confirmation, idempotent/self-healing. Request cooldown, generic errors, no secret logging. Full confirmation-link round-trip untested (no real inbox).
- **Old-email security notification NOT implemented:** no email-delivery provider configured; success screen shows a security notice instead.
- **Host password change — implemented (frontend-only):** row "Change password"; reauth via `reauthenticate`; new + confirm, ≥8 chars; saves via existing `updatePassword`. No backend changes.
- **Pre-existing type errors fixed (minimal):** opening-hours checker tolerates missing fields; removed duplicate checkout return-type export; restored dish image history type import; checkout refuses submit on unvalidatable phone.
- **Restaurant ID — verified (investigation only):** `restaurants.id uuid PRIMARY KEY DEFAULT gen_random_uuid()` — unique, DB-generated at creation for all restaurants (host signup and admin create-host); referenced by menus, departments, events, orders, credits, subscriptions, Stripe mappings, print agents. **Never rendered to hosts or admins** — used internally only, no label or copy button anywhere in the UI. Sole indirect exposure: embedded in the visitor portal URL on the QR screen (host can see it by copying the link).
- **Account deactivation — investigated, not implemented:**
  - Hard delete blocked by schema (restrict FKs from `department_sessions`/order history); protection intentional.
  - `restaurants.status` (`Active`/`Blocked`) changeable only by admins/server; non-Active blocks visitor portal lookup/order creation but not login or in-session re-check.
  - Gaps if deactivation were a status flip: billing webhooks ignore status; online-payment confirmation isn't status-gated; Connect page should be inaccessible while deactivated.
  - Recommended policy (agreed direction, not yet built): soft `'Deactivated'` status distinct from admin "Blocked"; self-service deactivate with password reauth + type-to-confirm; all data preserved; login allowed → read-only deactivated screen with support contact; server gating to add (cancel Stripe subscription, block checkout/top-ups for non-active, in-session status re-check); reactivation = admin flips status after support approval; hard delete never self-service (GDPR: scrub personal data, keep anonymized financials).

## Open questions & assumptions

- Password-change live round-trip untested in a browser (build/lint/typecheck only).
- Email provider for old-email security notification: none configured; requires user setup.
- Email-change confirmation-link round-trip and `owner_email` sync after real confirmation unverified against a live inbox.
- Assumes `adminSaveBotText` and Host system-prompt save handlers remain stable.
- No design tokens documented; confirm before adding icons to navigation strips.
- Dish-image JPEG/low-quality change unverified visually; admin `model_settings` could change provider/model at runtime.
- Express Dashboard login-link live redirect unverified against a real Stripe account.
- Deactivation: proposed flow awaits user go-ahead; Stripe subscription-cancel semantics (period end vs immediate) undecided.
- Restaurant ID exposure: acceptable as-is (URL-embedded only) or should it be hidden/obfuscated in portal links? Undecided; relevant to upcoming deactivation design.