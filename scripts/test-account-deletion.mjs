import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const libPath = require.resolve("../api/_lib/supabase.js");
process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";

const calls = [];
const makeToken = claims => 'header.' + Buffer.from(JSON.stringify({ sub: '11111111-1111-4111-8111-111111111119', role: 'authenticated', session_id: '11111111-1111-4111-8111-111111111111', ...claims })).toString('base64url') + '.signature';
let validToken = makeToken({ amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }] });
let deletedUser = null;
let authFailure = false;
let deleteFailure = false;
let ownedFleet = null, billingCustomer = null, billingReadFailure = null, stripeResponse = null;
const stripeCalls = [], reads = [];
const accountId = '11111111-1111-4111-8111-111111111119';
let lookupOverride = null;
globalThis.fetch = async (url, options = {}) => {
  stripeCalls.push({ url: String(url), method: options.method || "GET" });
  calls.push(["stripe", options.method || "GET", String(url)]);
  if (!stripeResponse) throw new Error("unexpected fetch " + url);
  return new Response(JSON.stringify(stripeResponse.body), { status: stripeResponse.status });
};
function configureStripe(secret = "sk_test_fixture") {
  Object.assign(process.env, { STRIPE_TEST_SECRET_KEY: secret, STRIPE_TEST_WEBHOOK_SECRET: "whsec_fixture",
    STRIPE_TEST_PRICE_STARTER: "price_starter", STRIPE_TEST_PRICE_GROWTH: "price_growth" });
}
const handlerPath = require.resolve("../api/account.js");
delete require.cache[handlerPath];
require.cache[libPath] = {
  id: libPath,
  filename: libPath,
  loaded: true,
  exports: {
    bearerToken: (request) => String(request.headers.authorization || "").replace(/^Bearer\s+/i, ""),
    verifyAccessToken: async (token) => {
      if (authFailure) throw new Error("auth unavailable");
      return token === validToken ? { id: "11111111-1111-4111-8111-111111111119", email: "driver@example.com", last_sign_in_at: new Date().toISOString() } : null;
    },
    deleteAuthUser: async (id) => {
      if (deleteFailure) throw new Error("database or Storage constraint");
      deletedUser = id; calls.push(["auth", id]);
    },
    pgFetch: async (table, options = {}) => {
      // Billing cleanup may read the owned fleet and its billing row only.
      if (options.method) throw new Error("Account deletion must never pre-delete application data");
      reads.push(table);
      if (lookupOverride?.table === table) {
        if (lookupOverride.failure) throw Object.assign(new Error("lookup failed"), lookupOverride.failure);
        return lookupOverride.rows;
      }
      if (table === "fleets") return ownedFleet ? [{ id: ownedFleet, owner_user_id: accountId }] : [];
      if (table === "fleet_billing_test" && billingReadFailure) {
        throw Object.assign(new Error("supabase_request_failed"), { details: billingReadFailure });
      }
      if (table === "fleet_billing_test") return billingCustomer ? [{ fleet_id: ownedFleet, stripe_customer_id: billingCustomer }] : [];
      throw new Error("unexpected read " + table);
    },
  },
};
const handler = require("../api/account.js");

function request(body, token = validToken) {
  return { method: "DELETE", body, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
}

async function invoke(req) {
  const result = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(value) { this.body = value ? JSON.parse(value) : null; } };
  await handler(req, result);
  return result;
}

let result = await invoke(request({ confirm: "delete" }));
assert.equal(result.statusCode, 400);
assert.equal(result.body.error, "confirmation_required");
assert.equal(calls.length, 0);

result = await invoke(request({ confirm: "DELETE", user_id: "someone-else" }));
assert.equal(result.statusCode, 200);
assert.equal(result.body.deleted, true);
assert.equal(deletedUser, "11111111-1111-4111-8111-111111111119");
assert.deepEqual(calls, [["auth", "11111111-1111-4111-8111-111111111119"]], "Only the verified identity may be deleted, in one transaction");

result = await invoke(request({ confirm: "DELETE" }, "bad-token"));
assert.equal(result.statusCode, 401);
assert.equal(calls.length, 1);
authFailure = true;
result = await invoke(request({ confirm: "DELETE" }));
assert.equal(result.statusCode, 502);
authFailure = false;
deleteFailure = true;
result = await invoke(request({ confirm: "DELETE" }));
assert.equal(result.statusCode, 502);
assert.equal(result.body.deleted, undefined);
assert.equal(calls.length, 1);
deleteFailure = false;
result = await invoke({ ...request({ confirm: "DELETE" }), method: "GET" });
assert.equal(result.statusCode, 405);
assert.equal(result.headers.Allow, "DELETE");
result = await invoke({ ...request({ confirm: "DELETE" }), headers: { "content-type": "text/plain" } });
assert.equal(result.statusCode, 400);
assert.equal(result.headers["Cache-Control"], "no-store");

// A different recent sign-in on the user object must not refresh this token's proof.
for (const claims of [
  { amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) - 601 }] },
  { amr: [{ method: 'token_refresh', timestamp: Math.floor(Date.now() / 1000) }] },
  { amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) + 60 }] },
  { amr: [{ method: 'anonymous', timestamp: Math.floor(Date.now() / 1000) }] },
  { amr: [] },
  { iat: Math.floor(Date.now()/1000), amr: [{ method: 'token_refresh', timestamp: Math.floor(Date.now()/1000) }, { method: 'password', timestamp: Math.floor(Date.now()/1000)-3600 }] },
  { session_id: ['11111111-1111-4111-8111-111111111111'], amr: [{ method: 'password', timestamp: Math.floor(Date.now()/1000) }] },
  { sub: 'other-user', amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }] },
]) {
  validToken = makeToken(claims);
  const before = calls.length;
  result = await invoke(request({ confirm: 'DELETE' }));
  assert.equal(result.statusCode, 401);
  assert.equal(result.body.error, 'reauth_required');
  assert.equal(calls.length, before);
}
validToken = makeToken({ amr: [{ method: 'passkey', timestamp: Math.floor(Date.now() / 1000) }] });
result = await invoke(request({ confirm: 'DELETE' }));
assert.equal(result.statusCode, 200);
// Stripe cleanup: the customer is deleted before Auth; failures keep the account.
const freshToken = () => makeToken({ amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }] });
async function deletion() { validToken = freshToken(); calls.length = 0; stripeCalls.length = 0; reads.length = 0; deletedUser = null; return invoke(request({ confirm: 'DELETE' })); }
ownedFleet = '22222222-2222-4222-8222-222222222222'; billingCustomer = null;
result = await deletion();
assert.equal(result.statusCode, 200); assert.equal(stripeCalls.length, 0, 'a fleet without billing makes no Stripe call');
billingCustomer = 'cus_Fixture1'; configureStripe(); stripeResponse = { status: 200, body: { id: 'cus_Fixture1', object: 'customer', deleted: true } };
result = await deletion();
assert.equal(result.statusCode, 200);
assert.deepEqual(stripeCalls, [{ url: 'https://api.stripe.com/v1/customers/cus_Fixture1', method: 'DELETE' }]);
assert.deepEqual(calls.map(call => call[0]), ['stripe', 'auth'], 'Stripe cleanup runs before the Auth deletion');
assert.deepEqual(reads, ['fleets', 'fleet_billing_test', 'fleets', 'fleet_billing_test'],
  'confirm the owned fleet and customer again after external cleanup');
stripeResponse = { status: 404, body: { error: { code: 'resource_missing', message: 'No such customer' } } };
result = await deletion();
assert.equal(result.statusCode, 200, 'an already-deleted customer does not block account deletion'); assert.equal(deletedUser, '11111111-1111-4111-8111-111111111119');
for (const failure of [{ status: 500, body: { error: { code: 'api_error' } } }, { status: 200, body: { id: 'cus_Other', object: 'customer', deleted: true } }, { status: 200, body: { id: 'cus_Fixture1', object: 'customer', deleted: false, livemode: false } }]) {
  stripeResponse = failure;
  result = await deletion();
  assert.equal(result.statusCode, 503); assert.equal(result.body.error, 'billing_cleanup_unavailable'); assert.equal(deletedUser, null, 'billing failure must keep the account');
}
stripeResponse = { status: 200, body: { id: 'cus_Fixture1', object: 'customer', deleted: true } };
for (const secret of ['', 'sk_live_Forbidden']) {
  configureStripe(secret);
  result = await deletion();
  assert.equal(result.statusCode, 503); assert.equal(stripeCalls.length, 0, 'unconfigured or live keys never reach Stripe'); assert.equal(deletedUser, null);
}
configureStripe();
billingCustomer = 'not-a-customer';
result = await deletion();
assert.equal(result.statusCode, 503); assert.equal(stripeCalls.length, 0); assert.equal(deletedUser, null);
billingCustomer = 'cus_Fixture1';
billingReadFailure = { code: 'PGRST205' };
result = await deletion();
assert.equal(result.statusCode, 200, 'a database without the billing migration has nothing to clean up'); assert.equal(stripeCalls.length, 0);
billingReadFailure = { code: '08006' };
result = await deletion();
assert.equal(result.statusCode, 503); assert.equal(deletedUser, null, 'an unreadable billing row keeps the account');
billingReadFailure = null;
const fleetRow = { id: ownedFleet, owner_user_id: accountId };
const customerRow = { fleet_id: ownedFleet, stripe_customer_id: billingCustomer };
for (const [table, rows] of [
  ['fleets', null], ['fleets', {}], ['fleets', [null]], ['fleets', [fleetRow, fleetRow]],
  ['fleets', [{ ...fleetRow, id: 'invalid' }]], ['fleets', [{ ...fleetRow, owner_user_id: ownedFleet }]],
  ['fleet_billing_test', null], ['fleet_billing_test', {}], ['fleet_billing_test', [null]],
  ['fleet_billing_test', [customerRow, customerRow]], ['fleet_billing_test', [{ fleet_id: ownedFleet }]],
  ['fleet_billing_test', [{ ...customerRow, fleet_id: accountId }]],
  ['fleet_billing_test', [{ ...customerRow, stripe_customer_id: ['cus_Fixture1'] }]],
]) {
  lookupOverride = { table, rows };
  result = await deletion();
  assert.equal(result.statusCode, 503);
  assert.deepEqual(result.body, { ok: false, error: 'billing_cleanup_unavailable' });
  assert.deepEqual(calls, [], 'ambiguous billing lookup must not delete a customer or account');
}
for (const code of ['PGRST205', '42P01']) {
  lookupOverride = { table: 'fleets', failure: { details: { code } } };
  assert.equal((await deletion()).statusCode, 503);
  assert.deepEqual(calls, []);
  lookupOverride = { table: 'fleet_billing_test', failure: { details: { code } } };
  assert.equal((await deletion()).statusCode, 200, 'test billing table remains optional');
}
lookupOverride = { table: 'fleets', failure: { provider: 'supabase', status: 504 } };
assert.equal((await deletion()).statusCode, 504);
assert.deepEqual(calls, []);
lookupOverride = null;
// Simulate checkout finishing while the external providers are still working.
const liveCleanup = require('../api/_lib/live-subscription-cleanup');
const originalCancel = liveCleanup.cancelLiveSubscriptions;
try {
  billingCustomer = null;
  liveCleanup.cancelLiveSubscriptions = async () => { billingCustomer = 'cus_Fixture1'; };
  assert.equal((await deletion()).statusCode, 200);
  assert.deepEqual(calls.map(call => call[0]), ['stripe', 'auth'], 'clean up a late registration before deleting Auth');
  assert.equal(stripeCalls[0].url, 'https://api.stripe.com/v1/customers/cus_Fixture1');
  for (const replacement of ['cus_Other', null, 'invalid']) {
    billingCustomer = 'cus_Fixture1';
    liveCleanup.cancelLiveSubscriptions = async () => { billingCustomer = replacement; };
    assert.equal((await deletion()).body.error, 'billing_cleanup_unavailable');
    assert.deepEqual(calls, [], 'do not act on a stale or contradictory billing reference');
  }
} finally {
  liveCleanup.cancelLiveSubscriptions = originalCancel;
  billingCustomer = null;
}
ownedFleet = null;
console.log("Occulert account deletion tests passed.");

const { hasRecentAuthentication } = require('../api/_lib/recent-auth.js');
assert.equal(hasRecentAuthentication(makeToken({ amr: [{ method: 'password', timestamp: 1000 }] }), { id: '11111111-1111-4111-8111-111111111119' }, 1600), true);
assert.equal(hasRecentAuthentication(makeToken({ amr: [{ method: 'password', timestamp: 1000 }] }), { id: '11111111-1111-4111-8111-111111111119' }, 1601), false);
assert.equal(hasRecentAuthentication('malformed', { id: '11111111-1111-4111-8111-111111111119' }), false);

// Live cancellation must succeed before Auth deletion, including owners who have no test customer.
billingReadFailure = null; ownedFleet = null; billingCustomer = null;
const liveOwner = '11111111-1111-4111-8111-111111111119';
process.env.STRIPE_FLEET_ACCESS_READ_KEY = 'rk_live_ReadOnly';
delete process.env.STRIPE_LIVE_SUBSCRIPTION_CANCEL_KEY;
assert.equal((await deletion()).body.error, 'billing_cleanup_unavailable');
assert.equal(deletedUser, null);
process.env.STRIPE_LIVE_SUBSCRIPTION_CANCEL_KEY = 'rk_live_CancelOnly';
const sub = { object: 'subscription', id: 'sub_Live', status: 'trialing', livemode: true, metadata: { owner_user_id: liveOwner } };
let mode = 'none';
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  assert.equal(url.origin, 'https://api.stripe.com');
  assert.equal(options.headers.Authorization, 'Bearer rk_live_CancelOnly');
  if (url.pathname.endsWith('/search')) {
    assert.equal(url.searchParams.get('query'), `metadata['owner_user_id']:'${liveOwner}'`);
    return Response.json({ object: 'search_result', has_more: false, data: mode === 'none' || mode === 'unindexed' ? [] : [sub] });
  }
  if (url.pathname === '/v1/subscriptions') {
    const foreign = { ...sub, id: 'sub_Other', metadata: { owner_user_id: 'another-user' } };
    return Response.json({ object: 'list', has_more: false, data: mode === 'none' ? [foreign] : [foreign, sub] });
  }
  assert.equal(url.pathname, '/v1/subscriptions/sub_Live');
  if (options.method === 'GET') return Response.json(mode === 'foreign' ? { ...sub, metadata: {} } : sub);
  calls.push(['cancel', sub.id]);
  assert.equal(options.method, 'DELETE');
  return mode === 'down' ? new Response('', { status: 503 }) : Response.json({ ...sub, status: 'canceled' });
};
assert.equal((await deletion()).statusCode, 200);
mode = 'active'; sub.status = 'active';
lookupOverride = { table: 'fleets', rows: null };
assert.equal((await deletion()).statusCode, 503);
assert.deepEqual(calls, [], 'do not cancel live subscriptions on an ambiguous billing lookup');
lookupOverride = null;
assert.equal((await deletion()).statusCode, 200);
assert.deepEqual(calls.map(c => c[0]), ['cancel', 'auth']);
mode = 'unindexed';
assert.equal((await deletion()).statusCode, 200);
assert.deepEqual(calls.map(c => c[0]), ['cancel', 'auth']);
for (mode of ['down', 'foreign']) {
  const failure = await deletion();
  assert.equal(failure.statusCode, 503);
  assert.equal(failure.body.error, 'billing_cleanup_unavailable');
  assert.equal(deletedUser, null);
}
