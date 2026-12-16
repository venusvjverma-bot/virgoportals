// Executes the REAL add branch from src/components/VisitorPage.tsx,
// extracted verbatim, against the live operation the deployed backend
// returned for "Add a Cappuccino with Soya milk please." Proves the basket
// actually holds the requested variant — not the model's word.
import { readFileSync, writeFileSync } from 'fs';
import { execSync } from 'child_process';

const src = readFileSync('src/components/VisitorPage.tsx', 'utf8');
const lines = src.split('\n');
const addIdx = lines.findIndex((l) => l.includes("if (op.action === 'add' && op.dishName)"));
const switchIdx = lines.findIndex((l, i) => i > addIdx && l.includes("if (op.action === 'switch')"));
if (addIdx === -1 || switchIdx === -1) throw new Error('add branch boundaries not found');
const branch = lines.slice(addIdx, switchIdx).join('\n');

const basketLineSrc = readFileSync('src/lib/basketLine.ts', 'utf8').replace(/^import[^;]+;/gm, '');
// parsePriceToMinor is the only currency helper the add path needs; extract
// just that function rather than importing the whole currency module.
const currencySrcRaw = readFileSync('src/lib/currency.ts', 'utf8');
const fnStart = currencySrcRaw.indexOf('export function parsePriceToMinor');
if (fnStart === -1) throw new Error('parsePriceToMinor not found in currency.ts');
const fnEnd = currencySrcRaw.indexOf('\n}', fnStart) + 2;
const currencySrc = currencySrcRaw.slice(fnStart, fnEnd).replace('export function', 'function');

const harness = [
  currencySrc,
  basketLineSrc,
  // The verbatim branch uses `continue`, so it must sit inside a real loop that
  // exits after one pass.
  'function runAddBranch(op, basket, failures) {',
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

const live = JSON.parse(readFileSync('/tmp/live-add.json', 'utf8'));
const op = live.basketOps.ops[0];
if (op.action !== 'add') throw new Error('live op is not an add: ' + op.action);

const script = harness + `
const op = ${JSON.stringify(op)};
const failures = [];
const basket = [];
const { next, changed } = runAddBranch(op, basket, failures);
console.log('changed:', changed);
console.log('failures:', JSON.stringify(failures));
console.log('BASKET AFTER:', JSON.stringify(next, null, 2));
if (next.length !== 1) { console.error('ASSERT FAIL: expected 1 line, got', next.length); process.exit(1); }
const line = next[0];
const assert = (cond, label) => { if (!cond) { console.error('ASSERT FAIL:', label); process.exit(1); } console.log('OK:', label); };
assert(failures.length === 0, 'no failure notes');
assert(changed === true, 'basket marked changed');
assert(line.variantId === ${JSON.stringify('7ec35794-6a5b-4676-83c6-bf9faaf94918')}, 'basket line variantId = Soya milk id (NOT preselected Regular milk)');
assert(line.variantName === ${JSON.stringify('Soya milk')}, 'basket line variantName = Soya milk');
assert(line.variantAdditionalPrice === ${JSON.stringify('10')}, 'basket line variant surcharge = 10');
assert(line.quantity === 1, 'quantity 1');
console.log('ALL_ASSERTIONS_PASSED');
`;

writeFileSync('/tmp/add-branch.ts', script);
execSync('npx esbuild /tmp/add-branch.ts --loader:.ts=ts --format=esm --outfile=/tmp/add-branch.mjs --log-level=error', { stdio: 'inherit' });
await import('/tmp/add-branch.mjs');
