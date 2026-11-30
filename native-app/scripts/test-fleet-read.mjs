import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { createAsyncMutationQueue } from '../lib/asyncMutationQueue.ts';
import { createCachedBooleanPreference } from '../lib/cachedBooleanPreference.ts';
import { createSessionSummaryOutbox } from '../lib/sessionSummaryOutbox.ts';
import { pinnedSupabaseConfig, SUPABASE_ORIGIN } from '../lib/supabaseHost.ts';
import { strings } from '../lib/strings.ts';

const source = readFileSync(new URL('../lib/cloudSync.ts', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?;\s*/gm, '').replace(/^export /gm, '');
const moduleCode = stripTypeScriptTypes(source) +
  '\nObject.assign(api, { getManagedFleet, getFleetSummary, signInToCloud, signOutOfCloud });';
const fleet = { id: 'fleet', company_name: 'Company', plan: 'trial' };
function fixture({ signedIn = true, locked = false, trace = false, refreshStatus = 200 } = {}) {
  const calls = [], storage = [], keyWrites = [], timers = new Map(), api = {};
  const user = { id: 'owner', email: 'owner@example.com' };
  const token = { access_token: 'first', refresh_token: 'refresh', user, expires_at: 4e9 };
  const f = { calls, api, storage, keyWrites, timers, respond: () => Response.json({ fleet }) };
  vm.runInNewContext(moduleCode, { api, AbortController, strings, SIMULATOR_TRACE: trace,
    createAsyncMutationQueue, createCachedBooleanPreference, createSessionSummaryOutbox, pinnedSupabaseConfig,
    SecureStore: { isAvailableAsync: async () => true, getItemAsync: async () => {
      if (locked) throw Error('locked');
      return signedIn ? JSON.stringify(token) : null;
    }, setItemAsync: async (...args) => keyWrites.push(args), deleteItemAsync: async () => {} },
    AsyncStorage: Object.fromEntries(['getItem', 'setItem', 'removeItem'].map(op => [op, async (...args) => { storage.push([op, ...args]); return null; }])),
    setTimeout(fn, delay) { const key = {}; timers.set(key, { fn, delay }); return key; }, clearTimeout: key => timers.delete(key),
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith('/api/public-config')) return Response.json({ supabase: { configured: true, url: SUPABASE_ORIGIN, anonKey: 'public' } });
      if (url.includes('grant_type=refresh_token')) return Response.json({ ...token, access_token: 'second' }, { status: refreshStatus });
      if (url.includes('grant_type=password')) return Response.json({ ...token, access_token: 'other', user: { id: 'other', email: 'other@example.com' } });
      if (url.endsWith('/api/profile') || url.includes('/logout?')) return Response.json({});
      return f.respond(url, init);
    },
  });
  return f;
}
test('both fleet GETs send only bearer authority and project reviewed fields into memory', async () => {
  const f = fixture();
  const driver = { id: 'd', name: 'A', active: true, vehicle_id: null };
  const session = { id: 's', driver_id: 'd', started_at: '2026-01-01', ended_at: null, alert_count: 0, safety_score: null,
    average_fatigue: 0, max_fatigue: null };
  const monthly = { version: 1, definition: 'completed_session_v1', timezone: 'America/Los_Angeles', month: '2026-11', as_of: '2026-11-12', active_drivers: 0 };
  f.respond = () => Response.json({ fleet: { ...fleet, created_at: 'private' }, drivers: [{ ...driver, phone: 'private' }],
    sessions: [{ ...session, coordinates: [] }], events: [{}], billing: {}, monthly_activity: monthly, telemetry_trust: 'unverified_client_report' });
  assert.deepEqual(structuredClone(await f.api.getManagedFleet()), { status: 'owner', data: fleet });
  assert.deepEqual(structuredClone(await f.api.getFleetSummary()), { status: 'owner', data: {
    fleet, drivers: [driver], sessions: [{ ...session, detector_pipeline: null }], monthly_activity: monthly, telemetry_trust: 'unverified_client_report' } });
  assert.deepEqual(f.calls.map(c => c.url), ['https://www.occulert.com/api/fleets', 'https://www.occulert.com/api/fleet-summary?include_events=0']);
  for (const { init } of f.calls) {
    assert.equal(init.method, 'GET'); assert.equal(Object.hasOwn(init, 'body'), false);
    assert.deepEqual({ ...init.headers }, { Accept: 'application/json', Authorization: 'Bearer first' });
  }
  assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
});
test('missing fleet differs from other 403/404 errors, offline service and unreadable storage', async () => {
  for (const [method, code, error, status] of [
    ['getManagedFleet', 404, 'fleet_not_found', 'not_owner'], ['getFleetSummary', 403, 'fleet_not_found', 'not_owner'],
    ['getManagedFleet', 404, 'other', 'unavailable'], ['getFleetSummary', 403, 'other', 'unavailable'],
    ['getManagedFleet', 501, 'unconfigured', 'unavailable'], ['getFleetSummary', 503, 'offline', 'unavailable'],
  ]) {
    const f = fixture(); f.respond = () => Response.json({ error }, { status: code });
    assert.equal((await f.api[method]()).status, status); assert.equal(f.storage.length, 0);
  }
  for (const [options, status] of [[{ signedIn: false }, 'signed_out'], [{ locked: true }, 'unavailable'], [{ trace: true }, 'unavailable']]) {
    const f = fixture(options);
    for (const method of ['getManagedFleet', 'getFleetSummary']) assert.equal((await f.api[method]()).status, status);
    assert.equal(f.calls.length, 0); assert.equal(f.storage.length, 0);
  }
});
test('401 retries once after refresh and never changes driver sharing', async () => {
  // A rejected saved login reads as expired, not signed out: Settings still shows it until the driver signs out.
  for (const [refreshStatus, second, status] of [[200, 200, 'owner'], [200, 401, 'expired'], [401, 401, 'expired'], [503, 401, 'unavailable']]) {
    const f = fixture({ refreshStatus }); let attempts = 0;
    f.respond = (_url, init) => {
      attempts++;
      assert.equal(init.headers.Authorization, attempts === 1 ? 'Bearer first' : 'Bearer second');
      return Response.json({ fleet }, { status: attempts === 1 ? 401 : second });
    };
    assert.equal((await f.api.getManagedFleet()).status, status);
    assert.equal(attempts, refreshStatus === 200 ? 2 : 1);
    assert.equal(f.calls.filter(c => c.url.includes('grant_type=refresh_token')).length, 1);
    assert.equal(f.storage.length, 0);
    for (const [key, value] of f.keyWrites) {
      assert.equal(key, 'occulert.cloud.auth.v1'); assert.ok(!value.includes('company_name'));
    }
  }
});
test('late fleet data is discarded after a deadline, account switch or sign-out', async () => {
  for (const action of ['timeout', 'switch', 'logout']) {
    const f = fixture(); const start = Promise.withResolvers(), response = Promise.withResolvers();
    f.respond = () => { start.resolve(); return response.promise; };
    const result = f.api.getManagedFleet(); await start.promise;
    if (action === 'timeout') {
      for (const { delay, fn } of f.timers.values()) { assert.equal(delay, 8000); fn(); }
    } else if (action === 'switch') assert.equal((await f.api.signInToCloud('other@example.com', 'fixture')).ok, true);
    else await f.api.signOutOfCloud();
    response.resolve(Response.json({ fleet }));
    assert.equal((await result).status, 'unavailable');
  }
});
test('session score sources keep only the three declared detector pipelines', async () => {
  const f = fixture();
  const base = { driver_id: null, started_at: null, ended_at: null, average_fatigue: null, max_fatigue: null, safety_score: 80, alert_count: 0 };
  const pipelines = ['web_mediapipe_ear', 'ios_mlkit_eye_probability', 'android_mlkit_eye_probability', 'other', 7, '', undefined];
  f.respond = () => Response.json({ fleet, drivers: [], sessions: pipelines.map((detector_pipeline, i) =>
    ({ ...base, id: 's' + i, detector_pipeline, detector_version: 'private', app_version: 'private' })) });
  const result = structuredClone(await f.api.getFleetSummary());
  assert.equal(result.status, 'owner');
  assert.deepEqual(result.data.sessions.map(row => row.detector_pipeline),
    ['web_mediapipe_ear', 'ios_mlkit_eye_probability', 'android_mlkit_eye_probability', null, null, null, null]);
  for (const row of result.data.sessions) assert.deepEqual(Object.keys(row).sort(),
    ['alert_count', 'average_fatigue', 'detector_pipeline', 'driver_id', 'ended_at', 'id', 'max_fatigue', 'safety_score', 'started_at']);
});
