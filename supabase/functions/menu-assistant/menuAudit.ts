import { SECTIONS, categoryLabel, sectionLabel } from './menuSections.ts';

/**
 * Menu audit — deterministic, read-only analysis of the scoped menu.
 *
 * Everything the audit reports is computed here from real database rows.
 * Nothing is guessed: an issue is only listed when a concrete rule fails.
 * The output is injected into the LLM system prompt so the Assistant can
 * explain findings conversationally and answer follow-up questions, while
 * clearly separating detected issues from recommendations.
 */

export interface AuditFinding {
  severity: 'critical' | 'warning' | 'notice';
  type: string;
  dish?: string;
  message: string;
}

export interface MenuAudit {
  totalDishes: number;
  findings: AuditFinding[];
  stats: string[];
}

export function runMenuAudit(dishes: {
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
  options: { label: string; price: string; quantity: number | null; unit: string | null }[];
  variants: { name: string; additionalPrice: string }[];
}[]): MenuAudit {
  const findings: AuditFinding[] = [];
  const sectionCounts = new Map<string, number>();
  const categoryCounts = new Map<string, number>();

  for (const d of dishes) {
    sectionCounts.set(d.section, (sectionCounts.get(d.section) ?? 0) + 1);
    const key = `${d.section}::${d.category}`;
    categoryCounts.set(key, (categoryCounts.get(key) ?? 0) + 1);
  }

  for (const d of dishes) {
    // ── Missing data (critical: visitor sees the gap) ──
    if (!d.description.trim()) {
      findings.push({ severity: 'critical', type: 'missing_description', dish: d.name, message: `"${d.name}" has no description.` });
    }
    if (!d.hasImage) {
      findings.push({ severity: 'warning', type: 'missing_image', dish: d.name, message: `"${d.name}" has no image.` });
    }
    if (!d.allergy.trim()) {
      findings.push({ severity: 'critical', type: 'missing_allergy', dish: d.name, message: `"${d.name}" has no allergy information.` });
    }
    if (!d.price.trim()) {
      findings.push({ severity: 'critical', type: 'missing_price', dish: d.name, message: `"${d.name}" has no headline price and no serving sizes.` });
    }

    // ── Price consistency ──
    const prices: number[] = [];
    if (d.price.trim()) prices.push(Number(d.price));
    for (const o of d.options) prices.push(Number(o.price));
    for (const v of d.variants) prices.push(Number(v.additionalPrice));
    const invalid = prices.find((p) => !Number.isFinite(p) || p < 0);
    if (invalid !== undefined) {
      findings.push({ severity: 'critical', type: 'invalid_price', dish: d.name, message: `"${d.name}" has a price that is not a valid number.` });
    } else if (prices.length >= 2) {
      const min = Math.min(...prices);
      const max = Math.max(...prices);
      if (max > min * 3 && min > 0) {
        findings.push({
          severity: 'notice', type: 'price_spread', dish: d.name,
          message: `"${d.name}" has a wide price spread between its cheapest and most expensive serving size or variant (largest is more than 3x the smallest).`,
        });
      }
    }

    // ── Drinking dishes without ABV ──
    if (d.section === 'drinks' && !d.abv.trim()) {
      findings.push({ severity: 'notice', type: 'missing_abv', dish: d.name, message: `"${d.name}" is a drink without an alcohol % (ABV) value.` });
    }

    // ── Sold-out items ──
    if (!d.available) {
      findings.push({ severity: 'notice', type: 'sold_out', dish: d.name, message: `"${d.name}" is currently marked sold out.` });
    }
  }

  // ── Empty categories (from the complete catalog) — grouped, so a menu that
  // legitimately only uses a few categories does not flood the audit. ──
  for (const section of SECTIONS) {
    const empty = section.categories.filter((cat) => (categoryCounts.get(`${section.value}::${cat.value}`) ?? 0) === 0);
    if (empty.length === 0 || empty.length === section.categories.length) continue;
    findings.push({
      severity: 'warning', type: 'empty_category',
      message: `In the ${sectionLabel(section.value)} section these categories are empty: ${empty.map((c) => categoryLabel(c.value)).join(', ')}.`,
    });
  }

  // ── Duplicate names (exact, case-insensitive) ──
  const byName = new Map<string, string[]>();
  for (const d of dishes) {
    const key = d.name.replace(/\s+/g, ' ').trim().toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), d.name]);
  }
  for (const [, names] of byName) {
    if (names.length > 1) {
      findings.push({
        severity: 'critical', type: 'duplicate_name',
        message: `There ${names.length === 2 ? 'are' : 'is'} ${names.length} dish${names.length === 2 ? 'es' : ''} with the same name: ${[...new Set(names)].join(', ')}.`,
      });
    }
  }

  // ── Potential duplicates: near-identical names in the same category ──
  for (let i = 0; i < dishes.length; i++) {
    for (let j = i + 1; j < dishes.length; j++) {
      const a = dishes[i];
      const b = dishes[j];
      const na = a.name.replace(/\s+/g, ' ').trim().toLowerCase();
      const nb = b.name.replace(/\s+/g, ' ').trim().toLowerCase();
      if (na === nb) continue; // already reported above
      const sameCategory = a.section === b.section && a.category === b.category;
      if (!sameCategory) continue;
      const contains = na.includes(nb) || nb.includes(na);
      // One-character typos ("Cappucino" vs "Cappuccino") never contain each
      // other, so also compare by edit distance on the shorter name.
      const short = na.length <= nb.length ? na : nb;
      const long = na.length <= nb.length ? nb : na;
      const typo = short.length >= 5 && editDistanceWithin(short, long, 2);
      if (!contains && !typo) continue;
      findings.push({
        severity: 'notice', type: 'potential_duplicate',
        message: `"${a.name}" and "${b.name}" have very similar names in the same category ("${categoryLabel(a.category)}"). One may be a duplicate.`,
      });
    }
  }

  const stats: string[] = [
    `Total dishes: ${dishes.length}`,
    ...[...sectionCounts.entries()].map(([s, c]) => `${sectionLabel(s)}: ${c}`),
  ];

  return { totalDishes: dishes.length, findings, stats };
}

/** True when a and b are within `max` single-character edits of each other. */
function editDistanceWithin(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= b.length; j++) {
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      rowMin = Math.min(rowMin, curr[j]);
    }
    if (rowMin > max) return false;
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length] <= max;
}

/** Renders the audit as a compact, factual block for the system prompt. */
export function auditContextText(audit: MenuAudit): string {
  if (audit.totalDishes === 0) {
    return '--- MENU AUDIT ---\nThe menu is completely empty. Recommend the host start by adding their first dishes.';
  }
  const lines: string[] = ['--- MENU AUDIT (computed from the real menu data above) ---'];
  for (const s of audit.stats) lines.push(`- ${s}`);
  if (audit.findings.length === 0) {
    lines.push('- No issues detected. The menu looks complete and consistent.');
    return lines.join('\n');
  }
  lines.push('Detected issues (confirmed by the audit rules above — only these are facts):');
  for (const f of audit.findings) {
    const label = f.severity === 'critical' ? 'HIGH' : f.severity === 'warning' ? 'MEDIUM' : 'LOW';
    lines.push(`- [${label}] ${f.message}`);
  }
  return lines.join('\n');
}
