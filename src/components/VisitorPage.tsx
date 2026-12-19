import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { AlertTriangle, AlertCircle, Check, Layers, Loader2, RotateCcw, Send, ShoppingBasket, Sparkles, UtensilsCrossed } from 'lucide-react';
import { Notice } from '@/components/ui/Notice';
import { ItemDetailPanel, type DishSelection } from '@/components/visitor/ItemDetailPanel';
import { ComboDetailPanel, type ComboSubmission } from '@/components/visitor/ComboDetailPanel';
import { ComboListPanel } from '@/components/visitor/ComboListPanel';
import { LanguageSelector } from '@/components/visitor/LanguageSelector';
import { WelcomeScreen } from '@/components/visitor/WelcomeScreen';
import { BasketPanel } from '@/components/visitor/BasketPanel';
import { AssistantMarkdown } from '@/components/visitor/AssistantMarkdown';
import { Button } from '@/components/ui/Button';
import { ChatCardButton } from '@/components/visitor/ChatCardButton';
import { CheckoutView, type ConfirmedOrder } from '@/components/visitor/CheckoutView';
import { OrderConfirmation } from '@/components/visitor/OrderConfirmation';
import { clearReturnContext } from '@/lib/paymentReturn';
import { verifyOnlinePayment } from '@/lib/orders';
import { basketLineKey, mergeBasketLine, unitPriceWithExtras } from '@/lib/basketLine';
import { departmentAvailability, nextOpeningLabel } from '@/lib/departmentAvailability';
import { callFunction } from '@/lib/functions';
import { getPublicPortal, getPublicResource, getPublicDishImages, listPublicAddOns, listServingOptionsByDish, type PublicPortal } from '@/lib/portal';
import { themeAssetUrl } from '@/lib/themeAssets';
import {
  loadChatHistory,
  saveChatHistory,
  clearChatHistory,
  loadBasket,
  saveBasket,
  loadConfirmedOrder,
  saveConfirmedOrder,
  loadCheckoutOffer,
  saveCheckoutOffer,
  clearCheckoutOffer,
  scopeKey,
} from '@/lib/visitorStorage';
import { createOrder } from '@/lib/orders';
import { listVisitorCombos } from '@/lib/combos';
import { sectionLabel, categoriesForSection } from '@/lib/menuSections';
import { cn } from '@/lib/cn';
import { formatPriceInput, normalizeCurrency } from '@/lib/currency';
import type { AddOnOption, BasketItem, Dish, DishServingOption, DishVariant, ResourceType, VisitorCombo } from '@/types';

interface VisitorPageProps {
  portalId?: string;
  resourceId?: string;
  resourceType?: ResourceType;
}

interface ChatMessage {
  id: string;
  role: 'visitor' | 'bot';
  text: string;
  dishes: Dish[];
  combos?: VisitorCombo[];
  sectionHeadings?: Record<string, string> | null;
  pendingUpdate?: ChatBasketOp[] | null;
  updateApplied?: boolean;
}

/** Held changes to existing basket lines: applied only after the guest confirms. */
interface PendingBasketUpdate {
  ops: ChatBasketOp[];
  messageId: string | null;
}

interface ChatBasketOp {
  action: 'add' | 'set' | 'switch' | 'remove' | 'clear' | 'addon' | 'unaddon';
  dishId?: string;
  dishName?: string;
  imageUrl?: string | null;
  quantity?: number | null;
  fromVariantId?: string | null;
  fromVariantName?: string | null;
  price?: string;
  section?: string | null;
  servingOptionId?: string | null;
  servingLabel?: string | null;
  variantId?: string | null;
  variantName?: string | null;
  variantAdditionalPrice?: string | null;
  addOns?: { id: string; name: string; price: string }[];
  removedIngredientIds?: string[];
  removedIngredientLabels?: string[];
  additionalRequest?: string | null;
  note?: string;
}

interface ChatBasketOpsResult {
  ops: ChatBasketOp[];
  notes: string[];
}

interface AppliedBasketResult {
  notes: string[];
  appliedOps: ChatBasketOp[];
  basketAfter: BasketItem[];
}

const BASKET_CONFIRMATION_TEXT: Record<string, { added: string; removed: string; cleared: string; updated: string; total: string }> = {
  English: { added: 'added to your basket', removed: 'removed from your basket', cleared: 'Your basket has been cleared.', updated: 'updated in your basket', total: 'Basket total' },
  Svenska: { added: 'tillagd i din varukorg', removed: 'borttagen från din varukorg', cleared: 'Din varukorg har tömts.', updated: 'uppdaterad i din varukorg', total: 'Varukorgens total' },
  '中文': { added: '已加入您的购物篮', removed: '已从您的购物篮移除', cleared: '您的购物篮已清空。', updated: '已在您的购物篮中更新', total: '购物篮总计' },
  'हिन्दी': { added: 'आपकी टोकरी में जोड़ दिया गया', removed: 'आपकी टोकरी से हटा दिया गया', cleared: 'आपकी टोकरी खाली कर दी गई है।', updated: 'आपकी टोकरी में अपडेट हो गया', total: 'टोकरी का कुल' },
  'العربية': { added: 'أُضيف إلى سلتك', removed: 'أُزيل من سلتك', cleared: 'تم إفراغ سلتك.', updated: 'تم تحديثه في سلتك', total: 'إجمالي السلة' },
  'Español': { added: 'añadido a tu cesta', removed: 'eliminado de tu cesta', cleared: 'Tu cesta se ha vaciado.', updated: 'actualizado en tu cesta', total: 'Total de la cesta' },
  'Français': { added: 'ajouté à votre panier', removed: 'retiré de votre panier', cleared: 'Votre panier a été vidé.', updated: 'mis à jour dans votre panier', total: 'Total du panier' },
  Deutsch: { added: 'zu Ihrem Warenkorb hinzugefügt', removed: 'aus Ihrem Warenkorb entfernt', cleared: 'Ihr Warenkorb wurde geleert.', updated: 'in Ihrem Warenkorb aktualisiert', total: 'Gesamtbetrag' },
  Italiano: { added: 'aggiunto al tuo carrello', removed: 'rimosso dal tuo carrello', cleared: 'Il tuo carrello è stato svuotato.', updated: 'aggiornato nel tuo carrello', total: 'Totale carrello' },
  'Português': { added: 'adicionado à sua cesta', removed: 'removido da sua cesta', cleared: 'A sua cesta foi esvaziada.', updated: 'atualizado na sua cesta', total: 'Total da cesta' },
  Polski: { added: 'dodano do koszyka', removed: 'usunięto z koszyka', cleared: 'Twój koszyk został opróżniony.', updated: 'zaktualizowano w koszyku', total: 'Razem w koszyku' },
  Suomi: { added: 'lisätty koriisi', removed: 'poistettu koristasi', cleared: 'Korisi on tyhjennetty.', updated: 'päivitetty korissasi', total: 'Korien yhteensä' },
  'Türkçe': { added: 'sepetinize eklendi', removed: 'sepetinizden çıkarıldı', cleared: 'Sepetiniz boşaltıldı.', updated: 'sepetinizde güncellendi', total: 'Sepet toplamı' },
  '日本語': { added: 'バスケットに追加されました', removed: 'バスケットから削除されました', cleared: 'バスケットを空にしました。', updated: 'バスケットで更新されました', total: 'バスケット合計' },
  'Русский': { added: 'добавлено в вашу корзину', removed: 'удалено из вашей корзины', cleared: 'Ваша корзина очищена.', updated: 'обновлено в вашей корзине', total: 'Итого в корзине' },
};

function buildBasketConfirmation(result: AppliedBasketResult, language: string | null, currency: string): string | null {
  if (result.appliedOps.length === 0) return null;
  const text = BASKET_CONFIRMATION_TEXT[language ?? ''] ?? BASKET_CONFIRMATION_TEXT.English;
  const lines = result.appliedOps.map((op) => {
    if (op.action === 'clear') return `✓ ${text.cleared}`;
    const line = result.basketAfter.find((item) => item.dishId === op.dishId && !item.comboId);
    const quantity = op.action === 'remove' ? (op.quantity ?? line?.quantity ?? 1) : (line?.quantity ?? op.quantity ?? 1);
    const config = [line?.servingLabel ?? op.servingLabel, line?.variantName ?? op.variantName].filter(Boolean).join(', ');
    const label = `${quantity} × ${op.dishName ?? line?.name ?? 'Item'}${config ? ` (${config})` : ''}`;
    if (op.action === 'addon' || op.action === 'unaddon') {
      const names = (op.addOns ?? []).map((a) => a.name).join(', ');
      return `✓ ${names} — ${op.action === 'addon' ? text.added : text.removed} (${op.dishName ?? line?.name ?? 'Item'}).`;
    }
    const verb = op.action === 'add' ? text.added : op.action === 'remove' ? text.removed : text.updated;
    return `✓ ${label} — ${verb}.`;
  });
  const total = result.basketAfter.reduce((sum, item) => sum + (Number.parseFloat(item.price) || 0) * item.quantity, 0);
  lines.push(`${text.total}: ${formatPriceInput(total.toFixed(2), normalizeCurrency(currency))}`);
  return lines.join('\n');
}

interface LoadedView {
  restaurantId: string;
  name: string;
  restaurantName?: string;
  city: string;
  currency: string;
  resourceId?: string;
  resourceType?: ResourceType;
  chatBackgroundPath?: string | null;
  tableServiceEnabled?: boolean;
  tableServiceCharge?: number;
  roomServiceEnabled?: boolean;
  roomServiceCharge?: number;
  isActive: boolean;
  scheduleAvailable: boolean;
  timezone?: string;
  openTime?: string | null;
  closeTime?: string | null;
}

type VisitorOverlay = null | 'basket' | 'checkout' | 'confirmation' | 'combos';

const FRIENDLY_POPUP_ERROR_MESSAGES = [
  'This restaurant has no LLM credits remaining. Please ask the Virgo team to add credits.',
  'Too many questions in a short time. Please wait a moment and try again.',
];

function showsFriendlyPopup(err: unknown): boolean {
  return err instanceof Error && FRIENDLY_POPUP_ERROR_MESSAGES.includes(err.message);
}

function toHistory(messages: ChatMessage[]): { role: 'user' | 'assistant'; content: string }[] {
  return messages
    .filter((message) => message.text.trim().length > 0)
    .map((message) => ({
      role: message.role === 'visitor' ? ('user' as const) : ('assistant' as const),
      content: message.text,
    }));
}

function serializeBasketForChat(basket: BasketItem[]) {
  return basket.map((item) => ({
    dishId: item.dishId,
    name: item.name,
    price: item.price,
    quantity: item.quantity,
    servingOptionId: item.servingOptionId ?? null,
    servingLabel: item.servingLabel ?? null,
    variantName: item.variantName ?? null,
    variantAdditionalPrice: item.variantAdditionalPrice ?? null,
    addOns: (item.addOns ?? []).map((addOn) => ({
      name: addOn.name,
      price: addOn.price,
    })),
    removedIngredientLabels: item.removedIngredientLabels ?? [],
    additionalRequest: item.additionalRequest ?? null,
    comboSelections: (item.comboSelections ?? []).map((selection) => ({
      groupId: selection.groupId,
      dishId: selection.dishId,
      dishName: selection.dishName,
      servingOptionId: selection.servingOptionId,
      servingLabel: selection.servingLabel,
      upgradeMinor: selection.upgradeMinor,
    })),
  }));
}

/**
 * Finds basket lines matching an operation's configuration identity: dish,
 * serving option, variant, add-ons and removed ingredients. Null/absent op
 * fields mean "any" for that dimension, so an operation the model described
 * loosely still applies — but when the model DID specify a configuration, only
 * the exact matching line is touched, never a different one of the same dish.
 */
function replyClaimsBasketSuccess(reply: string): boolean {
  return /\b(added|i['’]?ve added|i have added|has been added|added to (?:your|the) basket|removed|taken out|switched|replaced|done|certainly|absolutely|of course)\b/i.test(reply);
}

function matchBasketLine(basket: BasketItem[], op: ChatBasketOp, servingOptionId?: string): BasketItem[] {
  const opKey = basketLineKey({
    removedIngredientIds: op.removedIngredientIds ?? [],
    additionalRequest: op.additionalRequest ?? '',
    variantId: op.variantId ?? undefined,
    addOns: (op.addOns ?? []).map((a) => ({ id: a.id, name: a.name, price: a.price, imageUrl: null, category: '' })),
  });
  return basket.filter((item) => {
    if (item.dishId !== op.dishId || item.comboId) return false;
    if (servingOptionId !== undefined && (item.servingOptionId ?? null) !== (servingOptionId ?? null)) return false;
    if (op.servingLabel && item.servingLabel !== op.servingLabel) return false;
    if (op.variantId && item.variantId !== op.variantId) return false;
    if (op.variantName && item.variantName !== op.variantName) return false;
    // Only constrain dimensions the op actually named: an op with no add-ons /
    // removed ingredients matches lines that have them (the guest did not
    // specify a configuration there). The note and variant dimensions are
    // normalised the same way, so a line carrying a note (or a variant the
    // op did not name) still matches when its add-ons / removed ingredients
    // are the ones the op specified.
    const itemKey = basketLineKey({
      removedIngredientIds: item.removedIngredientIds ?? [],
      additionalRequest: op.additionalRequest ? item.additionalRequest ?? '' : '',
      comboSelections: item.comboSelections,
      variantId: op.variantId ? item.variantId : undefined,
      addOns: item.addOns,
    });
    if ((op.addOns?.length ?? 0) > 0 && itemKey !== opKey) return false;
    if ((op.removedIngredientIds?.length ?? 0) > 0 && itemKey !== opKey) return false;
    return true;
  });
}

function useVisibleHeight(ref: RefObject<HTMLDivElement>, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const node = ref.current;
    const viewport = window.visualViewport;
    if (!node || !viewport) return;

    let lastHeight = -1;
    let lastOffsetTop = -1;
    let inputFocused = false;

    // Lock the page behind the chat shell so the whole container cannot be
    // dragged up on iOS Chrome when the keyboard is open. Removed on unmount,
    // so login and dashboards keep their normal page scroll.
    document.documentElement.classList.add('chat-page-locked');
    document.body.classList.add('chat-page-locked');

    const apply = () => {
      // iOS Safari never resizes the layout viewport for the keyboard; it pans
      // (window-scrolls) the page instead, which drags fixed elements out of
      // view. The shell already shrinks to the visual viewport height, so there
      // is no content to scroll — snap the page back while the input is focused.
      if (inputFocused && (window.scrollX !== 0 || window.scrollY !== 0)) window.scrollTo(0, 0);
      const height = Math.round(viewport.height);
      if (height !== lastHeight) {
        lastHeight = height;
        node.style.height = `${height}px`;
      }
      // When iOS pans the visual viewport for the keyboard, follow it so the
      // shell stays glued to the visible screen instead of being dragged with
      // the page. Cleared when there is no pan, so nothing changes normally.
      const offsetTop = Math.round(viewport.offsetTop);
      if (offsetTop !== lastOffsetTop) {
        lastOffsetTop = offsetTop;
        node.style.transform = offsetTop > 0 ? `translateY(${offsetTop}px)` : '';
      }
    };

    const handleFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') && node.contains(target)) {
        inputFocused = true;
      }
    };
    const handleFocusOut = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && node.contains(target)) inputFocused = false;
    };

    apply();
    viewport.addEventListener('resize', apply);
    viewport.addEventListener('scroll', apply);
    window.addEventListener('resize', apply);
    window.addEventListener('scroll', apply, { passive: true });
    window.addEventListener('focusin', handleFocusIn);
    window.addEventListener('focusout', handleFocusOut);
    return () => {
      viewport.removeEventListener('resize', apply);
      viewport.removeEventListener('scroll', apply);
      window.removeEventListener('resize', apply);
      window.removeEventListener('scroll', apply);
      window.removeEventListener('focusin', handleFocusIn);
      window.removeEventListener('focusout', handleFocusOut);
      document.documentElement.classList.remove('chat-page-locked');
      document.body.classList.remove('chat-page-locked');
      node.style.height = '';
      node.style.transform = '';
    };
  }, [ref, active]);
}

export function VisitorPage({ portalId, resourceId, resourceType }: VisitorPageProps) {
  const [view, setView] = useState<LoadedView | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [creditRetry, setCreditRetry] = useState<(() => void) | null>(null);
  const [selected, setSelected] = useState<Dish | null>(null);
  const [language, setLanguage] = useState<string | null>(null);
  const [showSelector, setShowSelector] = useState(false);
  const [showWelcome, setShowWelcome] = useState(false);
  const [welcomeImages, setWelcomeImages] = useState<string[]>([]);
  const [backgroundFailed, setBackgroundFailed] = useState(false);
  const [basket, setBasket] = useState<BasketItem[]>([]);
  // Mirror of the basket state for synchronous reads inside applyChatOps —
  // guarantees each chat operation runs against the latest basket even when
  // several operations land in the same reply or a send is in flight during a
  // manual basket edit.
  const basketRef = useRef<BasketItem[]>([]);
  const [basketServingOptions, setBasketServingOptions] = useState<Record<string, DishServingOption[]>>({});
  const [addOns, setAddOns] = useState<AddOnOption[]>([]);
  const [overlay, setOverlay] = useState<VisitorOverlay>(null);
  const [editingItem, setEditingItem] = useState<BasketItem | null>(null);
  const [combos, setCombos] = useState<VisitorCombo[]>([]);
  const [selectedCombo, setSelectedCombo] = useState<VisitorCombo | null>(null);
  const [confirmedOrder, setConfirmedOrder] = useState<ConfirmedOrder | null>(null);
  const [payReturn, setPayReturn] = useState<
    | { state: 'verifying' }
    | { state: 'failed'; message: string | null }
    | null
  >(null);
  const [basketBadge, setBasketBadge] = useState(false);
  const [chatRestored, setChatRestored] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [animatedMessageIds, setAnimatedMessageIds] = useState<Set<string>>(() => new Set());
  const [presentationDependencies, setPresentationDependencies] = useState<Record<string, string>>({});
  const [completedPresentationIds, setCompletedPresentationIds] = useState<Set<string>>(() => new Set());
  const [checkoutOffer, setCheckoutOffer] = useState(false);
  // Held update to an existing basket line, applied only on Confirm.
  const [pendingUpdate, setPendingUpdate] = useState<PendingBasketUpdate | null>(null);
  const handlePresentationComplete = useCallback((id: string) => {
    setCompletedPresentationIds((previous) => {
      if (previous.has(id)) return previous;
      const next = new Set(previous);
      next.add(id);
      return next;
    });
  }, []);
  const scrollRef = useRef<HTMLDivElement>(null);
  const chatContentRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<ChatMessage[]>([]);
  const shellRef = useRef<HTMLDivElement>(null);
  const sendingRef = useRef(false);
  // Task queue: the guest's original request and verified step results, kept
  // across confirmation waits and resume rounds (max 3) until the task ends.
  const taskQueueRef = useRef<{ originalRequest: string; results: string[]; rounds: number } | null>(null);
  const scopeRef = useRef<string>('');
  const resetAfterConfirmRef = useRef(false);
  const isAssistantPresenting = messages.some(
    (message) => message.role === 'bot' && animatedMessageIds.has(message.id) && !completedPresentationIds.has(message.id)
  );

  useVisibleHeight(shellRef, Boolean(view));

  // ── Load portal/resource ──
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        let loaded: LoadedView | null = null;
        if (resourceId && resourceType) {
          const resource = await getPublicResource(resourceId, resourceType);
          if (!active) return;
          if (!resource) {
            setLoadError('This menu is currently unavailable.');
            return;
          }
          loaded = {
            restaurantId: resource.restaurantId,
            name: resource.resourceName || resource.restaurantName,
            restaurantName: resource.restaurantName,
            city: resource.city,
            currency: resource.currency || 'SEK',
            resourceId,
            resourceType,
            chatBackgroundPath: resource.chatBackgroundPath ?? null,
            tableServiceEnabled: resource.tableServiceEnabled,
            tableServiceCharge: resource.tableServiceCharge,
            roomServiceEnabled: resource.roomServiceEnabled,
            roomServiceCharge: resource.roomServiceCharge,
            isActive: resource.isActive,
            scheduleAvailable: resource.scheduleAvailable,
            timezone: resource.timezone,
            openTime: resource.openTime,
            closeTime: resource.closeTime,
          };
        } else if (portalId) {
          const portal: PublicPortal | null = await getPublicPortal(portalId);
          if (!active) return;
          if (!portal) {
            setLoadError('This menu portal is currently unavailable.');
            return;
          }
          loaded = {
            restaurantId: portal.id,
            name: portal.name,
            city: portal.city,
            currency: portal.currency || 'SEK',
            isActive: true,
            scheduleAvailable: false,
          };
        }
        if (loaded) {
          setView(loaded);
          const scope = scopeKey(loaded.restaurantId, loaded.resourceId, loaded.resourceType);
          scopeRef.current = scope;

          // Restore basket from localStorage
          const savedBasket = loadBasket(scope) ?? [];
          basketRef.current = savedBasket;
          setBasket(savedBasket);
          setCheckoutOffer(loadCheckoutOffer(scope));

          // Fetch dish images for the welcome screen background (department/event only)
          if (loaded.resourceId && loaded.resourceType && (loaded.resourceType === 'department' || loaded.resourceType === 'event')) {
            getPublicDishImages(loaded.resourceId, loaded.resourceType)
              .then((urls) => {
                if (active) setWelcomeImages(urls);
              })
              .catch((error) => {
                if (import.meta.env.DEV) {
                  console.warn('[VisitorPage] Could not fetch welcome dish images:', error);
                }
              });
            setShowWelcome(true);
          }

          // Restore chat history from localStorage (language is NOT restored)
          const savedChat = loadChatHistory(scope);
          if (savedChat && savedChat.length > 0) {
            transcriptRef.current = savedChat;
            setMessages(savedChat);
            setChatRestored(true);
          }

          // For portal-level QR (no department/event), skip the welcome screen
          // and show the language selector immediately as before.
          if (!loaded.resourceId || (loaded.resourceType !== 'department' && loaded.resourceType !== 'event')) {
            setShowSelector(true);
          }

          // Restore confirmed order reference
          const savedOrder = loadConfirmedOrder(scope);
          if (savedOrder) {
            // Recover order details from server
            try {
              const result = await createOrder({
                idempotencyKey: `recover-${savedOrder.orderId}`,
                restaurantId: loaded.restaurantId,
                resourceId: loaded.resourceId,
                resourceType: loaded.resourceType ?? 'restaurant',
                items: [],
                mobileNumber: '+0',
                paymentMethod: 'pay_to_staff',
              });
            } catch {
              // Recovery attempt with empty items will fail gracefully —
              // the order ref is still stored, we just can't fetch details
              // without a direct query. Keep the ref for display.
            }
          }
        }
      } catch (err) {
        if (active) setLoadError(err instanceof Error ? err.message : 'Could not load this menu.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [portalId, resourceId, resourceType]);

  // ── Persist chat history ──
  useEffect(() => {
    if (!scopeRef.current || messages.length === 0) return;
    saveChatHistory(scopeRef.current, messages);
  }, [messages]);

  // ── Persist the assistant's checkout offer flag ──
  useEffect(() => {
    if (!scopeRef.current) return;
    if (checkoutOffer) saveCheckoutOffer(scopeRef.current);
    else clearCheckoutOffer(scopeRef.current);
  }, [checkoutOffer]);

  // ── Persist basket ──
  useEffect(() => {
    basketRef.current = basket;
    if (!scopeRef.current) return;
    saveBasket(scopeRef.current, basket);
    if (basket.length > 0) setBasketBadge(true);
  }, [basket]);

  // ── Load the restaurant's available Add-on items for the basket selector ──
  const addOnRestaurantId = view?.restaurantId ?? null;
  const addOnResourceType = view?.resourceType ?? 'restaurant';
  const addOnResourceId = view?.resourceId ?? null;
  useEffect(() => {
    if (!addOnRestaurantId) {
      setAddOns([]);
      return;
    }
    let active = true;
    listPublicAddOns(addOnRestaurantId, addOnResourceType, addOnResourceId)
      .then((list) => {
        if (active) setAddOns(list);
      })
      .catch(() => {
        if (active) setAddOns([]);
      });
    return () => {
      active = false;
    };
  }, [addOnRestaurantId, addOnResourceType, addOnResourceId]);

  // ── Load host serving options for basket dishes (drives the Edit size control) ──
  const basketDishKey = Array.from(new Set(basket.filter((item) => !item.comboId).map((item) => item.dishId))).sort().join(',');
  useEffect(() => {
    const dishIds = basketDishKey ? basketDishKey.split(',') : [];
    if (dishIds.length === 0) {
      setBasketServingOptions({});
      return;
    }
    let active = true;
    listServingOptionsByDish(dishIds)
      .then((map) => {
        if (active) setBasketServingOptions(Object.fromEntries(map));
      })
      .catch(() => {
        if (active) setBasketServingOptions({});
      });
    return () => {
      active = false;
    };
  }, [basketDishKey]);

  useEffect(() => {
    if (!view) return;
    let active = true;
    listVisitorCombos(view.restaurantId, view.resourceType ?? 'restaurant', view.resourceId ?? '')
      .then((list) => {
        if (active) setCombos(list);
      })
      .catch(() => {
        if (active) setCombos([]);
      });
    return () => {
      active = false;
    };
  }, [view]);

  // ── Auto-scroll ──
  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
  }, [messages, sending]);

  // Keep the visitor chat pinned to the bottom as message content grows,
  // including cards revealed progressively inside MessageBubble.
  // Wait until loading is complete so the chat DOM refs exist before observing.
  useEffect(() => {
    if (loading) return;

    const scrollNode = scrollRef.current;
    const contentNode = chatContentRef.current;
    if (!scrollNode || !contentNode) return;

    const observer = new ResizeObserver(() => {
      scrollNode.scrollTop = scrollNode.scrollHeight;
    });
    observer.observe(contentNode);

    return () => observer.disconnect();
  }, [loading]);

  // ── Basket badge animation ──
  useEffect(() => {
    if (!basketBadge) return;
    const t = window.setTimeout(() => setBasketBadge(false), 1500);
    return () => clearTimeout(t);
  }, [basketBadge]);

  const basketSignature = basket
    .map((i) => `${i.dishId}:${i.servingOptionId ?? ''}:${i.quantity}:${basketLineKey(i)}`)
    .join('|');
  // ── Fetch fresh suggestions when the basket changes ──
  // A basket-aware LLM call (suggestionsOnly mode) returns new suggestion bubbles
  // based on the updated basket + conversation history, without inserting a chat
  // reply or product cards. We skip the initial basket restore and any in-flight
  // normal chat send (which already generates suggestions for this basket state).
  const initialBasketRef = useRef(true);
  const suggestionsReqIdRef = useRef(0);
  useEffect(() => {
    if (initialBasketRef.current) {
      // Skip the first run (initial restore from localStorage or empty basket).
      initialBasketRef.current = false;
      return;
    }
    if (sendingRef.current) {
      // A normal chat send is in flight and will return suggestions itself.
      setSuggestions([]);
      return;
    }
    if (!view || !language || transcriptRef.current.length === 0) {
      setSuggestions([]);
      return;
    }

    const reqId = ++suggestionsReqIdRef.current;
    const timer = window.setTimeout(async () => {
      try {
        const result = await callFunction<{ suggestions?: string[] }>('visitor-chat', {
          restaurantId: view.restaurantId,
          resourceId: view.resourceId,
          resourceType: view.resourceType,
          message: '',
          suggestionsOnly: true,
          history: toHistory(transcriptRef.current),
          language,
          basket: basketRef.current.map((item) => ({
            name: item.name,
            price: item.price,
            quantity: item.quantity,
            servingLabel: item.servingLabel ?? null,
            variantName: item.variantName ?? null,
            variantAdditionalPrice: item.variantAdditionalPrice ?? null,
            addOns: (item.addOns ?? []).map((addOn) => ({
              name: addOn.name,
              price: addOn.price,
            })),
            removedIngredientLabels: item.removedIngredientLabels ?? [],
            additionalRequest: item.additionalRequest ?? null,
            comboSelections: (item.comboSelections ?? []).map((selection) => ({
              groupId: selection.groupId,
              dishId: selection.dishId,
              dishName: selection.dishName,
              servingOptionId: selection.servingOptionId,
              servingLabel: selection.servingLabel,
              upgradeMinor: selection.upgradeMinor,
            })),
          })),
        });
        // Stale guard: only apply if no newer request superseded this one.
        if (reqId === suggestionsReqIdRef.current && !sendingRef.current) {
          setSuggestions(Array.isArray(result.suggestions) ? result.suggestions.slice(0, 2) : []);
        }
      } catch {
        if (reqId === suggestionsReqIdRef.current) {
          setSuggestions([]);
        }
      }
    }, 600);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [basketSignature]);

  async function handleLanguageSelect(lang: string) {
    setLanguage(lang);
    setShowSelector(false);
    // If restored history actually exists, don't send a duplicate greeting.
    // Checking the transcript length too prevents an empty conversation from
    // ever being skipped when the flag is stale.
    if (chatRestored && transcriptRef.current.length > 0) return;
    void sendGreeting(lang);
  }

  async function sendGreeting(lang: string) {
    if (!view || sendingRef.current) return;
    sendingRef.current = true;
    taskQueueRef.current = { originalRequest: text, results: [], rounds: 0 };
    setSendError(null);
    setCreditRetry(null);
    setSending(true);
    try {
      const result = await callFunction<{ reply: string; dishes: Dish[]; combos?: VisitorCombo[]; followUp: string; suggestions?: string[]; sectionHeadings?: Record<string, string> | null }>('visitor-chat', {
        restaurantId: view.restaurantId,
        resourceId: view.resourceId,
        resourceType: view.resourceType,
        message: 'Please greet me.',
        history: [],
        language: lang,
        basket: serializeBasketForChat(basketRef.current),
      });
      const botMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'bot',
        text: result.reply,
        dishes: result.dishes ?? [],
        combos: result.combos ?? [],
        sectionHeadings: result.sectionHeadings ?? null,
      };
      const newMessages = [...transcriptRef.current, botMessage];
      const followUp = result.followUp?.trim() ?? '';
      const followUpMessageId =
        followUp && (botMessage.dishes.length > 0 || (botMessage.combos ?? []).length > 0)
          ? crypto.randomUUID()
          : null;
      if (followUpMessageId) {
        newMessages.push({
          id: followUpMessageId,
          role: 'bot',
          text: followUp,
          dishes: [],
        });
      }
      setAnimatedMessageIds((previous) => new Set([...previous, botMessage.id, ...(followUpMessageId ? [followUpMessageId] : [])]));
      if (followUpMessageId) {
        setPresentationDependencies((previous) => ({ ...previous, [followUpMessageId]: botMessage.id }));
      }
      transcriptRef.current = newMessages;
      setMessages(newMessages);
      setSuggestions(Array.isArray(result.suggestions) ? result.suggestions.slice(0, 2) : []);
    } catch (err) {
      if (showsFriendlyPopup(err)) {
        setCreditRetry(() => sendGreeting(lang));
      } else {
        setSendError(err instanceof Error ? err.message : 'The assistant could not reply.');
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  async function send(overrideText?: string) {
    const text = (overrideText ?? input).trim();
    if (!text || sendingRef.current || !view) return;
    sendingRef.current = true;
    setSendError(null);
    setCreditRetry(null);
    setInput('');
    setSuggestions([]);
    const history = toHistory(transcriptRef.current);
    const visitorMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'visitor',
      text,
      dishes: [],
    };
    transcriptRef.current = [...transcriptRef.current, visitorMessage];
    setMessages(transcriptRef.current);
    setSending(true);
    try {
      const result = await callFunction<{ reply: string; dishes: Dish[]; combos?: VisitorCombo[]; followUp: string; suggestions?: string[]; sectionHeadings?: Record<string, string> | null; basketOps?: ChatBasketOpsResult; checkoutOffer?: boolean; taskIncomplete?: boolean }>('visitor-chat', {
        restaurantId: view.restaurantId,
        resourceId: view.resourceId,
        resourceType: view.resourceType,
        message: text,
        history,
        language,
        basket: serializeBasketForChat(basketRef.current),
      });
      // An update to an EXISTING line (set/switch) is held for confirmation:
      // the assistant proposes the change and the guest confirms before the
      // basket moves. Adds, removals and clears stay immediate.
      const ops = result.basketOps?.ops ?? [];
      const heldOps = ops.filter((op) => op.action === 'set' || op.action === 'switch');
      const immediateOps = ops.filter((op) => op.action !== 'set' && op.action !== 'switch');
      const appliedResult = applyChatOps({ ops: immediateOps, notes: result.basketOps?.notes ?? [] });
      const opNotes = appliedResult.notes;
      const botMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'bot',
        text: result.reply,
        dishes: result.dishes ?? [],
        combos: result.combos ?? [],
        sectionHeadings: result.sectionHeadings ?? null,
        pendingUpdate: heldOps.length > 0 ? heldOps : null,
        updateApplied: false,
      };
      const newMessages = [...transcriptRef.current, botMessage];
      const followUp = result.followUp?.trim() ?? '';
      const followUpMessageId =
        followUp && (botMessage.dishes.length > 0 || (botMessage.combos ?? []).length > 0)
          ? crypto.randomUUID()
          : null;
      if (followUpMessageId) {
        newMessages.push({
          id: followUpMessageId,
          role: 'bot',
          text: followUp,
          dishes: [],
        });
      }
      setAnimatedMessageIds((previous) => new Set([...previous, botMessage.id, ...(followUpMessageId ? [followUpMessageId] : [])]));
      if (followUpMessageId) {
        setPresentationDependencies((previous) => ({ ...previous, [followUpMessageId]: botMessage.id }));
      }
      const confirmation = buildBasketConfirmation(appliedResult, language, view.currency);
      if (confirmation) {
        newMessages.push({ id: crypto.randomUUID(), role: 'bot', text: confirmation, dishes: [] });
      }
      transcriptRef.current = newMessages;
      setMessages(newMessages);
      setPendingUpdate(heldOps.length > 0 ? { ops: heldOps, messageId: botMessage.id } : null);
      setCheckoutOffer(result.checkoutOffer === true && heldOps.length === 0);
      if (opNotes.length > 0) {
        appendBotNote(opNotes.map((note) => `- ${note}`).join('\n'));
      }
      setSuggestions(Array.isArray(result.suggestions) ? result.suggestions.slice(0, 2) : []);
      if (heldOps.length === 0 && (result.taskIncomplete === true || opNotes.length > 0)) {
        sendingRef.current = false;
        await resumeTask(confirmation ?? opNotes.join('; ') ?? 'Step done.');
      } else if (heldOps.length === 0) {
        taskQueueRef.current = null;
      }
    } catch (err) {
      transcriptRef.current = transcriptRef.current.filter((item) => item.id !== visitorMessage.id);
      setMessages(transcriptRef.current);
      setInput(text);
      if (showsFriendlyPopup(err)) {
        setCreditRetry(() => send(text));
      } else {
        setSendError(err instanceof Error ? err.message : 'The assistant could not reply.');
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }


  async function resumeTask(resultLine: string) {
    const queue = taskQueueRef.current;
    if (!queue || !view || queue.rounds >= 3) { taskQueueRef.current = null; return; }
    queue.results.push(resultLine);
    queue.rounds += 1;
    sendingRef.current = true;
    setSending(true);
    try {
      const result = await callFunction<{ reply: string; dishes: Dish[]; combos?: VisitorCombo[]; followUp: string; suggestions?: string[]; sectionHeadings?: Record<string, string> | null; basketOps?: ChatBasketOpsResult; checkoutOffer?: boolean; taskIncomplete?: boolean }>('visitor-chat', {
        restaurantId: view.restaurantId,
        resourceId: view.resourceId,
        resourceType: view.resourceType,
        message: queue.originalRequest,
        history: toHistory(transcriptRef.current),
        language,
        basket: serializeBasketForChat(basketRef.current),
        resume: { originalRequest: queue.originalRequest, results: queue.results },
      });
      const ops = result.basketOps?.ops ?? [];
      const heldOps = ops.filter((op) => op.action === 'set' || op.action === 'switch');
      const immediateOps = ops.filter((op) => op.action !== 'set' && op.action !== 'switch');
      const appliedResult = applyChatOps({ ops: immediateOps, notes: result.basketOps?.notes ?? [] });
      const botMessage: ChatMessage = {
        id: crypto.randomUUID(), role: 'bot', text: result.reply,
        dishes: result.dishes ?? [], combos: result.combos ?? [],
        sectionHeadings: result.sectionHeadings ?? null,
        pendingUpdate: heldOps.length > 0 ? heldOps : null, updateApplied: false,
      };
      const newMessages = [...transcriptRef.current, botMessage];
      const confirmation = buildBasketConfirmation(appliedResult, language, view.currency);
      if (confirmation) newMessages.push({ id: crypto.randomUUID(), role: 'bot', text: confirmation, dishes: [] });
      transcriptRef.current = newMessages;
      setMessages(newMessages);
      setAnimatedMessageIds((previous) => new Set([...previous, botMessage.id]));
      setPendingUpdate(heldOps.length > 0 ? { ops: heldOps, messageId: botMessage.id } : null);
      setCheckoutOffer(result.checkoutOffer === true && heldOps.length === 0);
      if (appliedResult.notes.length > 0) appendBotNote(appliedResult.notes.map((note) => `- ${note}`).join('\n'));
      setSuggestions(Array.isArray(result.suggestions) ? result.suggestions.slice(0, 2) : []);
      if (heldOps.length > 0) return; // queue waits for the guest's confirmation
      if ((result.taskIncomplete === true || appliedResult.notes.length > 0) && queue.rounds < 3) {
        sendingRef.current = false;
        await resumeTask(confirmation ?? appliedResult.notes.join('; ') ?? 'Step done.');
        return;
      }
      taskQueueRef.current = null;
    } catch {
      taskQueueRef.current = null;
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  function handleResetChat() {
    // Prevent delayed responses from the previous conversation
    sendingRef.current = false;
    taskQueueRef.current = null;
    setSending(false);
    setSendError(null);
    // Clear chat state, refs, and localStorage
    transcriptRef.current = [];
    setMessages([]);
    setSuggestions([]);
    setAnimatedMessageIds(new Set());
    setPresentationDependencies({});
    setCompletedPresentationIds(new Set());
    setCheckoutOffer(false);
    setPendingUpdate(null);
    // The restored conversation no longer exists, so the next language
    // selection must send a fresh greeting instead of being skipped.
    setChatRestored(false);
    if (scopeRef.current) clearChatHistory(scopeRef.current);
    // Language is NOT persisted — selector shows again
    setLanguage(null);
    setShowSelector(true);
  }

  function handleAddComboToBasket(combo: VisitorCombo, submission: ComboSubmission) {
    const selections = [...submission.selections].sort(
      (a, b) => a.groupId.localeCompare(b.groupId) || a.dishId.localeCompare(b.dishId),
    );
    const comboKey = basketLineKey({ comboSelections: selections });
    const line = (item: BasketItem) => item.comboId === combo.id && basketLineKey(item) === comboKey;
    setBasket((prev) => {
      if (prev.some(line)) {
        return prev.map((item) => (line(item) ? { ...item, quantity: item.quantity + submission.quantity } : item));
      }
      const newLine: BasketItem = {
        dishId: combo.id,
        name: combo.name,
        price: (submission.unitMinor / 100).toFixed(2),
        imageUrl: combo.imageUrl,
        section: 'combo',
        quantity: submission.quantity,
        servingOptionId: null,
        servingLabel: null,
        removedIngredientIds: [],
        removedIngredientLabels: [],
        additionalRequest: '',
        comboId: combo.id,
        comboSelections: selections,
      };
      return [...prev, newLine];
    });
  }

  function handleAddToBasket(
    dish: Dish,
    quantity: number,
    servingOption?: { id: string; label: string; price: string } | null,
    removedIngredientIds?: string[],
    removedIngredientLabels?: string[],
    additionalRequest?: string,
    variant?: DishVariant | null,
    addOns?: AddOnOption[]
  ) {
    const optionId = servingOption?.id ?? null;
    const optionLabel = servingOption?.label ?? null;
    const optionPrice = servingOption?.price ?? dish.price;
    const selectedAddOns = addOns ?? [];
    const unitPrice = unitPriceWithExtras(optionPrice, variant?.additionalPrice, selectedAddOns);
    const removedIds = removedIngredientIds ?? [];
    const removedLabels = removedIngredientLabels ?? [];
    const request = additionalRequest ?? '';
    const removedKey = basketLineKey({ removedIngredientIds: removedIds, additionalRequest: request, variantId: variant?.id, addOns: selectedAddOns });
    setBasket((prev) => {
      const existing = prev.find(
        (item) =>
          item.dishId === dish.id &&
          (item.servingOptionId ?? null) === optionId &&
          basketLineKey(item) === removedKey
      );
      if (existing) {
        return prev.map((item) =>
          item.dishId === dish.id &&
          (item.servingOptionId ?? null) === optionId &&
          basketLineKey(item) === removedKey
            ? { ...item, quantity: item.quantity + quantity }
            : item
        );
      }
      return [
        ...prev,
        {
          dishId: dish.id,
          name: dish.name,
          price: unitPrice,
          imageUrl: dish.imageUrl,
          quantity,
          section: dish.section,
          servingOptionId: optionId,
          servingLabel: optionLabel,
          removedIngredientIds: removedIds,
          removedIngredientLabels: removedLabels,
          additionalRequest: request,
          variantId: variant?.id,
          variantName: variant?.name,
          variantAdditionalPrice: variant?.additionalPrice,
          addOns: selectedAddOns,
        },
      ];
    });
    setBasketBadge(true);
  }

  function findChatDish(dishId: string): Dish | null {
    for (const message of messages) {
      const match = message.dishes?.find((dish) => dish.id === dishId);
      if (match) return match;
    }
    return null;
  }

  const editingDish = editingItem ? findChatDish(editingItem.dishId) : null;

  function canEditBasketItem(item: BasketItem) {
    return !item.comboId && item.section !== 'add_on' && findChatDish(item.dishId) !== null;
  }

  function handleUpdateBasketLine(original: BasketItem, selection: DishSelection) {
    const optionId = selection.servingOption?.id ?? null;
    const basePrice = selection.servingOption?.price ?? editingDish?.price ?? original.price;
    const unitPrice = unitPriceWithExtras(basePrice, selection.variant?.additionalPrice, selection.addOns);
    const removedKey = basketLineKey({ removedIngredientIds: selection.removedIngredientIds, additionalRequest: selection.additionalRequest, variantId: selection.variant?.id, addOns: selection.addOns });
    setBasket((prev) => {
      if (!prev.includes(original)) return prev;
      const duplicate = prev.find(
        (item) =>
          item !== original &&
          item.dishId === original.dishId &&
          (item.servingOptionId ?? null) === optionId &&
          basketLineKey(item) === removedKey
      );
      if (duplicate) {
        return prev
          .filter((item) => item !== original)
          .map((item) => (item === duplicate ? { ...item, quantity: Math.min(99, item.quantity + selection.quantity) } : item));
      }
      return prev.map((item) =>
        item === original
          ? {
              ...item,
              price: unitPrice,
              quantity: selection.quantity,
              servingOptionId: optionId,
              servingLabel: selection.servingOption?.label ?? null,
              removedIngredientIds: selection.removedIngredientIds,
              removedIngredientLabels: selection.removedIngredientLabels,
              additionalRequest: selection.additionalRequest,
              variantId: selection.variant?.id,
              variantName: selection.variant?.name,
              variantAdditionalPrice: selection.variant?.additionalPrice,
              addOns: selection.addOns,
            }
          : item
      );
    });
  }

  function handleUpdateBasketQuantity(dishId: string, servingOptionId: string | null, quantity: number, removedKey?: string) {
    setBasket((prev) => {
      if (quantity <= 0) {
        return prev.filter((item) => !(item.dishId === dishId && (item.servingOptionId ?? null) === servingOptionId && basketLineKey(item) === (removedKey ?? '')));
      }
      return prev.map((item) =>
        item.dishId === dishId && (item.servingOptionId ?? null) === servingOptionId && basketLineKey(item) === (removedKey ?? '')
          ? { ...item, quantity }
          : item
      );
    });
  }

  function handleChangeServingSize(dishId: string, currentOptionId: string | null, removedKey: string, option: DishServingOption) {
    setBasket((prev) => {
      const source = prev.find(
        (item) =>
          item.dishId === dishId &&
          (item.servingOptionId ?? null) === currentOptionId &&
          basketLineKey(item) === removedKey
      );
      if (!source || source.servingOptionId === option.id) return prev;
      const target = prev.find(
        (item) =>
          item !== source &&
          item.dishId === dishId &&
          (item.servingOptionId ?? null) === option.id &&
          basketLineKey(item) === removedKey
      );
      if (target) {
        return prev
          .filter((item) => item !== source)
          .map((item) => (item === target ? { ...item, quantity: Math.min(99, item.quantity + source.quantity) } : item));
      }
      return prev.map((item) =>
        item === source ? { ...item, servingOptionId: option.id, servingLabel: option.label, price: unitPriceWithExtras(option.price, item.variantAdditionalPrice, item.addOns) } : item
      );
    });
  }

  function handleRemoveFromBasket(dishId: string, servingOptionId: string | null, removedKey?: string) {
    setBasket((prev) => prev.filter((item) => !(item.dishId === dishId && (item.servingOptionId ?? null) === servingOptionId && basketLineKey(item) === (removedKey ?? ''))));
  }

  // Applies the held set/switch operation after the guest confirms the proposal.
  function handleConfirmPendingUpdate() {
    const pending = pendingUpdate;
    if (!pending) return;
    setPendingUpdate(null);
    const appliedResult = applyChatOps({ ops: pending.ops, notes: [] });
    const opNotes = appliedResult.notes;
    if (pending.messageId) {
      transcriptRef.current = transcriptRef.current.map((message) =>
        message.id === pending.messageId ? { ...message, pendingUpdate: null, updateApplied: true } : message
      );
      setMessages(transcriptRef.current);
    }
    const confirmation = buildBasketConfirmation(appliedResult, language, view?.currency ?? 'SEK');
    if (opNotes.length > 0) {
      appendBotNote(opNotes.map((note) => `- ${note}`).join('\n'));
    } else {
      appendBotNote(confirmation ?? 'Done — your basket has been updated.');
    }
    if (!taskQueueRef.current) taskQueueRef.current = { originalRequest: 'Update my basket as proposed.', results: [], rounds: 0 };
    void resumeTask(opNotes.length > 0 ? `Confirmation step failed: ${opNotes.join('; ')}` : `Guest confirmed the update. ${confirmation ?? 'Basket updated.'}`);
  }

  // Discards the held update; the basket keeps its current configuration.
  function handleCancelPendingUpdate() {
    const pending = pendingUpdate;
    setPendingUpdate(null);
    if (pending?.messageId) {
      transcriptRef.current = transcriptRef.current.map((message) =>
        message.id === pending.messageId ? { ...message, pendingUpdate: null, updateApplied: false } : message
      );
      setMessages(transcriptRef.current);
    }
    appendBotNote('No problem — I left your basket unchanged.');
    if (!taskQueueRef.current) taskQueueRef.current = { originalRequest: 'Update my basket as proposed.', results: [], rounds: 0 };
    void resumeTask('Guest cancelled the proposed update; basket unchanged. Do not propose it again.');
  }

  async function handleCheckoutConfirmed(result: ConfirmedOrder) {
    setConfirmedOrder(result);
    setOverlay('confirmation');
    // Re-arm the one-shot auto-reset guard for this confirmation flow
    resetAfterConfirmRef.current = false;
    // Save order ref for recovery
    if (scopeRef.current) {
      saveConfirmedOrder(scopeRef.current, {
        orderId: result.orderId,
        orderNumber: result.orderNumber,
      });
    }
    // Clear the basket after successful order
    setBasket([]);
  }

  // ── Stripe Checkout return handling ──
  // After paying on Stripe's hosted page the visitor lands back here with
  // ?pay=return|cancel&order=<id>. The URL is never treated as proof of
  // payment: the backend re-checks the session with Stripe and only a
  // verified paid session produces the confirmation screen.
  useEffect(() => {
    if (loading || !view) return;
    const params = new URLSearchParams(window.location.search);
    const pay = params.get('pay');
    if (!pay) return;
    const orderId = params.get('order');
    params.delete('pay');
    params.delete('order');
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
    if (pay === 'cancel') {
      // Visitor cancelled on Stripe's hosted page (Back arrow): no payment was
      // made, so skip verification and reopen the checkout form directly. The
      // pending order and its idempotency key are reused on the next attempt —
      // no duplicate order is created.
      clearReturnContext();
      setPayReturn(null);
      setOverlay('checkout');
      return;
    }
    if (pay !== 'return' || !orderId) {
      clearReturnContext();
      setPayReturn({ state: 'failed', message: 'Payment was not completed. Your order has not been placed — you can safely try again.' });
      return;
    }
    setPayReturn({ state: 'verifying' });
    let cancelled = false;
    let timer: number | null = null;
    const attempt = (retriesLeft: number) => {
      verifyOnlinePayment(orderId)
        .then((check) => {
          if (cancelled) return;
          if (check.paid) {
            clearReturnContext();
            setPayReturn(null);
            handleCheckoutConfirmed(check as ConfirmedOrder);
          } else if (check.pending && retriesLeft > 0) {
            // Payment not confirmed yet (the webhook may still be in flight):
            // poll a few times before giving up.
            timer = window.setTimeout(() => attempt(retriesLeft - 1), 3000);
          } else if (check.pending) {
            setPayReturn({
              state: 'failed',
              message: 'Your payment is still being confirmed. If you were charged, the restaurant will confirm your order shortly — you will not be charged twice.',
            });
          } else {
            clearReturnContext();
            setPayReturn({ state: 'failed', message: check.message ?? 'Payment was not completed. Your order has not been placed — you can safely try again.' });
          }
        })
        .catch(() => {
          if (cancelled) return;
          setPayReturn({ state: 'failed', message: 'We could not verify your payment right now. If you were charged, the restaurant will confirm your order shortly.' });
        });
    };
    attempt(5);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, view]);

  function applyChatOps(result: ChatBasketOpsResult): AppliedBasketResult {
    const ops = result.ops ?? [];
    const notes = result.notes ?? [];
    if (ops.length === 0 && notes.length === 0) return { notes: [], appliedOps: [], basketAfter: basketRef.current };
    const failures: string[] = [];
    let opCount = 0;
    const appliedOps: ChatBasketOp[] = [];
    // Computed against the ref (always the latest basket, including manual
    // edits made while a reply was in flight) instead of a state snapshot,
    // so sequential operations and overlapping requests cannot be applied to
    // an outdated basket.
    let next = basketRef.current;
    let changed = false;
    for (const op of ops) {
      if (op.action === 'clear') {
        // Combos are manual-only: chat can never remove them, even on clear.
        const remaining = next.filter((item) => item.comboId);
        if (remaining.length !== next.length) changed = true;
        next = remaining;
        opCount += 1;
        appliedOps.push(op);
        continue;
      }
      if (!op.dishId) {
        failures.push(op.dishName
          ? `I could not update "${op.dishName}" — the item was not identified on the menu.`
          : 'One requested basket change could not be applied because the item was not identified on the menu.');
        continue;
      }
      if (op.action === 'add' && op.dishName) {
        // The backend resolves names against the scoped menu and returns
        // canonical IDs, prices and the dish's saved image URL, so the chat
        // path never guesses and never depends on a card being present. Only
        // a real menu row can arrive here.
        const addOns: AddOnOption[] = (op.addOns ?? []).map((a) => ({
          id: a.id,
          name: a.name,
          price: a.price,
          imageUrl: null,
          category: '',
        }));
        next = mergeBasketLine(next, {
          dishId: op.dishId,
          name: op.dishName,
          price: unitPriceWithExtras(op.price ?? '0', op.variantAdditionalPrice, addOns),
          imageUrl: op.imageUrl ?? null,
          section: op.section ?? 'food',
          quantity: Math.max(1, Math.min(99, op.quantity ?? 1)),
          servingOptionId: op.servingOptionId ?? null,
          servingLabel: op.servingLabel ?? null,
          removedIngredientIds: op.removedIngredientIds ?? [],
          removedIngredientLabels: op.removedIngredientLabels ?? [],
          additionalRequest: op.additionalRequest ?? '',
          variantId: op.variantId ?? undefined,
          variantName: op.variantName ?? undefined,
          variantAdditionalPrice: op.variantAdditionalPrice ?? undefined,
          addOns,
        });
        changed = true;
        opCount += 1;
        appliedOps.push(op);
        continue;
      }
      if (op.action === 'switch') {
        // Variant switch on an existing line. The backend has already resolved
        // the new variant against the dish's saved rows; here we find the
        // current line, rewrite its variant identity, recompute the unit price
        // and merge with a line that already has the new configuration.
        const source = next.find((item) => {
          if (item.dishId !== op.dishId || item.comboId) return false;
          if (op.servingOptionId && (item.servingOptionId ?? null) !== op.servingOptionId) return false;
          if (op.fromVariantId) return item.variantId === op.fromVariantId;
          if (op.fromVariantName) return item.variantName === op.fromVariantName;
          return true;
        });
        if (!source) {
          failures.push(`"${op.dishName ?? 'That item'}" is not in your basket, so I could not switch its option. Add it first, then I can switch it.`);
          continue;
        }
        const addOnOptions: AddOnOption[] = (source.addOns ?? []).map((a) => ({
          id: a.id,
          name: a.name,
          price: a.price,
          imageUrl: null,
          category: '',
        }));
        // op.price is the canonical serving/dish base price from the backend;
        // the variant surcharge and add-ons are layered on top of it.
        const newUnitPrice = unitPriceWithExtras(op.price ?? source.price, op.variantAdditionalPrice, addOnOptions);
        const switched: BasketItem = {
          ...source,
          price: newUnitPrice,
          variantId: op.variantId ?? undefined,
          variantName: op.variantName ?? undefined,
          variantAdditionalPrice: op.variantAdditionalPrice ?? undefined,
        };
        // If another line already has the new configuration, merge into it —
        // same behaviour as the manual variant edit in the basket panel.
        const duplicate = next.find(
          (item) =>
            item !== source &&
            item.dishId === switched.dishId &&
            !item.comboId &&
            (item.servingOptionId ?? null) === (switched.servingOptionId ?? null) &&
            basketLineKey(item) === basketLineKey(switched)
        );
        if (duplicate) {
          next = next
            .filter((item) => item !== source)
            .map((item) => (item === duplicate ? { ...item, quantity: Math.min(99, item.quantity + source.quantity) } : item));
        } else {
          next = next.map((item) => (item === source ? switched : item));
        }
        changed = true;
        opCount += 1;
        appliedOps.push(op);
        continue;
      }
      if (op.action === 'set') {
        // A pure quantity op names the line's current config, so match exactly
        // (including the serving size) first. A size-change op names the NEW
        // size the line does not have yet, so fall back to a config match
        // without the size dimension.
        // Matching ladder. A set op's size/variant fields hold the NEW values,
        // but the basket line still has the old ones — so an exact match
        // (guest/model names the current config, pure quantity change) is
        // tried first, then progressively ignoring the new variant and size
        // until the line is found. Multiple hits stay ambiguous and ask.
        let targets = matchBasketLine(next, op, op.servingOptionId ?? undefined);
        if (targets.length === 0) {
          targets = matchBasketLine(next, { ...op, variantId: null, variantName: null }, op.servingOptionId ?? undefined);
        }
        if (targets.length === 0) {
          targets = matchBasketLine(next, { ...op, variantId: null, variantName: null, servingOptionId: null, servingLabel: null });
        }
        if (targets.length === 0) {
          failures.push(`"${op.dishName ?? 'That item'}" is not in your basket, so I could not update it.`);
          continue;
        }
        if (targets.length > 1) {
          failures.push(`There are several "${op.dishName ?? 'matching items'}" in your basket. Which one would you like me to update?`);
          continue;
        }
        const target = targets[0];
        const changedSize = op.servingOptionId != null && (target.servingOptionId ?? null) !== op.servingOptionId;
        const changedVariant = op.variantId != null && (target.variantId ?? null) !== op.variantId;
        const quantity = Math.max(1, Math.min(99, op.quantity ?? target.quantity));
        if (!changedSize && !changedVariant) {
          // Pure quantity change.
          next = next.map((item) => (item === target ? { ...item, quantity } : item));
          changed = true;
          opCount += 1;
        appliedOps.push(op);
          continue;
        }
        // Size and/or variant change: rewrite the line's config identity,
        // recompute the unit price, and merge into any line that already has
        // the new configuration — same behaviour as the manual editors.
        const addOnOptions: AddOnOption[] = (target.addOns ?? []).map((a) => ({
          id: a.id,
          name: a.name,
          price: a.price,
          imageUrl: null,
          category: '',
        }));
        // A size-only op leaves the variant unspecified (null): the line keeps
        // its variant below, so the recompute must keep that variant's
        // surcharge too — otherwise the kept variant silently loses its +x.
        const effectiveSurcharge = op.variantAdditionalPrice ?? target.variantAdditionalPrice;
        const updated: BasketItem = {
          ...target,
          quantity,
          price: unitPriceWithExtras(op.price ?? target.price, effectiveSurcharge, addOnOptions),
          servingOptionId: op.servingOptionId ?? target.servingOptionId,
          servingLabel: op.servingLabel ?? target.servingLabel,
          variantId: op.variantId ?? target.variantId,
          variantName: op.variantName ?? target.variantName,
          variantAdditionalPrice: op.variantAdditionalPrice ?? target.variantAdditionalPrice,
        };
        const duplicate = next.find(
          (item) =>
            item !== target &&
            item.dishId === updated.dishId &&
            !item.comboId &&
            basketLineKey(item) === basketLineKey(updated)
        );
        if (duplicate) {
          next = next
            .filter((item) => item !== target)
            .map((item) => (item === duplicate ? { ...item, quantity: Math.min(99, item.quantity + updated.quantity) } : item));
        } else {
          next = next.map((item) => (item === target ? updated : item));
        }
        changed = true;
        opCount += 1;
        appliedOps.push(op);
        continue;
      }
      if (op.action === 'addon' || op.action === 'unaddon') {
        const wantedIds = new Set((op.addOns ?? []).map((a) => a.id));
        const candidates = next.filter((item) => {
          if (item.dishId !== op.dishId || item.comboId) return false;
          if (op.servingOptionId && (item.servingOptionId ?? null) !== op.servingOptionId) return false;
          if (op.variantId && item.variantId !== op.variantId) return false;
          const present = new Set((item.addOns ?? []).map((a) => a.id));
          return op.action === 'unaddon'
            ? [...wantedIds].every((id) => present.has(id))
            : [...wantedIds].some((id) => !present.has(id));
        });
        if (candidates.length === 0) {
          failures.push(op.action === 'unaddon'
            ? `That add-on is not on "${op.dishName ?? 'that item'}" in your basket, so nothing was removed.`
            : `"${op.dishName ?? 'That item'}" is not in your basket, so I could not attach the add-on.`);
          continue;
        }
        if (candidates.length > 1) {
          failures.push(`There are several "${op.dishName ?? 'matching items'}" in your basket. Which one should I update?`);
          continue;
        }
        const target = candidates[0];
        const oldAddOns: AddOnOption[] = (target.addOns ?? []).map((a) => ({ id: a.id, name: a.name, price: a.price, imageUrl: null, category: '' }));
        const newAddOns: AddOnOption[] = op.action === 'unaddon'
          ? oldAddOns.filter((a) => !wantedIds.has(a.id))
          : [...oldAddOns, ...(op.addOns ?? []).filter((a) => !oldAddOns.some((o) => o.id === a.id)).map((a) => ({ id: a.id, name: a.name, price: a.price, imageUrl: null, category: '' }))];
        const basePrice = (Number.parseFloat(target.price) || 0)
          - (Number.parseFloat(target.variantAdditionalPrice ?? '0') || 0)
          - oldAddOns.reduce((sum, a) => sum + (Number.parseFloat(a.price) || 0), 0);
        const updated: BasketItem = {
          ...target,
          addOns: newAddOns,
          price: unitPriceWithExtras(Math.max(0, basePrice).toFixed(2), target.variantAdditionalPrice, newAddOns),
        };
        const duplicate = next.find((item) => item !== target && item.dishId === updated.dishId && !item.comboId && (item.servingOptionId ?? null) === (updated.servingOptionId ?? null) && basketLineKey(item) === basketLineKey(updated));
        next = duplicate
          ? next.filter((item) => item !== target).map((item) => (item === duplicate ? { ...item, quantity: Math.min(99, item.quantity + target.quantity) } : item))
          : next.map((item) => (item === target ? updated : item));
        changed = true;
        opCount += 1;
        appliedOps.push(op);
        continue;
      }
      if (op.action === 'remove') {
        const removeQuantity = op.quantity ?? null;
        const remaining: BasketItem[] = [];
        let unitsRemoved = 0;
        let matchedAny = false;
        for (const item of next) {
          // Once the quota is met, stop removing but keep every later line —
          // an early exit here would drop trailing basket lines entirely.
          const quotaMet = removeQuantity !== null && unitsRemoved >= removeQuantity;
          const matches =
            !quotaMet && item.dishId === op.dishId && !item.comboId && matchBasketLine([item], op, op.servingOptionId ?? undefined).length > 0;
          if (!matches) {
            remaining.push(item);
            continue;
          }
          matchedAny = true;
          // With a quantity: remove units across matching lines, keeping any
          // remainder. Without: the whole matching line goes.
          const take = removeQuantity === null ? item.quantity : Math.min(item.quantity, removeQuantity - unitsRemoved);
          if (take >= item.quantity) continue;
          remaining.push({ ...item, quantity: item.quantity - take });
          unitsRemoved += take;
        }
        if (!matchedAny) {
          failures.push(`"${op.dishName ?? 'That item'}" was not in your basket, so nothing was removed.`);
          continue;
        }
        if (unitsRemoved > 0 || remaining.length !== next.length) changed = true;
        opCount += 1;
        appliedOps.push(op);
        next = remaining;
        continue;
      }
    }
    if (changed) {
      basketRef.current = next;
      setBasket(next);
      setBasketBadge(true);
    }
    return { notes: [...failures, ...notes].filter(Boolean), appliedOps, basketAfter: next };
  }

  function appendBotNote(text: string) {
    const noteMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'bot',
      text,
      dishes: [],
    };
    transcriptRef.current = [...transcriptRef.current, noteMessage];
    setMessages(transcriptRef.current);
  }

  const basketCount = basket.reduce((sum, item) => sum + item.quantity, 0);
  // ── Checkout availability (manual status first, then schedule) ──
  // Recomputed every minute so checkout reopens automatically at the next
  // opening time without a page refresh.
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-cream-100">
        <div className="flex items-center gap-3 text-sm text-ink-muted">
          <Loader2 className="h-5 w-5 animate-spin text-olive-600" />
          Loading menu…
        </div>
      </div>
    );
  }

  if (payReturn?.state === 'verifying') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-cream-100 px-5">
        <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-7 text-center shadow-soft ring-1 ring-cream-200">
          <Loader2 className="mx-auto h-6 w-6 animate-spin text-olive-600" />
          <h1 className="font-display text-xl font-semibold text-ink">Verifying your payment…</h1>
          <p className="text-sm leading-relaxed text-ink-muted">
            One moment — we&apos;re confirming your payment with the bank. Please keep this page open.
          </p>
        </div>
      </div>
    );
  }

  if (payReturn?.state === 'failed') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-cream-100 px-5">
        <div className="w-full max-w-md space-y-4 rounded-2xl bg-white p-7 text-center shadow-soft ring-1 ring-cream-200">
          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-error-50 text-error-600">
            <AlertCircle className="h-6 w-6" />
          </span>
          <h1 className="font-display text-xl font-semibold text-ink">Payment not completed</h1>
          <Notice tone="error" className="text-left">
            {payReturn.message ?? 'Payment was not completed.'}
          </Notice>
          <Button
            variant="primary"
            onClick={() => {
              setPayReturn(null);
              setOverlay('basket');
            }}
          >
            Back to basket
          </Button>
        </div>
      </div>
    );
  }

  if (loadError || !view) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-cream-100 px-5">
        <div className="w-full max-w-md space-y-4 rounded-2xl bg-white p-7 text-center shadow-soft ring-1 ring-cream-200">
          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-cream-100 text-olive-600">
            <UtensilsCrossed className="h-6 w-6" />
          </span>
          <h1 className="font-display text-xl font-semibold text-ink">This menu portal is currently unavailable</h1>
          <p className="text-sm leading-relaxed text-ink-muted">
            This portal may be closed, paused, or deactivated. If you expected to order here, please
            check with the restaurant directly.
          </p>
          {loadError ? <Notice tone="error" className="text-left">{loadError}</Notice> : null}
        </div>
      </div>
    );
  }

  // ── Checkout availability (manual status first, then schedule) ──
  // Computed after the guards so `view` is non-null; rechecks every minute so
  // checkout reopens automatically at the next opening time.
  const availability = departmentAvailability(
    view.isActive,
    view.scheduleAvailable,
    view,
    view.timezone ?? 'UTC',
    nowTick
  );
  const checkoutBlocked = availability !== 'available';
  const scheduleClosed = availability === 'schedule-closed';
  const scheduleOpeningLabel = scheduleClosed ? nextOpeningLabel(view) : null;

  const backgroundUrl =
    view?.chatBackgroundPath && !backgroundFailed ? themeAssetUrl(view.chatBackgroundPath) : null;

  return (
    <div
      ref={shellRef}
      className="chat-viewport fixed inset-x-0 top-0 bottom-auto flex flex-col overflow-hidden bg-cream-100"
    >
      {backgroundUrl ? (
        <div className="pointer-events-none absolute inset-0 z-0" aria-hidden="true">
          <img
            src={backgroundUrl}
            alt=""
            className="h-full w-full object-cover"
            onError={() => setBackgroundFailed(true)}
          />
          <div className="absolute inset-0 bg-cream-100/40" />
        </div>
      ) : null}

      <header
        className="relative z-10 flex-shrink-0 pt-[env(safe-area-inset-top)]"
        style={{ background: 'linear-gradient(90deg, #3F5037 0%, #A4AE91 100%)' }}
      >
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-5 py-2.5 sm:py-3">
          <span
            className={cn('menu-assistant-orb menu-assistant-orb--visitor shrink-0', (sending || isAssistantPresenting) && 'is-active')}
            role="img"
            aria-label={sending || isAssistantPresenting ? 'Menu assistant responding' : 'Menu assistant'}
          >
            <span className="menu-assistant-orb__core" />
            <span className="menu-assistant-orb__halo" />
            <span className="menu-assistant-orb__spark" />
          </span>
          <div className="min-w-0 flex-1">
            <h1
              className="truncate font-playfair font-bold leading-tight text-white"
              style={{ fontSize: 'clamp(20px, 3.2vw, 24px)' }}
            >
              {view.name || 'Our menu'}
            </h1>
            <p
              className="truncate font-sans font-normal text-white/90"
              style={{ fontSize: 'clamp(12px, 2vw, 14px)' }}
            >
              {view.city ? `${view.city} · Menu assistant` : 'Menu assistant'}
            </p>
          </div>
          {/* Reset chat icon */}
          <button
            type="button"
            onClick={handleResetChat}
            aria-label="Reset chat"
            title="Reset chat"
            className="group flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_2px_6px_rgba(0,0,0,0.18)] ring-1 ring-white/20 transition-all duration-200 hover:bg-white/25 hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_4px_10px_rgba(0,0,0,0.22)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 active:scale-95 active:shadow-[inset_0_1px_2px_rgba(0,0,0,0.2)]"
          >
            <RotateCcw className="h-[18px] w-[18px] stroke-[2.25] transition-transform duration-300 group-hover:-rotate-45" />
          </button>
          {/* Basket icon */}
          <button
            type="button"
            onClick={() => setOverlay('basket')}
            aria-label={`Open basket${basketCount > 0 ? `, ${basketCount} items` : ''}`}
            className={cn(
              'group relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_2px_6px_rgba(0,0,0,0.18)] ring-1 ring-white/20 transition-all duration-200 hover:bg-white/25 hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_4px_10px_rgba(0,0,0,0.22)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 active:scale-95 active:shadow-[inset_0_1px_2px_rgba(0,0,0,0.2)]',
              basketBadge && 'animate-pop'
            )}
          >
            <ShoppingBasket className="h-[18px] w-[18px] stroke-[2.25] transition-transform duration-200 group-active:scale-90" />
            {basketCount > 0 ? (
              <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-gradient-to-b from-[#EB7C10] to-[#d96c04] px-1 text-[11px] font-bold leading-none text-white shadow-[0_2px_5px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.35)] ring-2 ring-white/85 transition-transform duration-200 group-active:scale-90">
                {basketCount > 99 ? '99+' : basketCount}
              </span>
            ) : null}
          </button>
        </div>
      </header>

      <main
        ref={scrollRef}
        className="relative z-10 min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain scrollbar-soft"
      >
        <div ref={chatContentRef} className="mx-auto max-w-3xl space-y-3.5 px-5 py-4">
          {messages.length === 0 && !showSelector && !sending ? (
            <div className="flex items-center gap-2 text-sm text-ink-muted">
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          ) : null}
          {messages.map((message, index) => {
            const dependencyId = presentationDependencies[message.id];
            if (dependencyId && !completedPresentationIds.has(dependencyId)) return null;
            const isLastBot =
              message.role === 'bot' &&
              index === messages.length - 1 &&
              !sending &&
              checkoutOffer &&
              basketCount > 0 &&
              // Same availability guard as the basket panel's checkout button.
              !checkoutBlocked;
            return (
              <MessageBubble
                key={message.id}
                message={message}
                currency={view.currency}
                onOpen={setSelected}
                onOpenCombo={setSelectedCombo}
                animateText={animatedMessageIds.has(message.id)}
                onPresentationComplete={handlePresentationComplete}
                showCheckoutButton={isLastBot}
                onGoToCheckout={() => setOverlay('checkout')}
                showUpdateProposal={
                  message.role === 'bot' &&
                  pendingUpdate?.messageId === message.id &&
                  pendingUpdate.ops.length > 0
                }
                onUpdateLabel={
                  pendingUpdate
                    ? pendingUpdate.ops.map((op) => describeBasketUpdate(op, basket)).join(' ')
                    : ''
                }
                onConfirmUpdate={handleConfirmPendingUpdate}
                onCancelUpdate={handleCancelPendingUpdate}
              />
            );
          })}
          {sending ? (
            <div className="flex animate-fade-in justify-start">
              <div className="flex max-w-[92%] items-center gap-2 rounded-2xl bg-white px-4 py-3 text-sm leading-relaxed text-ink shadow-soft ring-1 ring-cream-200 sm:max-w-[80%]">
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-olive-600" />
                <TypingMessage text={messages.length === 0 ? 'Your AI menu assistant is getting ready' : 'Finding something delicious for you'} />
              </div>
            </div>
          ) : null}
        </div>
      </main>

      <div className="relative z-10 shrink-0 pb-[env(safe-area-inset-bottom)]">
        <div className="mx-auto max-w-3xl px-5 py-2.5 sm:py-3">
          {sendError ? (
            <Notice tone="error" className="mb-3">
              {sendError}
            </Notice>
          ) : null}
          {creditRetry ? (
            <div
              className="fixed inset-0 z-50 flex items-end justify-center sm:items-center animate-fade-in"
              role="dialog"
              aria-modal="true"
              aria-label="Something went wrong"
            >
              <div className="absolute inset-0 cursor-default bg-ink/45 backdrop-blur-[2px]" />
              <div className="relative flex w-full flex-col gap-4 rounded-t-3xl bg-cream-50 p-6 shadow-lift sm:max-w-sm sm:rounded-3xl">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-error-50 text-error-600">
                    <AlertTriangle className="h-5 w-5" />
                  </span>
                  <h2 className="font-display text-lg font-semibold tracking-tight text-ink">
                    Oops! Something went wrong.
                  </h2>
                </div>
                <p className="text-sm leading-relaxed text-ink-soft">
                  Our AI assistant is temporarily unavailable. We&apos;ll be back soon!
                </p>
                <Button
                  variant="primary"
                  onClick={() => {
                    const retry = creditRetry;
                    setCreditRetry(null);
                    retry();
                  }}
                  disabled={sending}
                >
                  {sending ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Trying…
                    </>
                  ) : (
                    'Try Again'
                  )}
                </Button>
              </div>
            </div>
          ) : null}
          {suggestions.length > 0 && !sending ? (
            <div className="mb-3 flex flex-wrap gap-2">
                {suggestions.map((text, index) => {
                  const isPrimary = index === 0;
                  return (
                    <button
                      key={text}
                      type="button"
                      onClick={() => void send(text)}
                      disabled={sending}
                      style={
                        isPrimary
                          ? { backgroundColor: '#EB7C10', color: '#FFFFFF' }
                          : { backgroundColor: '#FFF0DF', color: '#A94B0B', border: '1px solid #EB7C10' }
                      }
                      className="group flex animate-bubble-pulse items-center gap-1.5 rounded-full px-3.5 py-2 text-sm font-bold shadow-soft transition-transform duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-olive-500 active:scale-95"
                    >
                      <Sparkles className="h-3.5 w-3.5 shrink-0 text-white/90" />
                      <span className="max-w-[20rem] leading-snug line-clamp-2">{text}</span>
                    </button>
                  );
                })}
              </div>
          ) : null}
          <form
            className="flex items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="Ask about a dish, ingredient, or allergy…"
              style={{
                borderRadius: '999px',
                backgroundColor: 'rgba(255, 255, 255, 0.95)',
                border: '1px solid #E5DED3',
                color: '#292929',
              }}
              className="flex-1 px-5 py-2.5 text-base shadow-soft transition-all duration-200 placeholder:text-[#858585] focus:outline-none focus:ring-2 focus:ring-olive-500"
            />
            <button
              type="submit"
              disabled={sending || !input.trim() || !language}
              aria-label="Send"
              className="flex h-[46px] w-[46px] shrink-0 items-center justify-center text-white shadow-soft transition-all duration-200 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              style={{
                backgroundColor: '#78866B',
                borderRadius: '20px',
              }}
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        </div>
      </div>

      {/* Overlays */}
      {showWelcome && view?.resourceType && (view.resourceType === 'department' || view.resourceType === 'event') ? (
        <WelcomeScreen
          resourceType={view.resourceType}
          resourceName={view.name}
          introduction=""
          images={welcomeImages}
          onContinue={() => {
            setShowWelcome(false);
            setShowSelector(true);
          }}
        />
      ) : null}

      {showSelector ? <LanguageSelector onSelect={handleLanguageSelect} /> : null}

      {overlay === 'combos' ? (
        <ComboListPanel
          combos={combos}
          currency={view.currency}
          onClose={() => setOverlay(null)}
          onSelect={(combo) => {
            setOverlay(null);
            setSelectedCombo(combo);
          }}
        />
      ) : null}

      {selectedCombo ? (
        <ComboDetailPanel
          combo={selectedCombo}
          currency={view.currency}
          onClose={() => setSelectedCombo(null)}
          onAddToBasket={(submission) => handleAddComboToBasket(selectedCombo, submission)}
        />
      ) : null}

      {selected ? (
        <ItemDetailPanel
          dish={selected}
          currency={view.currency}
          addOns={addOns}
          onClose={() => setSelected(null)}
          onAddToBasket={handleAddToBasket}
        />
      ) : null}

      {overlay === 'basket' ? (
        <BasketPanel
          items={basket}
          restaurantName={view.name}
          resourceName={view.resourceId ? view.name : ''}
          currency={view.currency}
          onClose={() => setOverlay(null)}
          onCheckout={() => { if (!checkoutBlocked) setOverlay('checkout'); }}
          checkoutBlocked={checkoutBlocked}
          checkoutBlockedMessage={
            scheduleClosed
              ? `We're closed for today. See you at ${scheduleOpeningLabel ?? 'our next opening time'}.`
              : undefined
          }
          servingOptionsByDish={basketServingOptions}
          onUpdateQuantity={handleUpdateBasketQuantity}
          onRemove={handleRemoveFromBasket}
          onChangeServingSize={handleChangeServingSize}
          onEditItem={setEditingItem}
          canEditItem={canEditBasketItem}
        />
      ) : null}

      {editingItem && editingDish ? (
        <ItemDetailPanel
          dish={editingDish}
          currency={view.currency}
          addOns={addOns}
          onClose={() => setEditingItem(null)}
          editing={{
            initial: {
              servingOption: editingDish.servingOptions?.find((o) => o.id === editingItem.servingOptionId) ?? null,
              variant: editingDish.variants.find((v) => v.id === editingItem.variantId) ?? null,
              quantity: editingItem.quantity,
              removedIngredientIds: editingItem.removedIngredientIds ?? [],
              removedIngredientLabels: editingItem.removedIngredientLabels ?? [],
              additionalRequest: editingItem.additionalRequest ?? '',
              addOns: editingItem.addOns ?? [],
            },
            onUpdate: (selection) => handleUpdateBasketLine(editingItem, selection),
          }}
        />
      ) : null}

      {overlay === 'checkout' ? (
        <CheckoutView
          items={basket}
          restaurantName={view.name}
          restaurantId={view.restaurantId}
          resourceName={view.resourceId ? view.name : ''}
          resourceId={view.resourceId}
          resourceType={view.resourceType}
          currency={view.currency}
          tableServiceEnabled={view.tableServiceEnabled}
          tableServiceCharge={view.tableServiceCharge}
          roomServiceEnabled={view.roomServiceEnabled}
          roomServiceCharge={view.roomServiceCharge}
          onBack={() => setOverlay('basket')}
          onConfirmed={handleCheckoutConfirmed}
        />
      ) : null}

      {overlay === 'confirmation' && confirmedOrder ? (
        <OrderConfirmation
          order={confirmedOrder}
          onClose={() => {
            setOverlay(null);
            setConfirmedOrder(null);
            if (!resetAfterConfirmRef.current) {
              resetAfterConfirmRef.current = true;
              handleResetChat();
            }
          }}
        />
      ) : null}
    </div>
  );
}

const CARD_REVEAL_DELAY_MS = 250;
const TEXT_REVEAL_INTERVAL_MS = 20;
const TEXT_REVEAL_CHARS_PER_TICK = 2;

function TypingDots() {
  return (
    <span className="inline-flex" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="inline-block animate-typing-dot"
          style={{ animationDelay: `${i * 0.3}s` }}
        >
          .
        </span>
      ))}
    </span>
  );
}

function TypingMessage({ text }: { text: string }) {
  return <span className="italic text-ink-muted">{text}<TypingDots /></span>;
}

/**
 * Describes a held set/switch operation in the guest's language, e.g.
 * "Change Cappuccino from 180 ml to 250 ml?" — the proposal card's text.
 */
function describeBasketUpdate(op: ChatBasketOp, basket: BasketItem[]): string {
  const name = op.dishName || 'your item';
  const current = basket.find((item) => item.dishId === op.dishId);
  const parts: string[] = [];
  if (op.servingLabel && op.servingLabel !== current?.servingLabel) {
    parts.push(`size to ${op.servingLabel}`);
  }
  if (op.variantName && op.variantName !== current?.variantName) {
    parts.push(`${parts.length ? 'variant' : 'option'} to ${op.variantName}`);
  }
  if (op.quantity != null && current && op.quantity !== current.quantity) {
    parts.push(`quantity to ${op.quantity}`);
  }
  if (parts.length === 0) return `Update ${name} in your basket?`;
  return `Change ${parts.map((p) => p).join(' and ')} of ${name}?`;
}

function MessageBubble({
  message,
  currency,
  onOpen,
  onOpenCombo,
  animateText,
  onPresentationComplete,
  showCheckoutButton,
  onGoToCheckout,
  showUpdateProposal,
  onUpdateLabel,
  onConfirmUpdate,
  onCancelUpdate,
}: {
  message: ChatMessage;
  currency: string;
  onOpen: (dish: Dish) => void;
  onOpenCombo: (combo: VisitorCombo) => void;
  animateText: boolean;
  onPresentationComplete: (id: string) => void;
  showCheckoutButton?: boolean;
  onGoToCheckout?: () => void;
  showUpdateProposal?: boolean;
  onUpdateLabel?: string;
  onConfirmUpdate?: () => void;
  onCancelUpdate?: () => void;
}) {
  const isVisitor = message.role === 'visitor';
  const [displayedText, setDisplayedText] = useState(animateText ? '' : message.text);
  const [textComplete, setTextComplete] = useState(!animateText);
  const [revealed, setRevealed] = useState(0);
  const timersRef = useRef<number[]>([]);
  const completionNotifiedRef = useRef(false);
  const completionCallbackRef = useRef(onPresentationComplete);
  completionCallbackRef.current = onPresentationComplete;

  useEffect(() => {
    if (!animateText) {
      setDisplayedText(message.text);
      setTextComplete(true);
      return;
    }

    setDisplayedText('');
    setTextComplete(false);
    let cursor = 0;
    const timer = window.setInterval(() => {
      cursor = Math.min(cursor + TEXT_REVEAL_CHARS_PER_TICK, message.text.length);
      setDisplayedText(message.text.slice(0, cursor));
      if (cursor >= message.text.length) {
        window.clearInterval(timer);
        setTextComplete(true);
      }
    }, TEXT_REVEAL_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [animateText, message.id, message.text]);

  useEffect(() => {
    timersRef.current.forEach((t) => window.clearTimeout(t));
    timersRef.current = [];
    const total = message.dishes.length + (message.combos ?? []).length;

    if (animateText && !textComplete) {
      setRevealed(0);
      return;
    }

    const notifyComplete = () => {
      if (animateText && !completionNotifiedRef.current) {
        completionNotifiedRef.current = true;
        completionCallbackRef.current(message.id);
      }
    };

    if (total <= 1) {
      setRevealed(total);
      if (animateText) {
        const timer = window.setTimeout(notifyComplete, 0);
        timersRef.current.push(timer);
      }
      return () => {
        timersRef.current.forEach((t) => window.clearTimeout(t));
        timersRef.current = [];
      };
    }

    setRevealed(1);
    for (let i = 1; i < total; i++) {
      const t = window.setTimeout(() => {
        setRevealed(i + 1);
        timersRef.current = timersRef.current.filter((x) => x !== t);
        if (i === total - 1) notifyComplete();
      }, i * CARD_REVEAL_DELAY_MS);
      timersRef.current.push(t);
    }
    return () => {
      timersRef.current.forEach((t) => window.clearTimeout(t));
      timersRef.current = [];
    };
  }, [animateText, message.id, message.dishes.length, message.combos?.length, textComplete]);

  // Cards are grouped by their saved menu section, then by category within
  // each section (canonical order), preserving the order the backend returned
  // inside each category. Headings render only when their group has cards.
  const sectionHeadings = message.sectionHeadings ?? null;
  const combos = message.combos ?? [];
  type CategoryGroup = { key: string; label: string; start: number; dishes: typeof message.dishes };
  const sections: { key: string; label: string; start: number; categories: CategoryGroup[] }[] = [];
  let cardIndex = 0;
  let comboStart = cardIndex;
  for (const section of ['food', 'drinks', 'add_on'] as const) {
    const sectionDishes = message.dishes.filter((dish) => (dish.section ?? 'food') === section);
    if (sectionDishes.length === 0) continue;
    const categoryGroups: CategoryGroup[] = categoriesForSection(section)
      .map((category) => ({
        key: category.value,
        label: category.label,
        start: 0,
        dishes: sectionDishes.filter((dish) => dish.category === category.value),
      }))
      .filter((group) => group.dishes.length > 0);
    const known = new Set(categoryGroups.map((group) => group.key));
    const other = sectionDishes.filter((dish) => !known.has(dish.category ?? ''));
    if (other.length > 0) categoryGroups.push({ key: 'other', label: 'Other', start: 0, dishes: other });
    for (const group of categoryGroups) {
      group.start = cardIndex;
      cardIndex += group.dishes.length;
    }
    sections.push({
      key: section,
      label: sectionHeadings?.[section] || sectionLabel(section),
      start: categoryGroups[0]?.start ?? 0,
      categories: categoryGroups,
    });
  }
  if (combos.length > 0) {
    comboStart = cardIndex;
  }

  return (
    <div className={cn('flex animate-fade-in', isVisitor ? 'justify-end' : 'justify-start')}>
      <div className={cn('min-w-0 max-w-[92%] space-y-3 sm:max-w-[80%]')}>
        <div
          className="relative"
          style={{
            filter:
              'drop-shadow(0 1px 2px rgba(28, 25, 23, 0.05)) drop-shadow(0 10px 18px rgba(28, 25, 23, 0.12))',
          }}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 22 20"
            className={cn(
              'pointer-events-none absolute -bottom-[8px] h-[20px] w-[22px]',
              isVisitor ? 'right-[-2px] scale-x-[-1]' : 'left-[-2px]'
            )}
          >
            <path
              d="M2 0 L2 14.5 C1.8 16.8 1.2 17.8 0.6 18.4 C4.6 19.5 11.6 12 14.6 12 L2 12 Z"
              fill={isVisitor ? '#3F4F3A' : '#F6F1EA'}
            />
          </svg>
          <div
            className={cn(
              'rounded-[22px] px-4 py-2.5 text-sm leading-snug break-words',
              isVisitor
                ? 'rounded-br-none bg-[#3F4F3A] text-white'
                : 'rounded-bl-none bg-[#F6F1EA] text-[#1C1917]'
            )}
          >
            {isVisitor ? message.text : <AssistantMarkdown text={displayedText} />}
          </div>
        </div>
        {sections.length > 0 || combos.length > 0 ? (
          <div className="space-y-2.5">
            {sections.map((section) => {
              if (section.start >= revealed) return null;
              return (
                <div key={`section-${section.key}`} className="space-y-2.5">
                  <CardSectionHeading label={section.label} />
                  {section.categories.map((category) => {
                    if (category.start >= revealed) return null;
                    return (
                      <div key={`category-${section.key}-${category.key}`} className="space-y-2">
                        <p className="inline-flex w-fit rounded-full bg-white px-2.5 py-1 shadow-sm text-[0.6875rem] font-semibold uppercase tracking-wide text-[#1C1917]/45">
                          {category.label}
                        </p>
                        {category.dishes
                          .slice(0, revealed - category.start)
                          .map((dish) => (
                            <DishResult
                              key={`dish-${dish.id}`}
                              dish={dish}
                              currency={currency}
                              onOpen={() => onOpen(dish)}
                            />
                          ))}
                      </div>
                    );
                  })}
                </div>
              );
            })}
            {combos.length > 0 && comboStart < revealed ? (
              <div className="space-y-2.5">
                <CardSectionHeading label={sectionHeadings?.combos || 'Combos'} />
                {combos
                  .slice(0, revealed - comboStart)
                  .map((combo) => (
                    <ComboResult
                      key={`combo-${combo.id}`}
                      combo={combo}
                      currency={currency}
                      onOpen={() => onOpenCombo(combo)}
                    />
                  ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {showCheckoutButton && onGoToCheckout ? (
          <button
            type="button"
            onClick={onGoToCheckout}
            className="flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-bold shadow-soft transition-all duration-200 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-olive-500 active:scale-[0.98]"
            style={{ backgroundColor: '#EB7C10', color: '#FFFFFF' }}
          >
            <ShoppingBasket className="h-4 w-4" />
            Go to checkout
          </button>
        ) : null}
        {showUpdateProposal ? (
          <div className="space-y-2 rounded-2xl bg-white p-3 shadow-soft ring-1 ring-cream-200">
            <p className="text-sm font-semibold leading-snug text-ink">
              {onUpdateLabel || 'Update this item in your basket?'}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onConfirmUpdate}
                className="flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold shadow-soft transition-all duration-200 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-olive-500 active:scale-[0.98]"
                style={{ backgroundColor: '#EB7C10', color: '#FFFFFF' }}
              >
                <Check className="h-4 w-4" />
                Yes, update
              </button>
              <button
                type="button"
                onClick={onCancelUpdate}
                className="flex flex-1 items-center justify-center rounded-xl bg-cream-100 px-4 py-2.5 text-sm font-bold text-ink-soft ring-1 ring-cream-200 transition-all duration-200 hover:bg-cream-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-olive-500 active:scale-[0.98]"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function CardSectionHeading({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2" role="presentation">
      <span className="h-px flex-1 bg-white/80" />
      <span
        className="rounded-full px-4 py-2 text-[0.8125rem] font-bold shadow-soft"
        style={{ backgroundColor: '#EB7C10', color: '#FFFFFF' }}
      >
        {label}
      </span>
      <span className="h-px flex-1 bg-white/80" />
    </div>
  );
}

function DishResult({ dish, currency, onOpen }: { dish: Dish; currency: string; onOpen: () => void }) {
  const cur = normalizeCurrency(currency);
  const activeOptions = (dish.servingOptions ?? []).filter((o) => o.isActive !== false);
  const hasMultiplePrices = activeOptions.length > 1;
  return (
    <ChatCardButton
      name={dish.name}
      description={dish.description}
      imageUrl={dish.imageUrl}
      allergy={dish.allergy}
      price={dish.price && !hasMultiplePrices ? formatPriceInput(dish.price, cur) : null}
      priceOptions={hasMultiplePrices ? activeOptions.map((o) => formatPriceInput(o.price, cur)) : []}
      showTapHint
      ariaLabel={`View details for ${dish.name || 'this item'}`}
      onOpen={onOpen}
    />
  );
}

function ComboResult({ combo, currency, onOpen }: { combo: VisitorCombo; currency: string; onOpen: () => void }) {
  const cur = normalizeCurrency(currency);
  return (
    <ChatCardButton
      name={combo.name}
      description={combo.description}
      imageUrl={combo.imageUrl}
      badge="Combo"
      price={combo.price ? formatPriceInput(combo.price, cur) : null}
      priceOptions={[]}
      ariaLabel={`Build combo ${combo.name || ''}`.trim()}
      onOpen={onOpen}
    />
  );
}
