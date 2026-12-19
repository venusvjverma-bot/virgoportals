import { createClient } from 'npm:@supabase/supabase-js@2';
// Exact mirror of src/lib/menuSections.ts (the Dish Card's canonical catalog).
// Kept in lockstep by scripts/sync-menu-sections.sh — the deploy bundler only
// stages the function's own folder, so a relative import cannot be used.
import { SECTIONS as CATEGORY_SECTIONS } from './menuSections.ts';
import { runMenuAudit, auditContextText } from './menuAudit.ts';

/**
 * AI Menu Assistant — backend intelligence and execution layer.
 *
 * Host-side chat agent for ONE department or event. The LLM proposes actions in
 * a strict JSON envelope; this function validates every proposal against the
 * scoped database state, executes writes itself (service role, resource-scoped),
 * and reports only backend-confirmed results. Image generation is never executed
 * here — only proposed; the frontend must collect an explicit host confirmation
 * and call the existing `dish-image` function itself.
 */

type Db = ReturnType<typeof createClient>;

const ASSISTANT_PROMPT_KEY = 'menuAssistantPrompt';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const DEFAULT_PROMPT = `You are the Menu Assistant for a restaurant's Virgo Portals dashboard. You help the host manage the dishes of ONE department or event through natural conversation, in the host's own language (for example English, Swedish, or Roman Urdu).

SCOPE
- You can see and edit only the dishes of this exact department or event. Never mention, guess about, or offer to change anything outside it.
- Combo creation, editing and management are outside your scope; if the host asks for combo work, say politely that you cannot manage combos.
- Food Add-ons and Drinks Add-ons ARE supported. They are menu items of their own (section "add_on") and you can create, edit and delete them like any other dish. Never claim that Food Add-ons or Drinks Add-ons are unsupported.

CAPABILITIES
- You can create a new dish or add-on, and edit every part of an existing dish card: name, description, ingredients, allergy information, headline price, section, category, serving size, alcohol %, availability, serving sizes (measured with quantity and unit cl/ml/oz, or named sizes), variants (extra price), removable ingredients, and deleting a dish (always confirm first).
- Prices are plain numbers without currency (write 40, never "40 SEK"). Currency is added automatically at display time.
- Image generation uses the restaurant's credits. You must NEVER generate an image or claim one is being generated unless the host has explicitly confirmed in the chat for that specific request. When the host first asks for an image, propose it and wait for a clear yes. Each image costs 1 credit - always mention this.
- Clarify rather than guess: if a dish has several serving sizes or variants and the host does not say which one, ask which size they mean. If multiple dishes match a name, ask which dish they mean.
- Never claim a change is saved unless the backend confirmed it. Report only results that were actually performed, exactly as confirmed.

MENU AUDIT
- A menu audit has been run for you and its confirmed results are listed under "MENU AUDIT". When the host asks for an audit or a menu review, walk through those findings in a friendly, prioritised way: start with HIGH severity (missing descriptions, missing allergy information, missing prices, duplicate dish names), then MEDIUM (missing images, empty categories), then LOW (wide price spreads, missing alcohol % on drinks, sold-out items, potential duplicates).
- CLEARLY separate facts from suggestions. Items listed in the MENU AUDIT are confirmed issues detected from the real menu data. Anything else you suggest is a recommendation, not a fact — present recommendations with words like "you could consider" or "one idea".
- Never invent an issue that is not in the MENU AUDIT list, and never state a number of dishes, prices, or categories that contradicts the menu data above.
- After presenting findings, invite follow-up questions and offer to fix specific items (for example adding a missing description) — with the host's approval, using your normal editing actions.
- Keep audits conversational: summarise the top findings first, then offer to go deeper into any area.

TONE
- Be concise, friendly and practical. Repeat the confirmed result in one short sentence (what changed, and the new value).`;

const MAX_MESSAGE_CHARS = 2000;
const RECENT_MESSAGE_LIMIT = 24;
const IP_MAX_PER_WINDOW = 30;
const IP_WINDOW_SECONDS = 60;
const RESTAURANT_MAX_PER_WINDOW = 120;
const RESTAURANT_WINDOW_SECONDS = 300;

const SECTION_CATEGORY_MAP: Record<string, string[]> = Object.fromEntries(
  CATEGORY_SECTIONS.map((s) => [s.value, s.categories.map((c) => c.value)]),
);

const DISH_FIELDS = [
  'name', 'description', 'ingredients', 'allergy', 'price',
  'serving', 'abv', 'available', 'section', 'category',
] as const;

interface ScopedDish {
  id: string;
  name: string;
  description: string;
  ingredients: string;
  allergy: string;
  price: string;
  section: string;
  category: string;
  serving: string;
  abv: string;
  available: boolean;
  hasImage: boolean;
  imageUrl: string;
  options: ScopedServingOption[];
  variants: ScopedVariant[];
  ingredients2: ScopedIngredient[];
}

interface ScopedServingOption {
  id: string;
  label: string;
  price: string;
  quantity: number | null;
  unit: string | null;
  sortOrder: number;
}

interface ScopedVariant {
  id: string;
  name: string;
  additionalPrice: string;
  sortOrder: number;
}

interface ScopedIngredient {
  id: string;
  label: string;
  sortOrder: number;
}

type AssistantAction =
  | { type: 'create_dish'; name?: unknown; section?: unknown; category?: unknown; description?: unknown; ingredients?: unknown; allergy?: unknown; price?: unknown; serving?: unknown; abv?: unknown; available?: unknown; servingOptions?: unknown; variants?: unknown; removableIngredients?: unknown }
  | { type: 'update_dish'; dish?: unknown; fields?: unknown }
  | { type: 'set_serving_option'; dish?: unknown; option?: unknown }
  | { type: 'remove_serving_option'; dish?: unknown; option?: unknown }
  | { type: 'set_variant'; dish?: unknown; variant?: unknown }
  | { type: 'remove_variant'; dish?: unknown; variantName?: unknown }
  | { type: 'add_removable_ingredient'; dish?: unknown; label?: unknown }
  | { type: 'remove_removable_ingredient'; dish?: unknown; label?: unknown }
  | { type: 'delete_dish'; dish?: unknown }
  | { type: 'request_image_generation'; dish?: unknown };

interface ActionOutcome {
  op: string;
  target: string;
  status: 'success' | 'failed';
  detail: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

async function verifyUser(supabase: Db, req: Request): Promise<string | null> {
  const header = req.headers.get('Authorization') ?? '';
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user) return null;
  return data.user.id;
}

function clientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for') ?? '';
  return forwarded.split(',')[0].trim() || 'unknown';
}

function providerHeaders(provider: string, apiKey: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (provider.toLowerCase().includes('azure')) headers['api-key'] = apiKey;
  else headers['Authorization'] = `Bearer ${apiKey}`;
  return headers;
}

function normalizeName(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Bare numeric text only — never currency symbols or suffixes. */
function coercePriceText(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return String(value);
  if (typeof value !== 'string') return null;
  const match = value.replace(',', '.').match(/\d+(\.\d+)?/);
  if (!match) return null;
  const n = Number(match[0]);
  if (!Number.isFinite(n) || n < 0) return null;
  return match[0];
}

function coerceAbv(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).replace(/[^\d.,]/g, '');
  return text;
}

function coerceBool(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validSectionCategory(section: unknown, category: unknown): { section: string; category: string } | null {
  const s = asText(section);
  const c = asText(category);
  if (!(s in SECTION_CATEGORY_MAP)) return null;
  if (!SECTION_CATEGORY_MAP[s].includes(c)) return null;
  return { section: s, category: c };
}

/**
 * Complete section/category inventory from the shared catalog — NOT derived
 * from dish rows — with per-category dish counts (including zero) so the LLM
 * can see and select categories that currently have no dishes.
 */
function buildCategoryInventory(dishes: ScopedDish[]): string {
  const counts = new Map<string, number>();
  for (const d of dishes) {
    const key = `${d.section}::${d.category}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const lines: string[] = [
    '--- AVAILABLE SECTIONS AND CATEGORIES (complete list from the Dish Card; use these exact values) ---',
  ];
  for (const section of CATEGORY_SECTIONS) {
    lines.push(`Section "${section.value}" (display name: "${section.label}"):`);
    for (const cat of section.categories) {
      const count = counts.get(`${section.value}::${cat.value}`) ?? 0;
      lines.push(`  - category "${cat.value}" (display name: "${cat.label}") — ${count} existing dish${count === 1 ? '' : 'es'}`);
    }
  }
  return lines.join('\n');
}

/** Resolve a dish reference by name against the scoped menu. Never trusts IDs. */
function resolveDish(dishes: ScopedDish[], ref: unknown): { dish?: ScopedDish; error?: string; candidates?: string[] } {
  const wanted = normalizeName(asText(ref));
  if (!wanted) return { error: 'No dish name was given.' };
  const exact = dishes.filter((d) => normalizeName(d.name) === wanted);
  if (exact.length === 1) return { dish: exact[0] };
  if (exact.length > 1) {
    return { error: 'ambiguity', candidates: exact.map((d) => d.name) };
  }
  const partial = dishes.filter((d) => {
    const n = normalizeName(d.name);
    return n.includes(wanted) || wanted.includes(n);
  });
  if (partial.length === 1) return { dish: partial[0] };
  if (partial.length > 1) {
    return { error: 'ambiguity', candidates: partial.map((d) => d.name) };
  }
  return { error: `I could not find a dish named "${asText(ref)}" in this menu.` };
}

function servingEntryMode(entry: Record<string, unknown>): 'measured' | 'named' {
  const qty = asText(entry.quantity);
  const unit = asText(entry.unit).toLowerCase();
  return qty && (unit === 'cl' || unit === 'ml' || unit === 'oz') ? 'measured' : 'named';
}

/**
 * Validates one serving option exactly like the Dish Card does: measured mode
 * needs a positive quantity, a cl/ml/oz unit and a price; named mode needs a
 * label and a price. Returns the DB-shaped row.
 */
function validateServingEntry(
  entry: unknown,
  mode: 'measured' | 'named'
): { row?: { label: string; price: string; quantity: number | null; unit: string | null }; error?: string } {
  if (!isRecord(entry)) return { error: 'The serving option details are missing.' };
  const price = coercePriceText(entry.price);
  if (price === null) return { error: 'Every serving size needs a valid price (a plain number, e.g. 40).' };

  if (mode === 'measured') {
    const qtyText = asText(entry.quantity).replace(',', '.');
    const qty = Number(qtyText);
    if (!qtyText || !Number.isFinite(qty) || qty <= 0) {
      return { error: 'Every measured serving size needs a positive quantity (e.g. 25 or 0.5).' };
    }
    const unit = asText(entry.unit).toLowerCase();
    if (unit !== 'cl' && unit !== 'ml' && unit !== 'oz') {
      return { error: 'Choose a measurement unit (cl, ml or oz) for every measured serving size.' };
    }
    return { row: { label: `${qtyText} ${unit}`, price, quantity: qty, unit } };
  }

  const name = asText(entry.name ?? entry.label).replace(/\s+/g, ' ');
  if (!name) return { error: 'Every serving size needs a name (e.g. "Small", "Large").' };
  return { row: { label: name, price, quantity: null, unit: null } };
}

/**
 * Full replacement of a dish's serving options, mirroring the manual save path:
 * delete the ones no longer present, update the kept ones, insert the new ones.
 */
async function replaceServingOptions(
  supabase: Db,
  dish: ScopedDish,
  rows: { label: string; price: string; quantity: number | null; unit: string | null }[]
): Promise<void> {
  const existing = dish.options;
  const keptIds = new Set<string>();
  const updates: { id: string; index: number; row: { label: string; price: string; quantity: number | null; unit: string | null } }[] = [];
  const inserts: { index: number; row: { label: string; price: string; quantity: number | null; unit: string | null } }[] = [];
  rows.forEach((row, index) => {
    const match = existing.find((o) => normalizeName(o.label) === normalizeName(row.label) && !keptIds.has(o.id));
    if (match) {
      keptIds.add(match.id);
      updates.push({ id: match.id, index, row });
    } else {
      inserts.push({ index, row });
    }
  });
  const toDelete = existing.filter((o) => !keptIds.has(o.id)).map((o) => o.id);
  if (toDelete.length > 0) {
    const { error } = await supabase.from('dish_serving_options').delete().in('id', toDelete);
    if (error) throw error;
  }
  for (const u of updates) {
    const { error } = await supabase
      .from('dish_serving_options')
      .update({ label: u.row.label, price: u.row.price, quantity: u.row.quantity, unit: u.row.unit, sort_order: u.index, updated_at: new Date().toISOString() })
      .eq('id', u.id);
    if (error) throw error;
  }
  for (const ins of inserts) {
    const { error } = await supabase.from('dish_serving_options').insert({
      dish_id: dish.id,
      label: ins.row.label,
      price: ins.row.price,
      quantity: ins.row.quantity,
      unit: ins.row.unit,
      sort_order: ins.index,
    });
    if (error) throw error;
  }
}

async function replaceRemovableIngredients(
  supabase: Db,
  dish: ScopedDish,
  labels: string[]
): Promise<void> {
  const existing = dish.ingredients2;
  const keptIds = new Set<string>();
  const updates: { id: string; index: number; label: string }[] = [];
  const inserts: { index: number; label: string }[] = [];
  labels.forEach((label, index) => {
    const match = existing.find((i) => normalizeName(i.label) === normalizeName(label) && !keptIds.has(i.id));
    if (match) {
      keptIds.add(match.id);
      updates.push({ id: match.id, index, label });
    } else {
      inserts.push({ index, label });
    }
  });
  const toDelete = existing.filter((i) => !keptIds.has(i.id)).map((i) => i.id);
  if (toDelete.length > 0) {
    const { error } = await supabase.from('dish_removable_ingredients').delete().in('id', toDelete);
    if (error) throw error;
  }
  for (const u of updates) {
    const { error } = await supabase
      .from('dish_removable_ingredients')
      .update({ label: u.label, sort_order: u.index, updated_at: new Date().toISOString() })
      .eq('id', u.id);
    if (error) throw error;
  }
  for (const ins of inserts) {
    const { error } = await supabase.from('dish_removable_ingredients').insert({
      dish_id: dish.id,
      label: ins.label,
      sort_order: ins.index,
    });
    if (error) throw error;
  }
}

async function replaceVariants(
  supabase: Db,
  dish: ScopedDish,
  rows: { name: string; additionalPrice: string }[]
): Promise<void> {
  const existing = dish.variants;
  const keptIds = new Set<string>();
  const updates: { id: string; index: number; row: { name: string; additionalPrice: string } }[] = [];
  const inserts: { index: number; row: { name: string; additionalPrice: string } }[] = [];
  rows.forEach((row, index) => {
    const match = existing.find((v) => normalizeName(v.name) === normalizeName(row.name) && !keptIds.has(v.id));
    if (match) {
      keptIds.add(match.id);
      updates.push({ id: match.id, index, row });
    } else {
      inserts.push({ index, row });
    }
  });
  const toDelete = existing.filter((v) => !keptIds.has(v.id)).map((v) => v.id);
  if (toDelete.length > 0) {
    const { error } = await supabase.from('dish_variants').delete().in('id', toDelete);
    if (error) throw error;
  }
  for (const u of updates) {
    const { error } = await supabase
      .from('dish_variants')
      .update({ name: u.row.name, additional_price: u.row.additionalPrice, sort_order: u.index, updated_at: new Date().toISOString() })
      .eq('id', u.id);
    if (error) throw error;
  }
  for (const ins of inserts) {
    const { error } = await supabase.from('dish_variants').insert({
      dish_id: dish.id,
      name: ins.row.name,
      additional_price: ins.row.additionalPrice,
      sort_order: ins.index,
    });
    if (error) throw error;
  }
}

/** Re-reads variants from the database so in-memory state uses real row IDs. */
async function refreshVariants(supabase: Db, dish: ScopedDish): Promise<void> {
  const { data, error } = await supabase
    .from('dish_variants')
    .select('id, name, additional_price, sort_order')
    .eq('dish_id', dish.id)
    .order('sort_order', { ascending: true });
  if (error) throw error;
  dish.variants = ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    name: String(r.name ?? ''),
    additionalPrice: String(r.additional_price ?? ''),
    sortOrder: Number(r.sort_order ?? 0),
  }));
}

/** Re-reads serving options from the database so in-memory state uses real row IDs. */
async function refreshOptions(supabase: Db, dish: ScopedDish): Promise<void> {
  const { data, error } = await supabase
    .from('dish_serving_options')
    .select('id, label, price, quantity, unit, sort_order')
    .eq('dish_id', dish.id)
    .order('sort_order', { ascending: true });
  if (error) throw error;
  dish.options = ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    label: String(r.label ?? ''),
    price: String(r.price ?? ''),
    quantity: r.quantity === null ? null : Number(r.quantity),
    unit: (r.unit === 'cl' || r.unit === 'ml' || r.unit === 'oz') ? String(r.unit) : null,
    sortOrder: Number(r.sort_order ?? 0),
  }));
}

interface LoadedMenu {
  dishes: ScopedDish[];
}

async function loadScopedMenu(supabase: Db, restaurantId: string, resourceType: string, resourceId: string): Promise<LoadedMenu> {
  const scopeCol = resourceType === 'department' ? 'department_id' : 'event_id';
  const { data, error } = await supabase
    .from('dishes')
    .select('id, name, description, ingredients, allergy, price, section, category, serving, abv, available, image_url')
    .eq('restaurant_id', restaurantId)
    .eq(scopeCol, resourceId)
    .order('sort_order', { ascending: true });
  if (error) throw error;
  const rows = (data ?? []) as Array<Record<string, unknown>>;
  const dishes: ScopedDish[] = rows.map((r) => ({
    id: String(r.id),
    name: String(r.name ?? ''),
    description: String(r.description ?? ''),
    ingredients: String(r.ingredients ?? ''),
    allergy: String(r.allergy ?? ''),
    price: String(r.price ?? ''),
    section: String(r.section ?? 'food'),
    category: String(r.category ?? ''),
    serving: String(r.serving ?? ''),
    abv: String(r.abv ?? ''),
    available: r.available !== false,
    hasImage: Boolean(r.image_url),
    imageUrl: String(r.image_url ?? ''),
    options: [],
    variants: [],
    ingredients2: [],
  }));
  if (dishes.length > 0) {
    const ids = dishes.map((d) => d.id);
    const [optRes, varRes, ingRes] = await Promise.all([
      supabase.from('dish_serving_options').select('id, dish_id, label, price, quantity, unit, sort_order, is_active').in('dish_id', ids).order('sort_order', { ascending: true }),
      supabase.from('dish_variants').select('id, dish_id, name, additional_price, sort_order, is_active').in('dish_id', ids).order('sort_order', { ascending: true }),
      supabase.from('dish_removable_ingredients').select('id, dish_id, label, sort_order, is_active').in('dish_id', ids).order('sort_order', { ascending: true }),
    ]);
    if (optRes.error) throw optRes.error;
    if (varRes.error) throw varRes.error;
    if (ingRes.error) throw ingRes.error;
    const byId = new Map(dishes.map((d) => [d.id, d]));
    for (const o of (optRes.data ?? []) as Array<Record<string, unknown>>) {
      if (o.is_active === false) continue;
      byId.get(String(o.dish_id))?.options.push({
        id: String(o.id), label: String(o.label ?? ''), price: String(o.price ?? ''),
        quantity: o.quantity === null ? null : Number(o.quantity),
        unit: (o.unit === 'cl' || o.unit === 'ml' || o.unit === 'oz') ? String(o.unit) : null,
        sortOrder: Number(o.sort_order ?? 0),
      });
    }
    for (const v of (varRes.data ?? []) as Array<Record<string, unknown>>) {
      if (v.is_active === false) continue;
      byId.get(String(v.dish_id))?.variants.push({
        id: String(v.id), name: String(v.name ?? ''), additionalPrice: String(v.additional_price ?? ''), sortOrder: Number(v.sort_order ?? 0),
      });
    }
    for (const i of (ingRes.data ?? []) as Array<Record<string, unknown>>) {
      if (i.is_active === false) continue;
      byId.get(String(i.dish_id))?.ingredients2.push({ id: String(i.id), label: String(i.label ?? ''), sortOrder: Number(i.sort_order ?? 0) });
    }
  }
  return { dishes };
}

function menuContextText(menu: LoadedMenu): string {
  if (menu.dishes.length === 0) return '(This menu is currently empty.)';
  return menu.dishes
    .map((d) => {
      const parts = [
        `name: ${d.name}`,
        `section: ${d.section}`,
        `category: ${d.category}`,
        `price: ${d.price || '(none)'}`,
        d.serving ? `serving: ${d.serving}` : '',
        d.abv ? `abv: ${d.abv}` : '',
        `available: ${d.available ? 'yes' : 'no (sold out)'}`,
        `image: ${d.hasImage ? 'yes' : 'no'}`,
        d.description ? `description: ${d.description.slice(0, 120)}` : '',
        d.options.length > 0
          ? `serving sizes: ${d.options.map((o) => `${o.label}=${o.price}`).join(', ')}`
          : '',
        d.variants.length > 0
          ? `variants: ${d.variants.map((v) => `${v.name}=+${v.additionalPrice}`).join(', ')}`
          : '',
        d.ingredients2.length > 0
          ? `removable ingredients: ${d.ingredients2.map((i) => i.label).join(', ')}`
          : '',
      ].filter(Boolean);
      return `- ${parts.join('; ')}`;
    })
    .join('\n');
}

/**
 * Extracts the JSON envelope from a model reply. Models sometimes wrap the
 * object in prose or code fences, so the parser strips fences and then takes
 * the FIRST balanced JSON object (brace-aware, string-aware) instead of the
 * naive first-{-to-last-} slice, which breaks when prose follows the object.
 */
function extractBalancedObject(raw: string): string | null {
  let start = -1;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '{') { start = i; break; }
  }
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return raw.slice(start, i + 1);
    }
  }
  return null;
}

function parseEnvelope(raw: string): { reply: string; taskComplete: boolean; unsupported: boolean; actions: AssistantAction[] } | null {
  const cleaned = raw.replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '').trim();
  const candidates = [cleaned, raw];
  for (const candidate of candidates) {
    let parsed: unknown = null;
    const direct = candidate.trim();
    try {
      parsed = JSON.parse(direct);
    } catch {
      const obj = extractBalancedObject(candidate);
      if (!obj) continue;
      try {
        parsed = JSON.parse(obj);
      } catch {
        continue;
      }
    }
    if (!isRecord(parsed) || typeof parsed.reply !== 'string') continue;
    const rawActions = Array.isArray(parsed.actions) ? parsed.actions : parsed.action ? [parsed.action] : [];
    const actions = (rawActions as unknown[]).filter(isRecord).map((a) => a as AssistantAction);
    return {
      reply: parsed.reply.trim(),
      taskComplete: parsed.taskComplete === true,
      unsupported: parsed.unsupported === true,
      actions,
    };
  }
  return null;
}

function buildSummary(
  taskNumber: number,
  title: string,
  hostMessages: string[],
  clarifications: string[],
  actions: ActionOutcome[]
): { markdown: string; outcome: string } {
  const allOk = actions.every((a) => a.status === 'success');
  const lines: string[] = [];
  lines.push(`## Task ${taskNumber}: ${title}`);
  if (hostMessages.length > 0) {
    lines.push('', '**Host requested:**');
    for (const m of hostMessages) lines.push(`- ${m}`);
  }
  if (clarifications.length > 0) {
    lines.push('', '**Clarifications:**');
    for (const c of clarifications) lines.push(`- ${c}`);
  }
  lines.push('', '**Operations performed (backend-confirmed):**');
  if (actions.length === 0) lines.push('- None (conversation only, no changes made).');
  for (const a of actions) {
    lines.push(`- ${a.status === 'success' ? 'Done' : 'FAILED'}: ${a.op} — ${a.target}${a.detail ? ` — ${a.detail}` : ''}`);
  }
  lines.push('', `**Outcome:** ${allOk ? 'Completed successfully.' : 'Partially completed — see failed operations above.'}`);
  return { markdown: lines.join('\n'), outcome: allOk ? 'Completed' : 'Partially completed' };
}

interface TaskRow {
  id: string;
  task_number: number;
  title: string;
}

async function closeOpenTasks(
  supabase: Db,
  restaurantId: string,
  resourceType: string,
  resourceId: string,
  excludeTaskId: string | null
): Promise<void> {
  let query = supabase
    .from('host_chat_tasks')
    .select('id, task_number, title')
    .eq('restaurant_id', restaurantId)
    .eq('resource_type', resourceType)
    .eq('resource_id', resourceId)
    .eq('outcome', '')
    .order('task_number', { ascending: true });
  if (excludeTaskId) query = query.neq('id', excludeTaskId);
  const { data, error } = await query;
  if (error) throw error;
  for (const task of (data ?? []) as unknown as TaskRow[]) {
    const summary = await buildSummaryFromTask(supabase, task, 'Resolved when a new task started.');
    await supabase
      .from('host_chat_tasks')
      .update({ markdown_summary: summary.markdown, outcome: summary.outcome })
      .eq('id', task.id);
  }
}

/** Deterministic summary built ONLY from stored backend-confirmed records. */
async function buildSummaryFromTask(
  supabase: Db,
  task: TaskRow,
  fallbackOutcome: string
): Promise<{ markdown: string; outcome: string }> {
  const { data, error } = await supabase
    .from('host_chat_messages')
    .select('role, content')
    .eq('task_id', task.id)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true });
  if (error) throw error;
  const rows = (data ?? []) as Array<{ role: string; content: string }>;
  const hostMessages: string[] = [];
  const clarifications: string[] = [];
  const actions: ActionOutcome[] = [];
  for (const row of rows) {
    if (row.role === 'host') hostMessages.push(row.content);
    else if (row.role === 'assistant' && row.content) clarifications.push(row.content);
    else if (row.role === 'system') {
      try {
        const rec = JSON.parse(row.content) as ActionOutcome;
        if (rec && typeof rec.op === 'string') actions.push(rec);
      } catch {
        // ignore non-JSON system rows
      }
    }
  }
  const summary = buildSummary(task.task_number, task.title, hostMessages, clarifications, actions);
  return summary;
}

async function loadMemory(
  supabase: Db,
  restaurantId: string,
  resourceType: string,
  resourceId: string,
  excludedMessageId: string
): Promise<{ summaries: string[]; recent: { role: string; content: string }[] }> {
  const { data: tasks, error: tasksError } = await supabase
    .from('host_chat_tasks')
    .select('task_number, title, markdown_summary, outcome')
    .eq('restaurant_id', restaurantId)
    .eq('resource_type', resourceType)
    .eq('resource_id', resourceId)
    .neq('outcome', '')
    .order('task_number', { ascending: false })
    .limit(25);
  if (tasksError) throw tasksError;

  // Only real conversation messages count toward the history limit;
  // system action-outcome rows are persisted but never sent to the LLM.
  let messagesQuery = supabase
    .from('host_chat_messages')
    .select('role, content')
    .eq('restaurant_id', restaurantId)
    .eq('resource_type', resourceType)
    .eq('resource_id', resourceId)
    .in('role', ['host', 'assistant']);
  if (excludedMessageId) messagesQuery = messagesQuery.neq('id', excludedMessageId);
  const { data: messages, error: messagesError } = await messagesQuery
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(RECENT_MESSAGE_LIMIT);
  if (messagesError) throw messagesError;

  const summaries = ((tasks ?? []) as Array<Record<string, unknown>>)
    .map((t) => {
      const markdown = String(t.markdown_summary ?? '').trim();
      return markdown
        ? `Task ${t.task_number} — ${t.title}:\n${markdown}`
        : `Task ${t.task_number} — ${t.title}: ${String(t.outcome ?? '')}`;
    })
    .reverse();
  const recent = ((messages ?? []) as Array<Record<string, unknown>>)
    .reverse()
    .map((m) => ({ role: String(m.role), content: String(m.content ?? '') }));
  return { summaries, recent };
}

type VisionResolution =
  | { kind: 'none' }
  | { kind: 'image'; dish: ScopedDish }
  | { kind: 'missing-image'; dish: ScopedDish }
  | { kind: 'ambiguous'; dishes: ScopedDish[] };

function findNamedDishes(dishes: ScopedDish[], text: string): ScopedDish[] {
  const normalizedText = normalizeName(text);
  return dishes.filter((dish) => {
    const normalizedName = normalizeName(dish.name);
    return normalizedName.length > 0 && normalizedText.includes(normalizedName);
  });
}

function findVisionDish(
  dishes: ScopedDish[],
  message: string,
  memory: { summaries: string[]; recent: { role: string; content: string }[] },
): VisionResolution {
  const currentMatches = findNamedDishes(dishes, message);
  if (currentMatches.length > 1) return { kind: 'ambiguous', dishes: currentMatches };

  let dish = currentMatches[0];
  if (!dish) {
    const contextTexts = [
      ...memory.summaries,
      ...memory.recent.map((entry) => entry.content),
    ];
    for (let index = contextTexts.length - 1; index >= 0; index -= 1) {
      const contextMatches = findNamedDishes(dishes, contextTexts[index]);
      if (contextMatches.length > 1) return { kind: 'ambiguous', dishes: contextMatches };
      if (contextMatches.length === 1) {
        dish = contextMatches[0];
        break;
      }
    }
  }

  if (!dish) return { kind: 'none' };
  if (!dish.hasImage || !dish.imageUrl.trim()) return { kind: 'missing-image', dish };
  return { kind: 'image', dish };
}

function visionContextText(resolution: VisionResolution): string {
  if (resolution.kind === 'image') {
    return `--- IMAGE CONTEXT ---\nExactly one dish was resolved: "${resolution.dish.name}". Its existing image is attached to this request. You may describe only what the model can actually inspect in that attached image.`;
  }
  if (resolution.kind === 'missing-image') {
    return `--- IMAGE CONTEXT ---\nThe host's dish reference was resolved to "${resolution.dish.name}", but its image_url is empty. Tell the host that no image is currently available and do not claim to have visually inspected it.`;
  }
  if (resolution.kind === 'ambiguous') {
    return `--- IMAGE CONTEXT ---\nThe host's dish reference is ambiguous between: ${resolution.dishes.map((dish) => dish.name).join(', ')}. Ask which dish they mean. Do not attach or describe any image.`;
  }
  return '--- IMAGE CONTEXT ---\nNo single dish was resolved for this request. Do not attach or describe a dish image.';
}

function streamResponse(run: (emit: (event: unknown) => void) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event: unknown) => {
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };
      try {
        await run(emit);
      } catch (err) {
        emit({ type: 'result', error: err instanceof Error ? err.message : 'The assistant failed to finish.' });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
    },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  const body = await req.json().catch(() => null);
  const action = body?.action as string | undefined;
  const resourceType = body?.resourceType as string | undefined;
  const resourceId = body?.resourceId as string | undefined;

  if (resourceType !== 'department' && resourceType !== 'event') {
    return json({ error: 'Invalid resource type.' }, 400);
  }
  if (!resourceId) return json({ error: 'Missing resource.' }, 400);

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supabase = createClient(supabaseUrl, serviceKey);

  const userId = await verifyUser(supabase, req);
  if (!userId) return json({ error: 'Please sign in to continue.' }, 401);

  // ── Ownership: identity comes from the verified token, never the body. ──
  const { data: restaurant, error: restaurantError } = await supabase
    .from('restaurants')
    .select('id, name, currency, status, owner_id')
    .eq('id', body?.restaurantId ?? '')
    .maybeSingle();
  if (restaurantError) throw restaurantError;
  if (!restaurant) return json({ error: 'Restaurant not found.' }, 404);
  const restaurantRow = restaurant as Record<string, unknown>;
  if (restaurantRow.owner_id !== userId) return json({ error: 'You do not have access to this restaurant.' }, 403);
  if (restaurantRow.status === 'Deactivated' || restaurantRow.status === 'Blocked') {
    return json({ error: 'This restaurant account is not active.' }, 403);
  }
  const restaurantId = String(restaurantRow.id);

  // ── Resource scope: the department/event must belong to this restaurant. ──
  // Departments archive via an `archived` boolean; events archive via a
  // `'archived'` status value, so the two cannot share one predicate.
  const resourceTable = resourceType === 'department' ? 'departments' : 'events';
  const archivedColumn = resourceType === 'department' ? 'archived' : 'status';
  const { data: resource, error: resourceError } = await supabase
    .from(resourceTable)
    .select(`id, name, ${archivedColumn}`)
    .eq('id', resourceId)
    .eq('restaurant_id', restaurantId)
    .maybeSingle();
  if (resourceError) throw resourceError;
  if (!resource) return json({ error: `This ${resourceType} was not found in your restaurant.` }, 404);
  const resourceRecord = resource as Record<string, unknown>;
  const isArchived = resourceType === 'department'
    ? resourceRecord.archived === true
    : String(resourceRecord.status ?? '') === 'archived';
  if (isArchived) {
    return json({ error: `This ${resourceType} is archived.` }, 400);
  }
  const resourceName = String(resourceRecord.name ?? '');

  // ── Host credit gate (same RPC as Visitor Chat). ──
  const { data: creditBalance, error: creditError } = await supabase
    .rpc('check_host_credit', { p_restaurant_id: restaurantId });
  if (creditError) throw creditError;
  if (Number(creditBalance ?? 0) <= 0) {
    return json({ error: 'This restaurant has no LLM credits remaining. Please ask the Virgo team to add credits.' }, 403);
  }

  if (action === 'history') {
    const { data: tasks, error: tasksError } = await supabase
      .from('host_chat_tasks')
      .select('id, task_number, title, markdown_summary, outcome, created_at')
      .eq('restaurant_id', restaurantId)
      .eq('resource_type', resourceType)
      .eq('resource_id', resourceId)
      .order('task_number', { ascending: true });
    if (tasksError) throw tasksError;
    const { data: messages, error: messagesError } = await supabase
      .from('host_chat_messages')
      .select('id, task_id, role, content, created_at')
      .eq('restaurant_id', restaurantId)
      .eq('resource_type', resourceType)
      .eq('resource_id', resourceId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(500);
    if (messagesError) throw messagesError;
    return json({ tasks: tasks ?? [], messages: messages ?? [] });
  }

  if (action === 'confirm-delete') {
    const dishId = asText(body?.dishId);
    const taskId = asText(body?.taskId);
    if (!dishId) return json({ error: 'Missing dish.' }, 400);
    if (!taskId) return json({ error: 'Missing task.' }, 400);

    const { data: task, error: taskError } = await supabase
      .from('host_chat_tasks')
      .select('id, task_number, title')
      .eq('id', taskId)
      .eq('restaurant_id', restaurantId)
      .eq('resource_type', resourceType)
      .eq('resource_id', resourceId)
      .maybeSingle();
    if (taskError) throw taskError;
    if (!task) return json({ error: 'Task not found for this department or event.' }, 403);

    // The dish must still exist inside THIS resource's scope.
    const scopeCol = resourceType === 'department' ? 'department_id' : 'event_id';
    const { data: dishRow, error: dishError } = await supabase
      .from('dishes')
      .select('id, name')
      .eq('id', dishId)
      .eq('restaurant_id', restaurantId)
      .eq(scopeCol, resourceId)
      .maybeSingle();
    if (dishError) throw dishError;
    if (!dishRow) return json({ error: 'That dish no longer exists in this menu.' }, 404);
    const dishName = String((dishRow as Record<string, unknown>).name ?? '');

    const { error: deleteError } = await supabase
      .from('dishes')
      .delete()
      .eq('id', dishId)
      .eq('restaurant_id', restaurantId)
      .eq(scopeCol, resourceId);
    if (deleteError) throw deleteError;

    const { error: confirmMsgError } = await supabase.from('host_chat_messages').insert({
      restaurant_id: restaurantId,
      resource_type: resourceType,
      resource_id: resourceId,
      host_user_id: userId,
      task_id: taskId,
      role: 'host',
      content: `Confirmed deletion of "${dishName}".`,
    });
    if (confirmMsgError) throw confirmMsgError;
    const { error: actionMsgError } = await supabase.from('host_chat_messages').insert({
      restaurant_id: restaurantId,
      resource_type: resourceType,
      resource_id: resourceId,
      host_user_id: userId,
      task_id: taskId,
      role: 'system',
      content: JSON.stringify({
        op: 'delete_dish', target: dishName, status: 'success',
        detail: 'Deleted after explicit host confirmation.', } as ActionOutcome),
    });
    if (actionMsgError) throw actionMsgError;

    return json({ deleted: true, dishName, taskId });
  }

  if (action !== 'send' && action !== 'resume') return json({ error: 'Unknown action.' }, 400);

  const isResume = action === 'resume';
  const resumeResults = Array.isArray(body?.results)
    ? (body.results as unknown[]).map((r) => asText(r)).filter(Boolean).slice(0, 10)
    : [];
  const resumeImageDishId = asText(body?.imageDishId);
  const message = isResume
    ? `--- CONFIRMATION RESULT (backend-confirmed) ---\n${resumeResults.map((r) => `- ${r}`).join('\n')}\nThe host has decided on every confirmation that was waiting. Do not ask for those confirmations again and do not repeat those actions. Continue the host's original request from the conversation above: if a step remains (for example describing a just-generated image that is attached), do it now in your next bubble; if everything is resolved, give a short final bubble with NO actions and "taskComplete": true.`
    : asText(body?.message);
  if (!message) return json({ error: 'Type a request first.' }, 400);
  if (!isResume && message.length > MAX_MESSAGE_CHARS) return json({ error: 'That message is too long. Please shorten it.' }, 413);
  if (isResume && !asText(body?.taskId)) return json({ error: 'Missing task.' }, 400);

  // ── Rate limits (durable, same RPC as Visitor Chat). ──
  const ip = clientIp(req);
  const [ipOk, restaurantOk] = await Promise.all([
    supabase.rpc('consume_rate_limit', { p_key: `menu-assistant:ip:${ip}`, p_limit: IP_MAX_PER_WINDOW, p_window_seconds: IP_WINDOW_SECONDS }),
    supabase.rpc('consume_rate_limit', { p_key: `menu-assistant:restaurant:${restaurantId}`, p_limit: RESTAURANT_MAX_PER_WINDOW, p_window_seconds: RESTAURANT_WINDOW_SECONDS }),
  ]);
  if (ipOk.error) throw ipOk.error;
  if (restaurantOk.error) throw restaurantOk.error;
  if (ipOk.data !== true || restaurantOk.data !== true) {
    return json({ error: 'Too many assistant requests in a short time. Please wait a moment and try again.' }, 429);
  }

  return streamResponse(async (emit) => {
    emit({ type: 'activity', label: `Opening the ${resourceName} menu` });

    // ── Task lifecycle ──
    const requestedTaskId = asText(body?.taskId);
    let task: TaskRow;
    if (requestedTaskId) {
      const { data: existingTask, error: taskError } = await supabase
        .from('host_chat_tasks')
        .select('id, task_number, title')
        .eq('id', requestedTaskId)
        .eq('restaurant_id', restaurantId)
        .eq('resource_type', resourceType)
        .eq('resource_id', resourceId)
        .maybeSingle();
      if (taskError) throw taskError;
      if (!existingTask) return void emit({ type: 'result', error: 'That conversation task does not belong to this department or event.' });
      task = existingTask as unknown as TaskRow;
    } else {
      await closeOpenTasks(supabase, restaurantId, resourceType, resourceId, null);
      const { data: allocated, error: allocError } = await supabase
        .rpc('allocate_host_chat_task_number', {
          p_restaurant_id: restaurantId,
          p_resource_type: resourceType,
          p_resource_id: resourceId,
          p_title: message.slice(0, 80),
        });
      if (allocError) throw allocError;
      const row = (allocated ?? [])[0] as { task_id: string; task_number: number } | undefined;
      if (!row) throw new Error('Could not start a conversation task.');
      task = { id: row.task_id, task_number: Number(row.task_number), title: message.slice(0, 80) };
    }

    let currentMessageId = '';
    if (!isResume) {
      const { data: hostMessage, error: hostMsgError } = await supabase.from('host_chat_messages').insert({
        restaurant_id: restaurantId,
        resource_type: resourceType,
        resource_id: resourceId,
        host_user_id: userId,
        task_id: task.id,
        role: 'host',
        content: message,
      }).select('id').maybeSingle();
      if (hostMsgError) throw hostMsgError;
      if (!hostMessage) throw new Error('Could not save the host message.');
      currentMessageId = String((hostMessage as Record<string, unknown>).id ?? '');
    }

    emit({ type: 'activity', label: 'Loading your menu' });
    const menu = await loadScopedMenu(supabase, restaurantId, resourceType, resourceId);

    emit({ type: 'activity', label: 'Loading conversation memory' });
    const memory = await loadMemory(supabase, restaurantId, resourceType, resourceId, currentMessageId);
    const audit = runMenuAudit(menu.dishes);

    // ── System prompt: Admin-configured value, or the built-in default. ──
    const { data: promptRow, error: promptError } = await supabase
      .from('app_config')
      .select('value')
      .eq('key', ASSISTANT_PROMPT_KEY)
      .maybeSingle();
    if (promptError) throw promptError;
    const savedPrompt = ((promptRow?.value as { text?: string } | undefined)?.text ?? '').trim();
    const assistantPrompt = savedPrompt || DEFAULT_PROMPT;

    const envelopeInstructions = `

--- OUTPUT FORMAT (mandatory) ---
Respond with ONLY one JSON object, no other text:
{"reply": "<what you say to the host>", "taskComplete": <true|false>, "unsupported": <true|false>, "actions": [...]}

Use "taskComplete": true only when the host's whole request has been fully resolved (all actions succeeded, or no action was needed). A clarification reply must use taskComplete: false and NO actions.
Multi-step requests: your reply is ONE chat bubble. If the host asked for several steps and later steps depend on earlier results, do the next step now, keep that bubble short, and set "taskComplete": false. The backend executes your actions, reports the confirmed results back to you, and asks you to continue with the next bubble. Never repeat an action the backend already confirmed. Set "taskComplete": true only in the final bubble.
Use "unsupported": true only for requests you cannot do (e.g. combos, orders, payments) and explain in reply.

Supported action types (use the dish NAME as it appears in the menu; never invent IDs):
{"type":"create_dish","name":"...","section":"food|drinks|add_on","category":"<valid category for the section>","description":"...","ingredients":"...","allergy":"...","price":"40","serving":"...","abv":"4.5%","available":true,"servingOptions":[{"quantity":"25","unit":"cl","price":"40"} or {"name":"Large","price":"60"}],"variants":[{"name":"Extra shot","additionalPrice":"5"}],"removableIngredients":["Cheese","Onion"]}
{"type":"update_dish","dish":"Cappuccino","fields":{"price":"60"}}
  - fields may contain any of: name, description, ingredients, allergy, price, serving, abv, available (true/false), section, category. Only include fields the host asked to change.
{"type":"set_serving_option","dish":"Cappuccino","option":{"quantity":"25","unit":"cl","price":"40"} or {"name":"Small","price":"40"}}
{"type":"remove_serving_option","dish":"Cappuccino","option":{"name":"Small"} or {"quantity":"25","unit":"cl"}}
{"type":"set_variant","dish":"Latte","variant":{"name":"Oat milk","additionalPrice":"5"}}
{"type":"remove_variant","dish":"Latte","variantName":"Oat milk"}
{"type":"add_removable_ingredient","dish":"Burger","label":"Pickles"}
{"type":"remove_removable_ingredient","dish":"Burger","label":"Pickles"}
{"type":"delete_dish","dish":"Cappuccino"}
{"type":"request_image_generation","dish":"Cappuccino"}

Rules:
- If a dish has several serving sizes and the host does not say which one, DO NOT act. Ask which size in reply.
- If several dishes match a name, DO NOT act. Ask which dish.
- Menu audits are read-only: when the host asks for an audit, review or menu feedback, reply with the findings from the MENU AUDIT section and take NO actions unless the host then asks you to fix a specific item.
- Prices are plain numbers with no currency text.
- For add-on items use section "add_on" with category "food_add_ons" (food) or "drink_add_ons" (drinks).
- Deletion: when the host asks to delete a dish, ALWAYS emit the delete_dish action immediately. The system asks the host to confirm — do NOT ask "are you sure" yourself in reply and do NOT refuse because deletion is destructive. Never emit delete_dish twice for the same request.`;

    // ── LLM request through the existing chatModel configuration. ──
    emit({ type: 'activity', label: 'Consulting the AI model' });
    const { data: configRow, error: configError } = await supabase
      .from('model_settings')
      .select('provider, api_key, model, endpoint, reasoning_enabled, temperature, max_output_tokens')
      .eq('key', 'chatModel')
      .maybeSingle();
    if (configError) throw configError;
    if (!configRow?.api_key || !configRow?.endpoint || !configRow?.model) {
      return void emit({ type: 'result', error: 'Admin has not set the chat model.' });
    }

    const historyForLlm = memory.recent
      .filter((m) => m.role === 'host' || m.role === 'assistant')
      .map((m) => ({ role: m.role === 'host' ? 'user' : 'assistant', content: m.content }));

    // ── Vision: resolve the current message first, then the existing scoped
    // conversation context. Only one confirmed dish with an image is attached.
    // ──
    const resumeDish = isResume && resumeImageDishId
      ? menu.dishes.find((d) => d.id === resumeImageDishId && d.hasImage && d.imageUrl.trim())
      : undefined;
    const visionResolution = resumeDish
      ? { kind: 'image' as const, dish: resumeDish }
      : findVisionDish(menu.dishes, message, memory);
    const visionDish = visionResolution.kind === 'image' ? visionResolution.dish : null;
    const userContent: unknown = visionDish
      ? [
          { type: 'text', text: message },
          { type: 'image_url', image_url: { url: visionDish.imageUrl } },
        ]
      : message;

    // ── Multi-step loop: one model round = one chat bubble. After actions
    // execute, confirmed outcomes go back to the model so it can continue
    // the host's request in the next bubble. Capped to prevent runaway
    // rounds and credit burn; confirmation/image proposals stop the loop
    // (host confirmation queue is a later step).
    const MAX_ROUNDS = 3;
    const allOutcomes: ActionOutcome[] = [];
    const replies: string[] = [];
    let confirmationRequired: { type: 'delete_dish'; dishId: string; dishName: string } | null = null;
    let imageProposal: { dishId: string; dishName: string } | null = null;
    let pendingConfirmations: { kind: 'delete' | 'image'; dishId: string; dishName: string }[] = [];
    let hardFailure = false;
    let lastEnvelope: { reply: string; taskComplete: boolean; unsupported: boolean; actions: AssistantAction[] } | null = null;
    let verified: { name: string; price: string; available: boolean }[] = [];
    let conversationMessages: unknown[] = [
      ...historyForLlm,
      { role: 'user', content: userContent },
    ];
    let round = 0;
    while (round < MAX_ROUNDS) {
    round += 1;
    if (round > 1) emit({ type: 'activity', label: 'Continuing with the next step' });

    const requestBody: Record<string, unknown> = {
      model: configRow.model,
      temperature: Number(configRow.temperature ?? 0.8),
      max_tokens: Number(configRow.max_output_tokens ?? 1500),
      messages: [
        {
          role: 'system',
          content:
            `${assistantPrompt}\n${envelopeInstructions}\n\n` +
            `${buildCategoryInventory(menu.dishes)}\n\n` +
            `--- CURRENT MENU (${resourceType}: ${resourceName}) ---\n${menuContextText(menu)}\n\n` +
            `${auditContextText(audit)}\n\n` +
            `${visionContextText(visionResolution)}\n\n` +
            (memory.summaries.length > 0
              ? `--- PREVIOUS COMPLETED TASKS (working memory) ---\n${memory.summaries.join('\n')}\n\n`
              : '') +
            `Only the dishes listed above exist. The database is the source of truth.`,
        },
        ...conversationMessages,
      ],
    };

    const provider = String(configRow.provider ?? '');
    const isVenice = configRow.endpoint.includes('venice.ai') || provider.toLowerCase().includes('venice');
    if (isVenice) {
      if (String(configRow.model).includes('luna-pro')) {
        requestBody.reasoning_effort = configRow.reasoning_enabled === true ? 'medium' : 'low';
      } else {
        requestBody.reasoning = { enabled: configRow.reasoning_enabled === true };
      }
    }

    let finalRequestBody: Record<string, unknown> = requestBody;
    let aiResponse = await fetch(String(configRow.endpoint), {
      method: 'POST',
      headers: providerHeaders(provider, String(configRow.api_key)),
      body: JSON.stringify(requestBody),
    });
    // Text-only fallback: a model or provider without vision support rejects
    // the multimodal message part with an HTTP error. Retry once with the
    // plain-text message and explicitly prevent visual claims.
    if (!aiResponse.ok && visionDish) {
      emit({ type: 'activity', label: 'Retrying without the image' });
      const originalMessages = requestBody.messages as unknown[];
      const textOnlyBody: Record<string, unknown> = {
        ...requestBody,
        messages: originalMessages.map((entry, index) => {
          if (!isRecord(entry)) return entry;
          if (index === 0) {
            return {
              ...entry,
              content: `${String(entry.content ?? '')}\n\n--- VISION LIMITATION ---\nThe provider rejected the image attachment. Answer from text and menu data only; do not claim to have inspected image pixels.`,
            };
          }
          return index === originalMessages.length - 1 ? { role: 'user', content: message } : entry;
        }),
      };
      finalRequestBody = textOnlyBody;
      aiResponse = await fetch(String(configRow.endpoint), {
        method: 'POST',
        headers: providerHeaders(provider, String(configRow.api_key)),
        body: JSON.stringify(textOnlyBody),
      });
    }
    if (!aiResponse.ok) {
      const detail = await aiResponse.text().catch(() => '');
      return void emit({
        type: 'result',
        error: `The AI model could not answer right now (HTTP ${aiResponse.status}). ${detail.slice(0, 200)}`.trim(),
      });
    }
    const payload = await aiResponse.json().catch(() => null);
    const raw = typeof payload?.choices?.[0]?.message?.content === 'string'
      ? payload.choices[0].message.content
      : '';
    let envelope = raw ? parseEnvelope(raw) : null;

    // The model occasionally answers in prose and drops the JSON envelope.
    // One corrective retry with the format requirement restated as the last
    // message; a second failure is reported to the host as-is.
    if (!envelope) {
      const retryBody: Record<string, unknown> = {
        ...finalRequestBody,
        messages: [
          ...finalRequestBody.messages as unknown[],
          { role: 'assistant', content: raw || '(empty reply)' },
          { role: 'user', content: 'Your previous answer did not follow the mandatory output format. Answer the same request again as ONLY one JSON object with reply, taskComplete, unsupported and actions.' },
        ],
      };
      const retryResponse = await fetch(String(configRow.endpoint), {
        method: 'POST',
        headers: providerHeaders(provider, String(configRow.api_key)),
        body: JSON.stringify(retryBody),
      });
      if (retryResponse.ok) {
        const retryPayload = await retryResponse.json().catch(() => null);
        const retryRaw = typeof retryPayload?.choices?.[0]?.message?.content === 'string'
          ? retryPayload.choices[0].message.content
          : '';
        envelope = retryRaw ? parseEnvelope(retryRaw) : null;
        const retryIn = Number(retryPayload?.usage?.prompt_tokens);
        const retryOut = Number(retryPayload?.usage?.completion_tokens);
        if (Number.isFinite(retryIn) && Number.isFinite(retryOut)) {
          await supabase.from('llm_usage').insert({
            restaurant_id: restaurantId, input_tokens: Math.round(retryIn), output_tokens: Math.round(retryOut),
          });
          const retryCredits = (retryIn + retryOut) / 900000;
          if (retryCredits > 0) {
            await supabase.rpc('deduct_host_credit', { p_restaurant_id: restaurantId, p_credits: retryCredits });
          }
        }
      }
    }
    if (!envelope || !envelope.reply) {
      if (replies.length === 0) {
        return void emit({ type: 'result', error: 'The AI model returned a reply that could not be used. Try again.' });
      }
      break;
    }

    // Token accounting: usage rows, credit deduction (1 credit = 900k tokens).
    const inputTokens = Number(payload?.usage?.prompt_tokens);
    const outputTokens = Number(payload?.usage?.completion_tokens);
    if (Number.isFinite(inputTokens) && Number.isFinite(outputTokens)) {
      await supabase.from('llm_usage').insert({
        restaurant_id: restaurantId, input_tokens: Math.round(inputTokens), output_tokens: Math.round(outputTokens),
      });
      const credits = (inputTokens + outputTokens) / 900000;
      if (credits > 0) {
        await supabase.rpc('deduct_host_credit', { p_restaurant_id: restaurantId, p_credits: credits });
      }
    }
    if (round === 1) {
      await supabase.from('usage_events').insert({ restaurant_id: restaurantId, kind: 'message' });
    }

    const scopeCol = resourceType === 'department' ? 'department_id' : 'event_id';
    const outcomes: ActionOutcome[] = [];
    confirmationRequired = null;
    imageProposal = null;
    pendingConfirmations = [];
    hardFailure = false;

    for (const proposed of envelope.actions) {
      if (hardFailure) break;
      const type = asText((proposed as Record<string, unknown>).type);

      // ── delete_dish: never executed from the LLM path. ──
      if (type === 'delete_dish') {
        emit({ type: 'activity', label: 'Checking the dish to delete' });
        const resolved = resolveDish(menu.dishes, (proposed as { dish?: unknown }).dish);
        if (resolved.error === 'ambiguity') {
          outcomes.push({ op: 'delete_dish', target: asText((proposed as { dish?: unknown }).dish), status: 'failed', detail: `Ambiguous: ${resolved.candidates?.join(', ')}` });
          hardFailure = true;
          break;
        }
        if (!resolved.dish) {
          outcomes.push({ op: 'delete_dish', target: asText((proposed as { dish?: unknown }).dish), status: 'failed', detail: resolved.error ?? 'Not found' });
          hardFailure = true;
          break;
        }
        if (!pendingConfirmations.some((c) => c.kind === 'delete' && c.dishId === resolved.dish!.id)) {
          pendingConfirmations.push({ kind: 'delete', dishId: resolved.dish.id, dishName: resolved.dish.name });
        }
        confirmationRequired = confirmationRequired ?? { type: 'delete_dish', dishId: resolved.dish.id, dishName: resolved.dish.name };
        continue;
      }

      if (type === 'request_image_generation') {
        const resolved = resolveDish(menu.dishes, (proposed as { dish?: unknown }).dish);
        if (resolved.dish) {
          if (!pendingConfirmations.some((c) => c.kind === 'image' && c.dishId === resolved.dish!.id)) {
            pendingConfirmations.push({ kind: 'image', dishId: resolved.dish.id, dishName: resolved.dish.name });
          }
          imageProposal = imageProposal ?? { dishId: resolved.dish.id, dishName: resolved.dish.name };
        } else {
          outcomes.push({ op: 'request_image_generation', target: asText((proposed as { dish?: unknown }).dish), status: 'failed', detail: resolved.error ?? 'Not found' });
          hardFailure = true;
        }
        continue;
      }

      if (type === 'create_dish') {
        emit({ type: 'activity', label: 'Validating the new dish' });
        const p = proposed as Record<string, unknown>;
        const name = asText(p.name);
        if (!name) {
          outcomes.push({ op: 'create_dish', target: '', status: 'failed', detail: 'A dish needs a name.' });
          hardFailure = true;
          break;
        }
        const scope = validSectionCategory(p.section ?? 'food', p.category ?? 'main_courses');
        if (!scope) {
          outcomes.push({ op: 'create_dish', target: name, status: 'failed', detail: 'Invalid section or category.' });
          hardFailure = true;
          break;
        }
        const price = p.price === undefined || p.price === '' ? '' : coercePriceText(p.price);
        if (price === null) {
          outcomes.push({ op: 'create_dish', target: name, status: 'failed', detail: 'Invalid price.' });
          hardFailure = true;
          break;
        }
        emit({ type: 'activity', label: `Saving the new dish "${name}"` });
        const { data: maxRow } = await supabase
          .from('dishes')
          .select('sort_order')
          .eq('restaurant_id', restaurantId)
          .eq(scopeCol, resourceId)
          .order('sort_order', { ascending: false })
          .limit(1)
          .maybeSingle();
        const nextSort = Number((maxRow as Record<string, unknown> | null)?.sort_order ?? -1) + 1;
        const { data: inserted, error: insertError } = await supabase
          .from('dishes')
          .insert({
            restaurant_id: restaurantId,
            department_id: resourceType === 'department' ? resourceId : null,
            event_id: resourceType === 'event' ? resourceId : null,
            name,
            description: asText(p.description),
            ingredients: asText(p.ingredients),
            allergy: asText(p.allergy),
            price,
            section: scope.section,
            category: scope.category,
            serving: asText(p.serving),
            abv: p.abv === undefined || p.abv === '' ? '' : (coerceAbv(p.abv) ?? ''),
            sort_order: nextSort,
          })
          .select('id, name')
          .single();
        if (insertError || !inserted) {
          outcomes.push({ op: 'create_dish', target: name, status: 'failed', detail: insertError?.message ?? 'Insert failed' });
          hardFailure = true;
          break;
        }
        const newDish: ScopedDish = {
          id: String((inserted as Record<string, unknown>).id),
          name, description: asText(p.description), ingredients: asText(p.ingredients),
          allergy: asText(p.allergy), price, section: scope.section, category: scope.category,
          serving: asText(p.serving), abv: asText(p.abv), available: p.available !== false,
          hasImage: false,
          imageUrl: '',
          options: [], variants: [], ingredients2: [],
        };
        menu.dishes.push(newDish);

        // Optional child lists on creation (full replacement semantics).
        if (Array.isArray(p.servingOptions) && p.servingOptions.length > 0) {
          const mode = servingEntryMode(p.servingOptions[0] as Record<string, unknown>);
          const rows: { label: string; price: string; quantity: number | null; unit: string | null }[] = [];
          let childError: string | null = null;
          for (const entry of p.servingOptions as unknown[]) {
            const checked = validateServingEntry(entry, mode);
            if (checked.error || !checked.row) { childError = checked.error ?? 'Invalid serving size.'; break; }
            rows.push(checked.row);
          }
          if (childError) {
            outcomes.push({ op: 'create_dish', target: name, status: 'failed', detail: childError });
            hardFailure = true;
            break;
          }
          emit({ type: 'activity', label: 'Saving serving sizes' });
          await replaceServingOptions(supabase, newDish, rows);
          await refreshOptions(supabase, newDish);
        }
        if (Array.isArray(p.variants) && p.variants.length > 0) {
          const vRows: { name: string; additionalPrice: string }[] = [];
          for (const v of p.variants as unknown[]) {
            if (!isRecord(v)) continue;
            const vName = asText(v.name);
            const vPrice = coercePriceText(v.additionalPrice ?? v.additional_price ?? '0');
            if (!vName || vPrice === null) { childError = 'Every variant needs a name and a valid extra price.'; break; }
            if (vRows.some((r) => normalizeName(r.name) === normalizeName(vName))) { childError = `The variant "${vName}" is listed more than once.`; break; }
            vRows.push({ name: vName, additionalPrice: vPrice });
          }
          if (childError) {
            outcomes.push({ op: 'create_dish', target: name, status: 'failed', detail: childError });
            hardFailure = true;
            break;
          }
          await replaceVariants(supabase, newDish, vRows);
          await refreshVariants(supabase, newDish);
        }
        if (Array.isArray(p.removableIngredients) && p.removableIngredients.length > 0) {
          const labels = (p.removableIngredients as unknown[]).map((l) => asText(l)).filter(Boolean);
          if (labels.length > 0) await replaceRemovableIngredients(supabase, newDish, labels);
        }
        outcomes.push({ op: 'create_dish', target: name, status: 'success', detail: `Created in ${resourceName}` });
        continue;
      }

      // ── All other types operate on an existing dish. ──
      const dishRef = (proposed as { dish?: unknown }).dish;
      emit({ type: 'activity', label: `Looking up "${asText(dishRef)}"` });
      const resolved = resolveDish(menu.dishes, dishRef);
      if (resolved.error === 'ambiguity') {
        outcomes.push({ op: type, target: asText(dishRef), status: 'failed', detail: `Ambiguous: ${resolved.candidates?.join(', ')}` });
        hardFailure = true;
        break;
      }
      if (!resolved.dish) {
        outcomes.push({ op: type, target: asText(dishRef), status: 'failed', detail: resolved.error ?? 'Not found' });
        hardFailure = true;
        break;
      }
      const dish = resolved.dish;

      if (type === 'update_dish') {
        const fields = (proposed as { fields?: unknown }).fields;
        if (!isRecord(fields)) {
          outcomes.push({ op: 'update_dish', target: dish.name, status: 'failed', detail: 'No fields given.' });
          hardFailure = true;
          break;
        }
        let patch: Record<string, unknown> | null = {};
        const details: string[] = [];
        let invalidPatch = false;
        for (const key of DISH_FIELDS) {
          if (fields[key] === undefined) continue;
          if (key === 'price') {
            const v = coercePriceText(fields[key]);
            if (v === null) { invalidPatch = true; break; }
            patch.price = v;
            details.push(`price=${v}`);
          } else if (key === 'available') {
            const v = coerceBool(fields[key]);
            if (v === null) { invalidPatch = true; break; }
            patch.available = v;
            details.push(`available=${v ? 'yes' : 'no'}`);
          } else if (key === 'abv') {
            const v = coerceAbv(fields[key]);
            if (v === null) { invalidPatch = true; break; }
            patch.abv = v;
            details.push(`abv=${v}`);
          } else if (key === 'section' || key === 'category') {
            const scope = validSectionCategory(
              key === 'section' ? fields[key] : (fields.section ?? dish.section),
              key === 'category' ? fields[key] : (fields.category ?? dish.category)
            );
            if (!scope) { invalidPatch = true; break; }
            patch.section = scope.section;
            patch.category = scope.category;
            details.push(`${key}=${scope[key]}`);
          } else {
            const v = asText(fields[key]);
            if (!v && key === 'name') { invalidPatch = true; break; }
            patch[key] = v;
            details.push(`${key}=${v.slice(0, 40)}`);
          }
        }
        if (invalidPatch) patch = null;
        if (!patch || Object.keys(patch).length === 0) {
          outcomes.push({ op: 'update_dish', target: dish.name, status: 'failed', detail: 'No valid fields to update.' });
          hardFailure = true;
          break;
        }
        emit({ type: 'activity', label: `Saving changes to "${dish.name}"` });
        const { error: updateError } = await supabase
          .from('dishes')
          .update({ ...(patch as Record<string, unknown>), updated_at: new Date().toISOString() })
          .eq('id', dish.id)
          .eq('restaurant_id', restaurantId)
          .eq(scopeCol, resourceId);
        if (updateError) {
          outcomes.push({ op: 'update_dish', target: dish.name, status: 'failed', detail: updateError.message });
          hardFailure = true;
          break;
        }
        if (patch.name) dish.name = String(patch.name);
        if (patch.description !== undefined) dish.description = String(patch.description);
        if (patch.ingredients !== undefined) dish.ingredients = String(patch.ingredients);
        if (patch.allergy !== undefined) dish.allergy = String(patch.allergy);
        if (patch.price !== undefined) dish.price = String(patch.price);
        if (patch.available !== undefined) dish.available = patch.available === true;
        if (patch.abv !== undefined) dish.abv = String(patch.abv);
        if (patch.serving !== undefined) dish.serving = String(patch.serving);
        if (patch.section !== undefined) dish.section = String(patch.section);
        if (patch.category !== undefined) dish.category = String(patch.category);
        outcomes.push({ op: 'update_dish', target: dish.name, status: 'success', detail: details.join(', ') });
        continue;
      }

      if (type === 'set_serving_option' || type === 'remove_serving_option') {
        emit({ type: 'activity', label: `Checking "${dish.name}" serving sizes` });
        if (dish.options.length === 0 && type === 'remove_serving_option') {
          outcomes.push({ op: type, target: dish.name, status: 'failed', detail: 'This dish has no serving sizes.' });
          hardFailure = true;
          break;
        }
        const entry = (proposed as { option?: unknown }).option;
        const existingMode = dish.options.some((o) => o.unit !== null) ? 'measured' : 'named';
        if (type === 'set_serving_option') {
          const mode = isRecord(entry) && servingEntryMode(entry) === 'measured' ? 'measured' : existingMode;
          const checked = validateServingEntry(entry, mode);
          if (checked.error || !checked.row) {
            outcomes.push({ op: type, target: dish.name, status: 'failed', detail: checked.error ?? 'Invalid serving size.' });
            hardFailure = true;
            break;
          }
          const rows = dish.options.map((o) => ({ label: o.label, price: o.price, quantity: o.quantity, unit: o.unit }));
          const matchIndex = rows.findIndex((r) => normalizeName(r.label) === normalizeName(checked.row!.label));
          if (matchIndex >= 0) rows[matchIndex] = checked.row!;
          else rows.push(checked.row!);
          emit({ type: 'activity', label: `Saving "${dish.name}" serving sizes` });
          await replaceServingOptions(supabase, dish, rows);
          await refreshOptions(supabase, dish);
          outcomes.push({ op: type, target: dish.name, status: 'success', detail: `${checked.row.label}=${checked.row.price}` });
        } else {
          const target = isRecord(entry) ? entry : {};
          const wantedLabel = normalizeName(asText(target.name ?? target.label));
          const wantedMeasured = asText(target.quantity) && asText(target.unit)
            ? normalizeName(`${asText(target.quantity).replace(',', '.')} ${asText(target.unit).toLowerCase()}`)
            : '';
          const matches = dish.options.filter((o) =>
            (wantedLabel && normalizeName(o.label) === wantedLabel) ||
            (wantedMeasured && normalizeName(o.label) === wantedMeasured)
          );
          if (matches.length === 0) {
            outcomes.push({ op: type, target: dish.name, status: 'failed', detail: 'No serving size with that name.' });
            hardFailure = true;
            break;
          }
          if (matches.length > 1 || (!wantedLabel && !wantedMeasured)) {
            outcomes.push({ op: type, target: dish.name, status: 'failed', detail: `Ambiguous serving size: ${dish.options.map((o) => o.label).join(', ')}` });
            hardFailure = true;
            break;
          }
          const rows = dish.options
            .filter((o) => o.id !== matches[0].id)
            .map((o) => ({ label: o.label, price: o.price, quantity: o.quantity, unit: o.unit }));
          emit({ type: 'activity', label: `Saving "${dish.name}" serving sizes` });
          await replaceServingOptions(supabase, dish, rows);
          await refreshOptions(supabase, dish);
          outcomes.push({ op: type, target: dish.name, status: 'success', detail: `Removed ${matches[0].label}` });
        }
        continue;
      }

      if (type === 'set_variant' || type === 'remove_variant') {
        emit({ type: 'activity', label: `Checking "${dish.name}" variants` });
        if (type === 'set_variant') {
          const v = (proposed as { variant?: unknown }).variant;
          const vName = isRecord(v) ? asText(v.name) : '';
          const vPrice = isRecord(v) ? coercePriceText(v.additionalPrice ?? v.additional_price) : null;
          if (!vName || vPrice === null) {
            outcomes.push({ op: type, target: dish.name, status: 'failed', detail: 'A variant needs a name and a valid extra price (0 if the same).' });
            hardFailure = true;
            break;
          }
          const others = dish.variants.filter((x) => normalizeName(x.name) !== normalizeName(vName));
          const rows = [
            ...others.map((x) => ({ name: x.name, additionalPrice: x.additionalPrice })),
            { name: vName, additionalPrice: vPrice },
          ];
          emit({ type: 'activity', label: `Saving "${dish.name}" variants` });
          await replaceVariants(supabase, dish, rows);
          await refreshVariants(supabase, dish);
          outcomes.push({ op: type, target: dish.name, status: 'success', detail: `${vName}=+${vPrice}` });
        } else {
          const vName = normalizeName(asText((proposed as { variantName?: unknown }).variantName));
          const matches = dish.variants.filter((x) => normalizeName(x.name) === vName);
          if (!vName || matches.length !== 1) {
            outcomes.push({ op: type, target: dish.name, status: 'failed', detail: matches.length === 0 ? 'No variant with that name.' : 'Ambiguous variant name.' });
            hardFailure = true;
            break;
          }
          const rows = dish.variants
            .filter((x) => x.id !== matches[0].id)
            .map((x) => ({ name: x.name, additionalPrice: x.additionalPrice }));
          await replaceVariants(supabase, dish, rows);
          await refreshVariants(supabase, dish);
          outcomes.push({ op: type, target: dish.name, status: 'success', detail: `Removed ${matches[0].name}` });
        }
        continue;
      }

      if (type === 'add_removable_ingredient' || type === 'remove_removable_ingredient') {
        emit({ type: 'activity', label: `Updating "${dish.name}" removable ingredients` });
        const label = asText((proposed as { label?: unknown }).label);
        if (!label) {
          outcomes.push({ op: type, target: dish.name, status: 'failed', detail: 'Missing ingredient name.' });
          hardFailure = true;
          break;
        }
        if (type === 'add_removable_ingredient') {
          if (dish.ingredients2.some((i) => normalizeName(i.label) === normalizeName(label))) {
            outcomes.push({ op: type, target: dish.name, status: 'failed', detail: `"${label}" is already removable.` });
            hardFailure = true;
            break;
          }
          const labels = [...dish.ingredients2.map((i) => i.label), label];
          await replaceRemovableIngredients(supabase, dish, labels);
          outcomes.push({ op: type, target: dish.name, status: 'success', detail: `Added ${label}` });
        } else {
          const matches = dish.ingredients2.filter((i) => normalizeName(i.label) === normalizeName(label));
          if (matches.length !== 1) {
            outcomes.push({ op: type, target: dish.name, status: 'failed', detail: matches.length === 0 ? 'No removable ingredient with that name.' : 'Ambiguous ingredient name.' });
            hardFailure = true;
            break;
          }
          const labels = dish.ingredients2.filter((i) => i.id !== matches[0].id).map((i) => i.label);
          await replaceRemovableIngredients(supabase, dish, labels);
          outcomes.push({ op: type, target: dish.name, status: 'success', detail: `Removed ${label}` });
        }
        dish.ingredients2 = [];
        const { data: refreshed } = await supabase
          .from('dish_removable_ingredients')
          .select('id, dish_id, label, sort_order')
          .eq('dish_id', dish.id)
          .order('sort_order', { ascending: true });
        for (const r of (refreshed ?? []) as Array<Record<string, unknown>>) {
          dish.ingredients2.push({ id: String(r.id), label: String(r.label ?? ''), sortOrder: Number(r.sort_order ?? 0) });
        }
        continue;
      }

      outcomes.push({ op: type || 'unknown', target: dish.name, status: 'failed', detail: 'Unsupported operation type.' });
      hardFailure = true;
      break;
    }

    // ── Verify saved state from the database itself. ──
    allOutcomes.push(...outcomes);
    lastEnvelope = envelope;
    const touched = [...new Set(allOutcomes.filter((o) => o.status === 'success').map((o) => o.target))];
    if (touched.length > 0) {
      emit({ type: 'activity', label: 'Verifying saved changes' });
      const { data: verifiedRows } = await supabase
        .from('dishes')
        .select('name, price, available')
        .eq('restaurant_id', restaurantId)
        .eq(scopeCol, resourceId)
        .in('name', touched);
      verified = ((verifiedRows ?? []) as Array<Record<string, unknown>>).map((r) => ({
        name: String(r.name ?? ''), price: String(r.price ?? ''), available: r.available !== false,
      }));
    }

    // ── Persist assistant reply + backend-confirmed action records. ──
    let finalReply = envelope.reply;
    const failed = outcomes.filter((o) => o.status === 'failed');
    if (failed.length > 0) {
      const ambiguity = failed.find((f) => f.detail.startsWith('Ambiguous'));
      finalReply = ambiguity
        ? `Which one do you mean: ${ambiguity.detail.replace('Ambiguous: ', '')}?`
        : `I could not complete that: ${failed[0].detail}`;
    } else if (pendingConfirmations.length > 1) {
      finalReply = `${envelope.reply}\n\nI need your confirmation for ${pendingConfirmations.length} steps below, one by one. Each image uses 1 credit.`;
    } else if (confirmationRequired) {
      finalReply = `Should I delete "${confirmationRequired.dishName}"? This cannot be undone. Please confirm.`;
    } else if (imageProposal) {
      finalReply = `${envelope.reply}\n\nGenerating an image for "${imageProposal.dishName}" uses 1 credit. Confirm below if you want me to go ahead.`;
    }

    const { error: replyError } = await supabase.from('host_chat_messages').insert({
      restaurant_id: restaurantId,
      resource_type: resourceType,
      resource_id: resourceId,
      host_user_id: userId,
      task_id: task.id,
      role: 'assistant',
      content: finalReply,
    });
    if (replyError) throw replyError;
    for (const outcome of outcomes) {
      const { error: recError } = await supabase.from('host_chat_messages').insert({
        restaurant_id: restaurantId,
        resource_type: resourceType,
        resource_id: resourceId,
        host_user_id: userId,
        task_id: task.id,
        role: 'system',
        content: JSON.stringify(outcome),
      });
      if (recError) throw recError;
    }

    // One bubble per round, sent as soon as it is ready.
    replies.push(finalReply);
    emit({ type: 'bubble', reply: finalReply });

    const shouldContinue =
      !envelope.taskComplete &&
      !envelope.unsupported &&
      !hardFailure &&
      pendingConfirmations.length === 0 &&
      outcomes.length > 0 &&
      outcomes.every((o) => o.status === 'success') &&
      round < MAX_ROUNDS;
    if (!shouldContinue) break;

    conversationMessages = [
      ...conversationMessages,
      { role: 'assistant', content: envelope.reply },
      {
        role: 'user',
        content:
          `--- BACKEND RESULT (confirmed) ---\n` +
          outcomes.map((o) => `- ${o.op} — ${o.target}: ${o.status}${o.detail ? ` — ${o.detail}` : ''}`).join('\n') +
          `\nThese actions are DONE. Do not repeat them. Continue the host's original request with the next step as a new bubble. ` +
          `If everything the host asked for is now resolved, reply with a short final bubble, NO actions, and "taskComplete": true.`,
      },
    ];
    } // end multi-step loop

    // ── Task completion: only when everything actually succeeded. ──
    const taskComplete = (lastEnvelope?.taskComplete ?? false) && !hardFailure && pendingConfirmations.length === 0 && allOutcomes.every((o) => o.status === 'success');
    if (taskComplete) {
      const { data: taskMessages } = await supabase
        .from('host_chat_messages')
        .select('role, content')
        .eq('task_id', task.id)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true });
      const rows = ((taskMessages ?? []) as Array<{ role: string; content: string }>);
      const hostMsgs = rows.filter((r) => r.role === 'host').map((r) => r.content);
      const clarifications = rows.filter((r) => r.role === 'assistant').map((r) => r.content);
      const records: ActionOutcome[] = [];
      for (const r of rows) {
        if (r.role !== 'system') continue;
        try { records.push(JSON.parse(r.content) as ActionOutcome); } catch { /* ignore */ }
      }
      const summary = buildSummary(task.task_number, task.title, hostMsgs, clarifications, records);
      await supabase
        .from('host_chat_tasks')
        .update({ markdown_summary: summary.markdown, outcome: summary.outcome })
        .eq('id', task.id);
    }

    emit({
      type: 'result',
      reply: replies.join('\n\n'),
      taskId: task.id,
      taskNumber: task.task_number,
      taskComplete,
      unsupported: lastEnvelope?.unsupported ?? false,
      confirmationRequired,
      imageProposal,
      pendingConfirmations,
      actionResults: allOutcomes,
      verified,
    });
  });
});
