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

- Navigation strips must remain navigation-only; action controls live in their sections, not nav bars.
- Admin "Default bot text" mirrors Host "AI Assistant System Prompt" edit/save behavior; saves via existing `adminSaveBotText` storage path, storage logic untouched.
- Stripe cancel flow (approved): detect `pay=cancel` in return URL, clear return state, open `CheckoutView` via `setOverlay('checkout')` so visitors return to the checkout screen, not the basket. Frontend-only; cancel_url, payment methods, order creation, idempotency, webhook, verification all unchanged.
- Custom Cancel button inside Stripe hosted page is impossible without replacing Hosted Checkout (not recommended).
- Visitor basket persists via browser storage; checkout fields are component state only — user explicitly accepted field loss on cancel path.
- Dish image generation (Host Dashboard): provider is Atlas Cloud, model `openai/gpt-image-2.5-sunburst/text-to-image`, endpoint `https://api.atlascloud.ai/api/v1/model/generateImage`, configured via admin `model_settings`. Request body follows OpenAI Images API parameter set (`model`, `prompt`, `n`, `size`, `quality`, `background`, `output_format`, `b64_json`).
- Per user request, dish image generation changed to `quality: 'low'` (was medium) and `output_format: 'jpeg'` (was png); dimensions 1024x1024, prompt builder, background `auto`, and all else unchanged. File changed: `supabase/functions/dish-image/index.ts` (deployed). Companion change in same function: storage saves `.jpeg`/`image/jpeg` to match actual bytes.
- Verified against Atlas Cloud docs: quality tiers low/medium/high/xhigh/max; formats png/jpeg/webp. User principle: same provider/model/endpoint, no new providers, no unrelated changes; stop and explain if a requested setting is unsupported.

## Open questions & assumptions

- Assumes `adminSaveBotText` and Host system-prompt save handlers remain stable; preserve the shared edit/save pattern contract.
- No explicit design tokens/theme details; styling inherited from existing dashboard components.
- Confirm before adding any future icons to navigation strips.
- No test generations were run for the JPEG/low-quality change; visual output quality unverified.
- Admin-configured provider/model could change at runtime via `model_settings` — parameter validity was verified for the current configuration only.