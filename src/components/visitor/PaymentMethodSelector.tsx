import { CreditCard, HandCoins } from 'lucide-react';
import { cn } from '@/lib/cn';
import type { PaymentMethod } from '@/types';

interface PaymentMethodSelectorProps {
  selectedMethod: PaymentMethod;
  onSelectMethod: (method: PaymentMethod) => void;
}

const PAYMENT_OPTIONS: { method: PaymentMethod; label: string; description: string }[] = [
  { method: 'pay_to_staff', label: 'Pay to Staff', description: 'Pay at your table or counter' },
  { method: 'pay_online', label: 'Pay Online', description: 'Card payment via Stripe' },
];

export function PaymentMethodSelector({ selectedMethod, onSelectMethod }: PaymentMethodSelectorProps) {
  return (
    <section className="mb-5 rounded-2xl bg-white p-4 shadow-soft ring-1 ring-cream-200">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-olive-50 ring-1 ring-olive-100">
          <CreditCard className="h-5 w-5 text-olive-700" />
        </span>
        <div>
          <h3 className="font-display text-base font-semibold tracking-tight text-ink">Payment method</h3>
          <p className="mt-0.5 text-xs text-ink-muted">Choose how you would like to pay.</p>
        </div>
      </div>

      <div role="radiogroup" aria-label="Payment method" className="mt-4 grid grid-cols-2 gap-3">
        {PAYMENT_OPTIONS.map(({ method, label, description }) => {
          const selected = selectedMethod === method;
          return (
            <label
              key={method}
              className={cn(
                'relative flex cursor-pointer flex-col rounded-xl border p-4 transition-all duration-200 focus-within:ring-2 focus-within:ring-green-500',
                selected
                  ? 'border-green-500 bg-green-50'
                  : 'border-cream-200 bg-cream-50 hover:border-olive-300 hover:bg-white'
              )}
            >
              <input
                type="radio"
                name="payment-method"
                value={method}
                checked={selected}
                onChange={() => onSelectMethod(method)}
                className="sr-only"
              />
              <span className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-ink">{label}</span>
                <span
                  className={cn(
                    'flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 transition-colors duration-200',
                    selected ? 'border-green-600' : 'border-cream-300'
                  )}
                  aria-hidden="true"
                >
                  {selected ? <span className="h-2.5 w-2.5 rounded-full bg-green-600" /> : null}
                </span>
              </span>
              <span className="mt-1 text-xs text-ink-muted">{description}</span>
              {method === 'pay_to_staff' ? (
                <span className="mt-3 flex h-6 items-center gap-2">
                  <HandCoins
                    className="h-7 w-7 shrink-0 text-olive-700"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                  <span className="rounded-full bg-olive-50 px-3 py-1 text-[11px] font-semibold text-olive-800">
                    Pay in person
                  </span>
                </span>
              ) : null}
              {method === 'pay_online' ? (
                <span
                  className="mt-3 flex h-6 items-center gap-1.5"
                  role="img"
                  aria-label="Visa, Mastercard and American Express"
                >
                  <svg viewBox="0 0 24 24" className="h-5 w-7 shrink-0" aria-hidden="true">
                    <path
                      fill="#1A1F71"
                      d="M9.112 8.262L5.97 15.758H3.92L2.374 9.775c-.094-.368-.175-.503-.461-.658C1.447 8.864.677 8.627 0 8.479l.046-.217h3.3a.904.904 0 01.894.764l.817 4.338 2.018-5.102zm8.033 5.049c.008-1.979-2.736-2.088-2.717-2.972.006-.269.262-.555.822-.628a3.66 3.66 0 011.913.336l.34-1.59a5.207 5.207 0 00-1.814-.333c-1.917 0-3.266 1.02-3.278 2.479-.012 1.079.963 1.68 1.698 2.04.756.367 1.01.603 1.006.931-.005.504-.602.725-1.16.734-.975.015-1.54-.263-1.992-.473l-.351 1.642c.453.208 1.289.39 2.156.398 2.037 0 3.37-1.006 3.377-2.564m5.061 2.447H24l-1.565-7.496h-1.656a.883.883 0 00-.826.55l-2.909 6.946h2.036l.405-1.12h2.488zm-2.163-2.656l1.02-2.815.588 2.815zm-8.16-4.84l-1.603 7.496H8.34l1.605-7.496z"
                    />
                  </svg>
                  <svg viewBox="0 0 36 24" className="h-5 w-7 shrink-0" aria-hidden="true">
                    <circle cx="14" cy="12" r="8.5" fill="#EB001B" />
                    <circle cx="22" cy="12" r="8.5" fill="#F79E1B" />
                    <path
                      d="M18 5.5a8.5 8.5 0 000 13 8.5 8.5 0 000-13z"
                      fill="#FF5F00"
                    />
                  </svg>
                  <svg viewBox="0 0 42 24" className="h-5 w-9 shrink-0" aria-hidden="true">
                    <rect x="0.5" y="1" width="41" height="22" rx="3" fill="#006FCF" />
                    <text
                      x="21"
                      y="15.7"
                      textAnchor="middle"
                      fill="#FFFFFF"
                      fontFamily="Arial, Helvetica, sans-serif"
                      fontSize="10"
                      fontWeight="700"
                      letterSpacing="0.1"
                    >
                      AMEX
                    </text>
                  </svg>
                </span>
              ) : null}
            </label>
          );
        })}
      </div>
    </section>
  );
}
