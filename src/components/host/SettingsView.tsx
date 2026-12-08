import { KeyRound, Mail, ShieldAlert, UserRoundX } from 'lucide-react';

interface SettingRowProps {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
  danger?: boolean;
}

function SettingRow({ icon: Icon, title, description, danger = false }: SettingRowProps) {
  return (
    <div className="flex items-start gap-4 px-5 py-5 sm:px-6">
      <div
        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${
          danger ? 'bg-error-50 text-error-600' : 'bg-cream-100 text-olive-700'
        }`}
      >
        <Icon className="h-5 w-5" />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className={`text-sm font-semibold ${danger ? 'text-error-700' : 'text-ink'}`}>
            {title}
          </h3>
          <span
            className={`rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide ${
              danger ? 'bg-error-50 text-error-600' : 'bg-cream-100 text-ink-muted'
            }`}
          >
            Not available yet
          </span>
        </div>
        <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-ink-muted">
          {description}
        </p>
      </div>
    </div>
  );
}

export function SettingsView() {
  return (
    <div className="max-w-3xl space-y-8">
      <section className="space-y-3">
        <div>
          <h2 className="font-display text-xl font-semibold tracking-tight text-ink">
            Account settings
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-ink-muted">
            Manage the sign-in details used to access your Virgo Portals host account.
          </p>
        </div>

        <div className="overflow-hidden rounded-2xl bg-white shadow-soft ring-1 ring-cream-200/80 divide-y divide-cream-200/80">
          <SettingRow
            icon={Mail}
            title="Reset email ID"
            description="Change the email address you use to sign in. The new email address will need to be verified before it becomes active."
          />
          <SettingRow
            icon={KeyRound}
            title="Reset password"
            description="Set a new password for your host account to help keep access to your portal secure."
          />
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-5 w-5 text-error-600" />
            <h2 className="font-display text-xl font-semibold tracking-tight text-error-700">
              Danger zone
            </h2>
          </div>
          <p className="mt-1 text-sm leading-relaxed text-ink-muted">
            Account actions that can affect your access to Virgo Portals.
          </p>
        </div>

        <div className="overflow-hidden rounded-2xl border border-error-200 bg-white shadow-soft">
          <SettingRow
            icon={UserRoundX}
            title="Deactivate account"
            description="This option will let you request deactivation of your host account. It is not active yet, and no account changes can be made from this screen."
            danger
          />
        </div>
      </section>
    </div>
  );
}
