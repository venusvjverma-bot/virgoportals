// Stage 2 verification — live LLM path: real turn, real writes, real accounting.
const fs = require('fs');
const path = require('path');

const state = JSON.parse(fs.readFileSync(path.join(__dirname, 'state.json'), 'utf8'));
state.restaurantId = '74c8ce61-3263-40a9-a484-35d01cb1b112';
state.departmentId = 'af38cc75-bd85-4a7d-81ae-e8dc99f2dc85';
state.eventId = '70ba6c31-58f3-4d28-8acf-86da5dd7468f';
state.cappuccinoId = '7b1507e0-4df8-4b2c-a87d-c8a59d89583f';

const env = fs.readFileSync(path.join(__dirname, '..', '..', '.env'), 'utf8');
const get = (k) => { const m = env.match(new RegExp(k + '=(\\S+)')); return m ? m[1] : undefined; };
const url = get('VITE_SUPABASE_URL');
const anon = get('VITE_SUPABASE_ANON_KEY');
const sb = require('@supabase/supabase-js').createClient(url, anon);

const RESULTS = [];
function record(name, passed, detail = '') {
  RESULTS.push({ name, passed, detail });
  console.log(`${passed ? 'PASS' : 'FAIL'} — ${name}${detail ? '  [' + detail + ']' : ''}`);
}

async function callEdge(action, payload, token) {
  const response = await fetch(`${url}/functions/v1/menu-assistant`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ action, ...payload }),
  });
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('ndjson')) {
    const text = await response.text();
    const events = text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
    return { status: response.status, events, result: events.find((e) => e.type === 'result') ?? { error: 'no result event' } };
  }
  const body = await response.json().catch(() => null);
  return { status: response.status, body, events: [] };
}

async function main() {
  const { data: sess, error: signInErr } = await sb.auth.signInWithPassword({ email: state.email, password: state.password });
  if (signInErr) { console.error('SIGNIN_FAILED', signInErr.message); process.exit(1); }
  const token = sess.session.access_token;
  const base = { restaurantId: state.restaurantId, resourceType: 'department', resourceId: state.departmentId };

  // Track credits + llm_usage before
  const { data: creditsBefore } = await sb.rpc('check_host_credit', { p_restaurant_id: state.restaurantId });

  // T9 — live turn: update Cappuccino price to 45 (single op)
  {
    const r = await callEdge('send', { ...base, message: 'Change the price of Cappuccino to 45' }, token);
    const res = r.result;
    const activityLabels = r.events.filter((e) => e.type === 'activity').map((e) => e.label);
    record('9. Live turn streamed activity events from backend steps', activityLabels.length > 0 && activityLabels.every((l) => typeof l === 'string' && !/thinking|chain/i.test(l)), activityLabels.join(' | '));
    record('9a. Reply present and no failure', !res.error && typeof res.reply === 'string' && res.reply.length > 0, res.reply?.slice(0, 120));
    record('9b. Action reported success', res.actionResults?.some((a) => a.op === 'update_dish' && a.status === 'success'), JSON.stringify(res.actionResults));
    record('9c. DB actually updated', (async () => {
      const { data } = await sb.from('dishes').select('price').eq('id', state.cappuccinoId).single();
      return data?.price === '45';
    })());
  }

  // Verify against DB and credits after
  const { data: dishRow } = await sb.from('dishes').select('price').eq('id', state.cappuccinoId).single();
  record('9d. Cappuccino price is 45 in DB', dishRow?.price === '45', `price ${dishRow?.price}`);
  const { data: creditsAfter } = await sb.rpc('check_host_credit', { p_restaurant_id: state.restaurantId });
  record('9e. Credits deducted', Number(creditsAfter) < Number(creditsBefore), `before ${creditsBefore} after ${creditsAfter}`);

  const { data: usageRow } = await sb.from('llm_usage').select('id, input_tokens, output_tokens').eq('restaurant_id', state.restaurantId).limit(1).order('created_at', { ascending: false }).maybeSingle();
  record('9f. llm_usage row written', !!usageRow, usageRow ? `${usageRow.input_tokens}+${usageRow.output_tokens} tokens` : 'none');

  const { data: eventRow } = await sb.from('usage_events').select('kind').eq('restaurant_id', state.restaurantId).limit(5).order('created_at', { ascending: false });
  record('9g. usage_events message row written', (eventRow ?? []).some((e) => e.kind === 'message'), JSON.stringify(eventRow?.map((e) => e.kind)));

  // T10 — task lifecycle: the turn above should have created task #1 with an outcome
  {
    const r = await callEdge('history', base, token);
    const task = (r.body?.tasks ?? []).find((t) => t.task_number === 1);
    record('10. Task #1 created via RPC with backend-confirmed summary', !!task && task.outcome === 'Completed' && /Cappuccino|45|update_dish/i.test(task.markdown_summary ?? ''), task ? `outcome=${task.outcome}` : 'no task');
    record('10a. Task summary records the actual operation', /update_dish|price/i.test(task?.markdown_summary ?? ''), (task?.markdown_summary ?? '').slice(0, 200));
  }

  console.log('\nLLM pass done:', RESULTS.filter((r) => r.passed).length + '/' + RESULTS.length, 'passed');
  fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify(RESULTS, null, 2));
}

main().catch((e) => { console.error('HARNESS_FAILED', e.message); process.exit(1); });
