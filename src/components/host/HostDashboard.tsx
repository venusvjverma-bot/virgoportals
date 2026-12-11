import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { HostShell } from '@/components/host/HostShell';
import { RestaurantView } from '@/components/host/RestaurantView';
import { BusinessInfoView } from '@/components/host/BusinessInfoView';
import { LlmUsageView } from '@/components/host/LlmUsageView';
import { DishImageHistoryView } from '@/components/host/DishImageHistoryView';
import { CreditWalletView } from '@/components/host/CreditWalletView';
import { SubscriptionView } from '@/components/host/SubscriptionView';
import { DepartmentsView } from '@/components/host/DepartmentsView';
import { EventsView } from '@/components/host/EventsView';
import { ResourceDetail } from '@/components/host/ResourceDetail';
import { OrdersView } from '@/components/host/OrdersView';
import { OrderAlertBanner } from '@/components/host/OrderAlertBanner';
import { OrderDetailView } from '@/components/host/OrderDetailView';
import { ReportsView } from '@/components/host/ReportsView';
import { PrinterSetupView } from '@/components/host/PrinterSetupView';
import { ConnectGatewayView } from '@/components/host/ConnectGatewayView';
import { SettingsView } from '@/components/host/SettingsView';
import { Button } from '@/components/ui/Button';
import { Notice } from '@/components/ui/Notice';
import { getOwnPortal, updatePortal } from '@/lib/portal';
import { supabase } from '@/lib/supabase';
import { listOrders, markOrdersOpened, orderScopeTitle } from '@/lib/orders';
import { listDepartments } from '@/lib/departments';
import { listEvents } from '@/lib/events';
import { playAlertPing, useOrderAlertAudio } from '@/lib/orderAlertSound';
import type { Department, EventItem, HostView, Order, RestaurantPortal } from '@/types';

interface HostDashboardProps {
  onLogout: () => void;
}

export function HostDashboard({ onLogout }: HostDashboardProps) {
  const [portal, setPortal] = useState<RestaurantPortal | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<HostView>('dashboard');
  const [selectedDepartment, setSelectedDepartment] = useState<Department | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<EventItem | null>(null);
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [orderAlerts, setOrderAlerts] = useState<Order[]>([]);
  const [bannerAlerts, setBannerAlerts] = useState<Order[]>([]);
  const dismissOrderBanner = useCallback((orderId: string) => {
    setBannerAlerts((current) => current.filter((item) => item.id !== orderId));
  }, []);
  const seenOrderIdsRef = useRef<Set<string> | null>(null);
  const alertAudioRef = useOrderAlertAudio();

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const found = await getOwnPortal();
        if (!active) return;
        if (!found) {
          setError('This account is not linked to a restaurant yet. Ask the Virgo team to set it up.');
          return;
        }
        setPortal(found);
        const [depts, evts] = await Promise.all([
          listDepartments(found.id),
          listEvents(found.id),
        ]);
        if (!active) return;
        setDepartments(depts);
        setEvents(evts);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Could not load your portal.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Keep the host's order listener mounted for the entire authenticated dashboard,
  // so notifications work regardless of the currently selected section or overlay.
  const restaurantId = portal?.id;
  useEffect(() => {
    if (!restaurantId) return;
    let active = true;
    let refreshing = false;
    let refreshPending = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;

    const refreshOrders = async () => {
      if (!active) return;
      if (refreshing) {
        refreshPending = true;
        return;
      }
      refreshing = true;
      try {
        const [latestOrders, openedResult] = await Promise.all([
          listOrders(restaurantId),
          supabase
            .from('order_opens')
            .select('order_id')
            .eq('restaurant_id', restaurantId),
        ]);
        if (!active) return;
        if (openedResult.error) throw openedResult.error;
        const openedIds = new Set((openedResult.data ?? []).map((row) => row.order_id as string));
        const unseenNewOrders = latestOrders.filter(
          (order) => order.status === 'new' && !openedIds.has(order.id)
        );
        const seen = seenOrderIdsRef.current;
        if (seen) {
          const arrivedOrders = latestOrders.filter(
            (order) => order.status === 'new' && !seen.has(order.id)
          );
          if (arrivedOrders.length > 0) {
            setBannerAlerts((current) => {
              const existingIds = new Set(current.map((order) => order.id));
              return [
                ...current,
                ...arrivedOrders.filter((order) => !existingIds.has(order.id)),
              ];
            });
            if (alertAudioRef.current) {
              playAlertPing(alertAudioRef.current);
            }
          }
        }
        seenOrderIdsRef.current = new Set(latestOrders.map((order) => order.id));
        setOrderAlerts(unseenNewOrders);
      } catch {
        // A temporary read error must not tear down the dashboard's realtime listener.
      } finally {
        refreshing = false;
        if (active && refreshPending) {
          refreshPending = false;
          void refreshOrders();
        }
      }
    };

    const startSubscription = async () => {
      // Load outstanding new orders on login without replaying their arrival sound.
      try {
        const [existingOrders, openedResult] = await Promise.all([
          listOrders(restaurantId),
          supabase
            .from('order_opens')
            .select('order_id')
            .eq('restaurant_id', restaurantId),
        ]);
        if (!active) return;
        if (openedResult.error) throw openedResult.error;
        const openedIds = new Set((openedResult.data ?? []).map((row) => row.order_id as string));
        seenOrderIdsRef.current = new Set(existingOrders.map((order) => order.id));
        setOrderAlerts(existingOrders.filter(
          (order) => order.status === 'new' && !openedIds.has(order.id)
        ));
      } catch {
        // The first successful realtime refresh will establish the baseline if loading fails.
      }
      if (!active) return;

      channel = supabase
        .channel(`host-orders-${restaurantId}`)
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'orders',
            filter: `restaurant_id=eq.${restaurantId}`,
          },
          () => { void refreshOrders(); }
        )
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'orders',
            filter: `restaurant_id=eq.${restaurantId}`,
          },
          () => { void refreshOrders(); }
        )
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'order_opens',
            filter: `restaurant_id=eq.${restaurantId}`,
          },
          () => { void refreshOrders(); }
        )
        .subscribe((status) => {
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            void refreshOrders();
          }
        });
    };

    void startSubscription();
    return () => {
      active = false;
      seenOrderIdsRef.current = null;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [restaurantId, alertAudioRef]);

  async function saveRestaurant(patch: Pick<RestaurantPortal, 'name' | 'city' | 'welcome' | 'timezone' | 'currency'>) {
    if (!portal) return;
    await updatePortal(portal.id, patch);
    setPortal({ ...portal, ...patch });
  }

  async function saveBusinessInfo(patch: Pick<RestaurantPortal, 'businessName' | 'businessAddress'>) {
    if (!portal) return;
    await updatePortal(portal.id, patch);
    setPortal({ ...portal, ...patch });
  }

  async function reloadResources(): Promise<{ departments: Department[]; events: EventItem[] }> {
    if (!portal) return { departments: [], events: [] };
    const [depts, evts] = await Promise.all([
      listDepartments(portal.id),
      listEvents(portal.id),
    ]);
    setDepartments(depts);
    setEvents(evts);
    return { departments: depts, events: evts };
  }

  function openDepartment(dept: Department) {
    setSelectedDepartment(dept);
    setView('department-detail');
  }

  function openEvent(ev: EventItem) {
    setSelectedEvent(ev);
    setView('event-detail');
  }

  function openOrder(order: Order) {
    setSelectedOrder(order);
    setSelectedOrderId(order.id);
    setView('order-detail');
  }

  function openOrderAlert(order: Order) {
    setOrderAlerts((current) => current.filter((item) => item.id !== order.id));
    setBannerAlerts((current) => current.filter((item) => item.id !== order.id));
    if (portal) {
      void markOrdersOpened(portal.id, [order.id]).catch(() => {
        // Keep navigation responsive; the order can be marked opened from Orders as well.
      });
    }
    openOrder(order);
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-cream-100">
        <div className="flex items-center gap-3 text-sm text-ink-muted">
          <Loader2 className="h-5 w-5 animate-spin text-olive-600" />
          Loading your portal…
        </div>
      </div>
    );
  }

  if (error || !portal) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-cream-100 px-5">
        <div className="w-full max-w-md space-y-4 rounded-2xl bg-white p-7 shadow-soft ring-1 ring-cream-200">
          <h1 className="font-display text-xl font-semibold text-ink">We could not open your portal</h1>
          <Notice tone="error">{error ?? 'Your restaurant was not found.'}</Notice>
          <Button variant="secondary" onClick={onLogout}>
            Logout
          </Button>
        </div>
      </div>
    );
  }

  return (
    <>
    <HostShell
      active={view}
      onSelect={(v) => {
        setView(v);
        setSelectedDepartment(null);
        setSelectedEvent(null);
        setSelectedOrder(null);
        setSelectedOrderId(null);
      }}
      restaurantName={portal.name || 'Your restaurant'}
      restaurantTimezone={portal.timezone}
      onLogout={onLogout}
      notifications={orderAlerts}
      departments={departments}
      events={events}
      onOpenNotification={openOrderAlert}
    >
      {view === 'dashboard' ? (
        <>
          <BusinessInfoView portal={portal} onSave={saveBusinessInfo} />
          <RestaurantView portal={portal} onSave={saveRestaurant} />
          <CreditWalletView portal={portal} />
          <LlmUsageView portal={portal} />
          <DishImageHistoryView portal={portal} />
        </>
      ) : null}

      {view === 'subscription' ? <SubscriptionView portal={portal} /> : null}

      {view === 'departments' ? (
        <DepartmentsView
          restaurant={portal}
          onOpenDepartment={openDepartment}
          onReload={async () => { await reloadResources(); }}
        />
      ) : null}

      {view === 'events' ? (
        <EventsView
          restaurant={portal}
          onOpenEvent={openEvent}
          onReload={async () => { await reloadResources(); }}
        />
      ) : null}

      {view === 'reports' ? (
        <ReportsView restaurant={portal} departments={departments} />
      ) : null}

      {view === 'printer-setup' ? (
        <PrinterSetupView
          restaurant={portal}
          departments={departments}
          onOpenDepartment={openDepartment}
        />
      ) : null}

      {view === 'connect-gateway' ? <ConnectGatewayView restaurant={portal} /> : null}

      {view === 'settings' ? <SettingsView /> : null}

      {view === 'orders' ? (
        <OrdersView
          restaurant={portal}
          onOpenOrder={openOrder}
        />
      ) : null}

      {view === 'order-detail' && selectedOrderId ? (
        <OrderDetailView
          orderId={selectedOrderId}
          onBack={() => {
            setSelectedOrder(null);
            setSelectedOrderId(null);
            setView('orders');
          }}
        />
      ) : null}

      {view === 'department-detail' && selectedDepartment ? (
        <ResourceDetail
          restaurant={portal}
          resource={selectedDepartment}
          resourceType="department"
          onBack={async () => {
            await reloadResources();
            setView('departments');
          }}
          onResourceChanged={async () => {
            const { departments: fresh } = await reloadResources();
            const updated = fresh.find((d) => d.id === selectedDepartment.id);
            if (updated) setSelectedDepartment(updated);
          }}
        />
      ) : null}

      {view === 'event-detail' && selectedEvent ? (
        <ResourceDetail
          restaurant={portal}
          resource={selectedEvent}
          resourceType="event"
          onBack={async () => {
            await reloadResources();
            setView('events');
          }}
          onResourceChanged={async () => {
            const { events: fresh } = await reloadResources();
            const updated = fresh.find((e) => e.id === selectedEvent.id);
            if (updated) setSelectedEvent(updated);
          }}
        />
      ) : null}
    </HostShell>
      {bannerAlerts.length > 0 ? (
        <div
          className="pointer-events-none fixed left-4 right-4 top-4 z-[100] mx-auto flex max-w-lg flex-col gap-2 sm:left-auto sm:right-6 sm:w-[min(26rem,calc(100vw-3rem))]"
          role="status"
          aria-live="polite"
        >
          {bannerAlerts.map((order) => (
            <div key={order.id} className="pointer-events-auto">
              <OrderAlertBanner
                order={order}
                scopeTitle={orderScopeTitle(order, departments, events)}
                onOpen={openOrderAlert}
                onDismiss={dismissOrderBanner}
              />
            </div>
          ))}
        </div>
      ) : null}
    </> 
  );
}
