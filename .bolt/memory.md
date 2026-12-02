# Project memory

## Product intent & audience

- Virgo Portals Web App: restaurant menu portal web app with an admin dashboard.
- Admin Dashboard manages hosts, AI model integrations, default bot settings, and usage metrics.
- Host Dashboard lets individual hosts customize their AI Assistant behavior.
- Visitor Checkout handles department and event orders; Host Subscription Checkout is separate and out of scope.

## Brand personality & voice

- Production-grade, clean, non-cookie-cutter UI; admin interface should feel polished and reliable.
- Navigation strips are pure navigation — do not clutter with action/utility icons that belong elsewhere.

## Visual design & UX direction

- React + Vite + Tailwind CSS + lucide-react icons; `@/` path alias maps to `src/`.
- Admin and Host dashboards share consistent layout/styling conventions.
- Host Department and Event navigation strip contains exactly: Details | Menu | Bot | QR | Theme | Printer. No action icons belong here.
- Established edit/save interaction pattern (reusable): read-only display → Edit → Save (with indicator) / Cancel → unsaved-changes confirmation → success/error indicators → Reset changes restores last saved value.
- "Use admin default" action belongs to the Host Dashboard only; omitted from Admin "Default bot text" section.
- Stripe Hosted Checkout is used for visitor payments; cannot be visually customized.

## Decisions, constraints & rationale

- Navigation strips must remain navigation-only; action controls live in their sections, not nav bars (ShoppingBasket/RotateCcw removed from Host Department/Event strip).
- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" edit/save behavior; saves via existing `adminSaveBotText` storage path, storage logic untouched.
- New-host default prompt provisioning and host customisation flows unchanged.
- Stripe cancel flow (investigated, awaiting approval): `cancel_url` already returns with `?pay=cancel&order=<id>`; current return logic treats cancellation as failed payment with "Back to basket". Approved direction: detect `pay=cancel`, clear return state, open `CheckoutView` via `setOverlay('checkout')` so visitors return directly to the checkout screen (mobile/table fields), not the basket. Acceptable for checkout fields to reset; basket restores from browser storage. Frontend-only; `cancel_url`, payment methods, order creation, idempotency, webhook, verification, transfer logic all unchanged.
- Custom Cancel button inside Stripe hosted page remains impossible without replacing Hosted Checkout (not recommended).
- Visitor basket persists via browser storage; checkout fields (mobile, serving selection, tip) are component state only and may be lost on Stripe redirect — user has explicitly accepted field loss for the cancel path, so checkout draft persistence is no longer required.
- Existing idempotency key prevents duplicate orders; pending order/session is safe on cancel.

## Open questions & assumptions

- Assumes `adminSaveBotText` and Host system-prompt save handlers remain stable; preserve the shared edit/save pattern contract.
- No explicit design tokens/theme details; styling inherited from existing dashboard components.
- Confirm before adding any future icons to navigation strips.
- Awaiting user approval for the one-branch `pay=cancel` visitor return-flow change; no code modified or deployed yet.
- Earlier draft-persistence idea superseded by user's acceptance of field loss on cancel.