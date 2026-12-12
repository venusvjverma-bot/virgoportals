// Focused check for the memory-retrieval fix (run via esbuild bundle).
const results: string[] = [];
function check(name: string, ok: boolean, detail = ''): void {
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const RECENT_MESSAGE_LIMIT = 24;

// Replicates the corrected loadMemory() mapping + the LLM-context assembly.
interface TaskRowLite { task_number: number; title: string; markdown_summary: string; outcome: string }
interface MsgRow { role: string; content: string }

function loadMemory(tasks: TaskRowLite[], allMessages: MsgRow[]) {
  // Simulates: .in('role', ['host','assistant']) + .limit(24) on a desc query
  // (newest-first), then .reverse() to chronological in the mapping below.
  const conversationOnly = allMessages.filter((m) => m.role === 'host' || m.role === 'assistant');
  const descFetch = [...conversationOnly].reverse().slice(0, RECENT_MESSAGE_LIMIT);
  const summaries = tasks
    .map((t) => {
      const markdown = String(t.markdown_summary ?? '').trim();
      return markdown
        ? `Task ${t.task_number} — ${t.title}:\n${markdown}`
        : `Task ${t.task_number} — ${t.title}: ${String(t.outcome ?? '')}`;
    })
    .reverse();
  const recent = descFetch.map((m) => ({ role: String(m.role), content: String(m.content ?? '') })).reverse();
  return { summaries, recent };
}

// ── Check 1: markdown summaries (with op details) reach the LLM context. ──
const tasks: TaskRowLite[] = [
  { task_number: 1, title: 'Add a latte', markdown_summary: '## Task 1: Add a latte\n\n**Host requested:**\n- Add a latte for 45\n\n**Operations performed (backend-confirmed):**\n- Done: create_dish — Latte — section drinks, category coffee_tea\n\n**Outcome:** Completed successfully.', outcome: 'Completed successfully.' },
  { task_number: 2, title: 'Update price', markdown_summary: '', outcome: 'Resolved when a new task started.' },
];
const summaries = loadMemory(tasks, []).summaries;
check(
  'summary includes host request, ops and details',
  summaries[1].includes('Add a latte for 45') && summaries[1].includes('create_dish — Latte') && summaries[1].includes('coffee_tea'),
);
check('empty markdown falls back to outcome line', summaries[0] === 'Task 2 — Update price: Resolved when a new task started.');

// ── Check 2: 24-message limit applies to host/assistant only. ──
// 60 turns = 120 conversation rows, interleaved with 100 system action rows.
const allMessages: MsgRow[] = [];
for (let i = 0; i < 60; i++) {
  allMessages.push({ role: 'host', content: `host msg ${i}` });
  allMessages.push({ role: 'system', content: `{"op":"create_dish","target":"D${i}","status":"success","detail":"x"}` });
  allMessages.push({ role: 'assistant', content: `assistant msg ${i}` });
}
const { recent } = loadMemory(tasks, allMessages);
check('24 messages selected despite 100 system rows', recent.length === 24);
check('no system rows in conversation history', recent.every((m) => m.role !== 'system'));
check('latest conversation turn included', recent[23]?.content === 'assistant msg 59');

// ── Check 3: chronological ordering preserved (oldest → newest). ──
check('chronological order (oldest → newest after reverse)', recent[0]?.content === 'host msg 48' && recent[1]?.content === 'assistant msg 48');

// ── Check 4: scoping predicates in the deployed function source (static). ──
const fs = await import('node:fs');
const src = fs.readFileSync('/tmp/cc-agent/71901240/project/supabase/functions/menu-assistant/index.ts', 'utf8');
const fnStart = src.indexOf('async function loadMemory');
const fnBody = src.slice(fnStart, src.indexOf('function streamResponse'));
check('role filter inside loadMemory query', fnBody.includes(".in('role', ['host', 'assistant'])"));
check('resource scoping intact', fnBody.includes(".eq('restaurant_id', restaurantId)") && fnBody.includes(".eq('resource_type', resourceType)") && fnBody.includes(".eq('resource_id', resourceId)"));
check('chronological ordering intact', fnBody.includes(".order('created_at', { ascending: false })") && fnBody.includes(".order('id', { ascending: false })") && fnBody.includes('.reverse()'));
check('task limit 25 + outcome filter intact', fnBody.includes('.limit(25)') && fnBody.includes(".neq('outcome', '')"));
check('persisting of system rows untouched', (src.match(/role: 'system'/g) ?? []).length >= 2 && fnBody.includes(".select('role, content')"));

console.log(results.join('\n'));
if (results.some((r) => r.startsWith('FAIL'))) process.exit(1);
console.log('ALL CHECKS PASSED');
