// Stage 2 verification harness — controlled test data only (throwaway rows).
// Test restaurant/departments/events/credits are created through the
// MCP execute_sql path; this script handles the auth + edge function calls.
const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const env = fs.readFileSync(path.join(__dirname, '..', '..', '.env'), 'utf8');
const get = (k) => {
  const m = env.match(new RegExp(k + '=(\\S+)'));
  return m ? m[1] : undefined;
};
const url = get('VITE_SUPABASE_URL');
const anon = get('VITE_SUPABASE_ANON_KEY');
if (!url || !anon) {
  console.error('MISSING ENV', { url: !!url, anon: !!anon });
  process.exit(1);
}

const sb = require('@supabase/supabase-js').createClient(url, anon);

async function main() {
  const mode = process.argv[2] || 'setup';
  if (mode === 'setup') {
    const email = `menu-assistant-test-${Date.now()}@example.com`;
    const password = 'TestPass!2345';
    const { data, error } = await sb.auth.signUp({ email, password });
    if (error) throw new Error('signup: ' + error.message);
    const userId = data.user.id;
    console.log('HOST_CREATED ' + userId);
    console.log('EMAIL ' + email);
    console.log('PASSWORD ' + password);
    // Restaurant/departments/events/credits rows are created via MCP execute_sql
    // using this userId; write it down for the next step.
    fs.writeFileSync(path.join(__dirname, 'state.json'), JSON.stringify({ email, password, userId }, null, 2));
    console.log('STATE_SAVED (auth only — run SQL step next)');
    return;
  }
  if (mode === 'signin') {
    const state = JSON.parse(fs.readFileSync(path.join(__dirname, 'state.json'), 'utf8'));
    const { data, error } = await sb.auth.signInWithPassword({ email: state.email, password: state.password });
    if (error) throw new Error('signin: ' + error.message);
    console.log('SIGNED_IN token=' + data.session.access_token);
  }
}

main().catch((e) => {
  console.error('FAILED', e.message);
  process.exit(1);
});
