import { ArrowLeft } from 'lucide-react';

const PROVIDER_CONTACT_EMAIL = 'contact@virgoimagination.com';

export function PrivacyPage({ onClose }: { onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-[70] flex flex-col bg-cream-100 animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label="Privacy Policy"
    >
      <header className="flex items-center gap-3 border-b border-cream-200 bg-cream-50 px-5 py-4">
        <button
          type="button"
          onClick={onClose}
          aria-label="Back"
          className="flex h-9 w-9 items-center justify-center rounded-full bg-white text-ink-soft shadow-soft ring-1 ring-cream-200 transition-all duration-200 hover:text-ink"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <h1 className="font-display text-lg font-semibold text-ink">Privacy Policy</h1>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-soft px-5 py-6">
        <div className="mx-auto max-w-lg space-y-5 pb-10">
          <p className="text-sm leading-relaxed text-ink-soft">
            Last updated: 8 December 2026
          </p>

          <section className="space-y-2">
            <h2 className="font-display text-base font-semibold text-ink">Who is responsible for your information?</h2>
            <p className="text-sm leading-relaxed text-ink-soft">
              Virgo Portals is operated by Virgo Imagination. You can contact the operator at{' '}
              <a href={'mailto:' + PROVIDER_CONTACT_EMAIL} className="font-medium text-olive-700 underline underline-offset-2">
                {PROVIDER_CONTACT_EMAIL}
              </a>.
            </p>
            <p className="text-sm leading-relaxed text-ink-soft">
              Virgo Imagination collects and stores visitor information and order records in its
              own Virgo Portals database. It decides to keep these records for its own order-record
              system: to match an order to the correct guest and make the order record available
              in Virgo Portals for tracking. This record-keeping is Virgo Imagination's own
              purpose. It is not done only because a restaurant asks Virgo to store the data, and
              it does not depend on the restaurant's internal database. For this processing,
              Virgo Imagination acts as the Data Controller under the GDPR.
            </p>
            <p className="text-sm leading-relaxed text-ink-soft">
              Restaurants access relevant order details in Virgo Portals so they can track orders
              and prepare and fulfil them. A restaurant does not decide Virgo Imagination's
              independent purpose or retention period. The restaurant remains responsible for
              its own handling of information when carrying out restaurant services.
            </p>
            <p className="text-sm leading-relaxed text-ink-soft">
              Virgo Imagination also acts as a Data Controller when it processes visitor IP
              addresses and related rate-limit counters to protect the platform and prevent abuse.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="font-display text-base font-semibold text-ink">Why information is used and legal bases</h2>
            <p className="text-sm leading-relaxed text-ink-soft">
              Virgo Imagination uses order information, including the mobile number you provide
              at checkout, to receive and record your order, match the record to the correct guest,
              make the order record available in Virgo Portals for tracking, and help investigate
              order or payment questions. Processing needed to provide the ordering service you
              request is based on GDPR Article 6(1)(b). Virgo Imagination also keeps its own
              order records for at least one year. For this record-keeping purpose, it relies on
              its legitimate interests under Article 6(1)(f), which must not be overridden by
              your rights and interests.
            </p>
            <p className="text-sm leading-relaxed text-ink-soft">
              If you use the AI menu assistant, Virgo Imagination processes your messages and
              relevant basket context to provide menu or order-related responses. Where this
              processing is necessary to provide the assistant service you request, the legal
              basis is GDPR Article 6(1)(b). The configured AI provider receives the information
              needed to generate a response, as explained below.
            </p>
            <p className="text-sm leading-relaxed text-ink-soft">
              Virgo Imagination uses IP-based request limits to protect the public chat service
              against excessive requests and abuse. For this separate platform-security purpose,
              Virgo Imagination relies on its legitimate interest under GDPR Article 6(1)(f) in
              maintaining the security and availability of the service.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="font-display text-base font-semibold text-ink">Browser storage</h2>
            <p className="text-sm leading-relaxed text-ink-soft">
              Visitor Chat stores information in your browser so the service can remember your
              activity. This can include your chat conversation, basket contents, a reference to
              your last confirmed order, and checkout or payment-return information used to prevent
              duplicate submissions and restore the order flow after you return from Stripe.
            </p>
            <p className="text-sm leading-relaxed text-ink-soft">
              This information is stored using browser storage such as local storage or session
              storage. It remains until it is cleared by Visitor Chat, the browsing session ends
              where session storage is used, or you clear the site's data in your browser. The
              Visitor Chat code does not use this information for advertising, profiling or
              analytics. It does not set marketing or analytics cookies.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="font-display text-base font-semibold text-ink">AI chat processing</h2>
            <p className="text-sm leading-relaxed text-ink-soft">
              When you send a message, the current message, relevant recent conversation history,
              language selection and information about items in your basket may be sent to the
              AI provider configured for Virgo Portals so that a response or suggestions can be
              generated. Basket context can include item names, quantities, serving options,
              variants, add-ons and customisation requests.
            </p>
            <p className="text-sm leading-relaxed text-ink-soft">
              The AI assistant does not receive your checkout mobile number, card details, or the
              confirmed order record through the visitor-chat request. Virgo Imagination does not
              store chat conversations in its order database; the chat history is retained in
              your browser as described above. The AI provider is configured by the platform
              operator and may change. Its own privacy terms and processing arrangements govern
              its handling of the information it receives.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="font-display text-base font-semibold text-ink">Orders and your mobile number</h2>
            <p className="text-sm leading-relaxed text-ink-soft">
              You do not need an account, registration or login to use Visitor Chat. When you
              check out, Virgo Portals asks for your mobile number as part of the order record
              so the order can be matched to the correct guest.
            </p>
            <p className="text-sm leading-relaxed text-ink-soft">
              The platform order record can include your mobile number, restaurant and department
              or event reference, order items and quantities, prices, serving options, variants,
              add-ons, removed ingredients, additional requests, table or room details, tips,
              service charges, total, currency, order status and payment status. Virgo Imagination
              stores this record in its own platform database. Relevant order details are made
              available to the restaurant through Virgo Portals so it can track and fulfil orders.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="font-display text-base font-semibold text-ink">Online payments and Stripe</h2>
            <p className="text-sm leading-relaxed text-ink-soft">
              If you select Pay Online, you are redirected to Stripe's hosted Checkout page to
              enter your card or other supported payment details. Virgo Portals sends Stripe the
              order reference, restaurant reference, restaurant or resource display name, payment
              amount and currency to create and verify the payment. The payment is then routed to
              the restaurant's connected Stripe account through Stripe Connect.
            </p>
            <p className="text-sm leading-relaxed text-ink-soft">
              Card details are entered on Stripe's hosted page and are not collected by the
              Visitor Chat checkout form or stored in the Virgo Portals order database. Stripe
              may act as a processor for payment services and as a separate controller for
              processing it determines for purposes such as security, fraud prevention and legal
              compliance. Stripe's privacy information is available at{' '}
              <a href="https://stripe.com/privacy" target="_blank" rel="noreferrer" className="font-medium text-olive-700 underline underline-offset-2">
                Stripe's Privacy Policy
              </a>.
            </p>
            <p className="text-sm leading-relaxed text-ink-soft">
              If you select Pay to Staff, payment is made directly to the restaurant staff and
              the online Stripe Checkout flow is not used by Visitor Chat.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="font-display text-base font-semibold text-ink">Third-party services and order printing</h2>
            <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-soft marker:text-olive-600">
              <li>
                Supabase provides the platform's backend, database and ordering infrastructure.
                Order information and customer mobile numbers are stored in the platform database.
              </li>
              <li>
                The AI provider configured by the platform operator receives visitor messages,
                recent conversation history and relevant basket context to generate replies or
                suggestions. The provider may change depending on the platform configuration.
              </li>
              <li>
                Stripe provides hosted online Checkout and payment processing when you choose
                Pay Online, as described above.
              </li>
              <li>
                Google Fonts serves the typefaces used on this page. When the page loads, your
                browser contacts Google's servers to fetch them.
              </li>
              <li>
                Where a restaurant has enabled a local department printer, order-ticket
                information, which can include your mobile number and order items, is sent to the
                restaurant's configured printing queue for preparation.
              </li>
            </ul>
            <p className="text-sm leading-relaxed text-ink-soft">
              The Visitor Chat code does not use analytics services, advertising pixels or
              marketing trackers.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="font-display text-base font-semibold text-ink">How long information is kept</h2>
            <p className="text-sm leading-relaxed text-ink-soft">
              Your chat history and basket remain in your browser until you clear them or clear
              the site's browser data. The platform's Terms and Conditions state that visitor
              information and order records are kept for at least one year. Order records and
              associated mobile numbers may be retained longer where required by law or where
              needed to handle a dispute or enforce legal claims.
            </p>
            <p className="text-sm leading-relaxed text-ink-soft">
              IP-based rate-limit counters are stored in the platform database to enforce request
              limits. A specific deletion period for those counters is not currently stated in
              the platform's visitor-facing information.
            </p>
            <p className="text-sm leading-relaxed text-ink-soft">
              The retention practices of the configured AI provider and Stripe are also subject
              to their own privacy information and applicable service arrangements.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="font-display text-base font-semibold text-ink">Your privacy rights</h2>
            <p className="text-sm leading-relaxed text-ink-soft">
              Under the GDPR, you have the right to:
            </p>
            <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-soft marker:text-olive-600">
              <li>Access the personal information we process about you.</li>
              <li>Have inaccurate information corrected.</li>
              <li>Have your information erased, where legally applicable.</li>
              <li>Restrict the processing of your information, where applicable.</li>
              <li>Object to processing, where applicable.</li>
              <li>Receive certain information in a portable format, where applicable.</li>
              <li>Withdraw consent where processing is based on consent.</li>
              <li>Lodge a complaint with your relevant data protection authority.</li>
            </ul>
            <p className="text-sm leading-relaxed text-ink-soft">
              For access, correction, deletion or other privacy requests relating to visitor
              information and order records stored by Virgo Portals, contact Virgo Imagination
              directly at{' '}
              <a
                href={'mailto:' + PROVIDER_CONTACT_EMAIL}
                className="font-medium text-olive-700 underline underline-offset-2 transition-colors duration-150 hover:text-olive-800"
              >
                {PROVIDER_CONTACT_EMAIL}
              </a>.
              {' '}Virgo Imagination handles requests relating to its own processing. Your chat
              history and basket are stored in your browser and can be cleared there at any time.
              A restaurant may have separate obligations for any information it uses in its own
              restaurant operations.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="font-display text-base font-semibold text-ink">Contact</h2>
            <p className="text-sm leading-relaxed text-ink-soft">
              Virgo Portals is operated by Virgo Imagination. For privacy questions or requests
              about visitor information and order records stored by Virgo Portals, contact Virgo
              Imagination at{' '}
              <a
                href={'mailto:' + PROVIDER_CONTACT_EMAIL}
                className="font-medium text-olive-700 underline underline-offset-2 transition-colors duration-150 hover:text-olive-800"
              >
                {PROVIDER_CONTACT_EMAIL}
              </a>.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
