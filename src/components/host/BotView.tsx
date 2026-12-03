import { Card } from '@/components/ui/Card';

interface BotViewProps {
  value: string;
}

export function BotView({ value }: BotViewProps) {
  return (
    <div className="max-w-3xl space-y-5">
      <Card className="animate-fade-in">
        <h2 className="font-display text-lg font-semibold tracking-tight text-ink">
          About your AI assistant's system prompt
        </h2>
        <div className="mt-3 space-y-3 text-sm leading-relaxed text-ink-soft">
          <p>
            This section contains the instructions that guide your AI assistant on the visitor chat
            page. Changes made here can affect how your assistant presents menu items, answers
            questions, explains ingredients and allergens, and recommends dishes or drinks.
          </p>
          <p>
            Please make changes carefully. Incorrect or unclear instructions may cause unexpected
            assistant behavior or make the assistant provide information that does not match your
            restaurant's approved menu.
          </p>
          <ul className="ml-4 list-disc space-y-1.5">
            <li>Keep the assistant focused on presenting your restaurant's menu.</li>
            <li>Ensure that answers are grounded in your restaurant's approved menu data.</li>
            <li>
              Do not instruct the assistant to invent dishes, prices, ingredients, or allergen
              information.
            </li>
            <li>Preserve the existing menu-only scope and applicable safety instructions.</li>
            <li>Test the visitor chat after making changes.</li>
          </ul>
          <p>
            If you are unsure what a prompt instruction means or how it may affect your assistant,
            contact your administrator before changing it.
          </p>
        </div>
      </Card>

      <Card className="animate-fade-in">
        <h2 className="font-display text-lg font-semibold tracking-tight text-ink">
          Your bot instructions
        </h2>
        <p className="mt-1 text-sm text-ink-muted">
          This system prompt is managed by your administrator and is available here for viewing only.
        </p>

        <div className="mt-5 rounded-xl bg-cream-50 p-4 ring-1 ring-inset ring-cream-200">
          <pre className="whitespace-pre-wrap break-words font-mono text-[13px] leading-relaxed text-ink-soft">
            {value || '(empty)'}
          </pre>
        </div>
      </Card>
    </div>
  );
}
