import { readFileSync, writeFileSync } from 'fs';
import { execSync } from 'child_process';

// Load resolveBasketOps from the real edge-function source: cut everything from
// Deno.serve onward, drop the npm:/jsr: imports the server provides, and run
// the head through esbuild so TypeScript annotations are stripped.
const src = readFileSync('supabase/functions/visitor-chat/index.ts', 'utf8');
const serveIdx = src.indexOf('Deno.serve(');
if (serveIdx === -1) throw new Error('Deno.serve not found');
const head = src
  .slice(0, serveIdx)
  .replace(/^import[^;]+;/gm, '');
writeFileSync('/tmp/vc-head.ts', head);
execSync(
  'npx esbuild /tmp/vc-head.ts --loader:.ts=ts --format=esm --outfile=/tmp/vc-head.mjs --log-level=error',
  { stdio: 'inherit' }
);
const { resolveBasketOps, resolveNaturalBasketUpdate, replyClaimsBasketSuccess } = await import('/tmp/vc-head.mjs');

const results = [];
const t = (label, fn) => {
  try {
    fn();
    results.push(['PASS', label]);
  } catch (e) {
    results.push(['FAIL', `${label} :: ${e.message}`]);
  }
};

const dish = (id, name, extra = {}) => ({
  id, restaurant_id: 'r1', name, description: '', ingredients: '', allergy: '',
  price: '120 SEK', image_url: `img-${id}.jpg`, section: 'food', category: 'main_courses',
  serving: '', abv: '', available: true, ...extra,
});
const wine = dish('wine-1', 'House Wine', { section: 'drinks', price: '90 SEK' });
const soup = dish('soup-1', 'Tomato Soup');
const menu = [
  wine,
  soup,
  dish('addon-1', 'Extra Bread', { section: 'add_on', price: '15 SEK' }),
  dish('food-1', 'Pasta'),
];
const optionsByDish = new Map([
  ['wine-1', [
    { id: 'so-glass', dish_id: 'wine-1', label: 'Glass', price: '90 SEK', sort_order: 0, is_active: true },
    { id: 'so-bottle', dish_id: 'wine-1', label: 'Bottle', price: '390 SEK', sort_order: 1, is_active: true },
  ]],
]);
const variantsByDish = new Map([
  ['wine-1', [
    { id: 'var-red', dish_id: 'wine-1', name: 'Red', additional_price: '0 SEK', sort_order: 0, is_active: true },
    { id: 'var-white', dish_id: 'wine-1', name: 'White', additional_price: '10 SEK', sort_order: 1, is_active: true },
  ]],
]);
const ingredientsByDish = new Map([
  ['soup-1', [{ id: 'ing-chili', dish_id: 'soup-1', label: 'Chili', sort_order: 0, is_active: true }]],
]);
const args = [menu, optionsByDish, ingredientsByDish, variantsByDish];

t('add wine with variant White: variant id, extra price and image carried', () => {
  const { ops, notes } = resolveBasketOps(['add House Wine (size Glass; variant White)'], ...args);
  if (notes.length) throw new Error('notes: ' + notes.join('; '));
  if (ops.length !== 1) throw new Error('ops=' + ops.length);
  const op = ops[0];
  if (op.action !== 'add' || op.dishId !== 'wine-1') throw new Error(JSON.stringify(op));
  if (op.variantId !== 'var-white' || op.variantName !== 'White') throw new Error('variant: ' + JSON.stringify(op));
  if (!op.variantAdditionalPrice || op.variantAdditionalPrice === '0 SEK') throw new Error('extra price: ' + op.variantAdditionalPrice);
  if (op.imageUrl !== 'img-wine-1.jpg') throw new Error('imageUrl: ' + op.imageUrl);
  if (op.servingOptionId !== 'so-glass' || op.price !== '90 SEK') throw new Error('size: ' + JSON.stringify(op));
});

t('variant matched loosely (reworded) still resolves to that dish\u2019s own row', () => {
  const { ops, notes } = resolveBasketOps(['add House Wine (variant whi)'], ...args);
  if (notes.length) throw new Error('notes: ' + notes.join('; '));
  if (ops.length !== 1 || ops[0].variantId !== 'var-white') throw new Error(JSON.stringify(ops));
});

t('add without a requested variant uses the first saved active variant', () => {
  const { ops, notes } = resolveBasketOps(['add House Wine (size Glass)'], ...args);
  if (notes.length) throw new Error('notes: ' + notes.join('; '));
  const op = ops[0] ?? {};
  if (op.variantId !== 'var-red' || op.variantName !== 'Red' || op.variantAdditionalPrice !== '0 SEK') throw new Error(JSON.stringify(op));
});

// Regression: the guest asks for a non-preselected variant in plain text
// ("add a Cappuccino with Soya milk") — the model drifts it into the item text
// instead of a (variant …) label. The op must carry the requested variant, not
// the first saved one, or the basket shows the preselected variant while the
// reply claims otherwise.
t('add with variant named in item text resolves that variant (grammar drift)', () => {
  const { ops, notes } = resolveBasketOps(['add House Wine with White (size Glass)'], ...args);
  if (notes.length) throw new Error('notes: ' + notes.join('; '));
  const op = ops[0] ?? {};
  if (op.action !== 'add') throw new Error(JSON.stringify(op));
  if (op.variantId !== 'var-white' || op.variantName !== 'White') throw new Error('variant: ' + JSON.stringify(op));
  if (op.variantAdditionalPrice !== '10 SEK') throw new Error('extra price: ' + JSON.stringify(op));
});

t('add with variant named in prose without parentheses also resolves it', () => {
  const { ops, notes } = resolveBasketOps(['add a House Wine with White please'], ...args);
  if (notes.length) throw new Error('notes: ' + notes.join('; '));
  if (ops.length !== 1 || ops[0].variantId !== 'var-white') throw new Error(JSON.stringify(ops));
});

t('add mentioning no variant still defaults to first saved variant', () => {
  const { ops, notes } = resolveBasketOps(['add a House Wine with Glass size please'], ...args);
  if (notes.length) throw new Error('notes: ' + notes.join('; '));
  if (ops.length !== 1 || ops[0].variantId !== 'var-red') throw new Error(JSON.stringify(ops));
});

t('add with two distinct variant names in text: note, no op', () => {
  const { ops, notes } = resolveBasketOps(['add House Wine with White and Red'], ...args);
  if (ops.length !== 0) throw new Error('should not add: ' + JSON.stringify(ops));
  if (notes.length !== 1 || !/Red|White/.test(notes[0])) throw new Error(notes.join('; '));
});

t('dish name containing a variant word does not trip the text scan', () => {
  const flatWhite = dish('fw-1', 'Flat White', { section: 'drinks' });
  const fwVariants = new Map([
    ['fw-1', [
      { id: 'fw-regular', dish_id: 'fw-1', name: 'Regular', additional_price: '0 SEK', sort_order: 0, is_active: true },
      { id: 'fw-oat', dish_id: 'fw-1', name: 'Oat milk', additional_price: '5 SEK', sort_order: 1, is_active: true },
    ]],
  ]);
  const fwMenu = [...menu, flatWhite];
  const { ops, notes } = resolveBasketOps(['add Flat White'], fwMenu, optionsByDish, ingredientsByDish, fwVariants);
  if (notes.length) throw new Error('notes: ' + notes.join('; '));
  if (ops.length !== 1 || ops[0].variantId !== 'fw-regular') throw new Error(JSON.stringify(ops));
});

t('unknown variant on a dish with variants: note, no op, lists real choices', () => {
  const { ops, notes } = resolveBasketOps(['add House Wine (variant Ros\u00e9)'], ...args);
  if (ops.length !== 0) throw new Error('should not add: ' + JSON.stringify(ops));
  if (notes.length !== 1 || !/Red|White/.test(notes[0])) throw new Error(notes.join('; '));
});

t('note directive no longer swallowed by the "no" label', () => {
  const { ops, notes } = resolveBasketOps(['add Tomato Soup (size none; note: extra spicy)'], ...args);
  if (notes.length) throw new Error('notes: ' + notes.join('; '));
  if (ops.length !== 1) throw new Error('ops=' + ops.length);
  if (ops[0].additionalRequest !== 'extra spicy') throw new Error('note lost: ' + JSON.stringify(ops[0]));
  if (ops[0].removedIngredientIds?.length) throw new Error('bogus removed ingredient: ' + JSON.stringify(ops[0]));
});

t('no <ingredient> still resolves after parser fix', () => {
  const { ops, notes } = resolveBasketOps(['add Tomato Soup (no Chili)'], ...args);
  if (notes.length) throw new Error('notes: ' + notes.join('; '));
  if (ops.length !== 1) throw new Error('ops=' + ops.length);
  const removed = ops[0].removedIngredientIds ?? [];
  if (removed.length !== 1 || removed[0] !== 'ing-chili') throw new Error(JSON.stringify(ops[0]));
});

t('add-on resolved from saved add_on rows with id and price', () => {
  const { ops, notes } = resolveBasketOps(['add Pasta (+Extra Bread)'], ...args);
  if (notes.length) throw new Error('notes: ' + notes.join('; '));
  if (ops.length !== 1 || ops[0].addOns?.[0]?.id !== 'addon-1') throw new Error(JSON.stringify(ops));
});

t('remove with variant identity only touches that configuration', () => {
  const { ops } = resolveBasketOps(['remove House Wine (size Bottle; variant White)'], ...args);
  if (ops.length !== 1 || ops[0].action !== 'remove') throw new Error(JSON.stringify(ops));
  if (ops[0].variantId !== 'var-white' || ops[0].servingOptionId !== 'so-bottle') throw new Error(JSON.stringify(ops[0]));
});

t('combination: size + variant + add-on + note in one line', () => {
  const { ops, notes } = resolveBasketOps(['add 2 x House Wine (size Glass; variant Red; +Extra Bread; note: chilled)'], ...args);
  if (notes.length) throw new Error('notes: ' + notes.join('; '));
  const op = ops[0] ?? {};
  if (op.quantity !== 2 || op.variantId !== 'var-red' || op.servingOptionId !== 'so-glass') throw new Error(JSON.stringify(op));
  if (op.addOns?.length !== 1 || op.additionalRequest !== 'chilled') throw new Error(JSON.stringify(op));
  if (op.imageUrl !== 'img-wine-1.jpg') throw new Error('imageUrl: ' + op.imageUrl);
});

t('set keeps config identity fields', () => {
  const { ops, notes } = resolveBasketOps(['set 3 x House Wine (size Glass; variant Red)'], ...args);
  if (notes.length) throw new Error('notes: ' + notes.join('; '));
  const op = ops[0] ?? {};
  if (op.action !== 'set' || op.quantity !== 3 || op.variantId !== 'var-red' || op.servingOptionId !== 'so-glass') throw new Error(JSON.stringify(op));
});

t('unavailable dish refused', () => {
  const unavailable = dish('gone-1', 'Sold Out Dish', { available: false });
  const { ops, notes } = resolveBasketOps(['add Sold Out Dish'], ...args, void 0);
  if (ops.length !== 0) throw new Error(JSON.stringify(ops));
  if (notes.length !== 1) throw new Error(notes.join('; '));
});

t('replyClaimsBasketSuccess still detects "added"', () => {
  if (!replyClaimsBasketSuccess('I have added it to your basket.')) throw new Error('should match');
  if (replyClaimsBasketSuccess('Which size would you like?')) throw new Error('should not match');
});

t('switch resolves to a switch op with the new variant identity', () => {
  const { ops, notes } = resolveBasketOps(['switch House Wine (size Glass; from variant Red; variant White)'], ...args);
  if (notes.length) throw new Error('notes: ' + notes.join('; '));
  const op = ops[0] ?? {};
  if (op.action !== 'switch') throw new Error(JSON.stringify(op));
  if (op.dishId !== 'wine-1' || op.servingOptionId !== 'so-glass') throw new Error(JSON.stringify(op));
  if (op.fromVariantId !== 'var-red' || op.fromVariantName !== 'Red') throw new Error(JSON.stringify(op));
  if (op.variantId !== 'var-white' || op.variantName !== 'White' || op.variantAdditionalPrice !== '10 SEK') throw new Error(JSON.stringify(op));
  if (op.price !== '90 SEK' || op.imageUrl !== 'img-wine-1.jpg') throw new Error(JSON.stringify(op));
});

t('switch keeps quantity and accepts replace wording', () => {
  const { ops, notes } = resolveBasketOps(['replace 2 x House Wine (from variant Red; variant White)'], ...args);
  if (notes.length) throw new Error('notes: ' + notes.join('; '));
  const op = ops[0] ?? {};
  if (op.action !== 'switch' || op.quantity !== 2) throw new Error(JSON.stringify(op));
  if (op.variantId !== 'var-white') throw new Error(JSON.stringify(op));
});

t('switch to an unknown variant: note, no op', () => {
  const { ops, notes } = resolveBasketOps(['switch House Wine (variant Ros\u00e9)'], ...args);
  if (ops.length !== 0) throw new Error('should not switch: ' + JSON.stringify(ops));
  if (notes.length !== 1 || !/Red|White/.test(notes[0])) throw new Error(notes.join('; '));
});

t('switch without a target variant: note, no op', () => {
  const { ops, notes } = resolveBasketOps(['switch House Wine (size Glass)'], ...args);
  if (ops.length !== 0) throw new Error(JSON.stringify(ops));
  if (notes.length !== 1) throw new Error(notes.join('; '));
});

// Regression: "update the product" — changing size or variant of an item
// already in the basket. The set op must carry the new config identity AND
// the canonical prices so the frontend can recompute the line total.
t('set op carries new size identity and canonical price', () => {
  const { ops, notes } = resolveBasketOps(['set House Wine (size Bottle)'], ...args);
  if (notes.length) throw new Error('notes: ' + notes.join('; '));
  const op = ops[0] ?? {};
  if (op.action !== 'set') throw new Error(JSON.stringify(op));
  if (op.servingOptionId !== 'so-bottle' || op.servingLabel !== 'Bottle') throw new Error('size: ' + JSON.stringify(op));
  if (op.price !== '390 SEK') throw new Error('price: ' + JSON.stringify(op));
});

t('set op carries new variant identity and surcharge', () => {
  const { ops, notes } = resolveBasketOps(['set House Wine (variant White)'], ...args);
  if (notes.length) throw new Error('notes: ' + notes.join('; '));
  const op = ops[0] ?? {};
  if (op.action !== 'set') throw new Error(JSON.stringify(op));
  if (op.variantId !== 'var-white' || op.variantName !== 'White') throw new Error('variant: ' + JSON.stringify(op));
  if (op.variantAdditionalPrice !== '10 SEK') throw new Error('surcharge: ' + JSON.stringify(op));
  if (op.price !== '90 SEK') throw new Error('price: ' + JSON.stringify(op));
});

t('identical duplicate ops are collapsed (switch, set, remove)', () => {
  const dup = ['switch House Wine (from variant Red; variant White)', 'switch House Wine (from variant Red; variant White)'];
  const { ops: switchOps } = resolveBasketOps(dup, ...args);
  if (switchOps.length !== 1) throw new Error('switch dedup: ' + switchOps.length);
  const { ops: setOps } = resolveBasketOps(['set House Wine (size Bottle)', 'set House Wine (size Bottle)'], ...args);
  if (setOps.length !== 1) throw new Error('set dedup: ' + setOps.length);
  const { ops: rmOps } = resolveBasketOps(['remove House Wine', 'remove House Wine'], ...args);
  if (rmOps.length !== 1) throw new Error('remove dedup: ' + rmOps.length);
});

const existingWine = [{
  dishId: 'wine-1',
  name: 'House Wine',
  price: '90.00',
  quantity: 1,
  section: 'drinks',
  servingOptionId: 'so-glass',
  servingLabel: 'Glass',
  variantName: 'Red',
  variantAdditionalPrice: '0 SEK',
  addOns: [],
  removedIngredientLabels: [],
}];

t('natural update request changes an existing item to another variant', () => {
  const { ops, notes } = resolveNaturalBasketUpdate('Update my House Wine to White', existingWine, menu, optionsByDish, variantsByDish);
  if (notes.length) throw new Error(notes.join('; '));
  const op = ops[0] ?? {};
  if (op.action !== 'set' || op.dishId !== 'wine-1') throw new Error(JSON.stringify(op));
  if (op.variantId !== 'var-white' || op.variantName !== 'White' || op.variantAdditionalPrice !== '10 SEK') throw new Error(JSON.stringify(op));
  if (op.servingOptionId !== 'so-glass' || op.price !== '90 SEK') throw new Error(JSON.stringify(op));
});

t('natural update request changes an existing item to another serving size', () => {
  const { ops, notes } = resolveNaturalBasketUpdate('Change the size of my House Wine to Bottle', existingWine, menu, optionsByDish, variantsByDish);
  if (notes.length) throw new Error(notes.join('; '));
  const op = ops[0] ?? {};
  if (op.action !== 'set' || op.servingOptionId !== 'so-bottle' || op.servingLabel !== 'Bottle') throw new Error(JSON.stringify(op));
  if (op.variantId !== 'var-red' || op.price !== '390 SEK') throw new Error(JSON.stringify(op));
});

let failed = 0;
for (const [status, label] of results) {
  console.log(status, label);
  if (status === 'FAIL') failed++;
}
console.log(failed === 0 ? 'ALL_OK' : `FAILURES=${failed}`);
process.exit(failed === 0 ? 0 : 1);
