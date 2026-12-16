// Executes the REAL set/switch branches from src/components/VisitorPage.tsx
// against the live backend ops returned for second-turn follow-up phrasings.
import { readFileSync, writeFileSync } from 'fs';
import { execSync } from 'child_process';

const src = readFileSync('src/components/VisitorPage.tsx', 'utf8');
const lines = src.split('\n');
// Match the branch markers only as `if (op.action === 'x') {` so the held-op
// selection in the send handler (`ops.find((op) => op.action === ...)`) does
// not confuse the extraction.
const marker = (action) => `if (op.action === '${action}')`;
const setIdx = lines.findIndex((l) => l.includes(marker('set')));
const removeIdx = lines.findIndex((l, i) => i > setIdx && l.includes(marker('remove')));
if (setIdx === -1 || removeIdx === -1) throw new Error('set branch boundaries not found');
const setBranch = lines.slice(setIdx, removeIdx).join('\n');

const basketLineSrc = readFileSync('src/lib/basketLine.ts', 'utf8').replace(/^import[^;]+;/gm, '');
const currencySrcRaw = readFileSync('src/lib/currency.ts', 'utf8');
const fnStart = currencySrcRaw.indexOf('export function parsePriceToMinor');
if (fnStart === -1) throw new Error('parsePriceToMinor not found in currency.ts');
const fnEnd = currencySrcRaw.indexOf('\n}', fnStart) + 2;
const currencySrc = currencySrcRaw.slice(fnStart, fnEnd).replace('export function', 'function');

const mbStart = lines.findIndex((l) => l.includes('function matchBasketLine'));
const mbEnd = lines.findIndex((l, i) => i > mbStart && l === '}');
const matchFn = lines.slice(mbStart, mbEnd + 1).join('\n');

// The switch branch lives between its `op.action === 'switch'` marker and the
// set branch that follows it.
const switchIdx = lines.findIndex((l) => l.includes(marker('switch')));
if (switchIdx === -1) throw new Error('switch branch not found');
const switchBranch = lines.slice(switchIdx, setIdx).join('\n');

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
  '    ' + setBranch,
  '  }',
  '  return { next, changed };',
  '}',
  'function runSwitchBranch(op, basket, failures) {',
  '  let next = basket;',
  '  let changed = false;',
  '  let opCount = 0;',
  '  const ops = [op];',
  '  for (const op of ops) {',
  '    ' + switchBranch,
  '  }',
  '  return { next, changed };',
  '}',
].join('\n');

const cases = [
  ['Change_it_to_250_ml', { size: '250 ml', sizeId: '20a328df-4192-4da6-a12d-748584bba8d7', variant: 'Soya milk', variantId: '7ec35794-6a5b-4676-83c6-bf9faaf94918', unit: '62.00' }],
  ['Change_the_size_to_250_ml', { size: '250 ml', sizeId: '20a328df-4192-4da6-a12d-748584bba8d7', variant: 'Soya milk', variantId: '7ec35794-6a5b-4676-83c6-bf9faaf94918', unit: '62.00' }],  ['Change_the_variant_to_Almond_milk', { size: '180 ml', sizeId: '98a76353-510a-49b4-b51c-10e9c128ab58', variant: 'Almond milk', variantId: 'd30f7cd4-20b3-42d5-b656-dfc71e2c4514', unit: '60.00' }],
  ['Update_it_to_Almond_milk', { size: '180 ml', sizeId: '98a76353-510a-49b4-b51c-10e9c128ab58', variant: 'Almond milk', variantId: 'd30f7cd4-20b3-42d5-b656-dfc71e2c4514', unit: '60.00' }],
];

const fixtureOps = cases.map(([file]) => {
  const raw = JSON.parse(readFileSync(`scripts/fixtures/fix-followup-${file}.json`, 'utf8'));
  const ops = raw.basketOps.ops;
  // The model sometimes emits a second, self-contradictory op after the first
  // (it notices its own mistake mid-reply). The frontend's dedup plus the
  // single held-op rule means only the FIRST set/switch is ever applied, so
  // the harness tests that one.
  if (ops.length < 1) throw new Error(`${file}: expected at least 1 op`);
  return [ops[0]];
});

let script = harness + `
const failures = [];
const assert = (cond, label) => { if (!cond) { console.error('ASSERT FAIL:', label); process.exit(1); } console.log('OK:', label); };
const mkBasket = () => [{
  dishId: 'bb22985c-3f4b-4e82-aeaf-0e43d92c1763',
  name: 'Cappuccino',
  price: '55.00',
  imageUrl: null,
  section: 'drinks',
  quantity: 1,
  servingOptionId: '98a76353-510a-49b4-b51c-10e9c128ab58',
  servingLabel: '180 ml',
  removedIngredientIds: [],
  removedIngredientLabels: [],
  additionalRequest: '',
  variantId: '7ec35794-6a5b-4676-83c6-bf9faaf94918',
  variantName: 'Soya milk',
  variantAdditionalPrice: '10',
  addOns: [],
}];
`;

for (let i = 0; i < cases.length; i++) {
  const [file, exp] = cases[i];
  for (const [opIdx, op] of fixtureOps[i].entries()) {
  const label = `${file}#op${opIdx}`;
  script += `
{
  const op = ${JSON.stringify(op)};
  const r = op.action === 'switch'
    ? runSwitchBranch(op, mkBasket(), failures)
    : runSetBranch(op, mkBasket(), failures);
  assert(r.changed === true, '${label}: basket marked changed');
  assert(failures.length === 0, '${label}: no failure notes');
  assert(r.next.length === 1, '${label}: still exactly one line');
  assert(r.next[0].servingLabel === '${exp.size}', '${label}: size is ${exp.size}');
  assert(r.next[0].servingOptionId === '${exp.sizeId}', '${label}: size id correct');
  assert(r.next[0].variantName === '${exp.variant}', '${label}: variant is ${exp.variant}');
  assert(r.next[0].variantId === '${exp.variantId}', '${label}: variant id correct');
  assert(r.next[0].price === '${exp.unit}', '${label}: unit price ${exp.unit}');
  assert(r.next[0].quantity === 1, '${label}: quantity preserved');
}`;
  }
}
script += `\nconsole.log('ALL_FOLLOWUP_ASSERTIONS_PASSED');\n`;

writeFileSync('/tmp/followup-branch.ts', script);
execSync('npx esbuild /tmp/followup-branch.ts --loader:.ts=ts --format=esm --outfile=/tmp/followup-branch.mjs --log-level=error', { stdio: 'inherit' });
await import('/tmp/followup-branch.mjs');
