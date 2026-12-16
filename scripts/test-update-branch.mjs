// Executes the REAL set branch from src/components/VisitorPage.tsx, extracted
// verbatim, against the live operations the deployed backend returned for
// "change the serving size / variant of an item already in the basket".
// Proves the basket actually updates — not the model's word.
import { readFileSync, writeFileSync } from 'fs';
import { execSync } from 'child_process';

const src = readFileSync('src/components/VisitorPage.tsx', 'utf8');
const lines = src.split('\n');
// Match the branch marker only as an `if` statement so the held-op selection
// in the send handler (`ops.find((op) => op.action === ...)`) does not confuse
// the extraction.
const setIdx = lines.findIndex((l) => l.includes("if (op.action === 'set')"));
const removeIdx = lines.findIndex((l, i) => i > setIdx && l.includes("if (op.action === 'remove')"));
if (setIdx === -1 || removeIdx === -1) throw new Error('set branch boundaries not found');
const branch = lines.slice(setIdx, removeIdx).join('\n');

const basketLineSrc = readFileSync('src/lib/basketLine.ts', 'utf8').replace(/^import[^;]+;/gm, '');
const currencySrcRaw = readFileSync('src/lib/currency.ts', 'utf8');
const fnStart = currencySrcRaw.indexOf('export function parsePriceToMinor');
if (fnStart === -1) throw new Error('parsePriceToMinor not found in currency.ts');
const fnEnd = currencySrcRaw.indexOf('\n}', fnStart) + 2;
const currencySrc = currencySrcRaw.slice(fnStart, fnEnd).replace('export function', 'function');

// matchBasketLine comes from the page source; extract it verbatim.
const mbStart = lines.findIndex((l) => l.includes('function matchBasketLine'));
const mbEnd = lines.findIndex((l, i) => i > mbStart && l === '}');
const matchFn = lines.slice(mbStart, mbEnd + 1).join('\n');

const harness = [
  currencySrc,
  basketLineSrc,
  matchFn,
  'function runSetBranch(op, basket, failures) {',
  '  let next = basket;',
  '  let changed = false;',
  '  let opCount = 0;',
  '  const ops = [op];',
  '  for (const op of ops) {',
  '    ' + branch,
  '  }',
  '  return { next, changed };',
  '}',
].join('\n');

const liveSize = JSON.parse(readFileSync('/tmp/live-direct-size.json', 'utf8'));
const sizeOp = liveSize.basketOps.ops[0];
const liveVariant = JSON.parse(readFileSync('/tmp/live-direct-variant.json', 'utf8'));
const variantOp = liveVariant.basketOps.ops[0];

const script = harness + `
const failures = [];
// Basket: Cappuccino, 180 ml, Regular milk, price 45.00 (as the guest has it).
const basket = [{
  dishId: 'bb22985c-3f4b-4e82-aeaf-0e43d92c1763',
  name: 'Cappuccino',
  price: '45.00',
  imageUrl: null,
  section: 'drinks',
  quantity: 1,
  servingOptionId: '98a76353-510a-49b4-b51c-10e9c128ab58',
  servingLabel: '180 ml',
  removedIngredientIds: [],
  removedIngredientLabels: [],
  additionalRequest: '',
  variantId: '5829be78-472f-4f7b-b256-042b4042eba6',
  variantName: 'Regular milk',
  variantAdditionalPrice: '0',
  addOns: [],
}];
const op = ${JSON.stringify(sizeOp)};
const { next, changed } = runSetBranch(op, basket, failures);
console.log('changed:', changed, 'failures:', JSON.stringify(failures));
console.log('BASKET AFTER SIZE CHANGE:', JSON.stringify(next, null, 2));
const assert = (cond, label) => { if (!cond) { console.error('ASSERT FAIL:', label); process.exit(1); } console.log('OK:', label); };
assert(failures.length === 0, 'no failure notes');
assert(changed === true, 'basket marked changed');
assert(next.length === 1, 'still exactly one line (no duplicate)');
assert(next[0].servingOptionId === ${JSON.stringify('20a328df-4192-4da6-a12d-748584bba8d7')}, 'serving changed to 250 ml id');
assert(next[0].servingLabel === '250 ml', 'serving label updated to 250 ml');
assert(next[0].variantId === ${JSON.stringify('5829be78-472f-4f7b-b256-042b4042eba6')}, 'variant kept as Regular milk');
assert(next[0].price === '52.00', 'price recomputed to 52.00 (got ' + next[0].price + ')');
assert(next[0].quantity === 1, 'quantity unchanged');

// Variant change via set: the live backend operation carries the new variant.
const variantOp = ${JSON.stringify(variantOp)};
if (variantOp.action !== 'set') throw new Error('live variant op is not set: ' + variantOp.action);
const r2 = runSetBranch(variantOp, basket, []);
assert(r2.next[0].variantId === '7ec35794-6a5b-4676-83c6-bf9faaf94918', 'variant changed to Soya milk id');
assert(r2.next[0].variantName === 'Soya milk', 'variant name updated');
assert(r2.next[0].variantAdditionalPrice === '10', 'variant surcharge applied');
assert(r2.next[0].price === '55.00', 'price recomputed to 55.00 (got ' + r2.next[0].price + ')');
assert(r2.next.length === 1, 'variant change: still one line');
assert(r2.next[0].servingOptionId === '98a76353-510a-49b4-b51c-10e9c128ab58', 'variant change: serving unchanged');

// Pure quantity set on a config the model names fully still matches.
const opQty = { action: 'set', dishId: 'bb22985c-3f4b-4e82-aeaf-0e43d92c1763', dishName: 'Cappuccino', quantity: 3, servingOptionId: '98a76353-510a-49b4-b51c-10e9c128ab58', servingLabel: '180 ml', variantId: '5829be78-472f-4f7b-b256-042b4042eba6', variantName: 'Regular milk' };
const r3 = runSetBranch(opQty, basket, []);
assert(r3.next[0].quantity === 3, 'pure quantity set to 3');
assert(r3.next[0].price === '45.00', 'price untouched for pure quantity set');
console.log('ALL_ASSERTIONS_PASSED');
`;

writeFileSync('/tmp/set-branch.ts', script);
execSync('npx esbuild /tmp/set-branch.ts --loader:.ts=ts --format=esm --outfile=/tmp/set-branch.mjs --log-level=error', { stdio: 'inherit' });
await import('/tmp/set-branch.mjs');
