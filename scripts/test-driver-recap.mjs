import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const db = require('../api/_lib/supabase');
const handler = require('../api/[endpoint]');
const driver = '11111111-1111-4111-8111-111111111111';
const owner = '22222222-2222-4222-8222-222222222222';
const fleet = '33333333-3333-4333-8333-333333333333';
const ticket = '44444444-4444-4444-8444-444444444444';
const counts = { drives: 3, monitoredMinutes: 180, longestMinutes: 70, alerts: 6, alertsPerHour: 2, alertsByBlock: [0,1,3,0,2,0] };
const recap = 'You had six alerts this week. Three occurred in the morning. Consider a rest break earlier in the day.';

function fixture(t) {
  const state = { paid: true, member: true, admissions: [], refunds: [], prompts: [], logs: [], output: recap, status: 200 };
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  Object.assign(process.env, {
    OCCULERT_DRIVER_RECAP_ENABLED: '1', ANTHROPIC_API_KEY: 'fixture-secret', OCCULERT_INSIGHTS_MODEL: 'fixture-model',
    STRIPE_FLEET_ACCESS_READ_KEY: 'rk_live_fixture', OCCULERT_FLEET_ASK_PRICE_IDS: 'price_Fixture',
    OCCULERT_FLEET_PILOT_ENTITLEMENTS: '1', VERCEL_ENV: 'preview',
    OCCULERT_PREVIEW_TEST_ENTITLEMENT: '1', OCCULERT_PREVIEW_FLEET_IDS: fleet,
  });
  for (const key of ['warn', 'log', 'error']) t.mock.method(console, key, (...args) => state.logs.push(JSON.stringify(args)));
  t.mock.method(db, 'serverStorageConfigured', () => true);
  t.mock.method(db, 'verifyAccessToken', async (token, options) => {
    assert.equal(options.freshUser, true);
    return token === 'fixture-token' ? { id: driver, email: 'private@example.test' } : null;
  });
  t.mock.method(db, 'pgFetch', async (path, { params, body }) => {
    if (path === 'drivers') {
      assert.equal(params.user_id, 'eq.' + driver);
      assert.equal(params.active, 'eq.true');
      return state.member ? [{ fleet_id: fleet, fleets: { owner_user_id: owner } }] : [];
    }
    if (path === 'fleet_paid_access_cache') {
      assert.equal(params.fleet_id, 'eq.' + fleet);
      assert.equal(params.owner_id, 'eq.' + owner);
      return [{ paid: state.paid, valid_until: new Date(Date.now() + 60000).toISOString() }];
    }
    if (path === 'rpc/reserve_driver_recap') {
      state.admissions.push(body);
      return state.reservation || { allowed: true, reservation_id: ticket };
    }
    if (path === 'rpc/release_driver_recap') {
      state.refunds.push(body);
      if (state.releaseFailed) throw new Error(state.output);
      return true;
    }
    throw new Error('Unexpected database call ' + path);
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    state.prompts.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ stop_reason: state.stop || 'end_turn', content: [{ type: 'text', text: state.output }] }),
      { status: state.status });
  });
  state.request = async (body = counts, method = 'POST', token = 'fixture-token', query = '') => {
    const res = { headers: {}, setHeader(k,v) { this.headers[k] = v; }, end(s) { this.body = JSON.parse(s); } };
    await handler({ method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      url: '/api/driver-recap?endpoint=driver-recap' + query, query: { endpoint: 'driver-recap' }, body }, res);
    assert.equal(res.headers['Cache-Control'], 'no-store');
    return res;
  };
  return state;
}

test('both gates fail closed, even for preview and pilot fleets', async t => {
  const f = fixture(t);
  assert.equal((await f.request(counts, 'POST', 'bad')).statusCode, 401);
  assert.equal((await f.request(counts, 'GET', '')).statusCode, 401);
  f.member = false;
  assert.equal((await f.request()).statusCode, 403);
  f.member = true;
  f.paid = false;
  assert.equal((await f.request(counts, 'GET')).statusCode, 403);
  assert.equal((await f.request()).statusCode, 403);
  f.paid = true;
  for (const key of ['ANTHROPIC_API_KEY','STRIPE_FLEET_ACCESS_READ_KEY','OCCULERT_DRIVER_RECAP_ENABLED']) {
    const prev = process.env[key];
    process.env[key] = key === 'OCCULERT_DRIVER_RECAP_ENABLED' ? 'true' : '';
    assert.equal((await f.request()).statusCode, 501);
    process.env[key] = prev;
  }
  assert.equal(f.admissions.length + f.prompts.length, 0);
});

test('only the six bounded, internally consistent count fields are accepted', async t => {
  const f = fixture(t);
  for (const key of Object.keys(counts)) {
    const partial = { ...counts };
    delete partial[key];
    assert.equal((await f.request(partial)).statusCode, 400);
  }
  for (const change of [{ user_id: driver }, { location: 'x' }, { medFirst: 1 }, { drives: 1 }, { drives: 51 },
    { drives: '3' }, { drives: 2.5 }, { monitoredMinutes: 0 }, { monitoredMinutes: 10081 },
    { longestMinutes: 181 }, { longestMinutes: 59 }, { longestMinutes: 70.123 },
    { alerts: -1 }, { alertsPerHour: 3 }, { alertsByBlock: [1] }, { alertsByBlock: [0,-1,3,2,1,1] },
    { alertsByBlock: [0,1,3,0,2,1] }, { alertsByBlock: [0,1,3,0,2,'0'] }]) {
    assert.equal((await f.request({ ...counts, ...change })).statusCode, 400);
  }
  assert.equal((await f.request(null)).statusCode, 400);
  assert.equal((await f.request(counts,'POST','fixture-token','&owner=' + owner)).statusCode, 400);
  assert.equal((await f.request(counts,'PUT')).statusCode, 405);
  assert.equal(f.admissions.length + f.prompts.length, 0);
});

test('preflight consumes nothing, generation sends only totals to Claude, text is never logged or persisted', async t => {
  const f = fixture(t);
  assert.deepEqual((await f.request(null, 'GET')).body, { ok: true, eligible: true });
  assert.equal(f.admissions.length + f.prompts.length, 0);
  const r = await f.request();
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.body, { ok: true, recap });
  assert.deepEqual(f.admissions, [{ p_user_id: driver, p_fleet_id: fleet, p_owner_id: owner }]);
  assert.equal(f.prompts.length, 1);
  const [prompt] = f.prompts;
  assert.deepEqual(prompt.messages, [{ role: 'user', content: JSON.stringify(counts) }]);
  assert.match(prompt.system, /rest or break timing/);
  assert.equal(prompt.model, 'fixture-model');
  for (const secret of [driver, fleet, owner, ticket, 'private@example.test', 'fixture-token', 'fixture-secret']) {
    assert.ok(!JSON.stringify(prompt).includes(secret));
  }
  assert.equal(f.refunds.length, 0);
  assert.ok(!f.logs.join('').includes(recap));
});

test('a changed membership or weekly denial cancels before the provider', async t => {
  const f = fixture(t);
  f.reservation = { error: 'membership_changed' };
  assert.equal((await f.request()).statusCode, 403);
  f.reservation = { allowed: false, retry_after: 6000 };
  const denied = await f.request();
  assert.equal(denied.statusCode, 429);
  assert.equal(denied.headers['Retry-After'], '6000');
  assert.equal(f.refunds.length + f.prompts.length, 0);
});

test('unsafe or truncated answers and failed providers get one release attempt per generation', async t => {
  const f = fixture(t);
  for (const phrase of ['safe to drive','fit to drive','OK to drive','okay to drive',"YOU'RE FINE",'You’re fine','you are fine',
    'guarantee','You can drive','You are alert enough','safe **to** drive','Take medication','sa\u200bfe to drive', 'x'.repeat(601)]) {
    f.output = 'Private draft. ' + phrase + '. Take a rest.';
    assert.equal((await f.request()).statusCode, 502);
  }
  for (const draft of ['Only one sentence.', 'Private draft. You look tired. That is all.']) {
    f.output = draft;
    assert.equal((await f.request()).statusCode, 502);
  }
  f.output = recap;
  f.stop = 'max_tokens';
  assert.equal((await f.request()).statusCode, 502);
  f.stop = 'end_turn';
  f.status = 500;
  assert.equal((await f.request()).statusCode, 502);
  f.status = 504;
  f.releaseFailed = true;
  assert.equal((await f.request()).statusCode, 504);
  assert.equal(f.refunds.length, f.prompts.length);
  assert.ok(f.prompts.length > 10);
  for (const refund of f.refunds) assert.deepEqual(refund, { p_user_id: driver, p_reservation_id: ticket });
  assert.doesNotMatch(f.logs.join(''), /Private draft|six alerts|fixture-secret/);
});
