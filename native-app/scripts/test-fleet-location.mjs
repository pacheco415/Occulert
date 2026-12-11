import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../lib/fleetLocation.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
} }).outputText;
const now = Date.parse('2026-12-11T04:00:00.000Z');
const plain = value => JSON.parse(JSON.stringify(value));
const point = overrides => ({ timestamp: now, mocked: false,
  coords: { latitude: 12.5, longitude: -35.25, accuracy: 17, altitude: 500,
    altitudeAccuracy: 50, heading: 85, speed: 20 }, ...overrides });
async function flush() { for (let n = 0; n < 6; n++) await Promise.resolve(); }
function harness({ permission = async () => ({ status: 'granted', granted: true }),
  position = async () => point(), trace = false } = {}) {
  const listeners = new Set(), timers = new Map(), requests = [];
  let sequence = 0;
  const app = { currentState: 'active', addEventListener(_event, cb) {
    listeners.add(cb); return { remove: () => listeners.delete(cb) };
  } };
  const deps = { 'react-native': { AppState: app }, './simulatorTrace': { SIMULATOR_TRACE: trace },
    'expo-location': { Accuracy: { Balanced: 3 },
      requestForegroundPermissionsAsync: () => { requests.push(['permission']); return permission(); },
      getCurrentPositionAsync: options => { requests.push(['position', plain(options)]); return position(); },
    } };
  class Clock extends Date { static now() { return now; } }
  const exports = {};
  vm.runInNewContext(compiled, { exports, Date: Clock,
    setTimeout: (callback, milliseconds) => { const id = ++sequence; timers.set(id, { callback, milliseconds }); return id; },
    clearTimeout: id => timers.delete(id),
    require: key => { assert.ok(Object.hasOwn(deps, key), key); return deps[key]; },
  });
  return { run: exports.requestFleetLocation, requests, timers, listeners,
    state(value) { app.currentState = value; for (const listener of listeners) listener(value); },
    expire() { assert.equal(timers.size, 1); const timer = [...timers.values()][0]; assert.equal(timer.milliseconds, 30_000); timer.callback(); },
    clean() { assert.equal(timers.size, 0); assert.equal(listeners.size, 0); },
  };
}

test('foreground location returns only a current point after permission and drops unrelated sensor fields', async () => {
  const h = harness();
  assert.deepEqual(plain(await h.run(() => true)), { status: 'ready', location: {
    latitude: 12.5, longitude: -35.25, accuracy_m: 17, observed_at: '2026-12-11T04:00:00.000Z',
  } });
  assert.deepEqual(h.requests, [['permission'], ['position', { accuracy: 3, mayShowUserSettingsDialog: false }]]);
  h.clean();
});

test('permission denial, simulator trace, expired consent and background entry make no position request', async () => {
  for (const permission of [{ status: 'denied', granted: false }, { status: 'undetermined', granted: false }]) {
    const h = harness({ permission: async () => permission });
    assert.equal((await h.run(() => true)).status, 'denied'); assert.deepEqual(h.requests, [['permission']]); h.clean();
  }
  const trace = harness({ trace: true }); assert.equal((await trace.run(() => true)).status, 'unavailable'); assert.equal(trace.requests.length, 0);
  const invalid = harness(); assert.equal((await invalid.run(() => false)).status, 'cancelled'); assert.equal(invalid.requests.length, 0);
  const background = harness(); background.state('background');
  assert.equal((await background.run(() => true)).status, 'cancelled'); assert.equal(background.requests.length, 0);
  const rejected = harness(); assert.equal((await rejected.run(() => { throw Error('obsolete account'); })).status, 'cancelled');
  assert.equal(rejected.requests.length, 0);
});

test('a permission result cannot start collection after consent/account cancellation or a deadline', async () => {
  for (const cancel of ['scope', 'background', 'deadline']) {
    const permission = Promise.withResolvers(); let current = true;
    const h = harness({ permission: () => permission.promise });
    const result = h.run(() => current);
    if (cancel === 'scope') current = false;
    if (cancel === 'background') h.state('background');
    if (cancel === 'deadline') h.expire();
    permission.resolve({ status: 'granted', granted: true });
    assert.equal((await result).status, cancel === 'deadline' ? 'unavailable' : 'cancelled');
    await flush(); assert.deepEqual(h.requests, [['permission']]); h.clean();
  }
});

test('permission-sheet inactivity permits no position access until the app is active again', async () => {
  const permission = Promise.withResolvers(), h = harness({ permission: () => permission.promise });
  const result = h.run(() => true);
  h.state('inactive'); await flush(); assert.deepEqual(h.requests, [['permission']]);
  h.state('active'); permission.resolve({ status: 'granted', granted: true });
  assert.equal((await result).status, 'ready'); h.clean();

  const stillInactive = harness({ permission: async () => { stillInactive.state('inactive'); return { status: 'granted', granted: true }; } });
  assert.equal((await stillInactive.run(() => true)).status, 'cancelled');
  assert.deepEqual(stillInactive.requests, [['permission']]); stillInactive.clean();
});

test('a pending point is discarded after backgrounding even if the app returns before the provider replies', async () => {
  const position = Promise.withResolvers(), h = harness({ position: () => position.promise });
  const result = h.run(() => true); await flush();
  h.state('background'); h.state('active'); position.resolve(point());
  assert.equal((await result).status, 'cancelled'); await flush(); h.clean();
  assert.equal(h.requests.length, 2);
});

test('point deadline and revoked scope discard late results and release the single-flight guard', async () => {
  for (const cancel of ['scope', 'deadline', 'inactive']) {
    const position = Promise.withResolvers(); let current = true;
    const h = harness({ position: () => position.promise });
    const result = h.run(() => current); await flush();
    assert.equal((await h.run(() => true)).status, 'unavailable'); assert.equal(h.requests.length, 2);
    if (cancel === 'scope') current = false;
    if (cancel === 'deadline') h.expire();
    if (cancel === 'inactive') h.state('inactive');
    position.resolve(point());
    assert.equal((await result).status, cancel === 'deadline' ? 'unavailable' : 'cancelled');
    await flush(); h.clean(); h.state('active'); current = true;
    assert.equal((await h.run(() => true)).status, 'ready'); h.clean();
  }
});

test('malformed, mock, stale and implausible location readings cannot become a shared point', async () => {
  for (const transform of [
    value => { value.coords.latitude = NaN; }, value => { value.coords.latitude = -90.01; },
    value => { value.coords.longitude = 180.01; }, value => { value.coords.accuracy = null; },
    value => { value.coords.accuracy = -1; }, value => { value.coords.accuracy = 10001; },
    value => { value.timestamp = now - 60001; }, value => { value.timestamp = now + 60001; },
    value => { value.mocked = true; }, value => { value.coords = null; },
  ]) {
    const value = point(); transform(value);
    const h = harness({ position: async () => value });
    assert.equal((await h.run(() => true)).status, 'unavailable'); h.clean();
  }
});

test('native provider failures are bounded to public status and never expose exception details', async () => {
  for (const where of ['permission', 'position']) {
    const h = harness({ [where]: async () => { throw Error('private native coordinates'); } });
    assert.deepEqual(plain(await h.run(() => true)), { status: 'unavailable' }); h.clean();
  }
});
