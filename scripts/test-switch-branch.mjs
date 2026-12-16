// Executes the REAL switch branch from src/components/VisitorPage.tsx,
// extracted verbatim, against the live operation the deployed backend
// returned. Proves the basket actually changes — not the model's word.
import { readFileSync, writeFileSync } from 'fs';
import { execSync } from 'child_process';

const src = readFileSync('src/components/VisitorPage.tsx', 'utf8');
const lines = src.split('\n');
const startIdx = lines.findIndex((l) => l.includes("if (op.action === 'switch')"));
const setIdx = lines.findIndex((l, i) => i > startIdx && l.includes("if (op.action === 'set')"));
if (startIdx === -1 || setIdx === -1) throw new Error('switch branch boundaries not found');
const branch = lines.slice(startIdx, setIdx).join('\n');

const basketLineSrc = readFileSync('src/lib/basketLine.ts', 'utf8').replace(/^import[^;]+;/gm, '');
// parsePriceToMinor is the only currency helper the switch path needs; extract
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
  // exits after one pass — break-guarded at the end of the single iteration.
  'function runSwitchBranch(op, basket, failures) {',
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

const fixture = JSON.parse(readFileSync('scripts/switch-fixture.json', 'utf8'));
const full = harness + `const op = ${JSON.stringify(fixture.op)};
const basket = ${JSON.stringify(fixture.basket)};
const failures = [];
const { next, changed } = runSwitchBranch(op, basket, failures);
console.log('changed:', changed);
console.log('failures:', JSON.stringify(failures));
console.log('BASKET AFTER:', JSON.stringify(next, null, 2));
const line = next[0];
const assert = (cond, label) => { if (!cond) { console.error('ASSERT FAIL:', label); process.exit(1); } console.log('OK:', label); };
assert(failures.length === 0, 'no failure notes');
assert(changed === true, 'basket marked changed');
assert(next.length === 1, 'still exactly one line (no duplicate)');
assert(line.variantId === ${JSON.stringify(fixture.op.variantId)}, 'variant switched to ' + ${JSON.stringify(fixture.op.variantName)});
assert(line.variantName === ${JSON.stringify(fixture.op.variantName)}, 'variant name updated');
assert(line.variantAdditionalPrice === ${JSON.stringify(fixture.op.variantAdditionalPrice)}, 'variant surcharge updated');
assert(line.servingOptionId === ${JSON.stringify(fixture.op.servingOptionId)}, 'serving size unchanged');
assert(line.quantity === 1, 'quantity unchanged');
assert(line.price === '62.00', 'price recomputed to 62.00 (got ' + line.price + ')');
console.log('ALL_ASSERTIONS_PASSED');
`;

writeFileSync('/tmp/switch-branch.ts', full);
execSync('npx esbuild /tmp/switch-branch.ts --loader:.ts=ts --format=esm --outfile=/tmp/switch-branch.mjs --log-level=error', { stdio: 'inherit' });
await import('/tmp/switch-branch.mjs');
