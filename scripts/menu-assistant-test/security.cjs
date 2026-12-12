// Stage 2 verification — exercises the deployed menu-assistant edge function
// against controlled test data only.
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
  console.log('SIGNED_IN', state.email, '\n');

  const base = { restaurantId: state.restaurantId, resourceType: 'department', resourceId: state.departmentId };

  // T1 — no auth header
  {
    const r = await callEdge('send', { ...base, message: 'hi' }, null);
    record('1. Unauthenticated request rejected (401)', r.status === 401, `status ${r.status}`);
  }

  // T2 — restaurant the host does not own
  {
    const r = await callEdge('send', { restaurantId: '00000000-0000-0000-0000-0000000000aa', resourceType: 'department', resourceId: '00000000-0000-0000-0000-0000000000bb', message: 'hi' }, token);
    record('2. Foreign restaurant rejected (404)', r.status === 404, `status ${r.status}`);
  }

  // T3 — invalid resource type
  {
    const r = await callEdge('send', { ...base, resourceType: 'combo', message: 'hi' }, token);
    record('3. Invalid resource type rejected (400)', r.status === 400, `status ${r.status}`);
  }

  // T4 — department of a different restaurant (not owned)
  {
    const r = await callEdge('send', { restaurantId: state.restaurantId, resourceType: 'department', resourceId: '00000000-0000-0000-0000-0000000000cc', message: 'hi' }, token);
    record('4. Foreign department rejected (404)', r.status === 404, `status ${r.status}`);
  }

  // T5 — archived department rejected
  // (archived department created later in cleanup-free way via SQL — see report)

  // T6 — event-scoped history works and is isolated
  {
    const r = await callEdge('history', { restaurantId: state.restaurantId, resourceType: 'event', resourceId: state.eventId }, token);
    record('6. Event history empty and readable', r.status === 200 && Array.isArray(r.body?.tasks) && r.body.tasks.length === 0, `status ${r.status}`);
  }

  // T7 — history of the department is isolated per resource
  {
    const r = await callEdge('history', base, token);
    record('7. Department history isolated', r.status === 200 && Array.isArray(r.body?.tasks) && r.body.tasks.length === 0, `status ${r.status}`);
  }

  // T8 — history for another host's restaurant is rejected
  {
    const r = await callEdge('history', { restaurantId: '00000000-0000-0000-0000-0000000000aa', resourceType: 'department', resourceId: '00000000-0000-0000-0000-0000000000bb' }, token);
    record('8. History for foreign restaurant rejected (404)', r.status === 404, `status ${r.status}`);
  }

  console.log('\nBasic security pass done:', RESULTS.filter((r) => r.passed).length + '/' + RESULTS.length, 'passed');
  fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify(RESULTS, null, 2));
}

main().catch((e) => { console.error('HARNESS_FAILED', e.message); process.exit(1); });
