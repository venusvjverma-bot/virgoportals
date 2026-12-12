// Stage 2 verification round 2 — unambiguous operations + add-ons + deletion
// confirmation + multi-resource isolation.
const fs = require('fs');
const path = require('path');

const state = JSON.parse(fs.readFileSync(path.join(__dirname, 'state.json'), 'utf8'));
state.restaurantId = '74c8ce61-3263-40a9-a484-35d01cb1b112';
state.departmentId = 'af38cc75-bd85-4a7d-81ae-e8dc99f2dc85';
state.eventId = '70ba6c31-58f3-4d28-8acf-86da5dd7468f';
state.cappuccinoId = '7b1507e0-4df8-4b2c-a87d-c8a59d89583f';
state.kalleId = '1836236c-c441-4c77-b6eb-681b2b87eba1';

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

  // T11 — unambiguous update on a dish without serving options
  {
    const r = await callEdge('send', { ...base, message: 'Set the description of Kalle to "Grilled chicken burger with bacon and cheddar"' }, token);
    const res = r.result;
    record('11. Unambiguous update succeeds', !res.error && res.actionResults?.some((a) => a.op === 'update_dish' && a.status === 'success'), res.reply?.slice(0, 100));
    const { data } = await sb.from('dishes').select('description').eq('id', state.kalleId).single();
    record('11a. DB updated', /cheddar/i.test(data?.description ?? ''), data?.description);
    const { data: taskRows } = await sb.from('host_chat_tasks').select('task_number, outcome, markdown_summary').eq('resource_id', state.departmentId).order('task_number');
    const last = taskRows?.[taskRows.length - 1];
    record('11b. Task closed as Completed with backend-confirmed summary', last?.outcome === 'Completed' && /update_dish|description/i.test(last?.markdown_summary ?? ''), `task #${last?.task_number} outcome=${last?.outcome}`);
  }

  // T12 — clarification keeps task open and performs no write
  {
    const r = await callEdge('send', { ...base, message: 'Change the price of Cappuccino to 45' }, token);
    const res = r.result;
    record('12. Ambiguous serving-size ask gets a clarification, no write', !res.error && (!res.actionResults || res.actionResults.length === 0) && res.taskComplete === false, res.reply?.slice(0, 140));
    const { data } = await sb.from('dishes').select('price').eq('id', state.cappuccinoId).single();
    record('12a. No DB write on clarification', data?.price === '40', `price ${data?.price}`);
  }

  // T13 — same task continues: answer the clarification in the same task
  {
    const { data: openTask } = await sb.from('host_chat_tasks').select('id, task_number, outcome').eq('resource_id', state.departmentId).eq('outcome', '').order('task_number').limit(1).maybeSingle();
    const r = await callEdge('send', { ...base, message: 'The 40 cl size, change that one to 45', taskId: openTask?.id }, token);
    const res = r.result;
    record('13. Follow-up in same task updates the named size', !res.error && res.actionResults?.some((a) => a.op === 'set_serving_option' && a.status === 'success'), res.reply?.slice(0, 120));
    const { data: opts } = await sb.from('dish_serving_options').select('label, price').eq('dish_id', state.cappuccinoId).order('sort_order');
    const target = opts?.find((o) => o.label === '40 cl');
    record('13a. 40 cl now 45 in DB', target?.price === '45', JSON.stringify(opts));
    const { data: closedTask } = await sb.from('host_chat_tasks').select('outcome, markdown_summary').eq('id', openTask.id).single();
    record('13b. Task now closed as Completed', closedTask?.outcome === 'Completed', closedTask?.markdown_summary?.slice(0, 220));
  }

  // T14 — add-on creation (Food Add-on, section add_on)
  {
    const r = await callEdge('send', { ...base, message: 'Create a Food Add-on called "Extra Cheese" priced 15' }, token);
    const res = r.result;
    record('14. Food Add-on created', !res.error && res.actionResults?.some((a) => a.op === 'create_dish' && a.status === 'success'), res.reply?.slice(0, 100));
    const { data } = await sb.from('dishes').select('id, section, category').eq('name', 'Extra Cheese').eq('restaurant_id', state.restaurantId).maybeSingle();
    record('14a. Add-on saved with section add_on / food_add_ons', data?.section === 'add_on' && data?.category === 'food_add_ons', JSON.stringify(data));
  }

  // T15 — drink add-on
  {
    const r = await callEdge('send', { ...base, message: 'Add a Drink Add-on called "Oat Milk Splash" for 10' }, token);
    const { data } = await sb.from('dishes').select('id, section, category').eq('name', 'Oat Milk Splash').eq('restaurant_id', state.restaurantId).maybeSingle();
    record('15. Drink Add-on created with drink_add_ons category', data?.section === 'add_on' && data?.category === 'drink_add_ons', JSON.stringify(data));
  }

  // T16 — deletion requires confirmation: propose it
  {
    const r = await callEdge('send', { ...base, message: 'Delete the Oat Milk Splash add-on' }, token);
    const res = r.result;
    record('16. Delete proposal requires confirmation, no write', !!res.confirmationRequired && res.confirmationRequired.dishName === 'Oat Milk Splash', JSON.stringify(res.confirmationRequired));
    const { data } = await sb.from('dishes').select('id').eq('name', 'Oat Milk Splash').maybeSingle();
    record('16a. Dish still exists before confirmation', !!data);
    // Confirm via the confirm-delete action
    const c = await callEdge('confirm-delete', { ...base, dishId: res.confirmationRequired.dishId, taskId: res.taskId }, token);
    record('16b. Confirmed delete succeeds', c.status === 200 && c.body?.deleted === true, JSON.stringify(c.body));
    const { data: gone } = await sb.from('dishes').select('id').eq('name', 'Oat Milk Splash').maybeSingle();
    record('16c. Dish gone after confirmation', !gone);
  }

  // T17 — cross-resource isolation: request about the department does not touch the event
  {
    const r = await callEdge('send', { restaurantId: state.restaurantId, resourceType: 'event', resourceId: state.eventId, message: 'What dishes do I have?' }, token);
    const res = r.result;
    record('17. Event scope sees an empty menu (not the department dishes)', !res.error && /empty|no dishes|none/i.test(res.reply ?? ''), res.reply?.slice(0, 120));
    const { data: eventDishes } = await sb.from('dishes').select('id').eq('event_id', state.eventId);
    record('17a. No dishes leaked into the event', (eventDishes ?? []).length === 0, `${eventDishes?.length} dishes`);
  }

  // T18 — unsupported combo request
  {
    const r = await callEdge('send', { ...base, message: 'Create a lunch combo with a burger and a drink' }, token);
    const res = r.result;
    record('18. Combo request rejected as unsupported', !res.error && (res.unsupported === true || /combo/i.test(res.reply ?? '')), res.reply?.slice(0, 120));
    record('18a. No write for combo request', (res.actionResults ?? []).length === 0);
  }

  // T19 — image request is proposal-only, no dish-image call
  {
    const r = await callEdge('send', { ...base, message: 'Generate an image for the Kalle burger' }, token);
    const res = r.result;
    record('19. Image request becomes a proposal only', !!res.imageProposal && res.imageProposal.dishName === 'Kalle', JSON.stringify(res.imageProposal));
  }

  console.log('\nRound 2 done:', RESULTS.filter((r) => r.passed).length + '/' + RESULTS.length, 'passed');
  fs.writeFileSync(path.join(__dirname, 'results2.json'), JSON.stringify(RESULTS, null, 2));
}

main().catch((e) => { console.error('HARNESS_FAILED', e.message); process.exit(1); });
