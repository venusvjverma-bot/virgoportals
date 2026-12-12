// Focused check for the Dish Card category access fix (run via esbuild bundle).
import { SECTIONS as FRONTEND_SECTIONS } from '../../src/lib/menuSections';

const results: string[] = [];
function check(name: string, ok: boolean, detail = ''): void {
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

// The shared catalog as the edge function now derives it (same one-liner).
const SECTION_CATEGORY_MAP: Record<string, string[]> = Object.fromEntries(
  FRONTEND_SECTIONS.map((s) => [s.value, s.categories.map((c) => c.value)]),
);

// 1. Shared source parity with the previous hard-coded list.
const previous: Record<string, string[]> = {
  food: ['starters_appetizers', 'main_courses', 'soups', 'salads', 'sides', 'desserts', 'kids_menu', 'specials'],
  drinks: ['coffee_tea', 'soft_drinks_water', 'juices', 'mocktails', 'cocktails', 'beer_cider', 'wine', 'spirits_shots', 'non_alcoholic_beer'],
  add_on: ['food_add_ons', 'drink_add_ons', 'add_ons'],
};
check(
  'derived map matches previous hard-coded list exactly',
  JSON.stringify(SECTION_CATEGORY_MAP) === JSON.stringify(previous),
  `${Object.values(SECTION_CATEGORY_MAP).flat().length} categories`,
);

// 2–4. Inventory: complete catalog, zero-dish categories included, labels exposed.
interface ScopedDishLite { section: string; category: string }
function buildCategoryInventory(dishes: ScopedDishLite[]): string {
  const counts = new Map<string, number>();
  for (const d of dishes) {
    const key = `${d.section}::${d.category}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const lines: string[] = [
    '--- AVAILABLE SECTIONS AND CATEGORIES (complete list from the Dish Card; use these exact values) ---',
  ];
  for (const section of FRONTEND_SECTIONS) {
    lines.push(`Section "${section.value}" (display name: "${section.label}"):`);
    for (const cat of section.categories) {
      const count = counts.get(`${section.value}::${cat.value}`) ?? 0;
      lines.push(`  - category "${cat.value}" (display name: "${cat.label}") — ${count} existing dish${count === 1 ? '' : 'es'}`);
    }
  }
  return lines.join('\n');
}
const inventory = buildCategoryInventory([
  { section: 'food', category: 'main_courses' },
  { section: 'food', category: 'main_courses' },
  { section: 'drinks', category: 'coffee_tea' },
]);
const totalCategories = FRONTEND_SECTIONS.reduce((n, s) => n + s.categories.length, 0);
check('inventory lists all 20 categories', inventory.split('\n').filter((l) => l.trim().startsWith('- category')).length === totalCategories && totalCategories === 20);
check('zero-dish categories included (desserts: 0)', /category "desserts"[^\n]*— 0 existing dishes/.test(inventory));
check('labels exposed (Wine, Food Add-on)', inventory.includes('"Wine"') && inventory.includes('"Food Add-on"'));
check('dish counts correct (main_courses: 2, coffee_tea: 1)', /"main_courses"[^\n]*— 2 existing dishes/.test(inventory) && /"coffee_tea"[^\n]*— 1 existing dish\b/.test(inventory));

// 5–7. validSectionCategory behaviour sourced from the shared definitions.
function asText(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }
function validSectionCategory(section: unknown, category: unknown): { section: string; category: string } | null {
  const s = asText(section);
  const c = asText(category);
  if (!(s in SECTION_CATEGORY_MAP)) return null;
  if (!SECTION_CATEGORY_MAP[s].includes(c)) return null;
  return { section: s, category: c };
}
const validPairs: Array<[string, string]> = [
  ['food', 'starters_appetizers'], ['food', 'specials'],
  ['drinks', 'coffee_tea'], ['drinks', 'non_alcoholic_beer'],
  ['add_on', 'food_add_ons'], ['add_on', 'drink_add_ons'], ['add_on', 'add_ons'],
];
const invalidPairs: Array<[string, string]> = [
  ['drinks', 'desserts'], ['food', 'wine'], ['add_on', 'main_courses'],
  ['nonexistent', 'main_courses'], ['food', 'made_up_category'], ['', ''],
];
check(
  'all valid section/category pairs accepted (create + update selectable)',
  validPairs.every(([s, c]) => validSectionCategory(s, c) !== null),
);
check(
  'invalid pairs rejected (cross-section, unknown section, unknown category)',
  invalidPairs.every(([s, c]) => validSectionCategory(s, c) === null),
);

console.log(results.join('\n'));
if (results.some((r) => r.startsWith('FAIL'))) process.exit(1);
console.log('ALL CHECKS PASSED');
