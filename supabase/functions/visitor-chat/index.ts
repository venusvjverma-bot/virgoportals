import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { listCombosForScope, type ResourceScope } from './combos.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
};

/**
 * Upper bound on cards in one reply. A menu that lists food and drinks together
 * is far longer than a food-only list, so the cap is set high enough that a
 * genuine "show me the whole menu" returns everything rather than a truncated
 * slice of it.
 */
const MAX_CARDS = 100;
const MAX_HISTORY_MESSAGES = 12;
const MAX_HISTORY_CHARS = 2000;
const MAX_MESSAGE_CHARS = 1000;
const MAX_HISTORY_ENTRIES = 40;

/**
 * Server-enforced abuse limits for the public chat. The counters live in the
 * database (via the `consume_rate_limit` function), not in memory, because edge
 * function instances do not share memory and a client-supplied counter cannot be
 * trusted. Both limits are checked before any provider call is made.
 */
const IP_WINDOW_SECONDS = 60;
const IP_MAX_PER_WINDOW = 20;
const RESTAURANT_WINDOW_SECONDS = 60;
const RESTAURANT_MAX_PER_WINDOW = 120;

const SUPPORTED_LANGUAGES = new Set([
  'English', 'Svenska', '中文', 'हिन्दी', 'العربية',
  'Español', 'Français', 'Deutsch', 'Italiano', 'Português',
  'Polski', 'Suomi', 'Türkçe', '日本語', 'Русский',
]);

// English name for each supported native label, so the language rule can
// name the guest's language both ways and leave no room for doubt.
const LANGUAGE_ENGLISH_NAMES: Record<string, string> = {
  English: 'English',
  Svenska: 'Swedish',
  '中文': 'Chinese',
  'हिन्दी': 'Hindi',
  'العربية': 'Arabic',
  'Español': 'Spanish',
  'Français': 'French',
  Deutsch: 'German',
  Italiano: 'Italian',
  'Português': 'Portuguese',
  Polski: 'Polish',
  Suomi: 'Finnish',
  'Türkçe': 'Turkish',
  '日本語': 'Japanese',
  'Русский': 'Russian',
};

// For languages not written in Latin letters, name the script explicitly:
// a weaker model otherwise drifts back to a Latin-script language.
const LANGUAGE_SCRIPT_NOTES: Record<string, string> = {
  '中文': 'Write in Simplified Chinese characters (中文). ',
  'हिन्दी': 'Write in Devanagari script (हिन्दी). ',
  'العربية': 'Write in Arabic script (العربية), right to left. ',
  '日本語': 'Write in Japanese script (日本語). ',
  'Русский': 'Write in Cyrillic script (Русский). ',
};

interface ModelConfig {
  provider?: string;
  apiKey?: string;
  model?: string;
  endpoint?: string;
  reasoningEnabled?: boolean | null;
  temperature?: number | string | null;
  maxOutputTokens?: number | null;
}

interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  description: string;
  ingredients: string;
  allergy: string;
  price: string;
  image_url: string | null;
  category?: string | null;
  section?: string | null;
  serving?: string | null;
  abv?: string | null;
  available?: boolean | null;
}

const SECTION_LABELS: Record<string, string> = {
  food: 'Food',
  drinks: 'Drinks',
  add_on: 'Add-on',
};

const CATEGORY_LABELS: Record<string, string> = {
  starters_appetizers: 'Starters / Appetizers',
  main_courses: 'Main Courses',
  soups: 'Soups',
  salads: 'Salads',
  sides: 'Sides',
  desserts: 'Desserts',
  kids_menu: "Kids' Menu",
  specials: 'Specials',
  coffee_tea: 'Coffee & Tea',
  soft_drinks_water: 'Soft Drinks & Water',
  juices: 'Juices',
  mocktails: 'Mocktails',
  cocktails: 'Cocktails',
  beer_cider: 'Beer & Cider',
  wine: 'Wine',
  spirits_shots: 'Spirits & Shots',
  non_alcoholic_beer: 'Non-alcoholic Beer',
};

function sectionLabel(section: string | null | undefined): string {
  return SECTION_LABELS[(section ?? '').toLowerCase()] ?? SECTION_LABELS.food;
}

function categoryLabel(category: string | null | undefined): string {
  return CATEGORY_LABELS[(category ?? '').toLowerCase()] ?? CATEGORY_LABELS.main_courses;
}

interface HistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function providerHeaders(provider: string, apiKey: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (provider.toLowerCase().includes('azure')) {
    headers['api-key'] = apiKey;
  } else {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }
  return headers;
}

interface ServingOptionRow {
  id: string;
  dish_id: string;
  label: string;
  price: string;
  sort_order: number;
  is_active: boolean;
}

interface RemovableIngredientRow {
  id: string;
  dish_id: string;
  label: string;
  sort_order: number;
  is_active: boolean;
}

interface VariantRow {
  id: string;
  dish_id: string;
  name: string;
  additional_price: string;
  sort_order: number;
  is_active: boolean;
}

interface BasketAddOnInput {
  name: string;
  price: string;
}

interface BasketComboSelectionInput {
  groupId: string;
  dishId: string;
  dishName: string;
  servingOptionId?: string | null;
  servingLabel?: string | null;
  upgradeMinor: number;
}

interface BasketItemInput {
  dishId?: string;
  name: string;
  price: string;
  quantity: number;
  section?: string | null;
  servingLabel?: string | null;
  variantName?: string | null;
  variantAdditionalPrice?: string | null;
  addOns?: BasketAddOnInput[];
  removedIngredientLabels?: string[];
  additionalRequest?: string | null;
  comboSelections?: BasketComboSelectionInput[];
}

interface ResourceRow {
  resource_name: string;
  resource_type: string;
  open_time: string | null;
  close_time: string | null;
  start_date: string | null;
  end_date: string | null;
  start_time: string | null;
  end_time: string | null;
  restaurant_name: string;
  city: string | null;
  welcome: string | null;
  timezone: string | null;
}

/**
 * Formats department/event metadata into a context block so the LLM can answer
 * questions about the resource name, opening hours, event dates, and timezone.
 * Returns an empty string when no resource is scoped.
 */
function buildResourceContext(row: ResourceRow | null): string {
  if (!row) return '';
  const lines: string[] = [];
  const resourceType = row.resource_type === 'event' ? 'Event' : 'Department';
  lines.push(`You are assisting guests at the following ${resourceType.toLowerCase()}:`);
  lines.push(`${resourceType} name: ${row.resource_name}`);
  lines.push(`Restaurant: ${row.restaurant_name}`);
  if (row.city) lines.push(`City: ${row.city}`);
  const tz = row.timezone || 'Europe/Stockholm';
  lines.push(`Timezone: ${tz}`);
  if (row.resource_type === 'department') {
    const open = row.open_time;
    const close = row.close_time;
    if (open && close) {
      lines.push(`Opening hours: ${open} – ${close} (${tz})`);
    } else {
      lines.push('Opening hours: Always open');
    }
  } else if (row.resource_type === 'event') {
    const dateRange = row.start_date && row.end_date
      ? `${row.start_date}${row.start_date !== row.end_date ? ' – ' + row.end_date : ''}`
      : (row.start_date || row.end_date || '');
    if (dateRange) lines.push(`Dates: ${dateRange}`);
    const timeRange = row.start_time && row.end_time
      ? `${row.start_time} – ${row.end_time}`
      : (row.start_time || row.end_time || '');
    if (timeRange) lines.push(`Times: ${timeRange} (${tz})`);
  }
  lines.push('Answer questions about opening hours, dates, times, and the department/event name using the information above. If hours are listed as "Always open", tell the guest the department is always open.');
  return lines.join('\n');
}

/**
 * The visitor UI reads `imageUrl`, but the dishes table column is `image_url`,
 * so the row is mapped to the shape the UI expects before it is returned.
 */
function toCard(
  dish: DishRow,
  servingOptions: ServingOptionRow[] = [],
  removableIngredients: RemovableIngredientRow[] = [],
  variants: VariantRow[] = [],
  currency = 'SEK'
) {
  return {
    id: dish.id,
    name: dish.name,
    section: dish.section ?? 'food',
    category: dish.category ?? 'main_courses',
    description: dish.description,
    ingredients: dish.ingredients,
    allergy: dish.allergy,
    price: dish.price,
    imageUrl: dish.image_url,
    serving: dish.serving ?? '',
    abv: dish.abv ?? '',
    available: dish.available !== false,
    restaurantId: dish.restaurant_id,
    currency,
    servingOptions: servingOptions
      .filter((o) => o.is_active)
      .map((o) => ({ id: o.id, dishId: o.dish_id, label: o.label, price: o.price, sortOrder: o.sort_order, isActive: o.is_active })),
    removableIngredients: removableIngredients
      .filter((i) => i.is_active)
      .map((i) => ({ id: i.id, dishId: i.dish_id, label: i.label, sortOrder: i.sort_order, isActive: i.is_active })),
    variants: variants
      .filter((v) => v.is_active)
      .map((v) => ({ id: v.id, dishId: v.dish_id, name: v.name, additionalPrice: v.additional_price, sortOrder: v.sort_order, isActive: v.is_active })),
  };
}

/**
 * Parses a price text like "120 SEK", "150,00 kr", "$15.50", "95.00" into
 * integer minor units. Returns null if no number can be extracted.
 */
function parsePriceMinor(priceText: string): number | null {
  if (!priceText || typeof priceText !== 'string') return null;
  let s = priceText.trim().replace(/[^0-9.,]/g, '');
  if (!s) return null;
  const commaIdx = s.lastIndexOf(',');
  const dotIdx = s.lastIndexOf('.');
  if (commaIdx > dotIdx) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (dotIdx >= 0 && commaIdx >= 0 && commaIdx < dotIdx) {
    s = s.replace(/,/g, '');
  } else if (commaIdx >= 0 && dotIdx < 0) {
    const after = s.length - commaIdx - 1;
    if (after <= 2) s = s.replace(',', '.');
    else s = s.replace(/,/g, '');
  }
  const num = parseFloat(s);
  if (isNaN(num) || num < 0) return null;
  return Math.round(num * 100);
}

/**
 * Formats the visitor's current basket into a context block so the LLM can
 * answer questions about what the guest has already added. Prices are parsed
 * into minor units and rendered with the restaurant's currency. Returns an
 * empty string when the basket is empty.
 */
function buildBasketContext(items: BasketItemInput[], currency = 'SEK'): string {
  const valid = Array.isArray(items)
    ? items.filter(
        (i) => i && typeof i.name === 'string' && Number.isInteger(i.quantity) && i.quantity > 0
      ).slice(0, 50)
    : [];
  if (valid.length === 0) return '';

  const lines: string[] = ['--- VISITOR BASKET ---', 'The guest has already added these items:'];
  let totalMinor = 0;
  for (const item of valid) {
    const priceMinor = parsePriceMinor(item.price);
    const safePrice = priceMinor ?? 0;
    totalMinor += safePrice * item.quantity;
    const serving = item.servingLabel ? ` (${item.servingLabel})` : '';
    const lineTotal = formatMinorUnits(safePrice * item.quantity, currency);
    const unitPrice = formatMinorUnits(safePrice, currency);
    lines.push(`- ${item.name}${serving}: ${item.quantity} x ${unitPrice} = ${lineTotal}`);

    const variantName = typeof item.variantName === 'string' ? item.variantName.trim() : '';
    if (variantName) {
      const variantPrice = parsePriceMinor(item.variantAdditionalPrice ?? '');
      const priceSuffix = variantPrice && variantPrice > 0
        ? ` (+${formatMinorUnits(variantPrice, currency)})`
        : '';
      lines.push(`  Selected variant: ${variantName}${priceSuffix}`);
    }

    const addOnGroups = new Map<string, { name: string; count: number; totalMinor: number }>();
    for (const addOn of Array.isArray(item.addOns) ? item.addOns : []) {
      if (!addOn || typeof addOn.name !== 'string' || typeof addOn.price !== 'string') continue;
      const name = addOn.name.trim();
      if (!name) continue;
      const group = addOnGroups.get(name) ?? { name, count: 0, totalMinor: 0 };
      group.count += 1;
      group.totalMinor += parsePriceMinor(addOn.price) ?? 0;
      addOnGroups.set(name, group);
    }
    for (const addOn of addOnGroups.values()) {
      const count = addOn.count > 1 ? `${addOn.count} x ` : '';
      lines.push(`  Add-on: + ${count}${addOn.name} (${formatMinorUnits(addOn.totalMinor, currency)})`);
    }

    for (const label of Array.isArray(item.removedIngredientLabels) ? item.removedIngredientLabels : []) {
      if (typeof label === 'string' && label.trim()) lines.push(`  Removed ingredient: No ${label.trim()}`);
    }

    const request = typeof item.additionalRequest === 'string' ? item.additionalRequest.trim() : '';
    if (request) lines.push(`  Additional request: ${request}`);

    const selections = Array.isArray(item.comboSelections) ? item.comboSelections : [];
    if (selections.length > 0) {
      lines.push('  Combo selections:');
      for (const selection of selections) {
        if (!selection || typeof selection.dishName !== 'string' || !selection.dishName.trim()) continue;
        const servingText = selection.servingLabel ? ` (${selection.servingLabel})` : '';
        const upgradeText = selection.upgradeMinor > 0
          ? ` (+${formatMinorUnits(selection.upgradeMinor, currency)})`
          : '';
        lines.push(`    - ${selection.dishName.trim()}${servingText}${upgradeText}`);
      }
    }
  }
  lines.push(`Basket total: ${formatMinorUnits(totalMinor, currency)}`);
  lines.push('Use this information if the guest asks about their basket, total, or what they have ordered.');
  return lines.join('\n');
}

function formatMinorUnits(minor: number, currency: string): string {
  const localeMap: Record<string, string> = {
    SEK: 'sv-SE', NOK: 'nb-NO', DKK: 'da-DK', EUR: 'de-DE', USD: 'en-US',
    GBP: 'en-GB', INR: 'en-IN', CHF: 'de-CH', CAD: 'en-CA', AUD: 'en-AU',
  };
  const code = currency && localeMap[currency] ? currency : 'SEK';
  const locale = localeMap[code] ?? 'en-US';
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${code}`;
  }
}

/**
 * Builds the trusted restaurant-local date/time block. Calculated server-side
 * from the restaurant's saved IANA timezone on every request, never from the
 * visitor's device or the model's own clock. Returns an empty string when the
 * timezone is invalid so a bad saved value cannot break the chat.
 */
function buildRestaurantTimeContext(timezone: string): string {
  const tz = timezone || 'Europe/Stockholm';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      weekday: 'long',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date());
    const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
    const date = `${get('year')}-${get('month')}-${get('day')}`;
    const time = `${get('hour')}:${get('minute')}`;
    const weekday = get('weekday');
    return [
      '--- RESTAURANT LOCAL TIME (system-generated, trusted) ---',
      `Restaurant timezone: ${tz}`,
      `Current restaurant-local date: ${date} (${weekday})`,
      `Current restaurant-local time: ${time} (24-hour)`,
      'This block is generated by the system at the moment of this request and is always correct.',
      'Use it for any question about the current time, date, meal periods, or time-sensitive opening and closing information.',
      'Never rely on your own internal clock, the visitor\u2019s location, or timestamps in the conversation for the restaurant\u2019s current local time.',
    ].join('\n');
  } catch {
    return '';
  }
}

function buildMenuContext(
  dishes: DishRow[],
  optionsByDish: Map<string, ServingOptionRow[]>,
  variantsByDish: Map<string, VariantRow[]>,
  ingredientsByDish: Map<string, RemovableIngredientRow[]>,
  currency = 'SEK'
): string {
  if (dishes.length === 0) return 'This restaurant has not saved any dishes yet.';
  const header = `All prices are in ${currency}.`;
  return header + '\n\n' + dishes
    .map((dish) => {
      const lines = [
        `Item: ${dish.name}`,
        `Section: ${sectionLabel(dish.section)}`,
        `Category: ${categoryLabel(dish.category)}`,
      ];
      const opts = (optionsByDish.get(dish.id) ?? []).filter((o) => o.is_active);
      if (opts.length > 0) {
        lines.push('Serving options (size):');
        for (const opt of opts) {
          lines.push(`  - ${opt.label}: ${opt.price}`);
        }
      } else if (dish.price) {
        lines.push(`Price: ${dish.price}`);
      }
      const variants = (variantsByDish.get(dish.id) ?? []).filter((variant) => variant.is_active);
      if (variants.length > 0) {
        lines.push('Available variants (product customizations, separate from serving size):');
        for (const variant of variants) {
          const extra = variant.additional_price && parsePriceMinor(variant.additional_price) !== null
            ? ` (+${variant.additional_price})`
            : '';
          lines.push(`  - ${variant.name}${extra}`);
        }
      }
      const removable = (ingredientsByDish.get(dish.id) ?? []).filter((ingredient) => ingredient.is_active);
      if (removable.length > 0) {
        lines.push(`Removable ingredients (guest may ask to leave out): ${removable.map((ingredient) => ingredient.label).join(', ')}`);
      }
      if (dish.description) lines.push(`Description: ${dish.description}`);
      if (dish.ingredients) lines.push(`Ingredients: ${dish.ingredients}`);
      if (dish.allergy) lines.push(`Allergy: ${dish.allergy}`);
      return lines.join('\n');
    })
    .join('\n\n');
}

type ChatCombo = Awaited<ReturnType<typeof listCombosForScope>>[number];

function buildComboContext(combos: ChatCombo[], currency: string): string {
  if (combos.length === 0) return '';
  const header =
    '--- AVAILABLE COMBOS ---\n' +
    `A combo is a set menu. Its price is in ${currency}. For each step the guest chooses the listed number of dishes from the named section and category.`;
  const blocks = combos.map((combo) => {
    const lines = [`Combo: ${combo.name}`, `Price: ${combo.price}`];
    if (combo.description) lines.push(`Description: ${combo.description}`);
    for (const group of combo.groups) {
      const names = group.dishes.map((dish) => dish.name).join(', ') || 'no dishes available';
      lines.push(`Choose ${group.requiredCount} from ${sectionLabel(group.section)} / ${categoryLabel(group.category)}: ${names}`);
    }
    return lines.join('\n');
  });
  return [header, ...blocks].join('\n\n');
}

function resolveComboDirective(directive: string, combos: ChatCombo[]): ChatCombo[] {
  const value = directive.trim().replace(/^\[|\]$/g, '').trim();
  if (!value || /^(none|no combos|nothing|-)$/i.test(value)) return [];

  const picked: ChatCombo[] = [];
  for (const raw of value.split(/[,;]+/)) {
    const wanted = raw.replace(/^\d+[.)]\s*/, '').trim().toLowerCase();
    if (!wanted || /^(none|no combos|nothing|-)$/.test(wanted)) continue;

    const exact = combos.find((combo) => combo.name.trim().toLowerCase() === wanted);
    const match = exact ?? combos.find((combo) => {
      const name = combo.name.trim().toLowerCase();
      return name.length > 2 && (name.includes(wanted) || wanted.includes(name));
    });
    if (match && !picked.includes(match)) picked.push(match);
  }
  return picked.slice(0, MAX_CARDS);
}

/**
 * Card selection is a backend decision, so the model only has to name the
 * dishes it used. Anything it names is resolved against this restaurant's own
 * saved rows before a card is returned, so a made-up or foreign name can never
 * become a card.
 */
function cardInstructions(): string {
  return (
    'CARD SELECTION\n' +
    'Finish every reply with one final line naming the dishes the guest should see as cards, ' +
    'copied exactly from the item names above:\n' +
    'CARDS: <exact item name>, <exact item name>\n' +
    'Use CARDS: ALL when the guest asks for the whole menu or everything you have. ' +
    'When the guest asks for a specific section (Drinks, Food or Add-on), name every item in that section only and do not include items from the other sections. ' +
    'Use CARDS: none when no card is useful, such as a greeting, a general question, ' +
    'or an item that is not on the menu.\n' +
    'Always include the item the guest is currently asking about, and keep the item from the ' +
    'previous turn when the guest asks a follow-up about it ("it", "that one", "the first one"). ' +
    'For a recommendation, name only the alternatives you actually suggest. ' +
    'When the guest asks about a section or category, use the Section and Category ' +
    'labels in the menu context. For cocktails, beer, wine, spirits, or other ' +
    'drink categories, name every saved item of that category. ' +
    'Never name an item that is not in the list above.\n' +
    'COMBO CARDS\n' +
    'Combos are listed under AVAILABLE COMBOS. When a combo fits the guest\u2019s request, ' +
    'such as a set menu, a meal deal, or a group choice, or the guest asks about combos, ' +
    'add one line naming it, copied exactly from the combo names:\n' +
    'COMBOS: <exact combo name>, <exact combo name>\n' +
    'Use COMBOS: none when no combo fits. Never invent a combo or a combo price.\n\n' +
    'FOLLOWUP SELECTION\n' +
    'When an item has serving options listed, mention the available sizes and prices. ' +
    'Never invent serving sizes or prices that are not listed in the menu context.\n\n' +
    'FOLLOWUP SELECTION\n' +
    'When you list one or more dishes on the CARDS line or one or more combos on the COMBOS line, add one more final line ' +
    'with a short follow-up message for the guest:\n' +
    'FOLLOWUP: <your follow-up message>\n' +
    'Omit the FOLLOWUP line entirely when both the CARDS and COMBOS lines are none.\n\n' +
    'SECTION HEADING LABELS\n' +
    'If your reply includes CARDS, add one line translating the four fixed section ' +
    'labels below into the guest\u2019s language, in this exact order:\n' +
    'HEADINGS: <Food label>, <Drinks label>, <Add-on label>, <Combos label>\n' +
    'Translate only these four labels; do not invent new sections. Use the same ' +
    'wording a menu in the guest\u2019s language would use. Keep each label short.\n\n' +
    'SUGGESTION BUBBLES\n' +
    'Always finish with one final line containing up to two clickable ' +
    'suggestion prompts the guest might want to ask next:\n' +
    'SUGGESTIONS: <prompt>, <prompt>\n' +
    'The content, wording, and behaviour of these suggestions must follow the ' +
    'restaurant\u2019s system prompt above. Use the conversation history, the guest\u2019s ' +
    'current topic, and the VISITOR BASKET block as context, but let the system ' +
    'prompt decide what the suggestions say. Each suggestion must be a concise, ' +
    'complete, guest-readable prompt in the same language as your reply. ' +
    'Write SUGGESTIONS: none only when the system prompt indicates no further ' +
    'suggestion is appropriate.'
  );
}

/** Upper bound on BASKET operations accepted from a single model reply. */
const MAX_BASKET_OPS_PER_REPLY = 12;
const MAX_BASKET_REQUEST_CHARS = 300;
const MAX_BASKET_NOTE_CHARS = 300;

function basketInstructions(): string {
  return (
    'BASKET CHANGES\n' +
    "You can change the guest's basket. Add one line per change, using the exact saved item names from the menu above:\n" +
    'BASKET: add 2 x <exact item name> (size <exact serving label>, variant <exact variant name>, no <exact ingredient>, +<exact add-on name>, note: <short request>)\n' +
    'BASKET: set 1 x <exact item name> (size <exact serving label>)\n' +
    'BASKET: switch [2 x] <exact item name> (size <exact serving label>; from variant <current exact variant>; variant <new exact variant>)\n' +
    'BASKET: remove [2 x] <exact item name> (size <exact serving label>, variant <exact variant name>, no <exact ingredient>, +<exact add-on name>)\n' +
    'BASKET: addon <exact item name> (+<exact add-on name>)\n' +
    'BASKET: unaddon <exact item name> (+<exact add-on name>)\n' +
    'BASKET: clear\n' +
    "'add' puts items in the basket, 'set' changes the quantity of an item already in the basket, 'switch' changes an existing line to another saved variant, 'remove' takes an item out of the basket ('remove 2 x …' removes 2 units and keeps the rest; without a number the whole item goes), 'clear' empties the basket. " +
    'Use addon to attach an add-on to a dish ALREADY in the basket and unaddon to detach an add-on from a dish already in the basket — the dish itself stays. Never use remove when the guest only wants an add-on taken off a dish; remove deletes the whole dish line. ' +
    'One change per BASKET line. Only use names copied exactly from the SAVED MENU. Never use BASKET for combos — combos are chosen from their cards only. ' +
    'The VISITOR BASKET block above is the authoritative current basket — always check it before answering questions about the basket. ' +
    'EVERY basket change MUST have its own BASKET line in the same reply. A change without a BASKET line does not happen — never say you changed the basket unless you emitted the BASKET line for it. ' +
    "Use 'set' only for an item already listed in the VISITOR BASKET block. If the item is not in the basket yet, use 'add' instead. Use 'switch' when the guest wants to change an existing line to another variant; include both the current variant after 'from variant' and the requested variant after 'variant'. The backend validates the current line and changes it without adding a duplicate. " +
    'A variant is a product customization (for example, oat milk or soya milk), NOT a serving size. Serving size is a separate choice. '
    + 'Each item\u2019s "Serving options (size)" list and its "Available variants" list are different choices. When the guest asks for a variant, check that item\u2019s Available variants list only — never decide a variant is unavailable because it is missing from the serving options, and never offer a size change instead of a variant. ' +
    'For an add, when the guest requests a variant, include it in the same item\'s BASKET line as (variant <exact variant name>). ' +
    'Choose a variant only from the Available variants listed under that exact dish in SAVED MENU; never transfer a variant from another dish or invent one. ' +
    'If the requested variant is not available for that dish, do not add a different variant — explain the available choices and ask the guest what they prefer. ' +
    'If no variant is requested for an add and the item has available variants, use the first listed active variant as the default, matching the manual product flow. Do not invent a different variant in the reply. ' +
    'Only use size, variant, no and + options that are actually listed for that item. ' +
    "If the guest's request is ambiguous, ask a clarifying question in your reply instead of using a BASKET line. " +
    'After a BASKET line, do NOT claim in your reply that the basket already changed. The system verifies the real basket after your reply and shows the guest its own confirmation bubble. Keep your reply to a short acknowledgement or a helpful question without stating the change already happened.\n' +
    'You never take payments and never collect guest details (phone numbers, table or room numbers, addresses). ' +
    'Orders are placed on the checkout page, not in the chat. If a guest asks to pay, direct them there.\n\n' +
    'TASK STATUS\n' +
    'End every reply with exactly one line: TASK: complete when the guest request is fully handled, or TASK: incomplete when part of it still remains to be done after this reply (for example a second basket step, or waiting for a confirmation result). The system will call you again with the verified basket to continue an incomplete task, at most 3 times. Never repeat a step that is already done.\n\n' +
    'CHECKOUT OFFER\n' +
    'When the guest says they are ready to order, wants to pay, or wants to finish their order, add one final line:\n' +
    'CHECKOUT: yes\n' +
    'Only add it when the guest wants to move on to checkout. Omit it otherwise.'
  );
}

function suggestionsInstructions(): string {
  return (
    'SUGGESTION BUBBLES ONLY\n' +
    'Do not write a chat reply. Do not include CARDS or FOLLOWUP lines. ' +
    'Output exactly one line containing up to two clickable suggestion prompts ' +
    'the guest might want to ask next:\n' +
    'SUGGESTIONS: <prompt>, <prompt>\n' +
    'The content, wording, and behaviour of these suggestions must follow the ' +
    'restaurant\u2019s system prompt above. Use the conversation history, the guest\u2019s ' +
    'current topic, and the VISITOR BASKET block as context, but let the system ' +
    'prompt decide what the suggestions say. Each suggestion must be a concise, ' +
    'complete, guest-readable prompt in the same language as the conversation. ' +
    'Write SUGGESTIONS: none only when the system prompt indicates no further ' +
    'suggestion is appropriate.'
  );
}

function normalizeHistory(value: unknown): HistoryMessage[] {
  if (!Array.isArray(value)) return [];
  const cleaned: HistoryMessage[] = [];
  for (const entry of value.slice(0, MAX_HISTORY_ENTRIES)) {
    const record = (entry ?? {}) as Record<string, unknown>;
    const role =
      record.role === 'assistant' ? 'assistant' : record.role === 'user' ? 'user' : null;
    const content = typeof record.content === 'string' ? record.content.trim() : '';
    if (!role || !content) continue;
    cleaned.push({ role, content: content.slice(0, MAX_HISTORY_CHARS) });
  }
  return cleaned.slice(-MAX_HISTORY_MESSAGES);
}

/** Best-effort client address from the proxy headers the platform sets. */
function clientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for') ?? '';
  const first = forwarded.split(',')[0]?.trim();
  return first || req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || 'unknown';
}

/**
 * Pulls the CARDS and FOLLOWUP directive lines out of the reply and strips them
 * from the prose. Both use the same leading-keyword convention so they work
 * with every plain-text provider without requiring JSON mode.
 */
const MAX_SUGGESTIONS = 2;

function extractDirectives(text: string): {
  reply: string;
  cardsDirective: string | null;
  combosDirective: string | null;
  followUp: string | null;
  suggestions: string[];
  headingsDirective: string | null;
  basketDirectives: string[];
  checkoutOffer: boolean;
  taskIncomplete: boolean;
} {
  const kept: string[] = [];
  let cardsDirective: string | null = null;
  let followUp: string | null = null;
  let suggestionsDirective: string | null = null;
  let combosDirective: string | null = null;
  let headingsDirective: string | null = null;
  let checkoutDirective: string | null = null;
  let taskDirective: string | null = null;
  const basketDirectives: string[] = [];
  for (const line of text.split('\n')) {
    const cardMatch = line.match(/^\s*(?:[-*•]\s*)?(?:\d+[.)]\s*)?(?:\*\*)?CARDS(?:\*\*)?\s*:\s*(.*)$/i);
    const followMatch = line.match(/^\s*(?:[-*•]\s*)?(?:\d+[.)]\s*)?(?:\*\*)?FOLLOWUP(?:\*\*)?\s*:\s*(.*)$/i);
    const suggestMatch = line.match(/^\s*(?:[-*•]\s*)?(?:\d+[.)]\s*)?(?:\*\*)?SUGGESTIONS(?:\*\*)?\s*:\s*(.*)$/i);
    const comboMatch = line.match(/^\s*(?:[-*•]\s*)?(?:\d+[.)]\s*)?(?:\*\*)?COMBOS(?:\*\*)?\s*:\s*(.*)$/i);
    const headingMatch = line.match(/^\s*(?:[-*•]\s*)?(?:\d+[.)]\s*)?(?:\*\*)?HEADINGS(?:\*\*)?\s*:\s*(.*)$/i);
    const basketMatch = line.match(/^\s*(?:[-*•]\s*)?(?:\d+[.)]\s*)?(?:\*\*)?BASKET(?:\*\*)?\s*:\s*(.*)$/i);
    const taskMatch = line.match(/^\s*(?:[-*•]\s*)?(?:\d+[.)]\s*)?(?:\*\*)?TASK(?:\*\*)?\s*:\s*(.*)$/i);
    const checkoutMatch = line.match(/^\s*(?:[-*•]\s*)?(?:\d+[.)]\s*)?(?:\*\*)?CHECKOUT(?:\*\*)?\s*:\s*(.*)$/i);
    if (cardMatch) {
      cardsDirective = cardMatch[1].replace(/\*\*/g, '').trim();
    } else if (comboMatch) {
      combosDirective = comboMatch[1].replace(/\*\*/g, '').trim();
    } else if (headingMatch) {
      headingsDirective = headingMatch[1].replace(/\*\*/g, '').trim();
    } else if (followMatch) {
      followUp = followMatch[1].replace(/\*\*/g, '').trim();
    } else if (suggestMatch) {
      suggestionsDirective = suggestMatch[1].replace(/\*\*/g, '').trim();
    } else if (basketMatch) {
      const value = basketMatch[1].replace(/\*\*/g, '').trim();
      if (value && !/^none$/i.test(value)) basketDirectives.push(value);
    } else if (taskMatch) {
      taskDirective = taskMatch[1].replace(/\*\*/g, '').trim();
    } else if (checkoutMatch) {
      checkoutDirective = checkoutMatch[1].replace(/\*\*/g, '').trim();
    } else {
      kept.push(line);
    }
  }
  return {
    reply: kept.join('\n').trim(),
    cardsDirective,
    combosDirective,
    followUp,
    suggestions: parseSuggestions(suggestionsDirective),
    headingsDirective,
    basketDirectives: basketDirectives.slice(0, MAX_BASKET_OPS_PER_REPLY),
    checkoutOffer: checkoutDirective !== null && !/^(none|no|-)$/i.test(checkoutDirective),
    taskIncomplete: /^incomplete/i.test(taskDirective ?? ''),
  };
}

/**
 * Maps the model's HEADINGS line (a comma-separated translation of the four
 * fixed section labels, in order) onto the predefined section keys. Entries are
 * validated individually: blank, over-long or unparseable values fall back to
 * the English defaults on the frontend. Splitting on commas is ambiguous for
 * labels containing commas, so each entry is also matched against the known
 * English label or a section keyword to keep the mapping correct.
 */
const HEADING_KEY_ORDER: { key: 'food' | 'drinks' | 'add_on' | 'combos'; label: RegExp }[] = [
  { key: 'food', label: /^food$/i },
  { key: 'drinks', label: /^drinks$/i },
  { key: 'add_on', label: /^add-on$|^add on$|^addon$/i },
  { key: 'combos', label: /^combos$|^combo/i },
];

const MAX_HEADING_LENGTH = 40;

function parseSectionHeadings(directive: string | null): Record<string, string> | null {
  if (!directive || /^(none|-)$/i.test(directive.trim())) return null;
  const entries = directive.split(/[,;]+/).map((raw) =>
    raw.replace(/[*_`\[\]]/g, '').trim()
  ).filter((raw) => raw.length > 0);
  if (entries.length !== HEADING_KEY_ORDER.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < HEADING_KEY_ORDER.length; i++) {
    const entry = entries[i];
    if (entry.length > MAX_HEADING_LENGTH) continue;
    out[HEADING_KEY_ORDER[i].key] = entry;
  }
  return out;
}

/** Parses the SUGGESTIONS directive into a clean, de-duplicated list. */
function parseSuggestions(directive: string | null): string[] {
  if (!directive) return [];
  if (/^(none|no suggestions|nothing|-)$/i.test(directive.trim())) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of directive.split(/[,;]+/)) {
    const clean = raw.replace(/^\s*\d+[.)]\s*/, '').trim().replace(/\*\*/g, '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out.slice(0, MAX_SUGGESTIONS);
}

function resolveDirective(directive: string, menu: DishRow[], sectionFilter: string[] | null = null): DishRow[] {
  const value = directive.trim().replace(/^\[|\]$/g, '').trim();
  if (!value || /^(none|no cards|nothing|-)$/i.test(value)) return [];

  const scopedMenu = sectionFilter && sectionFilter.length > 0
    ? menu.filter((d) => sectionFilter.includes((d.section ?? 'food').toLowerCase()))
    : menu;

  if (/^(all|everything|full menu|entire menu|whole menu)$/i.test(value)) {
    return scopedMenu.slice(0, MAX_CARDS);
  }

  const picked: DishRow[] = [];
  for (const raw of value.split(/[,;]+/)) {
    const wanted = raw.replace(/^\d+[.)]\s*/, '').trim().toLowerCase();
    if (!wanted || /^(none|no cards|nothing|-)$/.test(wanted)) continue;

    const exact = scopedMenu.find((dish) => dish.name.trim().toLowerCase() === wanted);
    if (exact) {
      if (!picked.includes(exact)) picked.push(exact);
      continue;
    }

    // The model may shorten or reword a name, so fall back to a one-way
    // containment check. The result is still one of this restaurant's rows.
    const loose = scopedMenu.find((dish) => {
      const name = dish.name.trim().toLowerCase();
      return name.length > 2 && (name.includes(wanted) || wanted.includes(name));
    });
    if (loose && !picked.includes(loose)) picked.push(loose);
  }
  return picked.slice(0, MAX_CARDS);
}

/**
 * A basket operation proposed by the model, after server-side validation.
 * On `remove`, `quantity === null` means "remove every matching line"; a number
 * means "remove up to that many units, keeping the rest". On `set` and
 * `remove`, the serving/variant/add-on/note fields identify the exact basket
 * line configuration when the model named one — an operation must never touch
 * a different configuration of the same dish.
 * `note` is a short guest-facing explanation produced by the resolver when an
 * operation could not be applied (ambiguity, missing size, unknown item).
 */
export interface BasketOp {
  action: 'add' | 'set' | 'switch' | 'remove' | 'clear' | 'addon' | 'unaddon';
  dishId?: string;
  dishName?: string;
  /** Saved dish image URL, carried so chat-added lines render like manual ones. */
  imageUrl?: string | null;
  quantity?: number | null;
  fromVariantId?: string | null;
  fromVariantName?: string | null;
  /** Canonical unit price (serving option price, or the dish price) from the DB. */
  price?: string;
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

const BASKET_MAX_QUANTITY = 99;
const BASKET_MAX_ADDONS_PER_ITEM = 10;
const BASKET_MAX_NOTE_WORDS = 40;

interface BasketContextItem {
  name?: string;
  quantity?: number;
  servingLabel?: string | null;
  variantName?: string | null;
}

function clampBasketQuantity(value: number): number {
  return Math.max(1, Math.min(BASKET_MAX_QUANTITY, value));
}

/** Finds menu rows whose saved name matches the model's item text. */
function matchMenuDishes(menu: DishRow[], wanted: string): DishRow[] {
  const needle = wanted.trim().toLowerCase();
  if (!needle) return [];
  const exact = menu.filter((dish) => dish.name.trim().toLowerCase() === needle);
  if (exact.length > 0) return exact;
  return menu.filter((dish) => {
    const name = dish.name.trim().toLowerCase();
    return name.length > 2 && (name.includes(needle) || needle.includes(name));
  });
}

/** Resolves a serving-size label against a dish's active options. */
function matchServingOption(
  dishId: string,
  label: string | undefined,
  optionsByDish: Map<string, ServingOptionRow[]>
): ServingOptionRow | null {
  const options = (optionsByDish.get(dishId) ?? []).filter((o) => o.is_active);
  if (!label) return null;
  const needle = label.trim().toLowerCase();
  if (!needle) return null;
  return options.find((o) => o.label.trim().toLowerCase() === needle)
    ?? options.find((o) => {
      const name = o.label.trim().toLowerCase();
      return name.length > 2 && (name.includes(needle) || needle.includes(name));
    }) ?? null;
}

function matchVariant(dishId: string, name: string | undefined, variantsByDish: Map<string, VariantRow[]>): VariantRow | null {
  const variants = (variantsByDish.get(dishId) ?? []).filter((v) => v.is_active);
  if (!name) return null;
  const needle = name.trim().toLowerCase();
  if (!needle) return null;
  // Exact match wins; a reworded model phrasing ("Oat" for "Oat milk") falls
  // back to the same one-way containment rule serving options use. The result
  // is still one of this dish's own saved variants — never another dish's.
  return variants.find((v) => v.name.trim().toLowerCase() === needle)
    ?? variants.find((v) => {
      const name = v.name.trim().toLowerCase();
      return name.length > 2 && (name.includes(needle) || needle.includes(name));
    }) ?? null;
}

function matchRemovableIngredient(dishId: string, label: string, ingredientsByDish: Map<string, RemovableIngredientRow[]>): RemovableIngredientRow | null {
  const ingredients = (ingredientsByDish.get(dishId) ?? []).filter((i) => i.is_active);
  const needle = label.trim().toLowerCase();
  if (!needle) return null;
  // Exact match wins; a reworded model phrasing falls back to containment,
  // but only when exactly one ingredient matches, so an ambiguous label
  // never silently removes the wrong ingredient.
  const containmentMatches = ingredients.filter((i) => {
    const name = i.label.trim().toLowerCase();
    return name.length > 2 && (name.includes(needle) || needle.includes(name));
  });
  return ingredients.find((i) => i.label.trim().toLowerCase() === needle)
    ?? (containmentMatches.length === 1 ? containmentMatches[0] : null);
}

/**
 * Heuristic for guest messages that ask for a basket change. Used only to
 * decide whether a corrective retry is worth one extra model call — never to
 * fabricate operations.
 */
const BASKET_INTENT_RE =
  /\b(add|adds|adding|added|remove|removes|removing|removed|take\s.*out|takes\s.*out|swap|swapped|replace|replaced|switch|switched|change|changed|update|updated|modify|modified|edit|edited|make\s+it|make\s+that|instead|another|extra|quantity|basket|order|give\s+me|can\s+i\s+get|can\s+i\s+have|i\s+want|i\s*['’]?ll\s+have|i\s+would\s+like)\b/i;
const AFFIRMATIVE_RE = /^(?:yes|yeah|yep|sure|please|go\s+ahead|okay|ok|that\s+one|this\s+one|add\s+it|do\s+it)\b/i;
const BASKET_OFFER_RE = /\b(?:shall|should|would\s+you\s+like|do\s+you\s+want|want\s+me|can\s+i)\b.{0,100}\badd\b/i;

function basketChangeRequested(message: string | undefined, history: HistoryMessage[]): boolean {
  if (!message) return false;
  if (BASKET_INTENT_RE.test(message)) return true;
  if (!AFFIRMATIVE_RE.test(message)) return false;
  return history.slice(-6).some((entry) => entry.role === 'assistant' && BASKET_OFFER_RE.test(entry.content));
}

/** Labels the model emits to mean "this item has no size/options" — not real labels. */
const NONE_LIKE_RE = /^(?:none|no size|no serving|no option|n\/?a|null|nil|-)$/i;

/** Parses `2 x`, `2x` or a bare number out of the leading token(s). */
function parseQuantityToken(value: string): { quantity: number | null; rest: string } {
  const match = value.match(/^(\d+)\s*(?:x|×|pcs|pieces?)?\s+(.+)$/i);
  if (!match) return { quantity: null, rest: value };
  const quantity = Number(match[1]);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > BASKET_MAX_QUANTITY) {
    return { quantity: null, rest: value };
  }
  return { quantity, rest: match[2].trim() };
}

function parseParenthetical(text: string): { base: string; inside: string | null } {
  const match = text.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
  if (!match) return { base: text.trim(), inside: null };
  return { base: match[1].trim(), inside: match[2].trim() };
}

/**
 * Turns the model's BASKET lines into validated basket operations.
 * Everything is checked against this restaurant's own saved rows before an
 * operation is returned: an unknown, unavailable or ambiguous item name never
 * becomes an operation — it becomes a clarification note. The operation is
 * still applied to the guest's browser basket by the frontend, which owns the
 * basket; nothing here mutates stored data.
 */
export function resolveBasketOps(
  directives: string[],
  menu: DishRow[],
  optionsByDish: Map<string, ServingOptionRow[]>,
  ingredientsByDish: Map<string, RemovableIngredientRow[]>,
  variantsByDish: Map<string, VariantRow[]>
): { ops: BasketOp[]; notes: string[] } {
  const ops: BasketOp[] = [];
  const notes: string[] = [];

  for (const rawDirective of directives) {
    const directive = rawDirective.slice(0, MAX_BASKET_REQUEST_CHARS).trim();
    if (!directive) continue;

    if (/^clear$/i.test(directive)) {
      ops.push({ action: 'clear' });
      continue;
    }

    // Models drift between tenses ("added", "adding") and occasionally omit the
    // action word entirely. Every phrasing resolves to an action — a bare line
    // is treated as an add — so a directive is never silently dropped while the
    // prose still reports it as done. Anything unresolvable falls through to
    // the "could not find" note below, which the guest sees.
    let action: BasketOp['action'];
    let rest: string;
    const addMatch = directive.match(/^(?:adds?|adding|added)\s+(.*)$/i);
    const setMatch = directive.match(/^(?:sets?|setting)\s+(.*)$/i);
    const switchMatch = directive.match(/^(?:switch|switching|switched|replace|replacing|replaced)\s+(.*)$/i);
    const removeMatch = directive.match(/^(?:remove|removes?|removing|removed)\s+(.*)$/i);
    const addonMatch = directive.match(/^(?:addon|add-on)\s+(.*)$/i);
    const unaddonMatch = directive.match(/^(?:unaddon|un-add-on|detach)\s+(.*)$/i);
    if (unaddonMatch) {
      action = 'unaddon';
      rest = unaddonMatch[1];
    } else if (addonMatch) {
      action = 'addon';
      rest = addonMatch[1];
    } else if (addMatch) {
      action = 'add';
      rest = addMatch[1];
    } else if (setMatch) {
      action = 'set';
      rest = setMatch[1];
    } else if (switchMatch) {
      action = 'switch';
      rest = switchMatch[1];
    } else if (removeMatch) {
      action = 'remove';
      rest = removeMatch[1];
    } else {
      action = 'add';
      rest = directive;
    }

    let quantity: number | null = null;
    {
      const parsed = parseQuantityToken(rest);
      quantity = parsed.quantity;
      rest = parsed.rest;
    }

    const { base, inside } = parseParenthetical(rest);
    // The instructions show comma-separated options ("(size Large, +Extra
    // cheese)") while the canonical separator is ';'. Accept both: split on
    // ';' and on commas that introduce a known label, so combined options
    // parse whichever separator the model used. A note segment keeps the
    // rest of its chunk, so commas inside the note text ("less spicy, no
    // coriander") never become separate options.
    const detailParts: string[] = [];
    if (inside) {
      for (const chunk of inside.split(';')) {
        const trimmed = chunk.trim();
        if (!trimmed) continue;
        if (/^note\b/i.test(trimmed)) {
          detailParts.push(trimmed);
          continue;
        }
        const noteIndex = trimmed.search(/,\s*note\s*:/i);
        const head = noteIndex >= 0 ? trimmed.slice(0, noteIndex) : trimmed;
        const tail = noteIndex >= 0 ? trimmed.slice(noteIndex + 1).trim() : null;
        for (const piece of head.split(/,\s*(?=(?:size|variant|from variant|to variant|no)\b|\+)/i)) {
          const part = piece.trim();
          if (part) detailParts.push(part);
        }
        if (tail) detailParts.push(tail);
      }
    }
    // Word labels need a boundary: "note: extra spicy" must not also match the
    // "no <ingredient>" label just because it starts with "no".
    const detail = (label: string): string | null => {
      const found = detailParts.find((part) => {
        const lower = part.toLowerCase();
        if (lower === label) return true;
        if (label === '+') return lower.startsWith('+');
        return lower.startsWith(`${label} `) || lower.startsWith(`${label}:`);
      });
      if (!found) return null;
      const value = found.slice(label.length).replace(/^\s*:\s*/, '').trim();
      return value || null;
    };

    // "(size none)" means the model had no size to name — treating "none" as a
    // literal size would drop adds behind a bogus clarification note and make
    // removals match no basket line at all.
    const sizeRaw = detail('size');
    const variantRaw = detail('variant') ?? detail('to variant');
    const fromVariantRawFull = detail('from variant');
    // "(from variant Regular milk to Soya milk)" puts the target in the same
    // part; the from-identity ends at the word "to".
    const fromVariantRaw = fromVariantRawFull
      ? fromVariantRawFull.split(/\s+to\s+/i)[0].trim() || null
      : null;
    const sizeLabel = sizeRaw && NONE_LIKE_RE.test(sizeRaw) ? null : sizeRaw;
    const variantLabel = variantRaw && NONE_LIKE_RE.test(variantRaw) ? null : variantRaw;
    const fromVariantLabel = fromVariantRaw && NONE_LIKE_RE.test(fromVariantRaw) ? null : fromVariantRaw;
    const noteText = detail('note');
    // '+' and 'no' may repeat as separate parts ("+Extra cheese, +Extra
    // shot"); collect every occurrence, not just the first.
    const detailAll = (label: string): string[] =>
      detailParts
        .filter((part) => {
          const lower = part.toLowerCase();
          if (lower === label) return true;
          if (label === '+') return lower.startsWith('+');
          return lower.startsWith(`${label} `) || lower.startsWith(`${label}:`);
        })
        .map((part) => part.slice(label.length).replace(/^\s*:\s*/, '').trim())
        .filter(Boolean);
    const addOnNames = detailAll('+')
      .flatMap((value) => value.split(',').map((s) => s.trim()).filter(Boolean))
      .slice(0, BASKET_MAX_ADDONS_PER_ITEM);
    const noParts = detailAll('no').flatMap((value) => value.split(',').map((s) => s.trim()).filter(Boolean));

    // Ambiguity check: exact matches win, otherwise any containment overlap is
    // resolved to a clarification rather than a guess.
    const exactMatches = menu.filter((dish) => dish.name.trim().toLowerCase() === base.toLowerCase());
    const candidates = exactMatches.length > 0 ? exactMatches : matchMenuDishes(menu, base);
    if (candidates.length === 0) {
      notes.push(`I could not find "${base}" on the menu.`);
      continue;
    }
    if (candidates.length > 1) {
      const names = candidates.map((d) => d.name).slice(0, 3).join(', ');
      notes.push(`There are several items matching "${base}" (${names}). Which one would you like?`);
      continue;
    }
    const dish = candidates[0];
    if (dish.available === false) {
      notes.push(`"${dish.name}" is currently unavailable.`);
      continue;
    }

    const serving = matchServingOption(dish.id, sizeLabel, optionsByDish);
    if (sizeLabel && !serving) {
      notes.push(`"${dish.name}" does not have a "${sizeLabel}" size. Available sizes: ${(optionsByDish.get(dish.id) ?? []).filter((o) => o.is_active).map((o) => o.label).join(', ') || 'none'}.`);
      continue;
    }
    const activeVariants = (variantsByDish.get(dish.id) ?? []).filter((v) => v.is_active);
    const fromVariant = fromVariantLabel ? matchVariant(dish.id, fromVariantLabel, variantsByDish) : null;
    if (fromVariantLabel && !fromVariant) {
      notes.push(`"${dish.name}" does not have a "${fromVariantLabel}" option. Available options: ${activeVariants.map((v) => v.name).join(', ') || 'none'}.`);
      continue;
    }
    let variant: VariantRow | null;
    if (variantLabel) {
      variant = matchVariant(dish.id, variantLabel, variantsByDish);
      if (!variant) {
        notes.push(`"${dish.name}" does not have a "${variantLabel}" option. Available options: ${activeVariants.map((v) => v.name).join(', ') || 'none'}.`);
        continue;
      }
    } else if (action === 'switch') {
      // Grammar drift: the model often writes the target into the item text
      // ("switch Cappuccino to Soya milk") instead of a (variant …) label.
      // Scan the directive for exactly one distinct saved variant of this dish
      // (never the from-variant), then fall back to the single-variant default.
      const lower = directive.toLowerCase();
      const hits = activeVariants.filter(
        (v) => v.id !== fromVariant?.id && lower.includes(v.name.trim().toLowerCase())
      );
      const distinct = new Set(hits.map((v) => v.id));
      if (distinct.size === 1) {
        variant = hits[0];
      } else if (activeVariants.length === 1) {
        variant = activeVariants[0];
      } else {
        notes.push(`Please specify which saved variant of "${dish.name}" you want to switch to. Available options: ${activeVariants.map((v) => v.name).join(', ')}.`);
        continue;
      }
    } else if (action === 'add') {
      // Grammar drift: the model often writes the variant into the item text
      // ("add a Cappuccino with Soya milk") instead of a (variant …) label.
      // Scan the directive for exactly one distinct saved variant of this dish.
      // The dish's own saved name is removed first so a dish whose name happens
      // to contain a variant word ("Flat White" / variant "White") cannot
      // resolve to that variant when the guest only asked for the dish.
      const lower = directive.toLowerCase();
      const dishName = dish.name.trim().toLowerCase();
      const outside = dishName ? lower.split(dishName).join(' ') : lower;
      const hits = activeVariants.filter((v) => {
        const name = v.name.trim().toLowerCase();
        return name && outside.includes(name);
      });
      const distinct = new Set(hits.map((v) => v.id));
      if (distinct.size === 1) {
        variant = hits[0];
      } else if (distinct.size === 0) {
        // No variant nameable in the request → preselected variant, exactly
        // like the manual dish-card flow.
        variant = activeVariants[0] ?? null;
      } else {
        notes.push(`Please specify which saved variant of "${dish.name}" you want. Available options: ${activeVariants.map((v) => v.name).join(', ')}.`);
        continue;
      }
    } else {
      variant = null;
    }

    const removedIngredients: RemovableIngredientRow[] = [];
    for (const label of noParts) {
      const ingredient = matchRemovableIngredient(dish.id, label, ingredientsByDish);
      if (!ingredient) {
        notes.push(`"${dish.name}" does not have a removable ingredient "${label}".`);
        break;
      }
      removedIngredients.push(ingredient);
    }
    if (removedIngredients.length !== noParts.length) continue;

    const addOnRows: DishRow[] = [];
    const addOnMenu = menu.filter((row) => (row.section ?? '').toLowerCase() === 'add_on');
    for (const name of addOnNames) {
      const needle = name.trim().toLowerCase();
      // Exact match wins; a reworded model phrasing ("extra cheese" for
      // "Extra Cheese Slice") falls back to the same containment rule
      // variants use — but only when exactly one add-on matches, so an
      // ambiguous name never silently adds the wrong add-on.
      const containmentMatches = needle
        ? addOnMenu.filter((row) => {
            const rowName = row.name.trim().toLowerCase();
            return rowName.length > 2 && (rowName.includes(needle) || needle.includes(rowName));
          })
        : [];
      const addOn =
        addOnMenu.find((row) => row.name.trim().toLowerCase() === needle) ??
        (containmentMatches.length === 1 ? containmentMatches[0] : undefined);
      if (!addOn) {
        notes.push(`There is no add-on called "${name}".`);
        break;
      }
      addOnRows.push(addOn);
    }
    if (addOnRows.length !== addOnNames.length) continue;

    if (action === 'addon' || action === 'unaddon') {
      if (addOnRows.length === 0) {
        notes.push(`Please specify which add-on to ${action === 'addon' ? 'attach to' : 'detach from'} "${dish.name}".`);
        continue;
      }
      ops.push({
        action,
        dishId: dish.id,
        dishName: dish.name,
        quantity: quantity ?? null,
        servingOptionId: serving?.id ?? null,
        servingLabel: serving?.label ?? null,
        variantId: variant?.id ?? null,
        variantName: variant?.name ?? null,
        addOns: addOnRows.map((a) => ({ id: a.id, name: a.name, price: a.price })),
      });
      continue;
    }

    if (action === 'remove') {
      ops.push({
        action: 'remove',
        dishId: dish.id,
        dishName: dish.name,
        // null = remove all matching lines; a number = remove that many units.
        quantity: quantity ?? null,
        // Configuration identity is included when named so the frontend
        // removes exactly the requested variant of the dish. Null fields mean
        // "any configuration" (the guest did not specify one).
        servingOptionId: serving?.id ?? null,
        servingLabel: serving?.label ?? null,
        variantId: variant?.id ?? null,
        variantName: variant?.name ?? null,
        addOns: addOnRows.map((a) => ({ id: a.id, name: a.name, price: a.price })),
        removedIngredientIds: removedIngredients.map((i) => i.id),
        removedIngredientLabels: removedIngredients.map((i) => i.label),
      });
      continue;
    }

    if (action === 'switch') {
      ops.push({
        action: 'switch',
        dishId: dish.id,
        dishName: dish.name,
        imageUrl: dish.image_url ?? null,
        quantity: quantity ?? null,
        price: serving?.price ?? dish.price,
        section: dish.section ?? 'food',
        servingOptionId: serving?.id ?? null,
        servingLabel: serving?.label ?? null,
        fromVariantId: fromVariant?.id ?? null,
        fromVariantName: fromVariant?.name ?? null,
        variantId: variant?.id ?? null,
        variantName: variant?.name ?? null,
        variantAdditionalPrice: variant?.additional_price ?? null,
      });
      continue;
    }

    if (action === 'set') {
      ops.push({
        action: 'set',
        dishId: dish.id,
        dishName: dish.name,
        quantity: quantity ?? 1,
        // Canonical config prices so the frontend can recompute the line total
        // when the op changes the size or variant of an existing basket line.
        price: serving?.price ?? dish.price,
        servingOptionId: serving?.id ?? null,
        servingLabel: serving?.label ?? null,
        variantId: variant?.id ?? null,
        variantName: variant?.name ?? null,
        variantAdditionalPrice: variant?.additional_price ?? null,
        addOns: addOnRows.map((a) => ({ id: a.id, name: a.name, price: a.price })),
        removedIngredientIds: removedIngredients.map((i) => i.id),
        removedIngredientLabels: removedIngredients.map((i) => i.label),
        note: noteText ? noteText.slice(0, MAX_BASKET_NOTE_CHARS) : undefined,
      });
      continue;
    }

    ops.push({
      action: 'add',
      dishId: dish.id,
      dishName: dish.name,
      imageUrl: dish.image_url ?? null,
      quantity: quantity ?? 1,
      price: serving?.price ?? dish.price,
      section: dish.section ?? 'food',
      servingOptionId: serving?.id ?? null,
      servingLabel: serving?.label ?? null,
      variantId: variant?.id ?? null,
      variantName: variant?.name ?? null,
      variantAdditionalPrice: variant?.additional_price ?? null,
      addOns: addOnRows.map((a) => ({ id: a.id, name: a.name, price: a.price })),
      removedIngredientIds: removedIngredients.map((i) => i.id),
      removedIngredientLabels: removedIngredients.map((i) => i.label),
      additionalRequest: noteText ? noteText.slice(0, MAX_BASKET_NOTE_CHARS) : null,
    });
  }

  // The model sometimes emits the same change twice in one reply. Duplicate
  // adds are harmless (they merge into quantity), but a repeated switch, set
  // or remove runs against the already-updated basket and fails — drop exact
  // duplicates of those actions.
  const seenOps = new Set<string>();
  const dedupedOps = ops.filter((op) => {
    if (op.action === 'add') return true;
    const key = JSON.stringify(op);
    if (seenOps.has(key)) return false;
    seenOps.add(key);
    return true;
  });
  return { ops: dedupedOps.slice(0, MAX_BASKET_OPS_PER_REPLY), notes: notes.slice(0, MAX_BASKET_OPS_PER_REPLY).map((note) => note.slice(0, MAX_BASKET_NOTE_CHARS)) };
}

/**
 * Resolves a direct size or variant update from the guest's request when the
 * model omitted a BASKET line. The request is still validated against the
 * current basket and this dish's saved rows before an operation is returned.
 */
export function resolveNaturalBasketUpdate(
  message: string,
  basketItems: BasketItemInput[],
  menu: DishRow[],
  optionsByDish: Map<string, ServingOptionRow[]>,
  variantsByDish: Map<string, VariantRow[]>,
  history: HistoryMessage[] = []
): { ops: BasketOp[]; notes: string[] } {
  const updateMatch = message.match(
    /\b(?:update|updated|change|changed|modify|modified|edit|edited|adjust|make)\b([\s\S]*?)\b(?:to|into|with)\b([\s\S]+)$/i
  );
  if (!updateMatch) return { ops: [], notes: [] };

  // Follow-up requests drop the dish name: "change it to 250 ml", "change the
  // size to 250 ml". An empty or pronoun/size-only subject means "the item we
  // were just talking about" — resolve it from the basket, not from a name.
  let subject = updateMatch[1]
    .replace(/^(?:the\s+)?(?:size|serving\s+size|variant|option)\s+(?:of|for)\s+/i, '')
    .replace(/^(?:my|the|this|that)\s+/i, '')
    .trim();
  if (/^(?:it|them|that|this|one|those|these|size|serving size|variant|option)s?$/i.test(subject)) {
    subject = '';
  }
  const requested = updateMatch[2].replace(/[?.!]+$/, '').trim();
  if (!requested) return { ops: [], notes: [] };

  let matchingItems = subject
    ? basketItems.filter((item) => {
        const itemName = item.name.trim().toLowerCase();
        const wanted = subject.toLowerCase();
        return itemName && (wanted.includes(itemName) || itemName.includes(wanted));
      })
    : [];
  if (matchingItems.length === 0 && !subject) {
    if (basketItems.length === 1) {
      matchingItems = basketItems;
    } else {
      // Several items: prefer the one the assistant last talked about.
      const recent = [...history].reverse().find((entry) => entry.role === 'assistant');
      const mention = (recent?.content ?? '').toLowerCase();
      const mentioned = mention
        ? basketItems.filter((item) => {
            const itemName = item.name.trim().toLowerCase();
            return itemName && mention.includes(itemName);
          })
        : [];
      if (mentioned.length === 1) matchingItems = mentioned;
    }
  }
  if (matchingItems.length === 0) return { ops: [], notes: [] };
  if (matchingItems.length > 1) {
    return {
      ops: [],
      notes: [`There are several basket items matching "${subject || 'that item'}". Please specify which one to update.`],
    };
  }
  const candidates = matchingItems;

  const basketItem = candidates[0];
  const dish = menu.find((row) =>
    (basketItem.dishId && row.id === basketItem.dishId) ||
    row.name.trim().toLowerCase() === basketItem.name.trim().toLowerCase()
  );
  if (!dish) return { ops: [], notes: [`I could not find "${basketItem.name}" on the current menu.`] };

  const activeOptions = (optionsByDish.get(dish.id) ?? []).filter((option) => option.is_active);
  const activeVariants = (variantsByDish.get(dish.id) ?? []).filter((variant) => variant.is_active);
  const requestedLower = requested.toLowerCase();
  const sizeHits = activeOptions.filter((option) => {
    const label = option.label.trim().toLowerCase();
    return label && requestedLower.includes(label);
  });
  const variantHits = activeVariants.filter((variant) => {
    const name = variant.name.trim().toLowerCase();
    return name && requestedLower.includes(name);
  });

  if (sizeHits.length > 1 || variantHits.length > 1) {
    return {
      ops: [],
      notes: [`Please specify one size or variant to update "${dish.name}" to.`],
    };
  }
  if (sizeHits.length === 0 && variantHits.length === 0) return { ops: [], notes: [] };

  const currentServing = matchServingOption(dish.id, basketItem.servingLabel ?? undefined, optionsByDish);
  const currentVariant = matchVariant(dish.id, basketItem.variantName ?? undefined, variantsByDish);
  const serving = sizeHits[0] ?? currentServing;
  const variant = variantHits[0] ?? currentVariant;

  return {
    ops: [{
      action: 'set',
      dishId: dish.id,
      dishName: dish.name,
      quantity: clampBasketQuantity(Number.isInteger(basketItem.quantity) ? basketItem.quantity : 1),
      price: serving?.price ?? dish.price,
      servingOptionId: serving?.id ?? null,
      servingLabel: serving?.label ?? null,
      variantId: variant?.id ?? null,
      variantName: variant?.name ?? null,
      variantAdditionalPrice: variant?.additional_price ?? null,
      addOns: [],
      removedIngredientIds: [],
      removedIngredientLabels: [],
    }],
    notes: [],
  };
}

/**
 * Extracts a non-negative integer token count from a provider's usage metadata
 * field. Returns null when the value is missing or not a valid number, so the
 * caller can skip the llm_usage insert rather than fabricate a count.
 */
const SECTION_SYNONYMS: Record<string, string[]> = {
  drinks: [
    'drinks', 'drink', 'beverages', 'beverage', 'bar',
    'cocktail', 'cocktails', 'beer', 'beers', 'wine', 'wines',
    'spirits', 'spirit', 'shots', 'shot', 'alcohol', 'alcoholic',
    'liquor', 'liqueur', 'ale', 'lager', 'stout', 'cider',
    'mocktail', 'mocktails', 'juice', 'juices', 'smoothie', 'smoothies',
    'soft drink', 'soft drinks', 'soda', 'water', 'coffee', 'tea',
    'latte', 'espresso', 'cappuccino', 'cappucino',
    // Swedish
    'drycker', 'dryck', 'öl', 'vin', 'viner', 'drinkar',
    'sprit', 'alkohol', 'alkoholfritt', 'läsk', 'läskedrycker',
    'vatten', 'kaffe', 'te', 'juicer',
  ],
  add_on: [
    'add-on', 'add-ons', 'add on', 'add ons', 'addon', 'addons', 'extras',
    // Swedish
    'tillägg', 'tillval',
  ],
  food: [
    'food', 'eat', 'eating', 'meal', 'meals', 'hungry', 'appetite',
    'starters', 'appetizers', 'mains', 'main courses', 'soups', 'soup',
    'salads', 'salad', 'sides', 'side dishes', 'desserts', 'dessert',
    'kids menu', 'specials', 'entrees', 'entree', 'courses', 'course',
    'cuisine', 'grill', 'grilled', 'fried', 'baked', 'roasted',
    'sandwich', 'sandwiches', 'burger', 'burgers', 'pasta', 'pizza',
    'steak', 'chicken', 'beef', 'pork', 'fish', 'seafood',
    'vegetarian', 'vegan', 'gluten', 'lactose',
    // Swedish
    'mat', 'maten', 'rätter', 'rätt', 'äta', 'ätande', 'hungrig',
    'förrätter', 'förrätt', 'huvudrätter', 'huvudrätt',
    'soppa', 'sallad', 'sallader', 'efterrätter', 'efterrätt',
    'grillat', 'stekt', 'friterad', 'rostat',
    'smörgås', 'burgare', 'biff', 'kyckling', 'fläsk',
    'fisk', 'skaldjur', 'vegetarisk', 'vegan', 'gluten', 'laktos',
  ],
};

/**
 * Detects which menu section(s) the visitor is asking about from their message.
 * Returns null when no section is identifiable (no filter applied). Returns
 * ['drinks'], ['food'], or ['food', 'drinks'] when one or both sections are
 * detected. The backend uses this to enforce that only items whose saved
 * section field matches are returned as cards.
 */
function detectRequestedSections(message: string): string[] | null {
  const lower = message.toLowerCase();
  const detected: string[] = [];
  for (const [section, keywords] of Object.entries(SECTION_SYNONYMS)) {
    for (const kw of keywords) {
      const pattern = kw.includes(' ') ? kw : `\\b${kw}\\b`;
      if (new RegExp(pattern, 'i').test(lower)) {
        detected.push(section);
        break;
      }
    }
  }
  return detected.length > 0 ? detected : null;
}

/**
 * Matches prose that reports a basket change as already done. This is the reply
 * that most misleads the guest when no BASKET line accompanied it. A pure
 * clarifying question ("Which size would you like?") does not match, so it
 * never triggers the corrective retry.
 */
export function replyClaimsBasketSuccess(reply: string): boolean {
  return /\b(added|i['’]?ve added|i have added|has been added|added to (?:your|the) basket|removed|taken out|switched|replaced|done|certainly|absolutely|of course)\b/i.test(reply);
}

function extractTokenCount(value: unknown): number | null {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const body = await req.json().catch(() => null);
    const restaurantId = body?.restaurantId as string | undefined;
    const resourceId = body?.resourceId as string | undefined;
    const resourceType = body?.resourceType as string | undefined;
    const message = (body?.message as string | undefined)?.trim();
    const language = (body?.language as string | undefined)?.trim() ?? '';
    const validLanguage = SUPPORTED_LANGUAGES.has(language) ? language : '';
    const basketItems = Array.isArray(body?.basket) ? (body.basket as BasketItemInput[]) : [];
    const history = normalizeHistory(body?.history);
    const suggestionsOnly = Boolean(body?.suggestionsOnly);
    const resume = body?.resume && typeof body.resume === 'object' ? body.resume as { originalRequest?: unknown; results?: unknown } : null;
    const resumeResults = Array.isArray(resume?.results) ? resume.results.filter((r): r is string => typeof r === 'string').slice(0, 10) : [];
    const effectiveMessage = resume
      ? `--- TASK CONTINUATION (system, verified) ---\nOriginal guest request: ${String(resume.originalRequest ?? message ?? '').slice(0, 500)}\nWhat already happened:\n${resumeResults.map((r) => `- ${r}`).join('\n') || '- (nothing yet)'}\nThe VISITOR BASKET block is the real current basket. Continue the original request from here: do the next remaining step now with BASKET lines if needed, or if everything is done, give a short closing bubble and offer checkout when the basket has items. Do not repeat completed steps and do not claim changes already happened; the system confirms them.`
      : message;

    if (!restaurantId) return json({ error: 'Missing restaurant.' }, 400);
    if (!suggestionsOnly && !message) return json({ error: 'Type a question first.' }, 400);
    if (message && message.length > MAX_MESSAGE_CHARS) {
      return json({ error: 'That message is too long. Please shorten it.' }, 413);
    }

    const hasResource = Boolean(resourceId && resourceType && (resourceType === 'department' || resourceType === 'event'));

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, serviceKey);

    // Server-side abuse limits. Both are enforced before the provider is called,
    // and the counters are durable so they hold across function instances.
    const ip = clientIp(req);
    const [ipOk, restaurantOk] = await Promise.all([
      supabase.rpc('consume_rate_limit', {
        p_key: `chat:ip:${ip}`,
        p_limit: IP_MAX_PER_WINDOW,
        p_window_seconds: IP_WINDOW_SECONDS,
      }),
      supabase.rpc('consume_rate_limit', {
        p_key: `chat:restaurant:${restaurantId}`,
        p_limit: RESTAURANT_MAX_PER_WINDOW,
        p_window_seconds: RESTAURANT_WINDOW_SECONDS,
      }),
    ]);
    if (ipOk.error) throw ipOk.error;
    if (restaurantOk.error) throw restaurantOk.error;
    if (ipOk.data !== true || restaurantOk.data !== true) {
      return json(
        {
          error:
            'Too many questions in a short time. Please wait a moment and try again.',
        },
        429
      );
    }

    let effectiveSystemPrompt = '';
    let resourceRow: ResourceRow | null = null;
    let restaurantCurrency = 'SEK';
    let restaurantTimezone = '';

    if (hasResource) {
      const { data: resource, error: resourceError } = await supabase
        .rpc('get_public_resource', { p_resource_id: resourceId, p_resource_type: resourceType })
        .maybeSingle();
      if (resourceError) throw resourceError;
      if (!resource) return json({ error: 'This menu was not found.' }, 404);
      const row = resource as Record<string, unknown>;
      effectiveSystemPrompt = String(row.system_prompt ?? '').trim();
      restaurantCurrency = String(row.currency ?? 'SEK');
      resourceRow = {
        resource_name: String(row.resource_name ?? ''),
        resource_type: String(row.resource_type ?? resourceType),
        open_time: (row.open_time as string | null) ?? null,
        close_time: (row.close_time as string | null) ?? null,
        start_date: (row.start_date as string | null) ?? null,
        end_date: (row.end_date as string | null) ?? null,
        start_time: (row.start_time as string | null) ?? null,
        end_time: (row.end_time as string | null) ?? null,
        restaurant_name: String(row.restaurant_name ?? ''),
        city: (row.city as string | null) ?? null,
        welcome: (row.welcome as string | null) ?? null,
        timezone: (row.timezone as string | null) ?? null,
      };
      restaurantTimezone = resourceRow.timezone ?? '';
    } else {
      const { data: restaurant, error: restaurantError } = await supabase
        .from('restaurants')
        .select('id, name, system_prompt, currency, timezone')
        .eq('id', restaurantId)
        .maybeSingle();
      if (restaurantError) throw restaurantError;
      if (!restaurant) return json({ error: 'This restaurant portal was not found.' }, 404);
      effectiveSystemPrompt = restaurant.system_prompt?.trim() ?? '';
      restaurantCurrency = restaurant.currency ?? 'SEK';
      restaurantTimezone = restaurant.timezone ?? '';
    }

    let dishes;
    let dishesError;
    if (hasResource && resourceType === 'department') {
      ({ data: dishes, error: dishesError } = await supabase
        .from('dishes')
        .select('id, restaurant_id, name, description, ingredients, allergy, price, image_url, section, category, serving, abv, available')
        .eq('restaurant_id', restaurantId)
        .eq('department_id', resourceId)
        .order('sort_order', { ascending: true }));
    } else if (hasResource && resourceType === 'event') {
      ({ data: dishes, error: dishesError } = await supabase
        .from('dishes')
        .select('id, restaurant_id, name, description, ingredients, allergy, price, image_url, section, category, serving, abv, available')
        .eq('restaurant_id', restaurantId)
        .eq('event_id', resourceId)
        .order('sort_order', { ascending: true }));
    } else {
      ({ data: dishes, error: dishesError } = await supabase
        .from('dishes')
        .select('id, restaurant_id, name, description, ingredients, allergy, price, image_url, section, category, serving, abv, available')
        .eq('restaurant_id', restaurantId)
        .is('department_id', null)
        .is('event_id', null)
        .order('sort_order', { ascending: true }));
    }
    if (dishesError) throw dishesError;

    const { data: configRow, error: configError } = await supabase
      .from('model_settings')
      .select('provider, api_key, model, endpoint, reasoning_enabled, temperature, max_output_tokens')
      .eq('key', 'chatModel')
      .maybeSingle();
    if (configError) throw configError;

    const chat: ModelConfig = {
      provider: configRow?.provider ?? '',
      apiKey: configRow?.api_key ?? '',
      model: configRow?.model ?? '',
      endpoint: configRow?.endpoint ?? '',
      reasoningEnabled: configRow?.reasoning_enabled ?? false,
      temperature: configRow?.temperature ?? 0.8,
      maxOutputTokens: configRow?.max_output_tokens ?? 1500,
    };
    if (!chat.apiKey || !chat.endpoint || !chat.model) {
      return json({ error: 'Admin has not set the chat model' }, 400);
    }

    // ── Credit gate: block LLM calls when the host has zero credits ──
    // The service role bypasses RLS, so this reads the authoritative balance.
    // Both regular chat and suggestions-only calls consume tokens, so both are gated.
    const { data: creditBalance, error: creditError } = await supabase
      .rpc('check_host_credit', { p_restaurant_id: restaurantId });
    if (creditError) throw creditError;
    const availableCredits = Number(creditBalance ?? 0);
    if (availableCredits <= 0) {
      return json(
        { error: 'This restaurant has no LLM credits remaining. Please ask the Virgo team to add credits.' },
        403
      );
    }

    const menu = ((dishes ?? []) as DishRow[]).filter((d) => d.available !== false);

    const comboScope: ResourceScope = {
      departmentId: hasResource && resourceType === 'department' ? resourceId ?? null : null,
      eventId: hasResource && resourceType === 'event' ? resourceId ?? null : null,
    };
    const combos = await listCombosForScope(supabase, restaurantId, comboScope);

    // ── Fetch serving options for all menu dishes ──
    const optionsByDish = new Map<string, ServingOptionRow[]>();
    const ingredientsByDish = new Map<string, RemovableIngredientRow[]>();
    const variantsByDish = new Map<string, VariantRow[]>();
    if (menu.length > 0) {
      const dishIds = menu.map((d) => d.id);
      const [servingResult, ingredientResult, variantResult] = await Promise.all([
        supabase
          .from('dish_serving_options')
          .select('id, dish_id, label, price, sort_order, is_active')
          .in('dish_id', dishIds)
          .order('sort_order', { ascending: true }),
        supabase
          .from('dish_removable_ingredients')
          .select('id, dish_id, label, sort_order, is_active')
          .in('dish_id', dishIds)
          .order('sort_order', { ascending: true }),
        supabase
          .from('dish_variants')
          .select('id, dish_id, name, additional_price, sort_order, is_active')
          .in('dish_id', dishIds)
          .order('sort_order', { ascending: true }),
      ]);
      if (servingResult.error) throw servingResult.error;
      if (ingredientResult.error) throw ingredientResult.error;
      if (variantResult.error) throw variantResult.error;
      for (const v of (variantResult.data ?? []) as VariantRow[]) {
        const list = variantsByDish.get(v.dish_id) ?? [];
        list.push(v);
        variantsByDish.set(v.dish_id, list);
      }
      for (const opt of (servingResult.data ?? []) as ServingOptionRow[]) {
        const list = optionsByDish.get(opt.dish_id) ?? [];
        list.push(opt);
        optionsByDish.set(opt.dish_id, list);
      }
      for (const ing of (ingredientResult.data ?? []) as RemovableIngredientRow[]) {
        const list = ingredientsByDish.get(ing.dish_id) ?? [];
        list.push(ing);
        ingredientsByDish.set(ing.dish_id, list);
      }
    }

    const systemPrompt =
      effectiveSystemPrompt ||
      'You are the restaurant host\u2019s menu assistant. Answer only from this restaurant\u2019s saved menu.';
    const resourceContext = buildResourceContext(resourceRow);
    const resourceBlock = resourceContext ? `${resourceContext}\n\n` : '';
    const timeContext = buildRestaurantTimeContext(restaurantTimezone);
    const timeBlock = timeContext ? `${timeContext}\n\n` : '';
    // The guest picked this language in the selector, so it is the first
    // priority for the whole chat: stated first in the prompt and repeated
    // last, because one line buried between the English instructions and
    // the English menu was being ignored. Only an explicit request in the
    // chat itself may change it.
    const langLabel = validLanguage
      ? LANGUAGE_ENGLISH_NAMES[validLanguage] === validLanguage
        ? validLanguage
        : `${LANGUAGE_ENGLISH_NAMES[validLanguage]} (${validLanguage})`
      : '';
    const langBlock = validLanguage
      ? `LANGUAGE RULE \u2014 FIRST PRIORITY: Present the welcome message in ${langLabel} and continue in ${langLabel} ` +
        `until the user explicitly asks to change the language. The guest selected ${langLabel} as their chat language. ` +
        `Write every guest-visible word in ${validLanguage}: your reply, any follow-up question, ` +
        `suggestion prompts, section headings, and clarifying questions. ` +
        `${LANGUAGE_SCRIPT_NOTES[validLanguage] ?? ''}` +
        `Your first reply is a greeting: write that greeting entirely in ${validLanguage}, ` +
        `including the welcome sentence \u2014 do not start in any other language and switch later. ` +
        `The restaurant's city, country, and menu language never decide your reply language; ` +
        `only the guest's selection does. This rule outranks the language of these instructions, ` +
        `the menu below, the conversation history, and the guest's own typing \u2014 even if the ` +
        `guest writes in another language, keep replying in ${validLanguage}. ` +
        `Change language only if the guest explicitly asks in the chat to switch to a different ` +
        `language; from that reply onward, use the new language they asked for. Keep dish names ` +
        `exactly as written in the menu, and keep the machine lines (CARDS:, BASKET:, FOLLOWUP:, ` +
        `SUGGESTIONS:, HEADINGS:, COMBOS:, CHECKOUT:) and their labels in the exact format given ` +
        `below \u2014 never translate those.\n\n`
      : '';
    const langReminder = validLanguage
      ? `\nREMINDER: Your reply, starting with the greeting, must be in ${langLabel} only. ` +
        `${LANGUAGE_SCRIPT_NOTES[validLanguage] ?? ''}` +
        `Do not use any other language unless the guest explicitly asks in the chat to change language.`
      : '';
    const basketContext = buildBasketContext(basketItems, restaurantCurrency);
    const basketBlock = basketContext ? `\n\n${basketContext}\n\n` : '';

    const menuContextText = buildMenuContext(menu, optionsByDish, variantsByDish, ingredientsByDish, restaurantCurrency);
    const comboBlock = buildComboContext(combos, restaurantCurrency);
    const savedMenuBlock = `--- SAVED MENU ---\n${menuContextText}${comboBlock ? `\n\n${comboBlock}` : ''}`;
    const requestBody: Record<string, unknown> = {
      model: chat.model,
      temperature: Number(chat.temperature ?? 0.8),
      max_tokens: suggestionsOnly
        ? Math.min(Number(chat.maxOutputTokens ?? 1500), 300)
        : Number(chat.maxOutputTokens ?? 1500),
      messages: suggestionsOnly
        ? [
            {
              role: 'system',
              content:
                `${timeBlock}${resourceBlock}${systemPrompt}\n\n${langBlock}` +
                `You are generating suggestion bubbles for the guest based on the conversation so far ` +
                `and the current contents of their basket. Do not write a chat reply, do not select ` +
                `product cards, and do not include CARDS or FOLLOWUP lines.\n\n` +
                `${suggestionsInstructions()}\n\n` +
                `${savedMenuBlock}` +
                basketBlock +
                langReminder,
            },
            ...history,
            {
              role: 'user',
              content:
                'The guest\u2019s basket has been updated. Based on the conversation history above and the current basket contents, suggest up to two helpful prompts the guest might want to ask next.',
            },
          ]
        : [
            {
              role: 'system',
              content:
                `${timeBlock}${resourceBlock}${systemPrompt}\n\n${langBlock}You may only use the menu below. ` +
                `You can change the guest's basket with the BASKET lines below, but never take payments ` +
                `and never collect guest or payment details. ` +
                `If a guest asks for something not on the menu, say so politely. ` +
                `The menu lists food, drinks and add-ons; each item is labelled with its type, so ` +
                `answer drink questions from the same list.\n\n` +
                `${cardInstructions()}\n\n` +
                `${basketInstructions()}\n\n` +
                `${savedMenuBlock}` +
                basketBlock +
                langReminder,
            },
            ...history,
            { role: 'user', content: effectiveMessage },
          ],
    };

    // Venice reasoning models think before answering by default, which adds ~15-30s
    // per visitor reply. For OpenAI reasoning models proxied through Venice (e.g.
    // GPT-5.6 Luna Pro), the { enabled } boolean is a no-op; the real control is the
    // OpenAI-compatible `reasoning_effort` string. Admin Disabled maps to "low" and
    // Enabled to "medium". Venice-native reasoning models keep the boolean switch.
    // Only Venice is sent these parameters; other providers never agreed to accept them.
    const isVenice = chat.endpoint.includes('venice.ai') || (chat.provider ?? '').toLowerCase().includes('venice');
    if (isVenice) {
      if (chat.model.includes('luna-pro')) {
        requestBody.reasoning_effort = chat.reasoningEnabled === true ? 'medium' : 'low';
      } else {
        requestBody.reasoning = { enabled: chat.reasoningEnabled === true };
      }
    }

    const aiResponse = await fetch(chat.endpoint, {
      method: 'POST',
      headers: providerHeaders(chat.provider ?? '', chat.apiKey),
      body: JSON.stringify(requestBody),
    });

    if (!aiResponse.ok) {
      const detail = await aiResponse.text().catch(() => '');
      return json(
        {
          error: `The chat model could not answer right now (${aiResponse.status}).`,
          detail: detail.slice(0, 300),
        },
        502
      );
    }

    interface ChatPayload {
      choices?: Array<{ message?: { content?: unknown } }>;
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown };
    }

    let payload: ChatPayload | null = null;
    try {
      payload = await aiResponse.json();
    } catch {
      return json({ error: 'The chat model returned an unreadable response.' }, 502);
    }

    let rawReply = typeof payload?.choices?.[0]?.message?.content === 'string'
      ? (payload.choices[0].message.content as string).trim()
      : '';
    if (!rawReply) {
      if (suggestionsOnly) return json({ suggestions: [] });
      return json({ error: 'The chat model returned an empty reply.' }, 502);
    }

    let parsed = extractDirectives(rawReply);

    // Compliance net: models sometimes describe a basket change in prose while
    // omitting the required BASKET line, which would leave the real basket
    // untouched while the text claims success. When the guest clearly asked for
    // a basket change and the reply either claims success or has no directive
    // and asks no clarifying question, retry once with a corrective instruction.
    // A success claim triggers the net even when the reply also asks a
    // follow-up question ("Added — anything else?"), which previously disabled
    // it entirely.
    let extraUsage: { input: number; output: number } | null = null;
    const claimsSuccess = !suggestionsOnly && !rawReply.includes('BASKET:') && replyClaimsBasketSuccess(rawReply);
    if (
      !suggestionsOnly &&
      parsed.basketDirectives.length === 0 &&
      basketChangeRequested(effectiveMessage ?? '', history) &&
      (claimsSuccess || !rawReply.includes('?'))
    ) {
      const retryBody: Record<string, unknown> = {
        ...requestBody,
        messages: [
          ...(requestBody.messages as unknown[]),
          { role: 'assistant', content: rawReply },
          {
            role: 'user',
            content:
              'Your reply described a basket change without the required BASKET line, so the guest\u2019s basket was not changed. Answer the same guest again: emit the correct BASKET line(s) first, then a short acknowledgement that does not claim the change already happened; the system shows the verified confirmation. If no basket change is actually needed, say so plainly instead of inventing one.',
          },
        ],
      };
      const retryResponse = await fetch(chat.endpoint, {
        method: 'POST',
        headers: providerHeaders(chat.provider ?? '', chat.apiKey),
        body: JSON.stringify(retryBody),
      });
      if (retryResponse.ok) {
        try {
          const retryPayload = await retryResponse.json();
          const retryInput = extractTokenCount(retryPayload?.usage?.prompt_tokens);
          const retryOutput = extractTokenCount(retryPayload?.usage?.completion_tokens);
          if (retryInput !== null || retryOutput !== null) {
            extraUsage = { input: retryInput ?? 0, output: retryOutput ?? 0 };
          }
          const retryRaw = retryPayload?.choices?.[0]?.message?.content;
          if (typeof retryRaw === 'string' && retryRaw.trim()) {
            const retryParsed = extractDirectives(retryRaw.trim());
            if (retryParsed.basketDirectives.length > 0) {
              rawReply = retryRaw.trim();
              parsed = retryParsed;
            }
          }
        } catch {
          // Keep the original reply when the retry is unreadable.
        }
      }
    }

    const { reply: prose, cardsDirective, combosDirective, followUp, suggestions, headingsDirective, basketDirectives, checkoutOffer, taskIncomplete } = parsed;

    const inputTokens = extractTokenCount(payload?.usage?.prompt_tokens) ?? extraUsage?.input ?? null;
    const outputTokens = extractTokenCount(payload?.usage?.completion_tokens) ?? extraUsage?.output ?? null;
    if (inputTokens !== null && outputTokens !== null) {
      await supabase
        .from('llm_usage')
        .insert({ restaurant_id: restaurantId, input_tokens: inputTokens, output_tokens: outputTokens })
        .then(() => undefined);

      // ── Deduct credits: 1 credit = 900,000 combined tokens ──
      // The deduction is atomic (FOR UPDATE row lock in the function), so
      // concurrent requests cannot overspend the same balance. The underlying
      // balance keeps full numeric precision; only the display rounds.
      const totalTokens = inputTokens + outputTokens;
      const creditsConsumed = totalTokens / 900000;
      if (creditsConsumed > 0) {
        await supabase
          .rpc('deduct_host_credit', {
            p_restaurant_id: restaurantId,
            p_credits: creditsConsumed,
          })
          .then(() => undefined);
      }
    }

    // Suggestions-only calls run the model and consume credits, so they count
    // as a completed chat exchange too (one request = one event, same as chat).
    if (suggestionsOnly) {
      await supabase.from('usage_events').insert({ restaurant_id: restaurantId, kind: 'message' });
      return json({ suggestions });
    }

    const reply = prose || rawReply;
    const requestedSections = detectRequestedSections(message ?? '');
    const matched =
      cardsDirective !== null ? resolveDirective(cardsDirective, menu, requestedSections) : [];

    const matchedCombos = combosDirective !== null ? resolveComboDirective(combosDirective, combos) : [];
    const followUpText = followUp ?? '';

    await supabase.from('usage_events').insert({ restaurant_id: restaurantId, kind: 'message' });

    const modelBasketResolution = basketDirectives.length > 0
      ? resolveBasketOps(basketDirectives, menu, optionsByDish, ingredientsByDish, variantsByDish)
      : { ops: [], notes: [] };
    const changeRequested = basketChangeRequested(effectiveMessage ?? '', history);
    const naturalUpdate = changeRequested
      ? resolveNaturalBasketUpdate(message ?? '', basketItems, menu, optionsByDish, variantsByDish, history)
      : { ops: [], notes: [] };
    // A natural size/variant update must not swallow the rest of the guest's
    // request: keep model operations for other dishes (e.g. "change it to
    // 250 ml and add a croissant"), and drop only model operations that
    // target the same dish the natural update already handled, where they
    // would duplicate or conflict with it.
    const naturalDishIds = new Set(
      naturalUpdate.ops.map((op) => op.dishId).filter((id): id is string => Boolean(id))
    );
    const mergedModelOps = modelBasketResolution.ops.filter(
      (op) => op.action !== 'clear' && !(op.dishId && naturalDishIds.has(op.dishId))
    );
    const basketResolution = naturalUpdate.ops.length > 0
      ? {
          ops: [...naturalUpdate.ops, ...mergedModelOps],
          notes: [
            ...naturalUpdate.notes,
            ...(mergedModelOps.length > 0 ? modelBasketResolution.notes : []),
          ],
        }
      : naturalUpdate.notes.length > 0
        ? naturalUpdate
        : modelBasketResolution;
    const safeReply =
      changeRequested && basketResolution.ops.length === 0 && replyClaimsBasketSuccess(reply)
        ? 'I could not change your basket because the requested basket operation was not accepted. Please try the request again.'
        : reply;

    return json({
      reply: safeReply,
      dishes: matched.map((d) => toCard(d, optionsByDish.get(d.id) ?? [], ingredientsByDish.get(d.id) ?? [], variantsByDish.get(d.id) ?? [], restaurantCurrency)),
      combos: matchedCombos,
      followUp: followUpText,
      suggestions,
      sectionHeadings: parseSectionHeadings(headingsDirective),
      basketOps: { ops: basketResolution.ops, notes: basketResolution.notes },
      checkoutOffer,
      taskIncomplete,
    });
  } catch (error) {
    return json(
      { error: error instanceof Error ? error.message : 'The assistant failed to reply.' },
      500
    );
  }
});
