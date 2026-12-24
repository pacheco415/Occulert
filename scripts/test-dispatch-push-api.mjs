import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const OWNER = randomUUID(), DRIVER = randomUUID(), FLEET = randomUUID(), TRIP = randomUUID(), SHIFT = randomUUID();
const TOKEN = 'ab01'.repeat(16);
const status = { action: 'status', expected_fleet_id: FLEET, environment: 'sandbox' };
const enable = { ...status, action: 'enable', revision: 0, token: TOKEN };
const disable = { ...status, action: 'disable', revision: 1 };
const pickup = () => ({ mode: 'driver', action: 'end_trip', expected_fleet_id: FLEET, request_id: randomUUID(),
  checkin_id: SHIFT, trip_id: TRIP, needs_pickup: true, notes: 'Arrival notes must stay off the lock screen' });

function fixture(t) {
  const env = { VERCEL_ENV: 'development', SUPABASE_URL: 'https://fixture.invalid', SUPABASE_SERVICE_ROLE_KEY: 'fixture-only',
    OCCULERT_FLEET_OPERATIONS_ENABLED: '1', OCCULERT_FLEET_DISPATCH_PUSH_ENABLED: '1',
    OCCULERT_DISPATCH_APNS_ENV: 'sandbox', OCCULERT_DISPATCH_TOKEN_KEY: randomBytes(32).toString('hex') };
  const previous = process.env;
  process.env = { ...previous, ...env };
  t.after(() => { process.env = previous; });
  const db = require('../api/_lib/supabase'), apns = require('../api/_lib/dispatch-apns');
  const f = { rpc: [], auth: [], sent: [], actor: OWNER, confirmed: true, configured: true, replay: false,
    delivery: 'accepted', claim: null, preference: { enabled: false, revision: 0, expires_at: null } };
  const network = t.mock.method(globalThis, 'fetch', async () => { throw Error('unexpected network request'); });
  t.after(() => assert.equal(network.mock.callCount(), 0));
  const logs = t.mock.method(console, 'error', () => {});
  t.after(() => assert.ok(!JSON.stringify(logs.mock.calls.map(c => c.arguments)).includes(TOKEN)));
  t.mock.method(db, 'verifyAccessToken', async (token, options) => {
    f.auth.push({ token, options });
    return f.actor ? { id: f.actor, email: 'manager@example.invalid', email_confirmed_at: f.confirmed ? '2026-01-01' : null } : null;
  });
  t.mock.method(db, 'pgFetch', async (path, { method, body }) => {
    f.rpc.push({ path, method, body });
    if (path === 'rpc/fleet_dispatch_preference') {
      if (f.error) throw Object.assign(Error('storage'), { details: { code: 'P0001', message: f.error } });
      if (body.p_action === 'enable') {
        f.preference = { enabled: true, revision: body.p_revision + 1, expires_at: new Date(Date.now() + 28800000).toISOString() };
        f.claim = { fleet_id: FLEET, revision: f.preference.revision, token_box: body.p_token_box };
      }
      if (body.p_action === 'disable') f.preference = { enabled: false, revision: body.p_revision + 1, expires_at: null };
      return f.preference;
    }
    if (path === 'rpc/fleet_operations_mutate') return { action: body.p_action, request_id: body.p_request_id,
      entity_id: f.entity ?? TRIP, replayed: f.replay };
    if (path === 'rpc/fleet_dispatch_claim') {
      if (f.claimError) throw Error('claim unavailable');
      return f.claim;
    }
    if (path === 'rpc/fleet_dispatch_invalidate') return true;
    throw Error('unexpected RPC ' + path);
  });
  t.mock.method(apns, 'configured', () => f.configured);
  t.mock.method(apns, 'sendDispatch', async (...args) => {
    f.sent.push(args);
    if (f.delivery === 'throw') throw Error(TOKEN);
    return f.delivery;
  });
  for (const name of ['dispatch-push', 'routes/fleet-dispatch-push', 'routes/fleet-operations']) {
    delete require.cache[require.resolve('../api/_lib/' + name)];
  }
  const settings = require('../api/_lib/routes/fleet-dispatch-push');
  const operations = require('../api/_lib/routes/fleet-operations');
  const post = async (handler, body, { method = 'POST', query = '', media = 'application/json' } = {}) => {
    const response = { headers: {}, setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
      end(value) { this.body = JSON.parse(value); } };
    const path = handler === settings ? 'fleet-dispatch-push' : 'fleet-operations';
    await handler({ url: '/api/' + path + query, method, body,
      headers: { authorization: 'Bearer fixture', 'content-type': media } }, response);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.headers.vary, 'Authorization');
    assert.ok(!JSON.stringify(response).includes(TOKEN));
    return response;
  };
  f.settings = (body, options) => post(settings, body, options);
  f.operation = body => post(operations, body);
  f.arrive = async (body = pickup()) => {
    f.actor = DRIVER;
    const result = await f.operation(body);
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.body, { ok: true, result: { action: body.action, request_id: body.request_id,
      entity_id: TRIP, replayed: f.replay } });
  };
  return f;
}

test('dispatch preferences require an exact POST and a freshly verified, confirmed principal', async t => {
  const f = fixture(t);
  assert.equal((await f.settings(status, { method: 'GET' })).statusCode, 405);
  assert.equal((await f.settings(status, { query: '?token=not-allowed' })).statusCode, 400);
  assert.equal((await f.settings(status, { media: 'text/plain' })).statusCode, 415);
  for (const body of [{ ...status, action: 'notify' }, { ...status, revision: 0 }, { ...disable, token: TOKEN },
    { ...enable, actor_id: DRIVER }, { ...enable, environment: 'test' }, { ...enable, expected_fleet_id: 'invalid' },
    ...[undefined, -1, '0', 0.25, 2147483647].map(revision => ({ ...enable, revision })),
    ...[undefined, 0, TOKEN.toUpperCase(), TOKEN + '0', 'ab', '00'.repeat(257)].map(token => ({ ...enable, token }))]) {
    assert.equal((await f.settings(body)).statusCode, 400);
  }
  f.actor = null;
  assert.equal((await f.settings(status)).statusCode, 401);
  f.actor = OWNER; f.confirmed = false;
  assert.equal((await f.settings(enable)).statusCode, 403);
  assert.deepEqual(f.rpc, []);
  assert.ok(f.auth.length && f.auth.every(call => call.token === 'fixture' && call.options.freshUser === true));
});

test('owner enrollment stores only protected token material and returns a scoped preference', async t => {
  const f = fixture(t);
  const result = await f.settings(enable);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body, { ok: true, preference: { ...f.preference, available: true } });
  assert.equal(f.rpc.length, 1);
  const { path, method, body } = f.rpc[0];
  assert.equal(path, 'rpc/fleet_dispatch_preference'); assert.equal(method, 'POST');
  const { p_token_box: box, p_token_hash: hash, ...fields } = body;
  assert.deepEqual(fields, { p_action: 'enable', p_actor_id: OWNER, p_expected_fleet_id: FLEET, p_revision: 0 });
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.match(box, /^[A-Za-z0-9+/]{78,}={0,2}$/);
  assert.ok(!JSON.stringify(body).includes(TOKEN));
  assert.deepEqual(f.sent, []);
  for (const error of ['push_conflict', 'push_changed']) {
    f.error = error;
    const conflict = await f.settings(enable);
    assert.equal(conflict.statusCode, 409);
    assert.equal(conflict.body.error, error);
  }
});

test('turning off delivery or losing configuration preserves status and opt-out', async t => {
  const f = fixture(t);
  await f.settings(enable);
  for (const key of ['OCCULERT_FLEET_OPERATIONS_ENABLED', 'OCCULERT_FLEET_DISPATCH_PUSH_ENABLED', 'OCCULERT_DISPATCH_TOKEN_KEY']) {
    const previous = process.env[key];
    delete process.env[key];
    assert.equal((await f.settings(enable)).statusCode, 501);
    assert.deepEqual((await f.settings(status)).body, { ok: true, preference: { ...f.preference, available: false } });
    process.env[key] = previous;
  }
  f.configured = false;
  assert.equal((await f.settings(enable)).statusCode, 501);
  process.env.OCCULERT_FLEET_OPERATIONS_ENABLED = '0';
  process.env.OCCULERT_FLEET_DISPATCH_PUSH_ENABLED = '0';
  assert.deepEqual((await f.settings(disable)).body, { ok: true, preference: {
    enabled: false, revision: 2, expires_at: null, available: false,
  } });
  assert.equal(f.rpc.filter(row => row.body.p_action === 'enable').length, 1);
  assert.deepEqual(f.sent, []);
});

test('preview deployments cannot enroll or contact production APNs', async t => {
  const f = fixture(t);
  const production = { ...enable, environment: 'production' };
  assert.equal((await f.settings(production)).statusCode, 501, 'the app environment must match the server');
  process.env.OCCULERT_DISPATCH_APNS_ENV = 'production';
  process.env.VERCEL_ENV = 'preview';
  // Use an isolated database so this test reaches the independent APNs check.
  process.env.SUPABASE_URL = 'https://abcdefghijklmnopqrst.supabase.co';
  assert.equal((await f.settings(production)).statusCode, 501);
  assert.deepEqual(f.rpc, []);
  await f.arrive();
  assert.deepEqual(f.rpc.map(row => row.path), ['rpc/fleet_operations_mutate']);
  assert.deepEqual(f.sent, []);
});

test('status omits private storage fields and fails closed for missing ownership or malformed results', async t => {
  const f = fixture(t);
  f.preference = { enabled: false, revision: 7, expires_at: null, token_box: 'private', token_hash: 'private' };
  assert.deepEqual((await f.settings(status)).body, { ok: true, preference: {
    enabled: false, revision: 7, expires_at: null, available: true,
  } });
  f.preference.enabled = true;
  assert.equal((await f.settings(status)).statusCode, 503);
  f.error = 'fleet_not_found';
  assert.equal((await f.settings(enable)).statusCode, 403);
  f.error = 'fleet_changed';
  assert.equal((await f.settings(disable)).statusCode, 409);
  assert.deepEqual(f.sent, []);
});

test('only a new pickup receipt can claim a destination and only its device token reaches APNs', async t => {
  const f = fixture(t);
  await f.settings(enable);
  const request = pickup();
  await f.arrive(request);
  assert.deepEqual(f.rpc.at(-1), { path: 'rpc/fleet_dispatch_claim', method: 'POST',
    body: { p_actor_id: DRIVER, p_request_id: request.request_id } });
  assert.deepEqual(f.sent, [[TOKEN]]);
  f.replay = true; await f.arrive(request); f.replay = false;
  await f.arrive({ ...pickup(), needs_pickup: false });
  f.entity = randomUUID();
  assert.equal((await f.operation(pickup())).statusCode, 503, 'reject a receipt for another trip before sending');
  f.entity = null;
  process.env.OCCULERT_FLEET_DISPATCH_PUSH_ENABLED = '0';
  await f.arrive();
  assert.equal(f.rpc.filter(row => row.path === 'rpc/fleet_dispatch_claim').length, 1);
  assert.deepEqual(f.sent, [[TOKEN]]);
});

test('a missing, stale or mismatched claim cannot send or change a successful receipt', async t => {
  const f = fixture(t);
  await f.settings(enable);
  const valid = f.claim;
  for (const claim of [null, { ...valid, revision: 2 }, { ...valid, fleet_id: randomUUID() }, { ...valid, token_box: 'invalid' }]) {
    f.claim = claim;
    await f.arrive();
  }
  f.claim = valid; f.claimError = true; await f.arrive();
  assert.deepEqual(f.sent, []);
  f.claimError = false;
  for (const delivery of ['throw', 'unavailable', 'invalid']) {
    f.delivery = delivery;
    await f.arrive();
  }
  assert.deepEqual(f.sent, [[TOKEN], [TOKEN], [TOKEN]]);
  assert.deepEqual(f.rpc.filter(row => row.path === 'rpc/fleet_dispatch_invalidate'), [
    { path: 'rpc/fleet_dispatch_invalidate', method: 'POST', body: { p_fleet_id: FLEET, p_revision: 1 } },
  ]);
});
