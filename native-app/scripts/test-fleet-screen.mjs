import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { byType, withProps } from './lib/render-queries.mjs';
import ts from 'typescript';
import { formatString, strings } from '../lib/strings.ts';

import { createSingleFlightActionRunner } from '../lib/singleFlightAction.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const copy = strings.fleet;
function load(file, deps, globals = {}) {
  const url = new URL(file, import.meta.url);
  const code = ts.transpileModule(readFileSync(url, 'utf8'), { fileName: url.pathname,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, ...globals, require: key => { assert.ok(Object.hasOwn(deps, key), key); return deps[key]; } });
  return exports;
}
async function mount(read, { page = 'fleet', recovery = async () => null, signedIn = true, manager = {}, clock = {} } = {}) {
  const urls = [], routes = [], alerts = [], shares = [], listeners = new Set(), accounts = new Set();
  let version = 0;
  const app = { currentState: 'active', addEventListener(_event, cb) { listeners.add(cb); return { remove: () => listeners.delete(cb) }; } };
  const link = { canOpenURL: async () => true, openURL: async url => urls.push(url) };
  const share = { sharedAction: 'sharedAction', dismissedAction: 'dismissedAction',
    share: async value => { shares.push(value); return { action: 'sharedAction' }; } };
  const rn = { AppState: app, Alert: { alert: (...args) => alerts.push(args) }, Linking: link, Share: share,
    Keyboard: { dismiss() {} }, StyleSheet: { create: v => v } };
  for (const tag of ['ActivityIndicator', 'Text', 'ScrollView', 'RefreshControl', 'TouchableOpacity', 'View', 'SafeAreaView', 'TextInput', 'Switch']) rn[tag] = tag;
  const router = { useRouter: () => ({ push: path => routes.push(path) }), useFocusEffect: fn => React.useEffect(fn, [fn]) };
  const cloud = { getFleetSummary: read, getManagedFleet: read,
    getCloudState: async () => ({ readStatus: 'confirmed', signedIn, available: true, syncEnabled: false }),
    nativeCloudEventRetryStatus: () => null, getFleetAccountVersion: () => version,
    subscribeFleetAccount(cb) { accounts.add(cb); return () => accounts.delete(cb); },
    getFleetInvitations: async () => invitationList(),
    createFleetInvitation: async () => ({ status: 'unavailable' }),
    replaceFleetInvitation: async () => ({ status: 'unavailable' }),
    revokeFleetInvitation: async () => ({ status: 'unavailable' }),
    ...manager };
  const deps = { react: React, 'react-native': rn, 'expo-router': router, '../lib/cloudSync': cloud,
    '../lib/strings': { strings, formatString }, '../lib/strings.ts': { strings, formatString },
    '../constants/theme': { colors: {}, radii: {} }, '@expo/vector-icons': { Ionicons: 'Ionicons' },
    '../components/ManagerDispatchPush': { ManagerDispatchPush: 'ManagerDispatchPush' },
    '../components/GlassSurface': { AmbientBackground: 'AmbientBackground', GlassSurface: 'GlassSurface' },
    '../components/FleetOperationsPanel': { FleetOperationsPanel: ({ managerLayout, mode, expectedFleetId }) => {
      assert.equal(mode, 'manager');
      assert.ok(expectedFleetId);
      return managerLayout(React.createElement('FleetOperationsPanel'), React.createElement('DispatchNotice'));
    } },
    '../lib/singleFlightAction': { createSingleFlightActionRunner }, '../lib/sessionHistory': {},
    '../lib/sessionRecovery': { loadActiveSessionCheckpoint: recovery }, '../lib/sessionRecoveryModel': {} };
  deps['../hooks/useFleetRead'] = load('../hooks/useFleetRead.ts', deps);
  deps['../components/FleetInsightCard'] = load('../components/FleetInsightCard.tsx', deps);
  deps['../components/FleetInvitations'] = load('../components/FleetInvitations.tsx', deps, { setTimeout, clearTimeout, ...clock });
  const Component = page === 'invitations' ? deps['../components/FleetInvitations'].FleetInvitations
    : page === 'settings' ? load('../components/CloudSyncCard.tsx', deps).CloudSyncCard
    : load(page === 'home' ? '../app/index.tsx' : '../app/fleet.tsx', deps).default;
  const renderer = createRoot();
  const { container } = renderer;
  await act(async () => { renderer.render(React.createElement(Component, page === 'invitations' ? { fleet: owner().data.fleet } : {})); });
  const byLabel = label => container.queryAll(withProps({ accessibilityLabel: label }));
  const field = label => { const rows = byLabel(label); assert.equal(rows.length, 1, `one visible control: ${label}`); return rows[0]; };
  return { urls, routes, alerts, link, shares, share, cloud,
    noticeVisible: () => container.queryAll(node => node.type === 'DispatchNotice').length === 1,
    props: label => field(label).props,
    has: label => byLabel(label).length > 0,
    text: () => container.queryAll(node => node.type === 'Text').map(node => node.children.join('')),
    press: label => act(async () => field(label).props.onPress()),
    input: (label, value) => act(async () => field(label).props.onChangeText(value)),
    confirm: label => act(async () => {
      const buttons = alerts.at(-1)?.[2];
      assert.ok(Array.isArray(buttons), 'the action requires a confirmation dialog');
      const button = buttons.find(item => item.text === label);
      assert.ok(button?.onPress, `confirmation action ${label} exists`);
      await button.onPress();
    }),
    changeAccount: () => act(async () => { version++; accounts.forEach(cb => cb()); }),
    state: next => act(async () => { app.currentState = next; listeners.forEach(cb => cb(next)); }),
    refresh: () => act(async () => byType(container, 'ScrollView').props.refreshControl.props.onRefresh()),
    loading: () => container.queryAll(withProps({ accessibilityLabel: copy.loading })).length > 0,
    close: () => act(async () => renderer.unmount()),
  };
}
function owner(name = 'Fleet One') {
  return { status: 'owner', data: { fleet: { id: 'fleet-one', company_name: name, plan: 'trial' }, monthly_activity: null,
    drivers: [{ id: 'a', name: 'Alex', active: true }], sessions: [
      { id: 'old', driver_id: 'a', started_at: '2026-11-01T10:00:00Z', ended_at: '2026-11-01T10:00:00Z', max_fatigue: 0, safety_score: null, alert_count: 0 },
      { id: 'new', driver_id: 'missing', started_at: '2026-11-02T10:00:00Z', ended_at: null, max_fatigue: null, safety_score: 0, alert_count: null },
    ] } };
}
function invitation(overrides = {}) {
  return { id: '2f6b7ec4-2b16-426d-8867-094997035a2b', email: 'alex@example.test',
    created_at: '2026-12-01T10:00:00.000Z', expires_at: '2030-12-08T10:00:00.000Z',
    accepted_at: null, revoked_at: null, ...overrides };
}
function invitationList(invitations = []) {
  return { status: 'owner', data: { fleet: { id: 'fleet-one', company_name: 'Fleet One', plan: 'trial' }, invitations } };
}
function createdInvitation(overrides = {}) {
  const row = invitation(overrides);
  return { status: 'owner', data: { id: row.id, email: row.email, expires_at: row.expires_at,
    url: 'https://www.occulert.com/accept-invite.html#token=' + 'A'.repeat(43) } };
}
test('dashboard renders each access state and opens the appropriate destination', async t => {
  let result = { status: 'signed_out' };
  const f = await mount(async () => result); t.after(f.close);
  assert.equal(f.noticeVisible(), false);
  assert.ok(f.text().includes(copy.signedOut)); await f.press(strings.home.settingsLink.label); assert.deepEqual(f.routes, ['/settings']);
  result = { status: 'not_owner' }; await f.refresh();
  assert.ok(f.text().includes(copy.noFleet)); await f.press(copy.create);
  result = { status: 'unavailable' }; await f.refresh(); assert.ok(f.text().includes(copy.error));
  result = owner(); await f.press(strings.home.recoveryError.retry); await f.press(copy.web);
  assert.equal(f.noticeVisible(), true);
  assert.deepEqual(f.urls, ['https://www.occulert.com/fleet-onboarding.html', 'https://www.occulert.com/fleet-dashboard.html']);
  f.link.canOpenURL = async () => false; await f.press(copy.web); assert.equal(f.alerts.length, 1);
  const lines = f.text(), recent = lines.slice(lines.indexOf(copy.recent) + 1), i = recent.indexOf(copy.unknown), j = recent.indexOf('Alex');
  assert.ok(i >= 0 && j > i); assert.ok(lines.includes(copy.limits));
  const metric = (group, label) => group[group.indexOf(label) + 1];
  assert.equal(metric(lines, copy.alerts), copy.missing); assert.equal(metric(lines, copy.monthly), copy.unavailableValue);
  assert.equal(metric(recent.slice(i, j), copy.score), '0'); assert.equal(metric(recent.slice(i, j), copy.duration), copy.missing);
  assert.equal(metric(recent.slice(j), copy.score), copy.missing); assert.equal(metric(recent.slice(j), copy.duration), '0 min');
});
test('account and foreground changes clear data, serialize loads and discard stale responses', async t => {
  let waits = [];
  const f = await mount(() => { const next = Promise.withResolvers(); waits.push(next); return next.promise; }); t.after(f.close);
  assert.ok(f.loading()); await f.refresh(); assert.equal(waits.length, 1);
  await act(async () => waits[0].resolve(owner())); assert.ok(f.text().includes('Fleet One'));
  await f.refresh(); await f.changeAccount(); assert.ok(!f.text().includes('Fleet One')); assert.equal(waits.length, 2);
  assert.equal(f.noticeVisible(), false);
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
  const summary = (plan, sessions) => ({ status: 'owner', data: { fleet: { id: 'fleet-one', company_name: 'Fleet One', plan }, monthly_activity: null,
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

test('manager roster shows each driver and vehicle even when no sessions have been shared', async t => {
  const result = owner();
  result.data.sessions = [];
  result.data.drivers = [
    { id: 'one', name: 'Avery Example', active: true, vehicle_id: 'Van 12' },
    { id: 'two', name: 'Blair Example', active: false, vehicle_id: null },
    { id: 'three', name: null, active: true, vehicle_id: 'Truck 3' },
  ];
  const f = await mount(async () => result); t.after(f.close);
  const lines = f.text();
  for (const label of ['Drivers', 'Avery Example', 'Blair Example', copy.unknown, 'Van 12', 'Truck 3', copy.empty]) {
    assert.ok(lines.includes(label), `${label} remains visible with an empty session history`);
  }
  assert.equal(lines.filter(line => line === 'Active on roster').length, 2);
  assert.equal(lines.filter(line => line === 'Inactive on roster').length, 1);
});

test('an invitation read error keeps the owner summary visible and supports a separate refresh', async t => {
  let result = { status: 'unavailable' }, reads = 0;
  const f = await mount(async () => owner(), { manager: {
    getFleetInvitations: async () => { reads++; return result; },
  } }); t.after(f.close);
  assert.ok(f.text().includes('Fleet One'));
  assert.ok(f.text().includes(copy.recent));
  assert.ok(f.has('Refresh invitations'));
  result = invitationList([invitation()]); await f.press('Refresh invitations');
  assert.equal(reads, 2);
  assert.ok(f.text().includes('alex@example.test'));
  assert.ok(f.text().includes('Fleet One'));
});

test('creating an invitation is single-flight and sharing its one-time link requires a separate action', async t => {
  const pending = Promise.withResolvers(), calls = [];
  const f = await mount(async () => owner(), { manager: {
    getFleetInvitations: async () => invitationList(calls.length ? [invitation({ email: 'new@example.test' })] : []),
    createFleetInvitation: (email, account) => { calls.push({ email, account }); return pending.promise; },
  } }); t.after(f.close);
  await f.input('Email address', 'new@example.test');
  await f.press('Create invitation'); await f.press('Create invitation');
  assert.deepEqual(calls, [{ email: 'new@example.test', account: 0 }]);
  assert.equal(f.props('Create invitation').disabled, true);
  assert.equal(f.shares.length, 0);
  const created = createdInvitation({ email: 'new@example.test' });
  await act(async () => pending.resolve(created));
  assert.equal(f.shares.length, 0, 'creating does not open a mail app or the share sheet');
  assert.ok(f.has('Share invitation'));
  assert.ok(!f.text().some(line => line.includes('#token=')), 'a reusable link is not displayed as a text field');
  await f.press('Share invitation');
  assert.equal(f.shares.length, 1);
  assert.ok(JSON.stringify(f.shares[0]).includes(created.data.url));
  await f.state('background');
  assert.ok(!f.has('Share invitation'));
  assert.ok(!f.text().includes('new@example.test'));
});

test('delayed Create taps cannot submit a superseded email or act on a refreshed list', async t => {
  const c = copy.invitations, writes = [];
  const f = await mount(async () => owner(), { page: 'invitations', manager: {
    createFleetInvitation: async (email, account) => { writes.push([email, account]); return { status: 'unavailable' }; },
  } }); t.after(f.close);
  await f.input(c.email, 'first@example.test');
  const beforeRefresh = f.props(c.create).onPress;
  await f.press(c.refresh);
  await act(async () => beforeRefresh());
  assert.deepEqual(writes, []);
  const beforeEdit = f.props(c.create).onPress;
  await f.input(c.email, 'second@example.test');
  await act(async () => beforeEdit());
  assert.deepEqual(writes, []);
  await f.press(c.create);
  assert.deepEqual(writes, [['second@example.test', 0]]);
});

test('a delayed text event cannot restore an old recipient in a new account', async t => {
  const c = copy.invitations;
  const f = await mount(async () => owner(), { page: 'invitations' }); t.after(f.close);
  const input = f.props(c.email).onChangeText;
  await f.changeAccount();
  await act(async () => input('previous@example.test'));
  assert.equal(f.props(c.email).value, '');
  assert.equal(f.props(c.create).disabled, true);
  await f.input(c.email, 'current@example.test');
  assert.equal(f.props(c.email).value, 'current@example.test');
});

test('sharing waits for the latest owner list and recovers after a temporary read failure', async t => {
  const c = copy.invitations, row = invitation(), pending = Promise.withResolvers();
  let result = invitationList(), writes = 0;
  const f = await mount(async () => owner(), { page: 'invitations', manager: {
    getFleetInvitations: async () => result,
    createFleetInvitation: async () => { writes++; return createdInvitation(); },
  } }); t.after(f.close);
  await f.input(c.email, row.email);
  result = invitationList([row]); await f.press(c.create);
  const oldShare = f.props(c.share).onPress;
  result = pending.promise; await f.press(c.refresh);
  await act(async () => oldShare());
  assert.equal(f.shares.length, 0);
  assert.ok(!f.has(c.share));
  await act(async () => pending.resolve({ status: 'unavailable' }));
  await act(async () => oldShare());
  assert.ok(!f.has(c.share)); assert.equal(f.shares.length, 0);
  result = invitationList([{ ...row, id: row.id.toUpperCase(), expires_at: '2030-12-08T10:00:00+00:00' }]);
  await f.press(c.refresh);
  await f.press(c.share);
  assert.equal(f.shares.length, 1); assert.equal(writes, 1);
  assert.ok(f.shares[0].message.includes(createdInvitation().data.url));
});

test('a missing, changed or closed invitation retires its one-time link', async t => {
  const c = copy.invitations, row = invitation();
  let result = invitationList();
  const f = await mount(async () => owner(), { page: 'invitations', manager: {
    getFleetInvitations: async () => result,
    createFleetInvitation: async () => createdInvitation(),
  } }); t.after(f.close);
  for (const changes of [null, { email: 'other@example.test' }, { expires_at: '2031-01-01T00:00:00Z' },
    { revoked_at: row.created_at }, { accepted_at: row.created_at }, { expires_at: '2020-01-01T00:00:00Z' }]) {
    await f.input(c.email, row.email); result = invitationList([row]); await f.press(c.create);
    const staleShare = f.props(c.share).onPress;
    result = invitationList(changes ? [invitation(changes)] : []); await f.press(c.refresh);
    assert.ok(!f.has(c.share));
    result = invitationList([row]); await f.press(c.refresh);
    await act(async () => staleShare());
    assert.ok(!f.has(c.share)); assert.equal(f.shares.length, 0);
  }
});

test('a read for a different fleet clears the link even if the original fleet later returns', async t => {
  const c = copy.invitations, row = invitation();
  let result = invitationList();
  const f = await mount(async () => owner(), { page: 'invitations', manager: {
    getFleetInvitations: async () => result,
    createFleetInvitation: async () => createdInvitation(),
  } }); t.after(f.close);
  await f.input(c.email, row.email); result = invitationList([row]); await f.press(c.create);
  assert.ok(f.has(c.share));
  result = invitationList([row]); result.data.fleet.id = 'fleet-two';
  await f.press(c.refresh); assert.ok(!f.has(c.share));
  result = invitationList([row]); await f.press(c.refresh);
  assert.ok(!f.has(c.share)); assert.equal(f.shares.length, 0);
});

test('a delayed Share tap cannot select a newer invitation', async t => {
  const c = copy.invitations, first = invitation(), second = invitation({
    id: 'af6a4f19-9676-4e2a-8ad7-bf9ceaac5303', email: 'second@example.test' });
  const rows = [];
  const f = await mount(async () => owner(), { page: 'invitations', manager: {
    getFleetInvitations: async () => invitationList([...rows]),
    createFleetInvitation: async email => {
      const row = email === first.email ? first : second;
      rows.push(row);
      return createdInvitation(row);
    },
  } }); t.after(f.close);
  await f.input(c.email, first.email); await f.press(c.create);
  const oldShare = f.props(c.share).onPress;
  await f.input(c.email, second.email); await f.press(c.create);
  await act(async () => oldShare());
  assert.equal(f.shares.length, 0);
  await f.press(c.share); assert.equal(f.shares.length, 1);
});

test('replacing or revoking from an old dialog cannot change a refreshed invitation list', async t => {
  const c = copy.invitations, row = invitation(), writes = [];
  let rows = [row];
  const f = await mount(async () => owner(), { page: 'invitations', manager: {
    getFleetInvitations: async () => invitationList(rows),
    replaceFleetInvitation: async () => { writes.push('replace'); return createdInvitation(); },
    revokeFleetInvitation: async () => { writes.push('revoke'); return { status: 'unavailable' }; },
  } }); t.after(f.close);
  for (const [label, action] of [[c.replaceLabel, c.replace], [c.revokeLabel, c.revoke]]) {
    await f.press(formatString(label, { email: row.email }));
    rows = [invitation({ accepted_at: row.created_at })]; await f.press(c.refresh);
    await f.confirm(action); assert.deepEqual(writes, []);
    rows = [row]; await f.press(c.refresh);
  }
});

test('expiry removes sharing and pending controls from an idle screen without another read', async t => {
  const c = copy.invitations, timers = new Map();
  let now = Date.parse('2026-12-01T10:00:00Z'), reads = 0;
  const clock = {
    Date: class extends Date { static now() { return now; } },
    setTimeout(fn, delay) { const id = Symbol(); timers.set(id, { fn, at: now + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  const advance = ms => act(async () => {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn(); }
  });
  const row = invitation({ expires_at: new Date(now + 1000).toISOString() });
  const other = invitation({ id: 'af6a4f19-9676-4e2a-8ad7-bf9ceaac5303', email: 'second@example.test',
    expires_at: new Date(now + 2000).toISOString() });
  const f = await mount(async () => owner(), { page: 'invitations', clock, manager: {
    getFleetInvitations: async () => invitationList(++reads === 1 ? [] : [row, other]),
    createFleetInvitation: async () => createdInvitation(row),
  } }); t.after(f.close);
  await f.input(c.email, row.email); await f.press(c.create);
  const share = f.props(c.share).onPress;
  await advance(999); assert.ok(f.has(c.share));
  await advance(1); assert.ok(!f.has(c.share));
  assert.ok(!f.has(formatString(c.replaceLabel, { email: row.email })));
  assert.ok(f.has(formatString(c.revokeLabel, { email: other.email })));
  await act(async () => share()); assert.equal(f.shares.length, 0);
  await advance(1000);
  assert.equal(f.text().filter(line => line === c.expired).length, 2);
  assert.equal(reads, 2); assert.equal(timers.size, 0);
});

test('an invitation created for the previous account never becomes shareable after an account switch', async t => {
  const pending = Promise.withResolvers(), calls = [];
  let result = owner();
  const f = await mount(async () => result, { manager: {
    createFleetInvitation: (email, account) => { calls.push({ email, account }); return pending.promise; },
  } }); t.after(f.close);
  await f.input('Email address', 'old-account@example.test'); await f.press('Create invitation');
  result = owner('Second Fleet'); await f.changeAccount();
  await act(async () => pending.resolve(createdInvitation({ email: 'old-account@example.test' })));
  assert.ok(f.text().includes('Second Fleet'));
  assert.ok(!f.text().includes('old-account@example.test'));
  assert.ok(!f.has('Share invitation'));
  assert.equal(f.shares.length, 0);
  assert.deepEqual(calls, [{ email: 'old-account@example.test', account: 0 }]);
});

test('an uncertain invitation write is not repeated until a successful list refresh', async t => {
  let writes = 0, reads = 0, listResult = invitationList([invitation()]);
  const f = await mount(async () => owner(), { manager: {
    getFleetInvitations: async () => { reads++; return listResult; },
    createFleetInvitation: async () => { writes++; return { status: 'uncertain' }; },
  } }); t.after(f.close);
  await f.input('Email address', 'new@example.test'); await f.press('Create invitation');
  assert.equal(writes, 1);
  assert.equal(f.props('Create invitation').disabled, true);
  await f.press('Create invitation'); assert.equal(writes, 1, 'even a stale press handler cannot repeat the write');
  for (const label of [copy.invitations.replaceLabel, copy.invitations.revokeLabel]) {
    const action = formatString(label, { email: 'alex@example.test' });
    assert.equal(f.props(action).disabled, true); await f.press(action);
  }
  assert.equal(f.alerts.length, 0, 'the lock also suppresses replace and revoke confirmations');
  listResult = { status: 'unavailable' }; await f.press('Refresh invitations');
  assert.equal(f.props('Create invitation').disabled, true);
  listResult = invitationList(); await f.press('Refresh invitations');
  assert.equal(reads, 3);
  assert.equal(f.props('Create invitation').disabled, false);
});

test('invitation statuses prioritize acceptance and revocation, and only pending invitations have actions', async t => {
  const pending = invitation(), rows = [pending,
    invitation({ id: 'ab1f2321-9a1e-4783-bde0-f7dfd881b6b3', email: 'accepted@example.test',
      accepted_at: '2026-12-02T10:00:00.000Z', revoked_at: '2026-12-03T10:00:00.000Z', expires_at: '2020-01-01T10:00:00.000Z' }),
    invitation({ id: '82746bfd-7d79-4edc-b391-19656bde4729', email: 'revoked@example.test',
      revoked_at: '2026-12-03T10:00:00.000Z', expires_at: '2020-01-01T10:00:00.000Z' }),
    invitation({ id: '198b5c44-12aa-4496-b036-9368423def4c', email: 'expired@example.test', expires_at: '2020-01-01T10:00:00.000Z' }),
  ];
  const f = await mount(async () => owner(), { page: 'invitations', manager: {
    getFleetInvitations: async () => invitationList(rows),
  } }); t.after(f.close);
  const c = copy.invitations, lines = f.text();
  for (const status of ['pending', 'accepted', 'revoked', 'expired']) assert.equal(lines.filter(line => line === c[status]).length, 1);
  assert.ok(lines.includes(c.limit)); assert.ok(!f.has(c.share), 'list responses cannot recover a one-time URL');
  for (const row of rows) {
    const shouldHaveActions = row.id === pending.id;
    assert.equal(f.has(formatString(c.replaceLabel, { email: row.email })), shouldHaveActions);
    assert.equal(f.has(formatString(c.revokeLabel, { email: row.email })), shouldHaveActions);
  }
});

test('replacement and revocation require confirmation and recheck the account before writing', async t => {
  const c = copy.invitations, row = invitation(), writes = [];
  const replacement = invitation({ id: '4d13861f-f87c-46df-8765-6e2d4204637b' });
  let rows = [row];
  const f = await mount(async () => owner(), { page: 'invitations', manager: {
    getFleetInvitations: async () => invitationList(rows),
    replaceFleetInvitation: async (id, account) => {
      writes.push(['replace', id, account]); rows = [replacement];
      return createdInvitation(replacement);
    },
    revokeFleetInvitation: async (id, account) => {
      writes.push(['revoke', id, account]);
      const revoked = { ...replacement, revoked_at: '2026-12-04T10:00:00.000Z' }; rows = [revoked];
      return { status: 'owner', data: revoked };
    },
  } }); t.after(f.close);
  await f.press(formatString(c.replaceLabel, { email: row.email }));
  assert.equal(writes.length, 0); assert.ok(f.alerts.at(-1)[1].includes(row.email));
  await f.confirm(c.replace);
  assert.deepEqual(writes, [['replace', row.id, 0]]);
  assert.ok(f.has(c.share)); assert.equal(f.shares.length, 0);
  await f.press(formatString(c.revokeLabel, { email: row.email }));
  assert.equal(writes.length, 1);
  await f.changeAccount(); await f.confirm(c.revoke);
  assert.equal(writes.length, 1, 'a confirmation from a previous account is inert');
  assert.ok(!f.has(c.share));
  await f.press(formatString(c.revokeLabel, { email: row.email })); await f.confirm(c.revoke);
  assert.deepEqual(writes, [['replace', row.id, 0], ['revoke', replacement.id, 1]]);
  assert.ok(f.text().includes(c.revokedNotice)); assert.ok(f.text().includes(c.revoked));
  assert.ok(!f.has(formatString(c.revokeLabel, { email: row.email })));
});

test('late invitation reads and writes cannot restore private data after backgrounding a mounted panel', async t => {
  const pendingRead = Promise.withResolvers(), pendingWrite = Promise.withResolvers();
  let reads = 0;
  const f = await mount(async () => owner(), { page: 'invitations', manager: {
    getFleetInvitations: () => ++reads === 1 ? pendingRead.promise : Promise.resolve(invitationList()),
    createFleetInvitation: () => pendingWrite.promise,
  } }); t.after(f.close);
  await f.state('background');
  await act(async () => pendingRead.resolve(invitationList([invitation({ email: 'hidden@example.test' })])));
  assert.ok(!f.text().includes('hidden@example.test'));
  await f.state('active');
  assert.equal(reads, 2);
  await f.input(copy.invitations.email, 'pending@example.test'); await f.press(copy.invitations.create);
  await f.state('background');
  await act(async () => pendingWrite.resolve(createdInvitation({ email: 'pending@example.test' })));
  assert.ok(!f.text().some(line => line.includes('pending@example.test')));
  assert.ok(!f.has(copy.invitations.share)); assert.equal(f.shares.length, 0);
  await f.state('active'); assert.equal(reads, 3);
  assert.ok(!f.has(copy.invitations.share)); assert.equal(f.props(copy.invitations.email).value, '');
});

test('a replacement response for a different recipient never exposes the returned link', async t => {
  const c = copy.invitations, row = invitation();
  let reads = 0;
  const f = await mount(async () => owner(), { page: 'invitations', manager: {
    getFleetInvitations: async () => { reads++; return invitationList([row]); },
    replaceFleetInvitation: async () => createdInvitation({ email: 'different@example.test' }),
  } }); t.after(f.close);
  await f.press(formatString(c.replaceLabel, { email: row.email })); await f.confirm(c.replace);
  assert.ok(!f.has(c.share)); assert.equal(f.shares.length, 0);
  assert.ok(!f.text().some(line => line.includes('different@example.test')));
  assert.ok(f.text().includes(c.errors.uncertain)); assert.equal(reads, 1);
  assert.equal(f.props(formatString(c.revokeLabel, { email: row.email })).disabled, true);
});

const ai = copy.insights;
const report = { status: 'ready', summary: 'Two sessions have no recorded end.', model: 'claude-fixture',
  start: '2026-11-01T00:00:00Z', end: '2026-11-08T00:00:00Z', generated: '2026-11-08T00:00:01Z' };

test('AI stays owner-only and idle through navigation, foreground, refresh and period changes', async t => {
  let result = { status: 'not_owner' };
  const calls = [];
  const f = await mount(async () => result, { manager: { requestFleetInsight: async (...args) => {
    calls.push(args.slice(0, 3)); return report;
  } } });
  t.after(f.close);
  for (const status of ['not_owner', 'signed_out', 'expired', 'unavailable']) {
    result = { status }; await f.refresh();
    assert.ok(!f.has(ai.request));
  }
  result = owner(); await f.refresh();
  await f.state('background'); await f.state('active'); await f.refresh();
  assert.ok(f.text().includes(ai.notice));
  assert.equal(f.props(ai.week).accessibilityState.selected, true);
  await f.press(ai.month);
  assert.equal(f.props(ai.month).accessibilityState.selected, true);
  assert.deepEqual(calls, []);
  await f.press(ai.request);
  assert.deepEqual(calls, [['fleet-one', 30, 0]]);
  assert.ok(f.text().includes(report.summary));
  assert.ok(f.text().some(line => line.includes(report.model)));
  assert.ok(f.text().includes(ai.caution));
  await f.press(ai.week);
  assert.ok(!f.text().includes(report.summary));
  await f.press(ai.request);
  await f.press(ai.dismiss);
  assert.ok(!f.text().includes(report.summary));
  assert.deepEqual(calls, [['fleet-one', 30, 0], ['fleet-one', 7, 0]]);
});

test('AI blocks double taps and discards responses after a fleet, focus or account change', async t => {
  for (const exit of ['account', 'background', 'fleet']) {
    let current = owner(), visible;
    const reply = Promise.withResolvers(), calls = [];
    const f = await mount(async () => current, { manager: { requestFleetInsight: (...args) => {
      calls.push(args[0]); visible = args[3]; return reply.promise;
    } } });
    t.after(f.close);
    const tap = f.props(ai.request).onPress;
    await act(async () => { tap(); tap(); });
    assert.deepEqual(calls, ['fleet-one']);
    assert.ok(visible());
    assert.ok(f.text().includes(ai.loading));
    assert.ok(f.props(ai.month).disabled);
    if (exit === 'account') await f.changeAccount();
    if (exit === 'background') { await f.state('background'); await f.state('active'); }
    if (exit === 'fleet') {
      current = owner('Other fleet'); current.data.fleet.id = 'other';
      await f.refresh();
    }
    assert.ok(!visible());
    await act(async () => { reply.resolve(report); tap(); });
    assert.ok(!f.text().includes(report.summary));
    assert.deepEqual(calls, ['fleet-one']);
    assert.ok(f.has(ai.request));
  }
});

test('AI explains pending, plan, sign-in and recovery states without polling or echoing errors', async t => {
  let answer, calls = 0;
  const f = await mount(async () => owner(), { manager: { requestFleetInsight: async () => { calls++; return answer; } } });
  t.after(f.close);
  for (const status of ['pending', 'paid', 'changed', 'unavailable']) {
    answer = { status, message: 'private provider detail' };
    await f.press(ai.request);
    assert.ok(f.text().includes(ai[status]));
    assert.ok(!f.text().includes(answer.message));
  }
  answer = { status: 'unavailable', retryAt: report.generated };
  await f.press(ai.request);
  assert.ok(f.text().includes(formatString(ai.retryAt, { time: new Date(report.generated).toLocaleString() })));
  assert.equal(calls, 5);
});

test('Settings keeps the sign-in draft across a temporary inactive state but clears the password in background', async t => {
  const f = await mount(async () => ({ status: 'signed_out' }), { page: 'settings', signedIn: false });
  t.after(f.close);
  const { emailAccessibility: email, passwordAccessibility: password } = strings.settings.cloud.signIn;
  assert.equal(f.props(email).keyboardType, 'email-address');
  assert.equal(f.props(email).autoComplete, 'username');
  assert.equal(f.props(password).autoComplete, 'current-password');
  assert.equal(f.props(password).secureTextEntry, true);
  for (const field of [email, password]) assert.equal(f.props(field).autoCorrect, false);
  await f.input(email, 'driver@example.test');
  await f.input(password, 'fixture-only');
  await f.state('inactive');
  await f.state('active');
  assert.equal(f.props(password).value, 'fixture-only');
  const lateEdit = f.props(password).onChangeText;
  await f.state('inactive');
  await f.state('background');
  await act(async () => lateEdit('delayed input'));
  await f.state('active');
  await act(async () => lateEdit('stale field after resume'));
  assert.equal(f.props(password).value, '');
  assert.equal(f.props(email).value, 'driver@example.test');
});

for (const outcome of ['success', 'denied', 'throws', 'deferred']) {
  test('Settings clears submitted passwords without changing sharing consent on sign-in ' + outcome, async t => {
    let signedIn = false;
    const calls = [], pending = Promise.withResolvers();
    const f = await mount(async () => ({ status: 'signed_out' }), { page: 'settings', manager: {
      getCloudState: async () => ({ readStatus: 'confirmed', signedIn, available: true, syncEnabled: false }),
      signInToCloud(email, password) {
        calls.push([email, password]);
        if (outcome === 'throws') throw new Error('fixture failure');
        if (outcome === 'deferred') return pending.promise;
        signedIn = outcome === 'success';
        return Promise.resolve({ ok: signedIn, message: 'fixture response' });
      },
      setCloudSyncEnabled() { assert.fail('signing in must not change sharing'); },
    } });
    t.after(f.close);
    const { signIn, sharing, unavailableTitle } = strings.settings.cloud;
    await f.input(signIn.emailAccessibility, 'driver@example.test');
    await f.input(signIn.passwordAccessibility, 'fixture-only');
    const field = () => f.props(signIn.passwordAccessibility);
    const initial = field();
    if (outcome === 'success') await act(async () => initial.onSubmitEditing());
    else await f.press(signIn.accessibility);
    assert.deepEqual(calls, [['driver@example.test', 'fixture-only']]);
    if (outcome === 'deferred') {
      assert.equal(field().value, '');
      assert.equal(field().editable, false);
      await act(async () => field().onChangeText('late input'));
      await act(async () => pending.reject(new Error('fixture timeout')));
    }
    if (outcome === 'success') {
      assert.equal(f.has(signIn.passwordAccessibility), false);
      assert.equal(f.props(sharing.title).value, false);
    } else {
      if (outcome !== 'denied') assert.equal(f.alerts.at(-1)?.[0], unavailableTitle);
      assert.equal(field().value, '');
      assert.equal(field().editable, true);
      await act(async () => {
        initial.onChangeText('late input after failure');
        initial.onSubmitEditing();
      });
      assert.equal(field().value, '');
      assert.equal(calls.length, 1);
    }
  });
}
