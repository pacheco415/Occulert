import { withNativeMonitorHookBindings } from '../native-app/scripts/lib/monitor-source-owners.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { createSessionSummaryOutbox } from '../native-app/lib/sessionSummaryOutbox.ts';
import { createAsyncMutationQueue } from '../native-app/lib/asyncMutationQueue.ts';
import { createCachedBooleanPreference } from '../native-app/lib/cachedBooleanPreference.ts';
import { createHealthReadinessSnapshot, isHealthReadinessSnapshot } from '../native-app/lib/healthReadiness.ts';
import { alertDeliveryPlan, deliverCueIfCurrent } from '../native-app/lib/alertDelivery.ts';
import { SUPABASE_ORIGIN, pinnedSupabaseConfig } from '../native-app/lib/supabaseHost.ts';
import * as frontCameraPolicy from '../native-app/lib/frontCameraSwitch.ts';
import * as monitorPerformance from '../native-app/lib/monitorPerformance.ts';
import * as monitorLifecycle from '../native-app/lib/monitorLifecycle.ts';
import * as cameraSetup from '../native-app/lib/cameraSetup.ts';
import * as cameraResilience from '../native-app/lib/cameraResilience.ts';
import * as captureLoadPolicy from '../native-app/lib/captureLoadPolicy.ts';
import * as monitorThresholds from '../native-app/constants/thresholds.ts';
import * as eyeBaselineModel from '../native-app/lib/eyeBaselineModel.ts';
import * as sensorFusion from '../native-app/lib/sensorFusionObservation.ts';
import * as sessionCompletion from '../native-app/lib/sessionCompletion.ts';
import * as monitorAlertPolicy from '../native-app/lib/alertPolicy.ts';
import { RollingClosedFraction } from '../native-app/lib/rollingClosedFraction.ts';
import { HeadNodDetector } from '../native-app/lib/headNodDetector.ts';
import * as simulatorTraceModel from '../native-app/lib/simulatorTraceModel.ts';
import { createUnansweredAlertObservation } from '../native-app/lib/unansweredAlertObservation.ts';
import { createMotionActivityObservation } from '../native-app/lib/motionActivityObservation.ts';
import { strings, formatString } from '../native-app/lib/strings.ts';
import { isReadinessStale, READINESS_MAX_AGE_MS } from '../native-app/lib/deviceReadiness.ts';

// Execute the production TS logic with native bridges replaced. Removing imports
// and JSX presentation avoids requiring a device, Expo, or a TS compiler in CI.
const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
function load(source, names, bindings) {
  const body = source.replace(/^import[\s\S]*?;\s*/gm, '')
    .replace(/^export type \{[^}]+\} from .*;\s*$/gm, '')
    .replace(/^export (?:default )?/gm, '');
  const exports = {};
  vm.runInNewContext(`${stripTypeScriptTypes(body)}\nObject.assign(exports, {${names.join(',')}});`,
    { exports, AbortController, Date, console, ...bindings, strings, formatString }, { timeout: 1000 });
  return exports;
}
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const flush = async () => { for (let count = 0; count < 40; count += 1) await Promise.resolve(); };
const response = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) });
const auth = (owner, expires_at = 0) => ({ access_token: `${owner}-access`, refresh_token: `${owner}-refresh`, expires_at, user: { id: owner, email: `${owner}@example.com` } });
const token = owner => ({ ...auth(owner), expires_in: 3600 });
const AUTH_KEY = 'occulert.cloud.auth.v1';
const CONSENT_KEY = 'occulert-cloud-sync-enabled';
function cloudFixture(initial, { consent = false, simulatorTrace = false, eventOutboxFlag = false } = {}) {
  const secure = new Map(initial ? [[AUTH_KEY, JSON.stringify(initial)]] : []);
  const storage = new Map([[CONSENT_KEY, String(consent)]]), requests = [], timers = new Map();
  let nextTimer = 0;
  const fixture = {
    secure, storage, requests, timers,
    transport: async (url, options) => {
      if (url.includes('grant_type=password')) return response(200, token('new'));
      if (url.includes('grant_type=refresh_token')) return response(200, token(initial.user.id));
      if (url.endsWith('/api/sessions')) return options.method === 'PATCH'
        ? response(200,{ok:true,session:{id:'session',ended_at:JSON.parse(options.body).ended_at}})
        : response(200, { session: { id: 'session' } });
      return response(200, {});
    },
  };
  fixture.secureStore = {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device', isAvailableAsync: async () => true,
    getItemAsync: async key => secure.get(key) ?? null,
    setItemAsync: async (key, value) => { secure.set(key, value); },
    deleteItemAsync: async key => { secure.delete(key); },
  };
  fixture.asyncStorage = {
    removeItem: async key => { storage.delete(key); },
    getItem: async key => storage.get(key) ?? null,
    setItem: async (key, value) => { storage.set(key, value); },
  };
  fixture.api = load(read('native-app/lib/cloudSync.ts'), [
    'getCloudState', 'signInToCloud', 'signOutOfCloud', 'setCloudSyncEnabled',
    'beginCloudSession', 'logCloudAlert', 'finishCloudSession', 'cloudSessionScopes', 'retryPendingCloudSessions', 'getPendingCloudSummaryState', 'pendingCloudSummaryStateIsCurrent',
    'queueNativeCloudAlert', 'nativeCloudEventRetryStatus',
  ], {
    SecureStore: fixture.secureStore, AsyncStorage: fixture.asyncStorage, SIMULATOR_TRACE: simulatorTrace,
    process: { env: { EXPO_PUBLIC_EVENT_OUTBOX: eventOutboxFlag ? '1' : undefined } },
    createNativeEventOutbox: () => { assert.fail('simulator transport must not construct the retry adapter'); },
    updateSessionHistory: async update => { fixture.history = update(fixture.history || []); },
    createSessionSummaryOutbox, pinnedSupabaseConfig, Platform: { OS: 'ios', Version: '26' }, createAsyncMutationQueue, createCachedBooleanPreference,
    currentAppBuildInfo: () => ({ appVersion: '1.0.0', appBuildNumber: 'test' }),
    formatAppBuildLabel: ({ appVersion, appBuildNumber }) => `v${appVersion} (${appBuildNumber})`,
    setTimeout: (fn, delay) => { timers.set(++nextTimer, { fn, delay }); return nextTimer; },
    clearTimeout: id => timers.delete(id),
    fetch: async (url, init) => {
      requests.push({ url, init });
      if (url.endsWith('/api/public-config')) return response(200, { supabase: { configured: true, url: SUPABASE_ORIGIN, anonKey: 'public' } });
      if (url.endsWith('/api/profile') && !fixture.profile) return response(200, { driver: { id: 'driver' } });
      if (url.endsWith('/logout')) return response(200, {});
      if (url.endsWith('/api/profile')) return fixture.profile(url, init);
      return fixture.transport(url, init);
    },
  });
  if (initial) fixture.api.cloudSessionScopes.set('session', { ownerId: initial.user.id, consentVersion: 0 });
  fixture.expire = async () => {
    const pending = [...timers.values()];
    assert.ok(pending.length, 'the request must retain a finite deadline');
    assert.ok(pending.every(timer => timer.delay === 8000));
    pending.forEach(timer => timer.fn());
    await flush();
  };
  return fixture;
}

for (const status of [200, 400, 401]) {
  test(`stale refresh ${status} cannot replace or clear a newer login`, async () => {
    const f = cloudFixture(auth('old')), started = deferred(), result = deferred();
    f.transport = url => {
      if (url.includes('grant_type=refresh_token')) { started.resolve(); return result.promise; }
      return response(200, token('new'));
    };
    const pending = f.api.setCloudSyncEnabled(true);
    await started.promise;
    assert.equal((await f.api.signInToCloud('new@example.com', 'password')).ok, true);
    result.resolve(response(status, status === 200 ? token('old') : { error: 'invalid_refresh' }));
    assert.equal(await pending, false);
    assert.equal((await f.api.getCloudState()).email, 'new@example.com');
    assert.equal(JSON.parse(f.secure.get(AUTH_KEY)).user.id, 'new');
    assert.equal(f.storage.get(CONSENT_KEY), 'false');
  });
}
for (const status of [200, 400, 401]) {
  test(`stale refresh ${status} cannot restore auth after explicit sign-out`, async () => {
    const f = cloudFixture(auth('old')), started = deferred(), result = deferred();
    f.transport = () => { started.resolve(); return result.promise; };
    const pending = f.api.setCloudSyncEnabled(true);
    await started.promise;
    await f.api.signOutOfCloud();
    result.resolve(response(status, status === 200 ? token('old') : { error: 'invalid_refresh' }));
    assert.equal(await pending, false);
    assert.equal((await f.api.getCloudState()).signedIn, false);
    assert.equal(f.secure.has(AUTH_KEY), false);
  });
}
for (const status of [200, 401]) {
  test(`delayed password response ${status} remains cancelled after sign-out`, async () => {
    const f = cloudFixture(), started = deferred(), result = deferred();
    f.transport = () => { started.resolve(); return result.promise; };
    const pending = f.api.signInToCloud('new@example.com', 'password');
    await started.promise;
    await f.api.signOutOfCloud();
    result.resolve(response(status, status === 200 ? token('new') : { error: 'invalid_credentials' }));
    assert.equal((await pending).ok, false);
    assert.equal((await f.api.getCloudState()).signedIn, false);
    assert.equal(f.secure.has(AUTH_KEY), false);
  });
}
for (const stage of ['headers', 'body']) {
  test(`cloud sign-in has a deadline for stalled ${stage}, ignores late success, and permits retry`, async () => {
    const f = cloudFixture(), started = deferred(), late = deferred();
    f.transport = () => {
      if (stage === 'headers') { started.resolve(); return late.promise; }
      return { status: 200, ok: true, text: () => { started.resolve(); return late.promise; } };
    };
    const pending = f.api.signInToCloud('new@example.com', 'password');
    await started.promise;
    await f.expire();
    assert.equal((await pending).ok, false);
    assert.equal(f.requests.at(-1).init.signal.aborted, true);
    late.resolve(stage === 'headers' ? response(200, token('new')) : JSON.stringify(token('new')));
    await flush();
    assert.equal((await f.api.getCloudState()).signedIn, false);
    f.transport = () => response(200, token('new'));
    assert.equal((await f.api.signInToCloud('new@example.com', 'password')).ok, true);
    assert.equal(f.timers.size, 0);
  });
}

test('concurrent expired-auth operations share one refresh and keep enabled consent', async () => {
  const f = cloudFixture(auth('old'), { consent: true }), started = deferred(), result = deferred();
  f.transport = (url, options) => {
    if (url.includes('grant_type=refresh_token')) { started.resolve(); return result.promise; }
    if (url.endsWith('/api/sessions')) return response(200,{ok:true,session:{id:'session',ended_at:JSON.parse(options.body).ended_at}});
    return response(200, {});
  };
  const first = f.api.logCloudAlert('session', 40), second = f.api.finishCloudSession('session', {});
  await started.promise;
  await flush();
  assert.equal(f.requests.filter(r => r.url.includes('grant_type=refresh_token')).length, 1);
  result.resolve(response(200, token('old')));
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal((await f.api.getCloudState()).syncEnabled, true);
});

for (const status of [200, 401]) {
  test(`protected transport response ${status} cannot act on a replacement account`, async () => {
    const f = cloudFixture(auth('old', 4000000000), { consent: true }), started = deferred(), result = deferred();
    f.transport = url => {
      if (url.endsWith('/api/events')) { started.resolve(); return result.promise; }
      return response(200, token('new'));
    };
    const pending = f.api.logCloudAlert('session', 40);
    await started.promise;
    assert.equal((await f.api.signInToCloud('new@example.com', 'password')).ok, true);
    result.resolve(response(status, {}));
    assert.equal(await pending, false);
    assert.equal((await f.api.getCloudState()).email, 'new@example.com');
    assert.equal(f.requests.some(r => r.url.includes('grant_type=refresh_token')), false);
  });
}

// This contract is only for callers that omit time. Timed alerts have a
// separately tested, owner/consent-scoped fallback on invalid_occurred_at.
for (const status of [200, 400, 409, 503]) {
  test(`native untimed alert stays untimed and sends once on ${status}`, async () => {
    const f = cloudFixture(auth('old', 4000000000), { consent: true });
    f.transport = () => response(status, status === 200 ? {} : { error: 'invalid_occurred_at' });
    assert.equal(await f.api.logCloudAlert('session', 61.4), status === 200);
    const events = f.requests.filter(r => r.url.endsWith('/api/events'));
    assert.equal(events.length, 1, 'an untimed request must not trigger a timestamp-stripping resend');
    assert.deepEqual(JSON.parse(events[0].init.body), {
      session_id: 'session', type: 'drowsy', fatigue_score: 61,
    });
  });
}

test('native alert scopes do not revive after sharing is disabled and re-enabled', async () => {
  const f = cloudFixture(auth('old', 4000000000), { consent: true });
  const oldSession = await f.api.beginCloudSession();
  assert.equal(oldSession, 'session');
  assert.equal(await f.api.setCloudSyncEnabled(false), true);
  assert.equal(await f.api.setCloudSyncEnabled(true), true);
  assert.equal(await f.api.logCloudAlert(oldSession, 40), false);
  assert.equal(f.requests.filter(r => r.url.endsWith('/api/events')).length, 0);
  // A newly started session under the renewed consent can still send.
  const transport = f.transport;
  f.transport = (url, options) => url.endsWith('/api/sessions') && options.method === 'POST'
    ? response(200, { session: { id: 'new-session' } }) : transport(url, options);
  const newSession = await f.api.beginCloudSession();
  assert.equal(newSession, 'new-session');
  assert.equal(await f.api.logCloudAlert(oldSession, 40), false);
  assert.equal(await f.api.logCloudAlert(newSession, 50), true);
  assert.equal(f.requests.filter(r => r.url.endsWith('/api/events')).length, 1);
});

test('native alerts reject unknown and previous-account session identities', async () => {
  const f = cloudFixture(auth('old', 4000000000), { consent: true });
  assert.equal(await f.api.logCloudAlert('unknown-session', 40), false);
  assert.equal((await f.api.signInToCloud('new@example.com', 'password')).ok, true);
  assert.equal(await f.api.setCloudSyncEnabled(true), true);
  assert.equal(await f.api.logCloudAlert('session', 40), false);
  assert.equal(f.requests.filter(r => r.url.endsWith('/api/events')).length, 0);
});

test('signing back into the same account cannot authorize its prior session alerts', async () => {
  const f = cloudFixture(auth('old', 4000000000), { consent: true });
  await f.api.signOutOfCloud();
  const transport = f.transport;
  f.transport = (url, options) => url.includes('grant_type=password')
    ? response(200, token('old')) : transport(url, options);
  assert.equal((await f.api.signInToCloud('old@example.com', 'password')).ok, true);
  assert.equal(await f.api.setCloudSyncEnabled(true), true);
  assert.equal(await f.api.logCloudAlert('session', 40), false);
  assert.equal(f.requests.filter(r => r.url.endsWith('/api/events')).length, 0);
});

test('stalled session-finalization body returns failure within its deadline', async () => {
  const f = cloudFixture(auth('old', 4000000000), { consent: true }), started = deferred(), late = deferred();
  f.transport = () => ({ status: 200, ok: true, text: () => { started.resolve(); return late.promise; } });
  const pending = f.api.finishCloudSession('session', {});
  await started.promise;
  await f.expire();
  assert.equal(await pending, false);
  late.resolve('{}');
  await flush();
  assert.equal((await f.api.getCloudState()).signedIn, true);
});

test('disabling sync during profile setup prevents later session transport', async () => {
  const f = cloudFixture(auth('old', 4000000000), { consent: true }), started = deferred(), result = deferred();
  f.profile = () => { started.resolve(); return result.promise; };
  const pending = f.api.beginCloudSession();
  await started.promise;
  assert.equal(await f.api.setCloudSyncEnabled(false), true);
  result.resolve(response(200, { driver: { id: 'driver' } }));
  assert.equal(await pending, null);
  assert.equal(f.requests.some(r => r.url.endsWith('/api/sessions')), false);
});

test('a newer owner with enabled sync cannot inherit old multi-stage session work', async () => {
  const f = cloudFixture(auth('old', 4000000000), { consent: true }), started = deferred(), result = deferred();
  f.profile = () => { started.resolve(); return result.promise; };
  const pending = f.api.beginCloudSession();
  await started.promise;
  f.profile = null;
  await f.api.signOutOfCloud();
  assert.equal((await f.api.signInToCloud('new@example.com', 'password')).ok, true);
  assert.equal(await f.api.setCloudSyncEnabled(true), true);
  result.resolve(response(200, { driver: { id: 'driver' } }));
  assert.equal(await pending, null);
  assert.equal(f.requests.some(r => r.url.endsWith('/api/sessions')), false);
});

test('disabling sync during token refresh prevents event and finalization transports', async () => {
  const f = cloudFixture(auth('old'), { consent: true }), started = deferred(), result = deferred();
  f.transport = () => { started.resolve(); return result.promise; };
  const event = f.api.logCloudAlert('session', 60), finish = f.api.finishCloudSession('session', {});
  await started.promise;
  await f.api.setCloudSyncEnabled(false);
  result.resolve(response(200, token('old')));
  assert.deepEqual(await Promise.all([event, finish]), [false, false]);
  assert.equal(f.requests.some(r => /\/api\/(events|sessions)$/.test(r.url)), false);
});

test('a pending consent enable cannot restore runtime sync after newer disable', async () => {
  const f = cloudFixture(auth('old', 4000000000)), started = deferred(), write = deferred();
  f.asyncStorage.setItem = async (key, value) => {
    if (value === 'true') { started.resolve(); await write.promise; }
    f.storage.set(key, value);
  };
  const enable = f.api.setCloudSyncEnabled(true);
  await started.promise;
  const disable = f.api.setCloudSyncEnabled(false);
  write.resolve();
  assert.deepEqual(await Promise.all([enable, disable]), [false, true]);
  assert.equal((await f.api.getCloudState()).syncEnabled, false);
  assert.equal(f.storage.get(CONSENT_KEY), 'false');
});

test('native opt-out persists even when pending-summary removal fails', async () => {
  const f = cloudFixture(auth('old', 4000000000), { consent: true });
  f.asyncStorage.removeItem = async () => { throw new Error('queue removal unavailable'); };
  assert.equal(await f.api.setCloudSyncEnabled(false), false, 'queue cleanup is still reported as unconfirmed');
  assert.equal((await f.api.getCloudState()).syncEnabled, false);
  assert.equal(f.storage.get(CONSENT_KEY), 'false', 'restart must not restore the revoked sharing choice');
  const restarted = cloudFixture(JSON.parse(f.secure.get(AUTH_KEY)), { consent: f.storage.get(CONSENT_KEY) === 'true' });
  assert.equal((await restarted.api.getCloudState()).syncEnabled, false);
  assert.equal(await restarted.api.beginCloudSession(), null);
  assert.equal(restarted.requests.length, 0);
});

test('native opt-out persists before stalled pending-summary removal finishes', async () => {
  const f = cloudFixture(auth('old', 4000000000), { consent: true });
  const started = deferred(), removal = deferred();
  f.asyncStorage.removeItem = async key => {
    started.resolve();
    await removal.promise;
    f.storage.delete(key);
  };
  const disable = f.api.setCloudSyncEnabled(false);
  await started.promise;
  assert.equal(f.storage.get(CONSENT_KEY), 'false', 'killing the app during cleanup must preserve opt-out');
  removal.resolve();
  assert.equal(await disable, true);
});

for (const replacement of ['disable', 'sign-out', 'new login']) {
  test(`a stale native consent read cannot persist opt-in after ${replacement}`, async () => {
    const f = cloudFixture(auth('old', 4000000000));
    const started = deferred(), readConsent = deferred();
    let delay = true;
    f.asyncStorage.getItem = async key => {
      if (key === CONSENT_KEY && delay) {
        delay = false;
        started.resolve();
        return readConsent.promise;
      }
      return f.storage.get(key) ?? null;
    };
    const enable = f.api.setCloudSyncEnabled(true);
    await started.promise;
    if (replacement === 'disable') assert.equal(await f.api.setCloudSyncEnabled(false), true);
    else if (replacement === 'sign-out') await f.api.signOutOfCloud();
    else assert.equal((await f.api.signInToCloud('new@example.com', 'password')).ok, true);
    readConsent.resolve('false');
    assert.equal(await enable, false);
    assert.equal(f.storage.get(CONSENT_KEY), 'false', 'a superseded action must never write a new opt-in');
    assert.equal((await f.api.getCloudState()).syncEnabled, false);
  });
}

const HEALTH_KEY = 'occulert.apple-health.readiness.v1';
function healthFixture() {
  const store = new Map(), queries = [];
  const f = { store, queries, secureStore: {
    getItemAsync: async key => store.get(key) ?? null,
    setItemAsync: async (key, value) => { store.set(key, value); },
    deleteItemAsync: async key => { store.delete(key); },
  } };
  const healthKit = {
    isHealthDataAvailable: () => true, requestAuthorization: async () => true,
    queryCategorySamples: () => { const query = deferred(); queries.push(query); return query.promise; },
    queryQuantitySamples: async () => [],
  };
  f.api = load(read('native-app/lib/appleHealth.ts').replaceAll("import('@kingstinct/react-native-healthkit')", 'healthKitModule()'),
    ['refreshAppleHealthReadiness', 'clearStoredHealthReadiness', 'loadStoredHealthReadiness'], {
      SecureStore: f.secureStore, Platform: { OS: 'ios' }, createAsyncMutationQueue,
      createHealthReadinessSnapshot, isHealthReadinessSnapshot, healthKitModule: async () => healthKit,
    });
  return f;
}

test('a legacy invalid HRV pair leaves the sleep total visible and the summary removable without a write', async () => {
  const f = healthFixture();
  const old = { capturedAt: '2026-12-24T02:00:00.000Z', latestHrvMs: 70, latestHrvAt: null, sleepMinutes24h: 309 };
  f.store.set(HEALTH_KEY, JSON.stringify(old));
  const restored = await f.api.loadStoredHealthReadiness();
  assert.equal(restored.sleepMinutes24h, 309);
  assert.equal(restored.latestHrvMs, null);
  assert.equal(restored.latestHrvAt, null);
  assert.equal(f.store.get(HEALTH_KEY), JSON.stringify(old));
  await f.api.clearStoredHealthReadiness();
  assert.equal(f.store.has(HEALTH_KEY), false);
});

test('deleted Health context cannot be restored by an older in-flight query', async () => {
  const f = healthFixture();
  const pending = f.api.refreshAppleHealthReadiness();
  const rejected = assert.rejects(pending, /superseded/);
  await flush();
  assert.equal(f.queries.length, 1);
  await f.api.clearStoredHealthReadiness();
  f.queries[0].resolve([]);
  await rejected;
  assert.equal(f.store.has(HEALTH_KEY), false);
  assert.equal(await f.api.loadStoredHealthReadiness(), null);
});

test('removal is ordered after a Health storage write already in progress', async () => {
  const f = healthFixture(), started = deferred(), write = deferred();
  f.secureStore.setItemAsync = async (key, value) => { started.resolve(); await write.promise; f.store.set(key, value); };
  const pending = f.api.refreshAppleHealthReadiness();
  const rejected = assert.rejects(pending, /superseded/);
  await flush();
  f.queries[0].resolve([]);
  await started.promise;
  const remove = f.api.clearStoredHealthReadiness();
  write.resolve();
  await Promise.all([rejected, remove]);
  assert.equal(f.store.has(HEALTH_KEY), false);
});

test('newer Health refresh wins and explicit refresh after removal remains usable', async () => {
  const f = healthFixture();
  const first = f.api.refreshAppleHealthReadiness(new Date('2026-09-25T10:00:00Z'));
  const rejected = assert.rejects(first, /superseded/);
  const second = f.api.refreshAppleHealthReadiness(new Date('2026-09-26T10:00:00Z'));
  await flush();
  f.queries[1].resolve([]);
  assert.equal((await second).status, 'no_data');
  f.queries[0].resolve([]);
  await rejected;
  assert.equal((await f.api.loadStoredHealthReadiness()).capturedAt, '2026-09-26T10:00:00.000Z');
  await f.api.clearStoredHealthReadiness();
  const third = f.api.refreshAppleHealthReadiness();
  await flush();
  f.queries[2].resolve([]);
  assert.equal((await third).status, 'no_data');
  assert.equal(f.store.has(HEALTH_KEY), true);
});

// Preserve the real component's hooks and async handlers, omit only its JSX.
function hookFixture() {
  const hooks = [], effects = [], updates = [];
  let index = 0;
  const React = {
    useRef(value) { const slot = index++; hooks[slot] ??= { current: value }; return hooks[slot]; },
    useState(value) {
      const slot = index++;
      if (!(slot in hooks)) hooks[slot] = typeof value === 'function' ? value() : value;
      return [hooks[slot], next => { hooks[slot] = typeof next === 'function' ? next(hooks[slot]) : next; updates.push({ slot, value: hooks[slot] }); }];
    },
    useCallback(callback, deps) {
      const slot = index++, previous = hooks[slot];
      if (!previous || deps.some((dep, i) => dep !== previous.deps[i])) hooks[slot] = { deps, value: callback };
      return hooks[slot].value;
    },
    useMemo(callback, deps) {
      const slot = index++, previous = hooks[slot];
      if (!previous || deps.some((dep, i) => dep !== previous.deps[i])) hooks[slot] = { deps, value: callback() };
      return hooks[slot].value;
    },
    useEffect(callback, deps) {
      const slot = index++, previous = effects[slot];
      const changed = !previous || deps.some((dep, i) => dep !== previous.deps[i]);
      if (changed) effects[slot] = { deps, callback, cleanup: previous?.cleanup, changed: true };
    },
    // This harness exercises Watch bridge races; real React effect-phase
    // ordering is exercised separately by the native audio lifecycle suite.
    useLayoutEffect(callback, deps) { React.useEffect(callback, deps); },
  };
  return { React, updates, render(callback) {
    index = 0;
    const value = callback();
    effects.forEach(effect => {
      if (!effect?.changed) return;
      effect.cleanup?.();
      effect.cleanup = effect.callback();
      effect.changed = false;
    });
    return value;
  }, unmount() { effects.forEach(effect => effect?.cleanup?.()); } };
}

function monitorCameraStartFixture(stage, { simulator = false, autorun = false, unansweredObservation = false, motionActivity = false } = {}) {
  const h = hookFixture(), entered = deferred(), pending = deferred();
  const f = { entered, pending, history: [], checkpoints: [], hookBaselines: [], baselineSaves: [], cameraClears: 0,
    clock: 1_000_000, cameraListener: null, held: false, intervals: new Map(), nextInterval: 0,
    observers: [], checkpointClears: [], motionObservers: [], motionFactoryCalls: 0,
    motionStarts: [], motionStops: [], motionActivities: [], motionStatuses: [], appStateListeners: [], motionStatus: {} };
  class Clock extends Date { static now() { return f.clock; } }
  const { useEyeTracking: realEyeTracking } = load(read('native-app/hooks/useEyeTracking.ts'), ['useEyeTracking'], {
    ...h.React, ...monitorThresholds, baselinePreset: eyeBaselineModel.baselinePreset, RollingClosedFraction, Date: Clock,
  });
  const setInterval = (fn, delay) => { const id = ++f.nextInterval; f.intervals.set(id, { fn, delay }); return id; };
  const clearInterval = id => f.intervals.delete(id);
  const { useSimulatorTrace } = load(read('native-app/hooks/useSimulatorTrace.ts'), ['useSimulatorTrace'], {
    ...h.React, ...simulatorTraceModel, Date: Clock, setInterval, clearInterval,
  });
  const identity = kind => ({ state: 'available', deviceId: 'virtual-front', deviceType: 'virtual', isVirtual: true,
    constituentDeviceTypes: ['outer', 'inner'], streamingDeviceType: kind, streamingUniqueId: kind, streamingType: kind });
  const boundary = async name => {
    if (stage !== name || f.held) return;
    f.held = true;
    entered.resolve();
    await pending.promise;
  };
  const player = { pause() {}, seekTo: async () => {}, play() {} }, isCurrent = () => true;
  const device = { id: 'virtual-front' }, router = { replace() {}, back() {}, push() {} };
  const appState = { currentState: 'active', addEventListener(_event, listener) {
    const entry = { listener, removed: false }; f.appStateListeners.push(entry);
    return { remove() { entry.removed = true; } };
  } };
  const addMotionListener = (kind, listener) => {
    const entry = { listener, removed: false }; f[kind].push(entry);
    return { remove() { entry.removed = true; } };
  };
  const motionBridge = {
    async start(owner) {
      f.motionStarts.push(owner); await boundary('motion-start');
      return { owner, state: 'active', authorization: 'authorized', isAvailable: true, isActive: true, ...f.motionStatus };
    },
    async stop(owner) { f.motionStops.push(owner); },
    addActivityListener: listener => addMotionListener('motionActivities', listener),
    addStatusListener: listener => addMotionListener('motionStatuses', listener),
  };
  const source = read('native-app/app/monitor.tsx');
  const cutoff = source.indexOf('\n  if (!hasPermission && !SIMULATOR_TRACE) {');
  assert.ok(cutoff > source.indexOf('  const frameProcessor ='));
  const component = source.slice(0, cutoff)
    + '\nreturn {handleStart,handleStop,toggleSetupPreview,onEyeState,eyeBaseline,isRunning,baselineMessage,metrics,alertCount,simulatorPhase,observeUnansweredSample,recordUnansweredCriticalOutput};\n}';
  const bindings = {
    ...h.React, React: h.React, ...frontCameraPolicy, ...monitorPerformance, ...monitorLifecycle,
    ...cameraSetup, ...cameraResilience, ...captureLoadPolicy, ...monitorThresholds, ...eyeBaselineModel,
    ...sensorFusion, ...sessionCompletion, ...monitorAlertPolicy, HeadNodDetector,
    stopNativeCloudEvents() {}, queueNativeCloudAlert: () => null,
    EYE_BASELINE_EXPERIMENT: !simulator, SIMULATOR_TRACE: simulator, useSimulatorTrace,
    UNANSWERED_ALERT_OBSERVATION_ENABLED: unansweredObservation,
    MOTION_ACTIVITY_OBSERVATION_ENABLED: motionActivity,
    createUnansweredAlertObservation: (_enabled, _clocks, motionCategory) => {
      assert.equal(unansweredObservation, true, 'a disabled actual screen must not construct an observer');
      const observer = createUnansweredAlertObservation(true, { now: () => f.clock, wallNow: () => f.clock }, motionCategory);
      f.observers.push(observer); return observer;
    },
    createMotionActivityBridge: () => {
      assert.ok(unansweredObservation && motionActivity, 'both development flags are required for native motion lookup');
      f.motionFactoryCalls++; return motionBridge;
    },
    createMotionActivityObservation: (enabled, bridge) => {
      const observer = createMotionActivityObservation(enabled, bridge, { now: () => f.clock, wallNow: () => f.clock });
      f.motionObservers.push(observer); return observer;
    },
    Date: Clock, performance: { now: () => f.clock }, __DEV__: false, require: () => 'sound',
    Platform: { OS: 'ios' },
    useRouter: () => router, useLocalSearchParams: () => autorun ? { 'trace-run': '1' } : {}, useAccessibilityPreferences: () => ({ reduceMotion: true }),
    useCameraDevice: () => simulator ? null : device, useCameraPermission: () => ({ hasPermission: !simulator, requestPermission: async () => true }),
    useFaceDetector: () => ({ detectFaces: () => [] }), useFrameProcessor: callback => callback,
    useRunOnJS: callback => callback, useSharedValue: value => h.React.useRef({ value }).current,
    useAlertAudioPlayer: () => ({ player, isCurrent }),
    useEyeTracking: (level, baseline) => { f.hookBaselines.push(baseline); return realEyeTracking(level, baseline); },
    Battery: { usePowerState: () => ({ batteryLevel: 1, batteryState: 0, lowPowerMode: false }), BatteryState: { CHARGING: 1, FULL: 2 } },
    AppState: appState,
    BackHandler: { addEventListener: () => ({ remove() {} }) },
    currentAlertPreferences: () => ({ audioEnabled: false, hapticEnabled: false }),
    deliverCueIfCurrent, loadAlertPreferences: () => boundary('preferences'), getWatchAlertsEnabled: async () => false,
    loadSavedSensitivity: async () => 'medium', loadDeviceEyeBaseline: async () => .9,
    clearDeviceEyeBaseline: async () => { f.cameraClears++; },
    saveDeviceEyeBaseline: async (baseline, samples) => { f.baselineSaves.push({ baseline, samples }); },
    getDeviceCondition: async () => ({ thermalState: 'nominal' }),
    getCameraInterruptionState: async deviceId => ({ state: 'notAvailable', deviceId, interrupted: null, reason: 'unknown', rawReason: null, sequence: 0 }),
    observeCameraInterruptions: () => ({ ready: Promise.resolve(null), remove() {} }),
    observeFrontCameraIdentity: (_id, listener) => {
      f.cameraListener = listener;
      listener(identity('outer'));
      return { ready: Promise.resolve(identity('outer')), remove() { if (f.cameraListener === listener) f.cameraListener = null; } };
    },
    addHeadphoneMotionSampleListener: () => ({ remove() {} }), addHeadphoneMotionStatusListener: () => ({ remove() {} }),
    startHeadphoneMotion: async () => ({ state: 'unavailable' }), stopHeadphoneMotion: async () => {},
    getWatchStatus: async () => ({ moduleAvailable: false, paired: false, appInstalled: false, reachable: false }),
    consumePreDriveSafety: () => true, currentAppBuildInfo: () => ({ appVersion: 'fixture', appBuildNumber: 'fixture' }),
    saveActiveSessionCheckpoint: async value => { await boundary('checkpoint'); f.checkpoints.push(value); },
    clearActiveSessionCheckpoint: async id => { f.checkpointClears.push(id); },
    updateSessionHistory: async update => { f.history = update(f.history); },
    finishCloudSession: async () => { assert.fail('experimental camera sessions must remain local'); },
    beginCloudSession: () => { assert.fail('simulator and experimental camera sessions must remain local'); },
    logCloudAlert: async () => { assert.fail('experimental camera sessions must remain local'); },
    Alert: { alert() {} }, setInterval, clearInterval,
  };
  const api = load(component, ['MonitorScreen'], withNativeMonitorHookBindings(bindings, load));
  f.render = () => h.render(() => api.MonitorScreen());
  f.switchToInner = () => { assert.equal(typeof f.cameraListener, 'function'); f.cameraListener(identity('inner')); };
  f.unmount = () => h.unmount();
  f.emitMotion = (changes = {}, owner = f.motionStarts.at(-1)) => {
    const sample = { owner, authorization: 'authorized', confidence: 'high', activityStartedAt: f.clock,
      sourceUptimeMs: f.clock, receivedUptimeMs: f.clock, receivedAt: f.clock,
      automotive: true, stationary: false, walking: false, running: false, cycling: false, unknown: false, ...changes };
    for (const entry of f.motionActivities) if (!entry.removed) entry.listener(sample);
    return sample;
  };
  f.setAppState = async nextState => {
    appState.currentState = nextState;
    for (const entry of f.appStateListeners) if (!entry.removed) entry.listener(nextState);
    await flush();
  };
  f.advanceTrace = milliseconds => { for (let elapsed = 0; elapsed < milliseconds; elapsed += 100) {
    f.clock += 100;
    for (const interval of [...f.intervals.values()]) if (interval.delay === 100) interval.fn();
    f.render();
  } };
  f.render();
  return f;
}

test('simulator trace uses the actual monitor and eye scoring without a camera, then Stop cancels it', async () => {
  const f = monitorCameraStartFixture(null, { simulator: true });
  await flush(); let screen = f.render(); await screen.handleStart(); f.render(); screen = f.render();
  assert.equal(screen.isRunning, true); assert.equal(screen.metrics.ear, .3); assert.equal(screen.metrics.state, 'open');
  f.advanceTrace(2_700); screen = f.render(); assert.equal(screen.alertCount, 0, 'slow blink must not trigger an alert');
  f.advanceTrace(4_300); screen = f.render();
  assert.equal(screen.simulatorPhase, 'closed for 3 seconds'); assert.equal(screen.metrics.state, 'closed');
  assert.equal(screen.metrics.closedDurationMs, 3_000); assert.equal(screen.alertCount, 1); assert.ok(screen.metrics.fatigueScore > 0);
  f.advanceTrace(1_000); screen = f.render(); assert.equal(screen.metrics.state, 'noFace');
  await screen.handleStop(); screen = f.render(); assert.equal(screen.isRunning, false);
  assert.equal([...f.intervals.values()].filter(value => value.delay === 100).length, 0);
  const stopped = JSON.stringify(screen.metrics); f.advanceTrace(2_000); assert.equal(JSON.stringify(f.render().metrics), stopped);
  f.unmount();
});

test('the actual Start keeps disabled checkpoints absent and resets real observation counts for each enabled session', async () => {
  for (const enabled of [false, true]) {
    const f = monitorCameraStartFixture(null, { unansweredObservation: enabled });
    try {
      await flush(); let screen = f.render(); await screen.handleStart(); screen = f.render();
      assert.equal(screen.isRunning, true);
      assert.equal(f.observers.length, enabled ? 1 : 0);
      assert.equal(Object.hasOwn(f.checkpoints[0], 'unansweredAlerts'), enabled);
      if (!enabled) {
        f.clock += 6_000; await screen.handleStop();
        assert.equal(Object.hasOwn(f.history[0], 'unansweredAlerts'), false);
        continue;
      }
      const observer = f.observers[0], oldGeneration = observer.generation;
      assert.equal(f.checkpoints[0].unansweredAlerts.candidates, 0);
      screen.observeUnansweredSample({ generation: oldGeneration, sampledAt: f.clock, sourceAt: f.clock, state: 'closed' });
      screen.recordUnansweredCriticalOutput({ level: 'critical', decisionId: 1, decisionAt: f.clock,
        acceptedAt: f.clock, channel: 'phone-haptic' });
      for (let index = 0; index < 12; index++) {
        f.clock += 500;
        screen.observeUnansweredSample({ generation: oldGeneration, sampledAt: f.clock, sourceAt: f.clock, state: 'closed' });
      }
      assert.equal(observer.snapshot().candidates, 1);
      assert.equal(f.checkpoints[0].unansweredAlerts.candidates, 0, 'the initial checkpoint remains its independent zero-count snapshot');
      await screen.handleStop(); screen = f.render();
      assert.equal(f.history[0].unansweredAlerts.candidates, 1);
      const oldRecord = f.history[0];
      f.clock += 1_000;
      const nextCheckpoint = f.checkpoints.length;
      await screen.handleStart(); screen = f.render();
      assert.equal(screen.isRunning, true); assert.ok(observer.generation > oldGeneration);
      assert.equal(observer.snapshot().candidates, 0);
      assert.equal(f.checkpoints[nextCheckpoint].unansweredAlerts.candidates, 0);
      assert.equal(oldRecord.unansweredAlerts.candidates, 1, 'a new Start cannot replace prior local counts');
      f.clock += 1_000; await screen.handleStop();
      assert.equal(f.history[0].unansweredAlerts.candidates, 0);
      assert.equal(f.history[1].unansweredAlerts.candidates, 1);
    } finally { f.unmount(); }
  }
});

test('aborted actual Start never resumes an observation window or completes a History record', async () => {
  for (const stage of ['preferences', 'checkpoint']) {
    const f = monitorCameraStartFixture(stage, { unansweredObservation: true });
    try {
      await flush(); let screen = f.render(); const starting = screen.handleStart(); await f.entered.promise;
      const observer = f.observers[0], oldGeneration = observer.generation;
      assert.equal(observer.snapshot()?.candidates, stage === 'checkpoint' ? 0 : undefined);
      await screen.handleStop(); f.pending.resolve(); await starting; screen = f.render();
      assert.equal(screen.isRunning, false); assert.equal(f.history.length, 0);
      assert.equal(f.checkpoints.length, stage === 'checkpoint' ? 1 : 0);
      if (stage === 'checkpoint') {
        assert.equal(f.checkpoints[0].unansweredAlerts.candidates, 0);
        assert.deepEqual(f.checkpointClears, [f.checkpoints[0].sessionId]);
      }
      for (let index = 0; index < 14; index++) {
        f.clock += 500;
        observer.sample({ generation: oldGeneration, sampledAt: f.clock, sourceAt: f.clock, state: 'closed' });
        observer.criticalOutput(oldGeneration, { level: 'critical', decisionId: index + 1,
          decisionAt: f.clock, acceptedAt: f.clock, channel: 'phone-haptic' });
      }
      assert.equal(observer.snapshot()?.candidates, stage === 'checkpoint' ? 0 : undefined);
      assert.equal(f.history.length, 0);
    } finally { f.pending.resolve(); f.unmount(); }
  }
});

test('actual screen cleanup invalidates enabled observation ownership and late callbacks cannot add candidates', async () => {
  for (const enabled of [false, true]) {
    const f = monitorCameraStartFixture(null, { unansweredObservation: enabled }); let unmounted = false;
    try {
      await flush(); let screen = f.render(); await screen.handleStart(); screen = f.render();
      const observer = f.observers[0], generation = observer?.generation;
      if (enabled) {
        screen.observeUnansweredSample({ generation, sampledAt: f.clock, sourceAt: f.clock, state: 'closed' });
        screen.recordUnansweredCriticalOutput({ level: 'critical', decisionId: 1, decisionAt: f.clock,
          acceptedAt: f.clock, channel: 'phone-haptic' });
        for (let index = 0; index < 12; index++) {
          f.clock += 500;
          screen.observeUnansweredSample({ generation, sampledAt: f.clock, sourceAt: f.clock, state: 'closed' });
        }
        assert.equal(observer.snapshot().candidates, 1);
      }
      f.unmount(); unmounted = true;
      assert.equal(f.observers.length, enabled ? 1 : 0, 'flag-off cleanup never constructs an observer');
      if (enabled) assert.ok(observer.generation > generation, 'the actual effect cleanup invalidates the old observer generation');
      for (let index = 0; index < 15; index++) {
        f.clock += 500;
        const sample = { generation: generation ?? 0, sampledAt: f.clock, sourceAt: f.clock, state: index === 0 ? 'open' : 'closed' };
        const output = { level: 'critical', decisionId: index + 2, decisionAt: f.clock, acceptedAt: f.clock, channel: 'phone-haptic' };
        screen.observeUnansweredSample(sample); screen.recordUnansweredCriticalOutput(output);
        observer?.sample(sample); observer?.criticalOutput(generation, output);
      }
      if (enabled) assert.equal(observer.snapshot().candidates, 1, 'cleanup retains saved counts but no pending or late window can continue');
      assert.equal(f.history.length, 0, 'observation cleanup alone never invents a completed History record');
    } finally { if (!unmounted) f.unmount(); }
  }
});

function countActualUnansweredCandidate(f, screen, decisionId = 1) {
  const generation = f.observers[0].generation;
  screen.observeUnansweredSample({ generation, sampledAt: f.clock, sourceAt: f.clock, state: 'closed' });
  screen.recordUnansweredCriticalOutput({ level: 'critical', decisionId, decisionAt: f.clock,
    acceptedAt: f.clock, channel: 'phone-haptic' });
  for (let index = 0; index < 12; index++) {
    f.clock += 500;
    screen.observeUnansweredSample({ generation, sampledAt: f.clock, sourceAt: f.clock, state: 'closed' });
  }
}

test('actual motion collection requires both flags and starts only after explicit parked camera Start', async () => {
  for (const unansweredObservation of [false, true]) for (const motionActivity of [false, true]) {
    const enabled = unansweredObservation && motionActivity;
    const f = monitorCameraStartFixture(null, { unansweredObservation, motionActivity });
    try {
      await flush(); let screen = f.render();
      assert.equal(f.motionFactoryCalls, enabled ? 1 : 0);
      assert.equal(f.motionStarts.length, 0, 'mounting the screen cannot request motion collection');
      await screen.handleStart(); screen = f.render(); await flush();
      assert.equal(screen.isRunning, true); assert.equal(f.motionStarts.length, enabled ? 1 : 0);
      assert.equal(Object.hasOwn(f.checkpoints[0], 'unansweredAlerts'), unansweredObservation);
      assert.equal(Object.hasOwn(f.checkpoints[0], 'motionActivity'), false);
      f.clock += 1_000; await screen.handleStop();
      assert.equal(Object.hasOwn(f.history[0], 'unansweredAlerts'), unansweredObservation);
      assert.doesNotMatch(JSON.stringify(f.history[0]), /activityStartedAt|sourceUptimeMs|receivedUptimeMs|receivedAt|occulert-motion-activity-/);
    } finally { f.unmount(); }
  }
});

test('actual motion startup never blocks camera monitoring and all optional outcomes only label local candidates', async () => {
  for (const [outcome, changes, sample, expected] of [
    ['denied', { state: 'denied', authorization: 'denied' }, null, 'denied'],
    ['restricted', { authorization: 'restricted' }, null, 'denied'],
    ['missing', { state: 'not-built', isAvailable: false, isActive: false }, null, 'unavailable'],
    ['unavailable', { state: 'unavailable', isAvailable: false, isActive: false }, null, 'unavailable'],
    ['error', { state: 'error', authorization: 'unknown' }, null, 'unknown'],
    ['stationary', {}, { automotive: false, stationary: true }, 'not-moving'],
    ['automotive', {}, {}, 'reported-activity'],
    ['overlap', {}, { stationary: true }, 'unknown'],
    ['stale', {}, { stale: true }, 'stale'],
  ]) {
    const f = monitorCameraStartFixture('motion-start', { unansweredObservation: true, motionActivity: true }); f.motionStatus = changes;
    try {
      await flush(); let screen = f.render(); await screen.handleStart(); screen = f.render();
      assert.equal(screen.isRunning, true, outcome + ': a stalled permission/result path cannot delay camera Start');
      assert.equal(f.motionStarts.length, 1); assert.equal(f.motionObservers[0].category(), 'unknown');
      f.pending.resolve(); await flush();
      if (sample) f.emitMotion(sample.stale ? { activityStartedAt: f.clock - 10_001 } : sample);
      assert.equal(f.motionObservers[0].category(), expected);
      countActualUnansweredCandidate(f, screen);
      assert.equal(f.observers[0].snapshot().candidates, 1, outcome + ': optional labels never suppress or accelerate the six-second observer');
      assert.equal(f.observers[0].snapshot().byMotion[expected], 1);
      await screen.handleStop();
      assert.equal(f.history[0].unansweredAlerts.byMotion[expected], 1);
      assert.doesNotMatch(JSON.stringify(f.history[0].unansweredAlerts), /activityStartedAt|receivedAt|Uptime|owner|automotive|stationary/);
    } finally { f.pending.resolve(); f.unmount(); }
  }
});

test('actual aborted Start before monitoring requests no motion and preserves existing camera recovery ordering', async () => {
  for (const stage of ['preferences', 'checkpoint']) {
    const f = monitorCameraStartFixture(stage, { unansweredObservation: true, motionActivity: true });
    try {
      await flush(); const screen = f.render(), starting = screen.handleStart(); await f.entered.promise;
      assert.equal(f.motionStarts.length, 0);
      await screen.handleStop(); f.pending.resolve(); await starting;
      assert.equal(f.render().isRunning, false); assert.equal(f.motionStarts.length, 0); assert.equal(f.history.length, 0);
      assert.equal(f.motionObservers[0].category(), 'unknown');
    } finally { f.pending.resolve(); f.unmount(); }
  }
});

test('actual Stop rejects old motion callbacks and permission completion while a newer session keeps its own source', async () => {
  const f = monitorCameraStartFixture('motion-start', { unansweredObservation: true, motionActivity: true });
  try {
    await flush(); let screen = f.render(); await screen.handleStart(); screen = f.render();
    const oldOwner = f.motionStarts[0], oldActivity = f.motionActivities[0].listener;
    f.clock += 1_000; await screen.handleStop(); screen = f.render();
    assert.ok(f.motionStops.includes(oldOwner)); assert.ok(f.motionActivities.every(entry => entry.removed));
    f.clock += 1_000; await screen.handleStart(); screen = f.render(); await flush();
    const newOwner = f.motionStarts.at(-1); assert.notEqual(newOwner, oldOwner);
    f.emitMotion(); assert.equal(f.motionObservers[0].category(), 'reported-activity');
    f.pending.resolve(); await flush();
    oldActivity({ owner: oldOwner, authorization: 'denied' });
    assert.equal(f.motionObservers[0].category(), 'reported-activity');
    assert.equal(f.motionStops.filter(owner => owner === newOwner).length, 0, 'old completion cannot stop the newer native source');
    countActualUnansweredCandidate(f, screen); await screen.handleStop();
    assert.equal(f.history[0].unansweredAlerts.byMotion['reported-activity'], 1);
    assert.equal(f.history[1].unansweredAlerts.candidates, 0);
  } finally { f.pending.resolve(); f.unmount(); }
});

test('actual foreground loss and unmount remove motion listeners and cannot resume collection from late events', async () => {
  for (const boundary of ['background', 'unmount']) {
    const f = monitorCameraStartFixture(null, { unansweredObservation: true, motionActivity: true }); let unmounted = false;
    try {
      await flush(); let screen = f.render(); await screen.handleStart(); screen = f.render(); await flush();
      f.emitMotion(); const owner = f.motionStarts[0], activity = f.motionActivities[0].listener;
      f.clock += 1_000;
      if (boundary === 'background') { await f.setAppState('background'); screen = f.render(); assert.equal(screen.isRunning, false); }
      else { f.unmount(); unmounted = true; }
      assert.ok(f.motionStops.includes(owner)); assert.ok(f.motionActivities.every(entry => entry.removed));
      activity({ owner, authorization: 'authorized', confidence: 'high', activityStartedAt: f.clock,
        sourceUptimeMs: f.clock, receivedUptimeMs: f.clock, receivedAt: f.clock,
        automotive: true, stationary: false, walking: false, running: false, cycling: false, unknown: false });
      assert.equal(f.motionObservers[0].category(), 'unknown');
      assert.equal(f.motionStarts.length, 1, 'a late callback never implicitly starts the source again');
    } finally { if (!unmounted) f.unmount(); }
  }
});

test('simulator cloud transport stays unavailable even when stored consent and auth exist', async () => {
  for (const eventOutboxFlag of [false, true]) {
    const f = cloudFixture(auth('owner', 4_000_000_000), { consent: true, simulatorTrace: true, eventOutboxFlag });
    assert.equal((await f.api.getCloudState()).available, false);
    assert.equal(await f.api.beginCloudSession(), null);
    assert.equal(f.api.queueNativeCloudAlert(Promise.resolve('session'), 90, new Date().toISOString()), null);
    assert.equal(f.api.nativeCloudEventRetryStatus(), null);
    await f.api.retryPendingCloudSessions();
    assert.equal(f.requests.length, 0); assert.equal(f.timers.size, 0);
  }
});

test('trace deep link can start only the simulator variant and cannot restart after Stop', async () => {
  for (const simulator of [false, true]) {
    const f = monitorCameraStartFixture(null, { simulator, autorun: true });
    await flush(); f.render(); await flush(); let screen = f.render();
    assert.equal(screen.isRunning, simulator);
    if (simulator) { await screen.handleStop(); f.render(); await flush(); assert.equal(f.render().isRunning, false); }
    f.unmount();
  }
});

for (const stage of ['preferences', 'checkpoint']) {
  test(`camera switch during awaited ${stage} cannot restore an invalidated baseline in the running session or saved provenance`, async () => {
    const f = monitorCameraStartFixture(stage);
    await flush();
    let screen = f.render();
    assert.equal(screen.eyeBaseline, .9);
    screen.toggleSetupPreview();
    screen = f.render();
    screen = f.render();
    await flush();
    screen = f.render();
    assert.equal(screen.eyeBaseline, null, 'first Duo identity must discard the old camera-unbound baseline');
    assert.equal(f.cameraClears, 1);
    // Establish a real fresh baseline on the now-known outer camera. Start
    // must capture a non-null value so the later switch exercises invalidation.
    const calibrationStartedAt = f.clock;
    for (let index = 0; index <= 20; index++) {
      f.clock = calibrationStartedAt + index * 150;
      screen.onEyeState(.9, .9, true, 0, 0, 0, 1, 20, 20, 60, 60, 100, 100);
    }
    await flush();
    screen = f.render();
    assert.equal(f.baselineSaves.length, 1);
    assert.equal(f.baselineSaves[0].samples, 21);
    assert.ok(Math.abs(screen.eyeBaseline - .9) < 1e-12);
    assert.ok(Math.abs(f.hookBaselines.at(-1) - .9) < 1e-12);
    const starting = screen.handleStart();
    await f.entered.promise;
    f.switchToInner();
    await flush();
    screen = f.render();
    assert.equal(screen.eyeBaseline, null);
    assert.equal(f.hookBaselines.at(-1), null, 'the actual eye-tracking hook must receive the cleared baseline');
    f.pending.resolve();
    await starting;
    screen = f.render();
    assert.equal(screen.isRunning, true);
    assert.equal(screen.eyeBaseline, null);
    assert.equal(f.hookBaselines.at(-1), null);
    assert.equal(f.cameraClears, 2);
    f.clock += 10_000;
    await screen.handleStop();
    assert.equal(f.history.length, 1);
    assert.equal(f.history[0].eyeBaselineExperiment.baseline, null, 'resumed Start must not copy its captured pre-switch baseline back into the saved record');
    assert.match(screen.baselineMessage, /current presets/);
    f.unmount();
  });
}

function alertFixture() {
  const h = hookFixture(), preference = deferred(), delivery = deferred(), sends = [], events = [];
  const source = read('native-app/components/AlertSystem.tsx');
  const component = source.slice(0, source.indexOf("  if (level === 'none') return null;")) + '\nreturn {fire};\n}';
  const api = load(component, ['AlertSystem'], {
    ...h.React, React: h.React, require: () => 'sound',
    Animated: { Value: class { stopAnimation() {} setValue() {} } },
    useAccessibilityPreferences: () => ({ reduceMotion: true }),
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    useMonitorAlertDock: () => false,
    useAlertAudioPlayer: () => ({ player: { pause() {} } }),
    loadAlertPreferences: async () => {}, configureAlertAudioMode: async () => {},
    currentAlertPreferences: () => ({ audioEnabled: false, hapticEnabled: false }),
    getWatchAlertsEnabled: () => preference.promise,
    sendAlertToWatch: payload => { sends.push(payload); return delivery.promise; },
    sendMonitoringStatusToWatch: async () => {},
    deriveAlertLevel: ({ isRunning }) => isRunning ? 'alert' : 'none',
    shouldDeliverAlert: (oldLevel, oldAt, nextLevel) => oldLevel !== nextLevel,
    SENSOR_LOSS_GRACE_MS: 5000, PERCLOS_ALERT_THRESHOLD: 0.2, CRITICAL_CLOSED_ALERT_MS: 2000, ALERT_COOLDOWN_MS: 4000,
    alertDeliveryPlan, deliverCueIfCurrent,
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
  });
  const render = running => h.render(() => api.AlertSystem({
    metrics: { state: 'closed', fatigueScore: 80, perclos: 0.5 }, isRunning: running,
    sessionStartedAt: Date.now() - 10000, sessionEndedAt: null, onTimingEvent: event => events.push(event),
  }));
  return { ...h, preference, delivery, sends, events, render };
}
for (const cancellation of ['stop', 'unmount']) {
  test(`Watch preference completing after ${cancellation} sends no stale alert`, async () => {
    const f = alertFixture();
    f.render(true);
    if (cancellation === 'stop') f.render(false); else f.unmount();
    f.preference.resolve(true);
    await flush();
    assert.equal(f.sends.length, 0);
    assert.equal(f.events.some(event => event.kind === 'watch-result'), false);
  });
  test(`Watch acknowledgement completing after ${cancellation} cannot enter later session timing`, async () => {
    const f = alertFixture();
    f.render(true);
    f.preference.resolve(true);
    await flush();
    assert.equal(f.sends.length, 1);
    if (cancellation === 'stop') f.render(false); else f.unmount();
    f.delivery.resolve({ accepted: true, acknowledged: true, roundTripMs: 10 });
    await flush();
    assert.equal(f.events.some(event => event.kind === 'watch-result'), false);
  });
}

test('current Watch cue reports its result once', async () => {
  const f = alertFixture();
  f.render(true);
  f.preference.resolve(true);
  await flush();
  f.delivery.resolve({ accepted: true, acknowledged: true, roundTripMs: 10 });
  await flush();
  assert.equal(f.sends.length, 1);
  assert.equal(f.events.filter(event => event.kind === 'watch-result').length, 1);
  f.unmount();
});

function preDriveFixture() {
  const h = hookFixture(), refresh = deferred();
  const source = read('native-app/app/pre-drive.tsx');
  const component = source.slice(0, source.indexOf('  return (\n    <SafeAreaView')) + '\nreturn {refreshHealth, removeHealthSummary};\n}';
  const api = load(component, ['PreDriveScreen'], {
    ...h.React, React: h.React, Platform: { OS: 'ios' }, useRouter: () => ({}),
    loadStoredHealthReadiness: async () => null, isAppleHealthAvailable: async () => true,
    clearStoredHealthReadiness: async () => {}, refreshAppleHealthReadiness: () => refresh.promise,
  });
  return { ...h, refresh, actions: h.render(() => api.PreDriveScreen()) };
}

test('Health removal wins over delayed refresh UI and clears busy state', async () => {
  const f = preDriveFixture();
  await flush();
  const pending = f.actions.refreshHealth();
  await f.actions.removeHealthSummary();
  const settledUpdates = f.updates.length;
  f.refresh.resolve({ status: 'updated', snapshot: { capturedAt: 'old' } });
  await pending;
  assert.equal(f.updates.length, settledUpdates, 'old success cannot repaint a removed summary or notice');
  assert.ok(f.updates.some(update => update.value === false), 'removal releases refresh busy state');
  assert.ok(f.updates.some(update => typeof update.value === 'string' && update.value.includes('was removed')));
});

test('unmounted Health screen ignores delayed refresh failure and busy completion', async () => {
  const f = preDriveFixture();
  await flush();
  const pending = f.actions.refreshHealth();
  f.unmount();
  const settledUpdates = f.updates.length;
  f.refresh.reject(new Error('access failed'));
  await pending;
  assert.equal(f.updates.length, settledUpdates);
});

function parkedFixture() {
  let now = 10_000;
  const h = hookFixture(), queries = [], subscriptions = [];
  let focusCallback, focusCleanup, directionChanged;
  const source = read('native-app/components/ParkedReadinessCard.tsx');
  const component = source.slice(0, source.indexOf('  return (\n    <View')) + '\nreturn {runStabilityTest,controlsBusy,stabilityBusy,stabilityResult,stabilityEligible};\n}';
  const appState = { currentState: 'active', addEventListener: (_name, callback) => {
    subscriptions.push(callback);
    return { remove() { subscriptions.splice(subscriptions.indexOf(callback), 1); } };
  } };
  const api = load(component, ['ParkedReadinessCard'], {
    ...h.React, React: h.React, AppState: appState, useRouter: () => ({}),
    isReadinessStale, Date: { now: () => now },
    useFocusEffect: callback => { focusCallback = callback; },
    createReadinessSession: (_read, publish) => ({
      refresh: () => publish({ snapshot: { checkedAt: now, camera: { multiCamProbe: { state: 'withinBudget' } } }, busy: false, now }),
      invalidate: () => publish({ snapshot: null, busy: false, now: Date.now() }), dispose() {},
    }),
    observeParkedCameraDirection: callback => {
      directionChanged = callback;
      return { remove() { directionChanged = undefined; } };
    },
    collectDeviceReadiness() {}, deviceReadinessSources: {}, describeDeviceReadiness: () => [],
    runMultiCamStabilityTest: () => { const query = deferred(); queries.push(query); return query.promise; },
  });
  const render = () => h.render(() => api.ParkedReadinessCard());
  render();
  const focus = () => { focusCleanup = focusCallback(); return render(); };
  const blur = () => { focusCleanup(); };
  return { ...h, queries, render, focus, blur, advance(ms) { now += ms; }, changeDirection() {
    directionChanged?.(null);
  }, observing() { return !!directionChanged; }, background() {
    appState.currentState = 'background'; subscriptions.forEach(callback => callback('background'));
  }, foreground() {
    appState.currentState = 'active'; subscriptions.forEach(callback => callback('active'));
  } };
}
const stabilityResult = { state: 'passed', elapsedMs: 5000, frontFrames: 20, roadFrames: 20 };

test('an expired parked device check refreshes instead of starting the cameras from a queued tap', async () => {
  const f = parkedFixture();
  const initial = f.focus();
  assert.equal(initial.stabilityEligible, true);
  f.advance(READINESS_MAX_AGE_MS);
  await initial.runStabilityTest();
  assert.equal(f.queries.length, 0);
  const retry = f.render().runStabilityTest();
  assert.equal(f.queries.length, 1);
  f.queries[0].resolve(stabilityResult);
  await retry;
  f.blur();
});

test('a camera direction change clears old pair evidence and invalidates an unfinished parked test', async () => {
  const f = parkedFixture();
  const first = f.focus().runStabilityTest();
  f.queries[0].resolve(stabilityResult);
  await first;
  assert.equal(f.render().stabilityResult.state, 'passed');
  f.changeDirection();
  assert.equal(f.render().stabilityResult, null);
  const pending = f.render().runStabilityTest();
  f.changeDirection();
  f.queries[1].resolve(stabilityResult);
  await pending;
  assert.equal(f.render().stabilityResult, null);
  assert.equal(f.render().controlsBusy, false);
  f.background();
  assert.equal(f.observing(), false);
  f.foreground();
  assert.equal(f.observing(), true);
  f.blur();
  assert.equal(f.observing(), false);
});

test('parked camera result settling while blurred cannot leave controls stuck on return', async () => {
  const f = parkedFixture(), card = f.focus();
  const pending = card.runStabilityTest();
  assert.equal(f.render().controlsBusy, true);
  f.blur();
  f.queries[0].resolve(stabilityResult);
  await pending;
  assert.equal(f.focus().controlsBusy, false);
  assert.equal(f.render().stabilityResult, null);
  const retry = f.render().runStabilityTest();
  assert.equal(f.queries.length, 2);
  f.queries[1].resolve(stabilityResult);
  await retry;
  assert.equal(f.render().controlsBusy, false);
  assert.equal(f.render().stabilityResult.state, 'passed');
  f.blur();
});

test('old parked result cannot repaint or clear the busy state of a new focused test', async () => {
  const f = parkedFixture(), card = f.focus();
  const oldTest = card.runStabilityTest();
  // A rapid duplicate before React re-renders is also ignored.
  await card.runStabilityTest();
  assert.equal(f.queries.length, 1);
  f.blur();
  const currentTest = f.focus().runStabilityTest();
  f.queries[0].resolve(stabilityResult);
  await oldTest;
  assert.equal(f.render().controlsBusy, true);
  assert.equal(f.render().stabilityResult, null);
  f.queries[1].resolve({ ...stabilityResult, state: 'driverOnlyFallback' });
  await currentTest;
  assert.equal(f.render().controlsBusy, false);
  assert.equal(f.render().stabilityResult.state, 'driverOnlyFallback');
  f.blur();
});

test('backgrounding invalidates parked test and foreground retry ignores its late result', async () => {
  const f = parkedFixture(), oldTest = f.focus().runStabilityTest();
  f.background();
  assert.equal(f.render().controlsBusy, false);
  f.foreground();
  const currentTest = f.render().runStabilityTest();
  f.queries[0].resolve(stabilityResult);
  await oldTest;
  assert.equal(f.render().controlsBusy, true);
  assert.equal(f.render().stabilityResult, null);
  f.queries[1].resolve(stabilityResult);
  await currentTest;
  assert.equal(f.render().controlsBusy, false);
  f.blur();
});

test('current unexpected parked bridge failure releases busy state for retry', async () => {
  const f = parkedFixture(), pending = f.focus().runStabilityTest();
  const rejected = assert.rejects(pending, /bridge failed/);
  f.queries[0].reject(new Error('bridge failed'));
  await rejected;
  assert.equal(f.render().controlsBusy, false);
  f.blur();
});

test('history mutation refuses malformed members without writing away existing bytes', async () => {
  const source = read('native-app/lib/sessionHistory.ts');
  const { parseSessionHistory, assignMissingSessionIds, serializeSessionHistory, sessionHistoryNeedsMigration } = await import('../native-app/lib/sessionHistoryData.ts');
  const stored = '[{"sessionId":"recoverable"},null]';
  const writes = [];
  const api = load(source, ['loadSessionHistory', 'updateSessionHistory'], {
    AsyncStorage: { getItem: async () => stored, setItem: async (_key, value) => writes.push(value) },
    parseSessionHistory, assignMissingSessionIds, serializeSessionHistory, sessionHistoryNeedsMigration,
  });
  await assert.rejects(api.loadSessionHistory(), /Saved session history/);
  await assert.rejects(api.updateSessionHistory(() => []), /Saved session history/);
  assert.deepEqual(writes, []);
});

test('malformed observation diagnostics prevent History ID migration and callback writes across the whole array', async () => {
  const history = await import('../native-app/lib/sessionHistoryData.ts');
  const valid = { version: 1, mode: 'observation-only', evidence: 'software-output-accepted', candidates: 1,
    byMotion: { unknown: 1, unavailable: 0, denied: 0, stale: 0, 'not-moving': 0, 'reported-activity': 0 } };
  let stored = JSON.stringify([{ savedAt: 'legacy-without-id' }, { sessionId: 'invalid', unansweredAlerts: { ...valid, candidates: 2 } }]);
  const writes = [], original = stored;
  const api = load(read('native-app/lib/sessionHistory.ts'), ['loadSessionHistory', 'updateSessionHistory'], {
    ...history, AsyncStorage: { getItem: async () => stored, setItem: async (_key, value) => { writes.push(value); stored = value; } },
  });
  await assert.rejects(api.loadSessionHistory(), /unreadable unanswered-alert diagnostics/);
  await assert.rejects(api.updateSessionHistory(() => []), /unreadable unanswered-alert diagnostics/);
  assert.equal(stored, original); assert.equal(writes.length, 0);
  stored = JSON.stringify({ schemaVersion: 1, sessions: [{ sessionId: 'valid', unansweredAlerts: valid }] });
  const before = stored;
  await assert.rejects(api.updateSessionHistory(rows => [{ ...rows[0], unansweredAlerts: { ...valid, rawMotion: [] } }]), /unreadable unanswered-alert diagnostics/);
  assert.equal(stored, before); assert.equal(writes.length, 0);
});

test('checkpoint storage captures optional counts before queued work and rejects invalid counts without replacing bytes', async () => {
  const recovery = await import('../native-app/lib/sessionRecoveryModel.ts');
  const { copyUnansweredAlertSnapshot } = await import('../native-app/lib/unansweredAlertPolicy.ts');
  const { buildMonitorCheckpoint } = await import('../native-app/lib/monitorCheckpointModel.ts');
  const counts = { version: 1, mode: 'observation-only', evidence: 'software-output-accepted', candidates: 1,
    byMotion: { unknown: 1, unavailable: 0, denied: 0, stale: 0, 'not-moving': 0, 'reported-activity': 0 } };
  const checkpoint = buildMonitorCheckpoint({ sessionId: 'observed', startedAt: 1_000, checkpointedAt: 2_000, alertCount: 0,
    fatigueSum: 0, fatigueSamples: 0, maxFatigue: 0, headNodObservations: 0, headphoneHeadNodObservations: 0,
    headphoneMotionSamples: 0, headphoneMotionStatus: 'unavailable', monitorPerformance: { samples: 0 }, sensitivity: 'medium', buildInfo: {}, unansweredAlerts: counts });
  const gate = deferred(); let stored = null, block = true; const writes = [];
  const api = load(read('native-app/lib/sessionRecovery.ts'), ['saveActiveSessionCheckpoint', 'loadActiveSessionCheckpoint'], {
    ...recovery, copyUnansweredAlertSnapshot,
    AsyncStorage: { getItem: async () => { if (block) await gate.promise; return stored; }, setItem: async (_key, value) => { writes.push(value); stored = value; } },
  });
  const pending = api.saveActiveSessionCheckpoint(checkpoint);
  checkpoint.unansweredAlerts.byMotion.unknown = 9; gate.resolve(); await pending; block = false;
  assert.equal(JSON.parse(stored).unansweredAlerts.byMotion.unknown, 1);
  const before = stored;
  await assert.rejects(api.saveActiveSessionCheckpoint({ ...checkpoint, unansweredAlerts: { ...counts, rawTimeline: [] } }), /Invalid unanswered-alert/);
  assert.equal(stored, before); assert.equal(writes.length, 1);
  stored = JSON.stringify({ ...JSON.parse(before), unansweredAlerts: null });
  await assert.rejects(api.saveActiveSessionCheckpoint({ ...JSON.parse(before), unansweredAlerts: counts }), /checkpoint could not be read/);
  assert.equal(JSON.parse(stored).unansweredAlerts, null); assert.equal(writes.length, 1);
});

test('native cloud finalization and its durable retry queue exclude optional unanswered-alert counts', async () => {
  const f = cloudFixture(auth('old', 4000000000), { consent: true });
  const unansweredAlerts = { version: 1, mode: 'observation-only', evidence: 'software-output-accepted', candidates: 1,
    byMotion: { unknown: 1, unavailable: 0, denied: 0, stale: 0, 'not-moving': 0, 'reported-activity': 0 } };
  let available = false; const payloads = [];
  f.transport = (_url, options) => { payloads.push(JSON.parse(options.body)); return response(available ? 200 : 503, { ok: true, session: { id: 'session', ended_at: '2026-11-01T12:00:00.000Z' } }); };
  await f.api.finishCloudSession('session', { averageFatigue: 0, maxFatigue: 0, safetyScore: 100, alertCount: 0, unansweredAlerts }, '2026-11-01T12:00:00.000Z');
  assert.doesNotMatch(f.storage.get('occulert.cloud.session-outbox.v1'), /unansweredAlerts|byMotion|software-output-accepted/);
  available = true; await f.api.retryPendingCloudSessions();
  assert.equal(payloads.length, 2); assert.deepEqual(payloads[0], payloads[1]);
  assert.doesNotMatch(JSON.stringify(payloads), /unansweredAlerts|byMotion|software-output-accepted/);
});

test('password login never inherits stored sharing consent from absent or replacement auth', async () => {
  for (const initial of [undefined, auth('old', 4000000000)]) {
    const f = cloudFixture(initial, { consent: true });
    assert.equal((await f.api.signInToCloud('new@example.com', 'password')).ok, true);
    assert.equal((await f.api.getCloudState()).email, 'new@example.com');
    assert.equal((await f.api.getCloudState()).syncEnabled, false);
    assert.equal(f.storage.get(CONSENT_KEY), 'false');
    assert.equal(await f.api.beginCloudSession(), null);
    assert.equal(f.requests.some(request => request.url.endsWith('/api/sessions')), false);
  }
});

test('failed consent opt-out prevents successful password tokens from being saved', async () => {
  const f = cloudFixture(undefined, { consent: true });
  f.asyncStorage.setItem = async () => { throw new Error('storage unavailable'); };
  const result = await f.api.signInToCloud('new@example.com', 'password');
  assert.equal(result.ok, false);
  assert.match(result.message, /Sign-in was not saved/);
  assert.equal(f.secure.has(AUTH_KEY), false);
  assert.equal((await f.api.getCloudState()).syncEnabled, false);
  assert.equal(f.requests.some(request => request.url.endsWith('/api/profile')), false);
});

test('failed native finalization retries its original finish time and updates local history', async () => {
  const f = cloudFixture(auth('old', 4000000000), { consent: true });
  f.history = [{ sessionId: 'local-one', cloudSynced: false }];
  const payloads = [];
  let available = false;
  f.transport = (_url, options) => { payloads.push(JSON.parse(options.body)); return response(available ? 200 : 503, {ok:true,session:{id:JSON.parse(options.body).session_id,ended_at:JSON.parse(options.body).ended_at}}); };
  const endedAt = '2026-10-03T12:00:00.000Z';
  assert.equal(await f.api.finishCloudSession('session', { averageFatigue: 12, maxFatigue: 40, safetyScore: 72, alertCount: 1 }, endedAt, 'local-one'), false);
  available = true;
  await f.api.retryPendingCloudSessions();
  assert.equal(payloads.length, 2);
  assert.equal(payloads[0].ended_at, endedAt);
  assert.deepEqual(payloads[1], payloads[0]);
  assert.equal(Object.hasOwn(payloads[1], 'local_session_id'), false);
  assert.equal(f.history[0].cloudSynced, true);
  assert.equal(f.history[0].cloudOwnerId, 'old');
});

test('an old cloud session cannot be finalized under a replacement account', async () => {
  const f = cloudFixture(auth('old', 4000000000), { consent: true });
  assert.equal(await f.api.beginCloudSession(), 'session');
  assert.equal((await f.api.signInToCloud('new@example.com', 'password')).ok, true);
  assert.equal(await f.api.setCloudSyncEnabled(true), true);
  assert.equal(await f.api.finishCloudSession('session', { averageFatigue: 12, maxFatigue: 40, safetyScore: 72, alertCount: 1 }), false);
  assert.equal(f.requests.filter(row => row.init.method === 'PATCH').length, 0);
});

test('legacy history migration commits before exposing IDs and survives subsequent reads', async () => {
  const {parseSessionHistory,assignMissingSessionIds,serializeSessionHistory,sessionHistoryNeedsMigration}=await import('../native-app/lib/sessionHistoryData.ts');
  let stored='[{"savedAt":"same"},{"savedAt":"same"}]', release;
  const writes=[];const committed=new Promise(resolve=>{release=resolve});
  const api=load(read('native-app/lib/sessionHistory.ts'),['loadSessionHistory','updateSessionHistory'],{
    parseSessionHistory,assignMissingSessionIds,serializeSessionHistory,sessionHistoryNeedsMigration,
    AsyncStorage:{getItem:async()=>stored,setItem:async(_key,value)=>{writes.push(value);await committed;stored=value}},
  });
  let exposed=false;const first=api.loadSessionHistory().then(value=>{exposed=true;return value});
  const second=api.loadSessionHistory();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(exposed,false);assert.equal(writes.length,1);release();
  const a=await first,b=await second;assert.deepEqual(a,b);assert.notEqual(a[0].sessionId,a[1].sessionId);assert.equal(writes.length,1);
  await api.updateSessionHistory(rows=>rows.slice(1));assert.equal((await api.loadSessionHistory())[0].sessionId,a[1].sessionId);
});

test('failed identity migration exposes no unstable rows and preserves stored history', async () => {
  const {parseSessionHistory,assignMissingSessionIds,serializeSessionHistory,sessionHistoryNeedsMigration}=await import('../native-app/lib/sessionHistoryData.ts');
  const original='[{"savedAt":"legacy","unknown":42}]';let fail=true,stored=original;
  const api=load(read('native-app/lib/sessionHistory.ts'),['loadSessionHistory'],{
    parseSessionHistory,assignMissingSessionIds,serializeSessionHistory,sessionHistoryNeedsMigration,
    AsyncStorage:{getItem:async()=>stored,setItem:async(_key,value)=>{if(fail)throw Error('disk unavailable');stored=value}},
  });
  await assert.rejects(api.loadSessionHistory(),/disk unavailable/);assert.equal(stored,original);
  fail=false;const rows=await api.loadSessionHistory();assert.ok(rows[0].sessionId);assert.equal(rows[0].unknown,42);
});


test('native pending-summary state is local, owner-scoped and hidden after consent revocation',async()=>{
 const f=cloudFixture(auth('old',4000000000),{consent:true});
 f.history=[{sessionId:'local-one'}];f.transport=()=>response(503,{});
 await f.api.finishCloudSession('session',{averageFatigue:10,maxFatigue:20,safetyScore:70,alertCount:1},'2026-10-03T12:00:00.000Z','local-one');
 const before=f.requests.length,state=await f.api.getPendingCloudSummaryState();
 assert.equal(state.count,1);assert.deepEqual(Array.from(state.localIds),['local-one']);assert.equal(f.requests.length,before,'a queue snapshot must not send a provider request');
 assert.equal(f.api.pendingCloudSummaryStateIsCurrent(state),true);
 await f.api.setCloudSyncEnabled(false);assert.equal(f.api.pendingCloudSummaryStateIsCurrent(state),false);assert.equal((await f.api.getPendingCloudSummaryState()).count,0);
});

test('a deliberate native retry cannot switch to another owner or consent revision',async()=>{
 const f=cloudFixture(auth('old',4000000000),{consent:true});
 f.transport=()=>response(503,{});await f.api.finishCloudSession('session',{averageFatigue:10,maxFatigue:20,safetyScore:70,alertCount:1},'2026-10-03T12:00:00.000Z','local-one');
 const state=await f.api.getPendingCloudSummaryState(),before=f.requests.length;
 await f.api.retryPendingCloudSessions({...state.scope,ownerId:'another'});
 await f.api.retryPendingCloudSessions({...state.scope,consentVersion:state.scope.consentVersion+1});
 assert.equal(f.requests.length,before);
});

test('format migration is durable even when every legacy record already has an ID', async () => {
 const {parseSessionHistory,assignMissingSessionIds,serializeSessionHistory,sessionHistoryNeedsMigration}=await import('../native-app/lib/sessionHistoryData.ts');
 const original='[{"sessionId":"known","unknown":{"keep":true}}]';let stored=original,fail=true,writes=0;
 const api=load(read('native-app/lib/sessionHistory.ts'),['loadSessionHistory','updateSessionHistory'],{
  parseSessionHistory,assignMissingSessionIds,serializeSessionHistory,sessionHistoryNeedsMigration,
  AsyncStorage:{getItem:async()=>stored,setItem:async(_key,value)=>{writes++;if(fail)throw Error('storage denied');stored=value}},
 });
 await assert.rejects(api.loadSessionHistory(),/storage denied/);assert.equal(stored,original);
 fail=false;await api.loadSessionHistory();assert.equal(JSON.parse(stored).schemaVersion,1);
 const committedWrites=writes;await api.loadSessionHistory();assert.equal(writes,committedWrites);
 stored=JSON.stringify({...JSON.parse(stored),extension:{keep:'metadata'}});
 await api.updateSessionHistory(rows=>rows.map(row=>({...row,cloudSynced:true})));
 assert.deepEqual(JSON.parse(stored).extension,{keep:'metadata'});assert.deepEqual(JSON.parse(stored).sessions[0].unknown,{keep:true});
 stored='{"schemaVersion":99,"sessions":[{"private":"preserve"}]}';const future=stored;
 await assert.rejects(api.loadSessionHistory(),/unsupported format version/);
 await assert.rejects(api.updateSessionHistory(()=>[]),/unsupported format version/);assert.equal(stored,future);
});


test('native cloud retries preserve unknown fatigue and unvalidated nod counts, including a recorded zero alert count',async()=>{
 const f=cloudFixture(auth('old',4000000000),{consent:true});const payloads=[];let available=false;
 f.transport=(_url,options)=>{payloads.push(JSON.parse(options.body));return response(available?200:503,{ok:true,session:{id:JSON.parse(options.body).session_id,ended_at:JSON.parse(options.body).ended_at}})};
 const endedAt='2026-10-03T12:00:00.000Z';
 assert.equal(await f.api.finishCloudSession('session',{averageFatigue:null,maxFatigue:null,safetyScore:null,alertCount:0},endedAt),false);
 available=true;await f.api.retryPendingCloudSessions();assert.equal(payloads.length,2);
 assert.deepEqual(payloads[0],{session_id:'session',ended_at:endedAt,average_fatigue:null,max_fatigue:null,safety_score:null,alert_count:0,head_nod_count:null});assert.deepEqual(payloads[1],payloads[0]);
});


test('native success requires the matching stored ended row before acknowledging or dropping a summary',async()=>{
 const endedAt='2026-10-03T12:00:00.000Z';
 const malformed=[{},null,[],true,'success',{ok:false,session:{id:'session',ended_at:endedAt}},{ok:true,session:{id:'other',ended_at:endedAt}},{ok:true,session:{id:'session',ended_at:null}},{ok:true,session:{id:'session',ended_at:'invalid'}},{ok:true,session:{id:'session',ended_at:'2026-02-31T12:00:00.000Z'}}];
 for (const body of malformed) {
  const f=cloudFixture(auth('old',4000000000),{consent:true});f.history=[{sessionId:'local-one',cloudSynced:false}];
  f.transport=()=>response(200,body);
  assert.equal(await f.api.finishCloudSession('session',{averageFatigue:0,maxFatigue:0,safetyScore:100,alertCount:0},endedAt,'local-one'),false);
  assert.equal(f.history[0].cloudSynced,false);assert.equal((await f.api.getPendingCloudSummaryState()).count,1);
  f.transport=()=>response(200,{ok:true,session:{id:'session',ended_at:'2026-10-03T12:00:00.000000+00:00'}});
  await f.api.retryPendingCloudSessions();assert.equal(f.history[0].cloudSynced,true);assert.equal(f.history[0].cloudOwnerId,'old');
  assert.equal((await f.api.getPendingCloudSummaryState()).count,0);
 }
});
