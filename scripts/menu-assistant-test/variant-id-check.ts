// Focused check for the variant/serving-option ID fix (run with tsx).
const results: string[] = [];
function check(name: string, ok: boolean, detail = ''): void {
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const fs = await import('node:fs');
const src = fs.readFileSync('/tmp/cc-agent/71901240/project/supabase/functions/menu-assistant/index.ts', 'utf8');

// ── 1. Fabricated-ID patterns are gone everywhere. ──
check('no fabricated variant IDs remain', !src.includes('`' + '${dish.id}:v${i}' + '`'));
check('no fabricated serving-option IDs remain', !src.includes('`' + '${dish.id}:${i}' + '`'));

// ── 2. Every replace* call is followed by a DB re-read of real IDs. ──
const lines = src.split('\n');
for (const [fn, refresh] of [['replaceVariants', 'refreshVariants'], ['replaceServingOptions', 'refreshOptions']] as const) {
  const callSites: number[] = [];
  lines.forEach((l, i) => {
    if (l.includes(`await ${fn}(`) && !l.includes(`async function ${fn}`)) callSites.push(i + 1);
  });
  for (const site of callSites) {
    const window = lines.slice(site, site + 4).join('\n');
    check(`${fn} at line ${site} followed by ${refresh}`, window.includes(`await ${refresh}(`));
  }
}

// ── 3. Refresh helpers select real DB IDs and keep ordering. ──
for (const [fn, table] of [['refreshVariants', 'dish_variants'], ['refreshOptions', 'dish_serving_options']] as const) {
  const start = src.indexOf(`async function ${fn}`);
  const body = src.slice(start, src.indexOf('}', src.indexOf('}));', start)));
  check(`${fn} reads id from ${table}`, body.includes(`.from('${table}')`) && body.includes(".select('id"));
  check(`${fn} orders by sort_order and scopes to the dish`, body.includes(".order('sort_order', { ascending: true })") && body.includes(".eq('dish_id', dish.id)"));
}

// ── 4. Sequential variant ops on one dish stay independent of fabricated IDs ──
// (behavioral): simulated DB where each row gets a uuid-shaped id on insert;
// after two set_variant actions, the second must query only uuid-shaped ids.
const uuidShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
interface DbRow { id: string; name: string; additional_price: string; sort_order: number }
const db: DbRow[] = [];
const dish = { id: 'd-11111111', variants: [] as { id: string; name: string; additionalPrice: string; sortOrder: number }[] };
function replaceVariantsSim(rows: { name: string; additionalPrice: string }[]): void {
  const keptIds = new Set<string>();
  rows.forEach((row, index) => {
    const match = db.find((r) => r.name === row.name && !keptIds.has(r.id));
    if (match) { keptIds.add(match.id); match.additional_price = row.additionalPrice; match.sort_order = index; }
    else {
      const inserted = { id: crypto.randomUUID(), name: row.name, additional_price: row.additionalPrice, sort_order: index };
      db.push(inserted);
      keptIds.add(inserted.id);
    }
  });
  for (let i = db.length - 1; i >= 0; i--) if (!keptIds.has(db[i].id)) db.splice(i, 1);
}
function refreshVariantsSim(): void {
  dish.variants = db.map((r) => ({ id: r.id, name: r.name, additionalPrice: r.additional_price, sortOrder: r.sort_order }));
}
function setVariant(name: string, price: string): void {
  const rows = [...dish.variants.filter((x) => x.name !== name).map((x) => ({ name: x.name, additionalPrice: x.additionalPrice })), { name, additionalPrice: price }];
  replaceVariantsSim(rows);
  refreshVariantsSim();
}
setVariant('Oat milk', '5');
setVariant('Extra shot', '10');
check('all in-memory variant IDs are real uuids after 2 sequential sets', dish.variants.every((v) => uuidShape.test(v.id)));
check('both variants present after second operation', dish.variants.length === 2);
check('existing variants preserved by name-match', db.length === 2 && db.some((r) => r.name === 'Oat milk' && r.additional_price === '5'));

console.log(results.join('\n'));
if (results.some((r) => r.startsWith('FAIL'))) process.exit(1);
console.log('ALL CHECKS PASSED');
