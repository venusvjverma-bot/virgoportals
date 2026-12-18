import { useEffect, useState } from 'react';
import { Bell, BarChart3, Calendar, CreditCard, ChevronRight, Landmark, LayoutGrid, LogOut, Menu, Printer, QrCode, ScrollText, Settings, ShoppingBag, Sparkles, Store, X } from 'lucide-react';
import { LogoMark } from '@/components/Logo';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import { formatMinor, orderScopeTitle } from '@/lib/orders';
import type { HostView, Order, Department, EventItem } from '@/types';

interface NavItem {
  id: HostView;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', icon: Store },
  { id: 'subscription', label: 'Subscription', icon: CreditCard },
  { id: 'departments', label: 'Departments', icon: LayoutGrid },
  { id: 'events', label: 'Events', icon: Calendar },
  { id: 'orders', label: 'Orders', icon: ShoppingBag },
  { id: 'reports', label: 'Reports', icon: BarChart3 },
  { id: 'printer-setup', label: 'Printer Setup', icon: Printer },
  { id: 'connect-gateway', label: 'Connect Gateway', icon: Landmark },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const TITLES: Partial<Record<HostView, { title: string; subtitle: string }>> = {
  dashboard: { title: 'Dashboard', subtitle: 'How your portal introduces itself to guests.' },
  subscription: { title: 'Subscription', subtitle: 'Your plan, billing period and payment history.' },
  orders: { title: 'Orders', subtitle: 'Incoming test orders from visitors, updated live.' },
  reports: { title: 'Reports', subtitle: 'Department sessions and order totals.' },
  'printer-setup': { title: 'Printer Setup', subtitle: 'Install the printing app and connect your receipt printers.' },
  'connect-gateway': { title: 'Connect Gateway', subtitle: 'Receive payouts through Stripe, connected to your restaurant.' },
  settings: { title: 'Settings', subtitle: 'Manage your host account settings.' },
};

interface HostShellProps {
  active: HostView;
  onSelect: (view: HostView) => void;
  restaurantName: string;
  restaurantTimezone: string;
  onLogout: () => void;
  notifications: Order[];
  departments: Department[];
  events: EventItem[];
  onOpenNotification: (order: Order) => void;
  children: React.ReactNode;
}

function formatDashboardDateTime(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: '2-digit',
    month: 'short',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const values = new Map(parts.map(({ type, value }) => [type, value]));
  return `${values.get('hour')}:${values.get('minute')} | ${values.get('day')}-${values.get('month')}-${values.get('year')}`;
}

export function HostShell({
  active,
  onSelect,
  restaurantName,
  restaurantTimezone,
  onLogout,
  notifications,
  departments,
  events,
  onOpenNotification,
  children,
}: HostShellProps) {
  const [navOpen, setNavOpen] = useState(false);
  const [currentTime, setCurrentTime] = useState(() => new Date());
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [bellPulse, setBellPulse] = useState(0);
  const [previousCount, setPreviousCount] = useState(notifications.length);
  const heading = TITLES[active] ?? { title: '', subtitle: '' };

  useEffect(() => {
    const timer = window.setInterval(() => setCurrentTime(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (notifications.length > previousCount) setBellPulse((value) => value + 1);
    setPreviousCount(notifications.length);
  }, [notifications.length, previousCount]);

  useEffect(() => {
    if (!notificationsOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setNotificationsOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [notificationsOpen]);

  return (
    <div className="min-h-screen overflow-x-clip bg-cream-100">
      <style>{`@keyframes vp-bell-ring { 0%,100% { transform: rotate(0); } 15% { transform: rotate(16deg); } 30% { transform: rotate(-14deg); } 45% { transform: rotate(10deg); } 60% { transform: rotate(-7deg); } 75% { transform: rotate(3deg); } } .vp-bell-ring { animation: vp-bell-ring .8s ease-in-out; transform-origin: 50% 12%; } .vp-notification-dropdown { overscroll-behavior: contain; } @media (max-width: 639px) { .vp-notification-dropdown { position: fixed; top: 4.5rem; left: 1rem; right: 1rem; width: auto; max-height: calc(100dvh - 6rem); margin-top: 0; } }`}</style>
      {navOpen ? (
        <button
          aria-label="Close navigation"
          onClick={() => setNavOpen(false)}
          className="fixed inset-0 z-30 animate-fade-in bg-ink/30 backdrop-blur-[2px] lg:hidden"
        />
      ) : null}

      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex w-72 flex-col bg-olive-700 transition-transform duration-300 ease-out lg:translate-x-0',
          navOpen ? 'translate-x-0' : '-translate-x-full'
        )}
      >
        <div className="flex items-center justify-between px-6 py-6">
          <div className="flex items-center gap-3">
            <LogoMark className="h-9 w-9 text-cream-100" />
            <span className="font-display text-base font-semibold tracking-tight text-cream-100">Virgo Portals</span>
          </div>
          <button onClick={() => setNavOpen(false)} aria-label="Close navigation" className="rounded-lg p-1.5 text-cream-200 transition-colors duration-200 hover:bg-white/10 hover:text-white lg:hidden">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mx-4 mb-2 rounded-xl bg-white/8 px-4 py-3">
          <p className="text-xs uppercase tracking-wide text-olive-200/80">Signed in as host</p>
          <p className="mt-0.5 truncate text-sm font-medium text-cream-100">{restaurantName}</p>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-2 scrollbar-soft">
          {NAV.map((item) => {
            const Icon = item.icon;
            const isActive = item.id === active || (active === 'department-detail' && item.id === 'departments') || (active === 'event-detail' && item.id === 'events') || (active === 'order-detail' && item.id === 'orders');
            return (
              <button key={item.id} onClick={() => { onSelect(item.id); setNavOpen(false); }} className={cn(
                'group relative flex w-full items-center gap-3 rounded-xl px-4 py-3 text-sm font-medium transition-all duration-200',
                isActive ? 'bg-white/10 text-white shadow-inset' : 'text-olive-100 hover:bg-white/10 hover:text-white'
              )}>
                <span className={cn('absolute left-0 h-6 w-1 rounded-r-full bg-cream-100 transition-opacity duration-200', isActive ? 'opacity-100' : 'opacity-0')} />
                <Icon className={cn('h-4 w-4 transition-transform duration-200 group-hover:scale-105', isActive ? 'text-cream-100' : 'text-olive-200')} />
                {item.label}
              </button>
            );
          })}
        </nav>
      </aside>

      <div className="min-w-0 max-w-full overflow-x-clip lg:pl-72">
        <header className="sticky top-0 z-20 border-b border-cream-200 bg-cream-100/85 backdrop-blur">
          <div className="flex items-center justify-between gap-4 px-5 py-4 sm:px-8">
            <div className="flex items-center gap-3">
              <button onClick={() => setNavOpen(true)} aria-label="Open navigation" className="rounded-xl p-2 text-ink-soft transition-colors duration-200 hover:bg-cream-200 lg:hidden">
                <Menu className="h-5 w-5" />
              </button>
              <span className="inline-flex items-center gap-2 rounded-full bg-white px-3.5 py-1.5 text-sm font-medium text-ink shadow-soft ring-1 ring-cream-200">
                <span className="h-1.5 w-1.5 rounded-full bg-olive-500" />Host
              </span>
            </div>
            <div className="flex items-center gap-2">
              <div className="relative">
                <button
                  type="button"
                  aria-label={notifications.length ? `Notifications, ${notifications.length} new orders` : 'Notifications'}
                  aria-expanded={notificationsOpen}
                  aria-haspopup="dialog"
                  onClick={() => setNotificationsOpen((open) => !open)}
                  className="relative inline-flex h-9 w-10 items-center justify-center rounded-xl border border-white/90 bg-gradient-to-b from-white to-cream-200 text-olive-800 shadow-[0_3px_0_rgba(74,85,55,0.12),0_5px_12px_rgba(34,40,25,0.10)] ring-1 ring-cream-300 transition hover:-translate-y-0.5 hover:shadow-[0_4px_0_rgba(74,85,55,0.14),0_7px_14px_rgba(34,40,25,0.12)] active:translate-y-0"
                >
                  <Bell key={bellPulse} className={cn('h-[18px] w-[18px]', bellPulse > 0 ? 'vp-bell-ring' : '')} strokeWidth={2.2} />
                  {notifications.length > 0 ? (
                    <span className="absolute -right-1.5 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-orange-600 px-1 text-[10px] font-bold leading-none text-white shadow-sm ring-2 ring-cream-100">
                      {notifications.length > 99 ? '99+' : notifications.length}
                    </span>
                  ) : null}
                </button>
                {notificationsOpen ? (
                  <div role="dialog" aria-label="New order notifications" className="vp-notification-dropdown absolute right-0 top-full z-50 mt-3 max-h-[min(70vh,32rem)] w-[min(23rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl border border-cream-200 bg-white p-2 shadow-[0_18px_50px_rgba(31,37,25,0.18)] ring-1 ring-black/5">
                    <div className="flex items-center justify-between px-3 py-2">
                      <div>
                        <p className="text-sm font-semibold text-ink">New orders</p>
                        <p className="text-xs text-ink-faint">{notifications.length} unopened</p>
                      </div>
                      <button type="button" onClick={() => setNotificationsOpen(false)} aria-label="Close notifications" className="rounded-lg p-1.5 text-ink-faint hover:bg-cream-100 hover:text-ink"><X className="h-4 w-4" /></button>
                    </div>
                    {notifications.length === 0 ? (
                      <div className="px-3 py-8 text-center">
                        <Bell className="mx-auto h-7 w-7 text-ink-faint" />
                        <p className="mt-2 text-sm font-medium text-ink">You're all caught up</p>
                        <p className="mt-1 text-xs text-ink-faint">New visitor orders will appear here.</p>
                      </div>
                    ) : (
                      <ul className="space-y-1">
                        {notifications.map((order) => (
                          <li key={order.id}>
                            <button type="button" onClick={() => { setNotificationsOpen(false); onOpenNotification(order); }} className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition-colors hover:bg-cream-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-olive-500">
                              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-olive-50 text-olive-700 ring-1 ring-olive-100"><ShoppingBag className="h-4 w-4" /></span>
                              <span className="min-w-0 flex-1">
                                <span className="flex items-center justify-between gap-2">
                                  <span className="truncate text-sm font-semibold text-ink">Order #{order.orderNumber}</span>
                                  <span className="shrink-0 text-[11px] font-semibold text-orange-700">NEW</span>
                                </span>
                                <span className="mt-0.5 block truncate text-xs text-ink-muted">{orderScopeTitle(order, departments, events)} · {order.itemCount} {order.itemCount === 1 ? 'item' : 'items'}</span>
                                <span className="mt-1 block text-xs font-medium text-ink">{formatMinor(order.totalMinor, order.currency)} <span className="font-normal text-ink-faint">· {new Date(order.createdAt).toLocaleString()}</span></span>
                              </span>
                              <ChevronRight className="h-4 w-4 shrink-0 text-ink-faint" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}
              </div>
              <Button variant="secondary" size="sm" onClick={onLogout}>
                <LogOut className="h-4 w-4" />Logout
              </Button>
            </div>
          </div>
        </header>

        <main className="min-w-0 max-w-full overflow-x-clip px-5 py-7 sm:px-8 sm:py-9">
          <div className="mx-auto min-w-0 max-w-5xl">
            {heading.title ? (
              <div className="mb-7">
                {active === 'dashboard' ? <p className="mb-2 text-xs text-ink-faint">{formatDashboardDateTime(currentTime, restaurantTimezone)}</p> : null}
                <h1 className="font-display text-3xl font-semibold tracking-tight text-ink">{heading.title}</h1>
                <p className="mt-1.5 text-sm text-ink-muted">{heading.subtitle}</p>
              </div>
            ) : null}
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}

export { QrCode, ScrollText, Sparkles };
