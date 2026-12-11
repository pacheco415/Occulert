import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { byProps, byType, withProps } from './lib/render-queries.mjs';
import ts from 'typescript';
import { formatString, strings } from '../lib/strings.ts';

import { createSingleFlightActionRunner } from '../lib/singleFlightAction.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const copy = strings.fleet;
function load(file, deps) {
  const url = new URL(file, import.meta.url);
  const code = ts.transpileModule(readFileSync(url, 'utf8'), { fileName: url.pathname,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: key => { assert.ok(Object.hasOwn(deps, key), key); return deps[key]; } });
  return exports;
}
async function mount(read, { page = 'fleet', recovery = async () => null, signedIn = true } = {}) {
  const urls = [], routes = [], alerts = [], listeners = new Set(), accounts = new Set();
  let version = 0;
  const app = { currentState: 'active', addEventListener(_event, cb) { listeners.add(cb); return { remove: () => listeners.delete(cb) }; } };
  const link = { canOpenURL: async () => true, openURL: async url => urls.push(url) };
  const rn = { AppState: app, Alert: { alert: (...args) => alerts.push(args) }, Linking: link, StyleSheet: { create: v => v } };
  for (const tag of ['ActivityIndicator', 'Text', 'ScrollView', 'RefreshControl', 'TouchableOpacity', 'View', 'SafeAreaView', 'TextInput', 'Switch']) rn[tag] = tag;
  const router = { useRouter: () => ({ push: path => routes.push(path) }), useFocusEffect: fn => React.useEffect(fn, [fn]) };
  const cloud = { getFleetSummary: read, getManagedFleet: read,
    getCloudState: async () => ({ readStatus: 'confirmed', signedIn, available: true, syncEnabled: false }),
    nativeCloudEventRetryStatus: () => null, getFleetAccountVersion: () => version,
    subscribeFleetAccount(cb) { accounts.add(cb); return () => accounts.delete(cb); } };
  const deps = { react: React, 'react-native': rn, 'expo-router': router, '../lib/cloudSync': cloud,
    '../lib/strings': { strings, formatString }, '../lib/strings.ts': { strings, formatString },
    '../constants/theme': { colors: {}, radii: {} }, '@expo/vector-icons': { Ionicons: 'Ionicons' },
    '../components/GlassSurface': { AmbientBackground: 'AmbientBackground', GlassSurface: 'GlassSurface' },
    '../lib/singleFlightAction': { createSingleFlightActionRunner }, '../lib/sessionHistory': {},
    '../lib/sessionRecovery': { loadActiveSessionCheckpoint: recovery }, '../lib/sessionRecoveryModel': {} };
  deps['../hooks/useFleetRead'] = load('../hooks/useFleetRead.ts', deps);
  const Component = page === 'settings' ? load('../components/CloudSyncCard.tsx', deps).CloudSyncCard
    : load(page === 'home' ? '../app/index.tsx' : '../app/fleet.tsx', deps).default;
  const renderer = createRoot();
  const { container } = renderer;
  await act(async () => { renderer.render(React.createElement(Component)); });
  return { urls, routes, alerts, link,
    props: label => byProps(container, { accessibilityLabel: label }).props,
    text: () => container.queryAll(node => node.type === 'Text').map(node => node.children.join('')),
    press: label => act(async () => byProps(container, { accessibilityLabel: label }).props.onPress()),
    changeAccount: () => act(async () => { version++; accounts.forEach(cb => cb()); }),
    state: next => act(async () => { app.currentState = next; listeners.forEach(cb => cb(next)); }),
    refresh: () => act(async () => byType(container, 'ScrollView').props.refreshControl.props.onRefresh()),
    loading: () => container.queryAll(withProps({ accessibilityLabel: copy.loading })).length > 0,
    close: () => act(async () => renderer.unmount()),
  };
}
function owner(name = 'Fleet One') {
  return { status: 'owner', data: { fleet: { company_name: name, plan: 'trial' }, monthly_activity: null,
    drivers: [{ id: 'a', name: 'Alex', active: true }], sessions: [
      { id: 'old', driver_id: 'a', started_at: '2026-11-01T10:00:00Z', ended_at: '2026-11-01T10:00:00Z', max_fatigue: 0, safety_score: null, alert_count: 0 },
      { id: 'new', driver_id: 'missing', started_at: '2026-11-02T10:00:00Z', ended_at: null, max_fatigue: null, safety_score: 0, alert_count: null },
    ] } };
}
test('dashboard renders each access state and opens the appropriate destination', async t => {
  let result = { status: 'signed_out' };
  const f = await mount(async () => result); t.after(f.close);
  assert.ok(f.text().includes(copy.signedOut)); await f.press(strings.home.settingsLink.label); assert.deepEqual(f.routes, ['/settings']);
  result = { status: 'not_owner' }; await f.refresh();
  assert.ok(f.text().includes(copy.noFleet)); await f.press(copy.create);
  result = { status: 'unavailable' }; await f.refresh(); assert.ok(f.text().includes(copy.error));
  result = owner(); await f.press(strings.home.recoveryError.retry); await f.press(copy.web);
  assert.deepEqual(f.urls, ['https://www.occulert.com/fleet-onboarding.html', 'https://www.occulert.com/fleet-dashboard.html']);
  f.link.canOpenURL = async () => false; await f.press(copy.web); assert.equal(f.alerts.length, 1);
  const lines = f.text(), i = lines.indexOf(copy.unknown), j = lines.indexOf('Alex');
  assert.ok(i >= 0 && j > i); assert.ok(lines.includes(copy.limits));
  const metric = (group, label) => group[group.indexOf(label) + 1];
  assert.equal(metric(lines, copy.alerts), copy.missing); assert.equal(metric(lines, copy.monthly), copy.unavailableValue);
  assert.equal(metric(lines.slice(i, j), copy.score), '0'); assert.equal(metric(lines.slice(i, j), copy.duration), copy.missing);
  assert.equal(metric(lines.slice(j), copy.score), copy.missing); assert.equal(metric(lines.slice(j), copy.duration), '0 min');
});
test('account and foreground changes clear data, serialize loads and discard stale responses', async t => {
  let waits = [];
  const f = await mount(() => { const next = Promise.withResolvers(); waits.push(next); return next.promise; }); t.after(f.close);
  assert.ok(f.loading()); await f.refresh(); assert.equal(waits.length, 1);
  await act(async () => waits[0].resolve(owner())); assert.ok(f.text().includes('Fleet One'));
  await f.refresh(); await f.changeAccount(); assert.ok(!f.text().includes('Fleet One')); assert.equal(waits.length, 2);
  await act(async () => waits[1].resolve(owner('Stale'))); assert.ok(!f.text().includes('Stale')); assert.equal(waits.length, 3);
  await f.state('background'); await f.state('active'); assert.equal(waits.length, 3);
  await act(async () => waits[2].resolve(owner('Before resume'))); assert.ok(!f.text().includes('Before resume')); assert.equal(waits.length, 4);
  await act(async () => waits[3].resolve({ status: 'signed_out' })); assert.ok(f.text().includes(copy.signedOut));
});

test('Home starts independently of the owner lookup and hides the shortcut on sign-out', async t => {
  const recovery = Promise.withResolvers(), request = Promise.withResolvers();
  let reads = 0, next = request.promise;
  const f = await mount(() => { reads++; return next; }, { page: 'home', recovery: () => recovery.promise });
  t.after(f.close);
  assert.equal(reads, 0);
  await act(async () => recovery.resolve(null));
  const start = strings.home.start.readyAccessibilityLabel;
  assert.equal(reads, 1); assert.equal(f.props(start).disabled, false);
  await f.press(start); assert.deepEqual(f.routes, ['/pre-drive']);
  await act(async () => request.resolve({ status: 'owner', data: { company_name: 'My fleet' } }));
  await f.press(copy.title + '. My fleet'); assert.deepEqual(f.routes, ['/pre-drive', '/fleet']);
  await f.state('background'); await f.state('active'); assert.equal(reads, 1);
  for (const status of ['signed_out', 'not_owner', 'unavailable']) {
    next = Promise.resolve({ status }); await f.changeAccount();
    assert.ok(!f.text().includes(copy.title)); assert.equal(f.props(start).disabled, false);
  }
});
test('Settings exposes the native route only to the owner and explains fleet sign-in to a signed-out user', async t => {
  let result = { status: 'not_owner' };
  const f = await mount(async () => result, { page: 'settings' }); t.after(f.close);
  assert.ok(!f.text().includes(copy.open));
  result = { status: 'owner', data: { company_name: 'My fleet' } }; await f.changeAccount();
  await f.press(copy.open); assert.deepEqual(f.routes, ['/fleet']);
  const delayed = Promise.withResolvers(); result = delayed.promise; await f.changeAccount();
  assert.ok(!f.text().includes(copy.open));
  await act(async () => delayed.resolve({ status: 'signed_out' }));
  const out = await mount(async () => ({ status: 'signed_out' }), { page: 'settings', signedIn: false }); t.after(out.close);
  assert.ok(out.text().includes(copy.ownerSignIn)); assert.ok(!out.text().includes(copy.open));
});
test('plan, long durations, score sources and an expired login use readable labels', async t => {
  const session = (id, extra) => ({ id, driver_id: 'a', started_at: '2026-11-02T10:00:00Z', ended_at: '2026-11-02T14:05:00Z',
    max_fatigue: 10, safety_score: 90, alert_count: 0, detector_pipeline: null, ...extra });
  const summary = (plan, sessions) => ({ status: 'owner', data: { fleet: { company_name: 'Fleet One', plan }, monthly_activity: null,
    drivers: [{ id: 'a', name: 'Alex', active: true }], sessions } });
  let result = summary('trial', [session('web', { detector_pipeline: 'web_mediapipe_ear' }),
    session('ios', { detector_pipeline: 'ios_mlkit_eye_probability', started_at: '2026-11-01T10:00:00Z', ended_at: '2026-11-01T10:59:40Z' })]);
  const f = await mount(async () => result); t.after(f.close);
  const metric = (lines, label, n = 0) => lines.filter((_, i) => lines[i - 1] === label)[n];
  let lines = f.text();
  assert.equal(metric(lines, copy.plan), copy.planTrial);
  assert.equal(metric(lines, copy.duration, 0), formatString(copy.hoursMinutes, { hours: 4, minutes: 5 }));
  // 59 min 40 s rounds to an hour, which reads as hours rather than "60 min".
  assert.equal(metric(lines, copy.duration, 1), formatString(copy.hoursMinutes, { hours: 1, minutes: 0 }));
  assert.equal(metric(lines, copy.source, 0), copy.sourceWeb); assert.equal(metric(lines, copy.source, 1), copy.sourceIos);
  assert.ok(lines.includes(copy.mixedSources)); assert.ok(!lines.some(line => line.includes(copy.unknownSource)));

  result = summary('pilot_plus', [session('one', { detector_pipeline: 'android_mlkit_eye_probability' }),
    session('two', { detector_pipeline: 'android_mlkit_eye_probability' }), session('unscored', { safety_score: null })]);
  await f.refresh(); lines = f.text();
  assert.equal(metric(lines, copy.plan), 'pilot plus');
  assert.equal(metric(lines, copy.source, 0), copy.sourceAndroid); assert.equal(metric(lines, copy.source, 2), copy.missing);
  assert.ok(!lines.includes(copy.mixedSources) && !lines.includes(copy.unknownSource), 'one known source and an unscored session need no note');

  result = summary('growth', [session('web', { detector_pipeline: 'web_mediapipe_ear' }), session('old', {}),
    session('ios', { detector_pipeline: 'ios_mlkit_eye_probability' })]);
  await f.refresh(); lines = f.text();
  assert.equal(metric(lines, copy.plan), copy.planGrowth);
  assert.ok(lines.includes(copy.mixedSources + ' ' + copy.unknownSource));

  result = { status: 'expired' }; await f.refresh();
  assert.ok(f.text().includes(copy.expired)); assert.ok(!f.text().includes(copy.signedOut));
  await f.press(strings.home.settingsLink.label); assert.deepEqual(f.routes, ['/settings']);
});
