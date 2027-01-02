import assert from 'node:assert/strict';
import * as activity from '../lib/fleetActivity.ts';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { byProps, withProps } from './lib/render-queries.mjs';
import ts from 'typescript';
import { formatString, strings } from '../lib/strings.ts';
import { compareFleetTimes, managerPickupStops, pickupWaitMinutes } from '../lib/fleetPickupStops.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const copy = strings.operations;
const retryLabel = action => copy.retrySame + ' · ' + action;
const FLEET = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_FLEET = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DRIVER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PEER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const BREAK = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const INACTIVE = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const SHIFT = '11111111-1111-4111-8111-111111111111';
const TRUCK = '22222222-2222-4222-8222-222222222222';
const SECOND_TRUCK = '33333333-3333-4333-8333-333333333333';
const TRIP = '44444444-4444-4444-8444-444444444444';
const NOW = Date.parse('2026-12-11T10:00:00.000Z');
const stamp = minutes => new Date(NOW - minutes * 60000).toISOString();

function load(file, deps, globals) {
  const url = new URL(file, import.meta.url);
  const code = ts.transpileModule(readFileSync(url, 'utf8'), { fileName: url.pathname,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: key => {
    assert.ok(Object.hasOwn(deps, key), 'declared dependency: ' + key); return deps[key];
  }, ...globals });
  return exports;
}

function trip(overrides = {}) {
  return { id: TRIP, truck_id: TRUCK, driver_id: PEER, driver_name: 'Blair Example',
    origin: 'North depot', destination: 'South branch', started_at: stamp(20), ended_at: null,
    status: 'active', odometer_start: 15000, odometer_end: null,
    start_notes: 'Keys collected', end_notes: '', ...overrides };
}
function shift(overrides = {}) {
  return { id: SHIFT, driver_id: DRIVER, checked_in_at: stamp(40), availability: 'available',
    location_sharing: false, location_revision: 0, location: null, ...overrides };
}
function snapshot(mode = 'manager', overrides = {}) {
  return { version: 1, as_of: stamp(0), fleet: { id: FLEET, company_name: 'Fixture Fleet' },
    viewer: { role: mode, driver_id: mode === 'driver' ? DRIVER : null },
    trucks: [
      { id: TRUCK, unit_number: 'Truck 12', description: 'Moving truck', active: true, created_at: stamp(100) },
      { id: SECOND_TRUCK, unit_number: 'Van 3', description: '', active: true, created_at: stamp(100) },
    ],
    drivers: mode === 'driver' ? [{ id: DRIVER, name: 'Avery Example', active: true }] : [
      { id: DRIVER, name: 'Avery Example', active: true }, { id: PEER, name: 'Blair Example', active: true },
      { id: BREAK, name: 'Casey Example', active: true }, { id: INACTIVE, name: 'Devon Example', active: false },
    ],
    checkins: mode === 'driver' ? [] : [shift({ location_sharing: true, location_revision: 2,
      location: { latitude: 37.7, longitude: -122.4, accuracy_m: 8, observed_at: stamp(1) } }),
      shift({ id: '55555555-5555-4555-8555-555555555555', driver_id: PEER, availability: 'on_trip' }),
      shift({ id: '66666666-6666-4666-8666-666666666666', driver_id: BREAK, availability: 'break' })],
    active_trips: mode === 'driver' ? [] : [trip()],
    recent_trips: mode === 'driver' ? [] : [trip({ id: '77777777-7777-4777-8777-777777777777',
      truck_id: SECOND_TRUCK, status: 'checked_out', started_at: stamp(70), ended_at: stamp(50),
      origin: 'East branch', destination: 'West depot', end_notes: 'Truck parked; arrival not confirmed' })],
    fuel_entries: mode === 'driver' ? [] : [{ id: '88888888-8888-4888-8888-888888888888',
      truck_id: TRUCK, trip_id: TRIP, driver_id: PEER, recorded_at: stamp(10), quantity: null,
      unit: 'gallons', total_cost: 0, currency: 'USD', odometer: null, notes: 'Company fuel card' }],
    limits: { recent_trips: 100, fuel_entries: 100 }, ...overrides };
}
const ready = data => ({ status: 'ready', data: structuredClone(data) });
const receipt = command => ({ status: 'ready', data: {
  request_id: command.request_id, action: command.action, entity_id: SHIFT, replayed: false,
} });

function handoffBoard(role) {
  const board = snapshot();
  const [replacement, original] = board.checkins;
  Object.assign(original, { availability: 'break', relief_revision: 3,
    relief: { trip_id: TRIP, requested_at: stamp(10), acknowledged_at: stamp(8) } });
  board.handoffs = [{ id: randomUUID(), trip_id: TRIP, truck_id: TRUCK, from_driver_id: PEER, to_driver_id: DRIVER,
    from_name: 'Blair Example', to_name: 'Avery Example', assigned_at: stamp(6), accepted_at: null, completed_at: null }];
  if (role === 'manager') return board;
  const own = role === 'original' ? original : replacement;
  return snapshot('driver', { checkins: [own], active_trips: board.active_trips, handoffs: board.handoffs,
    viewer: { role: 'driver', driver_id: own.driver_id }, drivers: board.drivers.filter(row => row.id === own.driver_id) });
}

const handoffReceipt = command => ({ status: 'ready', data: {
  request_id: command.request_id, action: command.action, entity_id: command.trip_id, replayed: false,
} });

test('only acknowledged requests on supported boards can be assigned to a searched available shift', async t => {
  const data = handoffBoard('manager');
  const [candidate, original] = data.checkins;
  delete data.handoffs;
  const choose = formatString(copy.chooseReplacementLabel, { driver: 'Blair Example', unit: 'Truck 12' });
  const option = driver => formatString(copy.replacementShift, { driver, time: new Date(candidate.checked_in_at).toLocaleString() });
  const f = await mount({ read: async () => ready(data), write: async () => ({ status: 'rejected', reason: 'replacement_unavailable' }) });
  t.after(f.close);
  assert.ok(!f.has(choose), 'legacy snapshot');
  data.handoffs = []; original.relief.acknowledged_at = null;
  await f.press(copy.refresh); assert.ok(!f.has(choose), 'unacknowledged request');
  original.relief.acknowledged_at = stamp(8);
  await f.press(copy.refresh); await f.press(choose);
  assert.ok(f.has(option('Avery Example')));
  for (const name of ['Blair Example', 'Casey Example', 'Devon Example']) assert.ok(!f.has(option(name)), name);
  await f.input(copy.findReplacement, 'unlisted');
  assert.ok(f.text().includes(copy.noReplacement)); assert.ok(!f.has(option('Avery Example')));
  await f.input(copy.findReplacement, 'avery');
  await f.press(option('Avery Example'));
  assert.ok(f.alerts.at(-1)[1].includes('Truck 12')); assert.ok(f.alerts.at(-1)[1].includes('Avery Example'));
  assert.deepEqual(f.writes, []);
  await f.confirm(copy.assignRelief);
  const { command } = f.writes[0];
  assert.deepEqual(command, { mode: 'manager', action: 'assign_relief', expected_fleet_id: FLEET,
    checkin_id: original.id, trip_id: TRIP, relief_revision: 3, replacement_checkin_id: candidate.id,
    request_id: command.request_id });
  assert.equal(f.writes.length, 1); assert.ok(f.text().includes(copy.replacementUnavailable));
  assert.deepEqual([f.locationCalls, f.urls], [[], []]);
});

test('a replacement already assigned to another truck is excluded until that assignment closes', async t => {
  const data = handoffBoard('manager');
  const [candidate, , second] = data.checkins;
  const secondTrip = randomUUID();
  Object.assign(second, { relief_revision: 1, relief: { trip_id: secondTrip, requested_at: stamp(8), acknowledged_at: stamp(7) } });
  data.active_trips.push(trip({ id: secondTrip, truck_id: SECOND_TRUCK, driver_id: BREAK, driver_name: 'Casey Example' }));
  const choose = formatString(copy.chooseReplacementLabel, { driver: 'Casey Example', unit: 'Van 3' });
  const candidateLabel = formatString(copy.replacementShift, { driver: 'Avery Example', time: new Date(candidate.checked_in_at).toLocaleString() });
  const f = await mount({ read: async () => ready(data) }); t.after(f.close);
  assert.equal(f.stat(copy.available), '0');
  await f.press(choose);
  assert.ok(!f.has(candidateLabel)); assert.ok(f.text().includes(copy.noReplacement));
  data.handoffs = [];
  await f.press(copy.refresh); await f.press(choose);
  assert.equal(f.stat(copy.available), '1');
  assert.ok(f.has(candidateLabel)); assert.deepEqual(f.writes, []);
});

test('the owner can withdraw a confirmed assignment but cannot perform either driver confirmation', async t => {
  const data = handoffBoard('manager');
  const handoff = data.handoffs[0];
  handoff.accepted_at = stamp(2);
  const withdraw = formatString(copy.withdrawLabel, { unit: 'Truck 12' });
  const f = await mount({ read: async () => ready(data), write: async () => ({ status: 'rejected', reason: 'handoff_changed' }) });
  t.after(f.close);
  assert.ok(!f.has(copy.acceptHandoff)); assert.ok(!f.has(copy.completeHandoff)); assert.ok(!f.has(copy.declineHandoff));
  assert.ok(f.text().includes(formatString(copy.handoffAssigned, { driver: handoff.to_name })));
  await f.press(withdraw); await f.press(copy.refresh); await f.confirm(copy.withdrawHandoff);
  assert.deepEqual(f.writes, [], 'a prompt from an earlier snapshot is inert');
  await f.press(withdraw); await f.confirm(copy.withdrawHandoff);
  const { command } = f.writes[0];
  assert.deepEqual(command, { mode: 'manager', action: 'withdraw_handoff', expected_fleet_id: FLEET,
    checkin_id: data.checkins[1].id, trip_id: TRIP, handoff_id: handoff.id, request_id: command.request_id });
  assert.ok(f.text().includes(copy.handoffChanged));
});

test('the replacement can meet or decline and only the original driver can confirm the key exchange', async t => {
  const data = handoffBoard('replacement'), handoff = data.handoffs[0];
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
    if (command.action === 'accept_handoff') handoff.accepted_at = stamp(2);
    if (command.action === 'decline_handoff') data.handoffs = [];
    return handoffReceipt(command);
  } }); t.after(f.close);
  assert.ok(f.text().includes(copy.incomingHandoff)); assert.ok(f.text().includes(copy.assignmentEnds));
  assert.ok(f.text().includes(formatString(copy.meetDriver, { driver: handoff.from_name, unit: 'Truck 12' })));
  assert.ok(!f.has(copy.completeHandoff)); assert.ok(!f.has(copy.closeRelief));
  await f.press(copy.acceptHandoff); await f.changeAccount(); await f.confirm(copy.acceptHandoff);
  assert.deepEqual(f.writes, [], 'switching accounts invalidates the parked prompt');
  await f.press(copy.acceptHandoff); await f.confirm(copy.acceptHandoff);
  assert.ok(!f.has(copy.acceptHandoff)); assert.ok(!f.has(copy.completeHandoff));
  assert.ok(f.text().includes(copy.handoffNext));
  await f.press(copy.declineHandoff); assert.equal(f.writes.length, 1);
  await f.confirm(copy.declineHandoff);
  const [accepted, declined] = f.writes.map(row => row.command);
  const base = { mode: 'driver', expected_fleet_id: FLEET, checkin_id: SHIFT, trip_id: TRIP, handoff_id: handoff.id };
  assert.deepEqual(accepted, { ...base, action: 'accept_handoff', parked_confirmed: true, request_id: accepted.request_id });
  assert.deepEqual(declined, { ...base, action: 'decline_handoff', request_id: declined.request_id });
  assert.ok(!f.has(copy.declineHandoff)); assert.deepEqual(f.locationCalls, []);

  const outgoing = handoffBoard('original');
  const g = await mount({ mode: 'driver', read: async () => ready(outgoing), write: async command => handoffReceipt(command) }); t.after(g.close);
  assert.ok(!g.has(copy.acceptHandoff)); assert.ok(!g.has(copy.completeHandoff)); assert.ok(g.has(copy.closeRelief));
  assert.equal(g.props(copy.endTrip).disabled, true);
  outgoing.handoffs[0].accepted_at = stamp(2);
  await g.press(copy.refresh); await g.press(copy.completeHandoff);
  assert.deepEqual(g.writes, []); await g.confirm(copy.completeHandoff);
  assert.deepEqual(g.writes[0].command, { mode: 'driver', action: 'complete_handoff', expected_fleet_id: FLEET,
    checkin_id: outgoing.checkins[0].id, trip_id: TRIP, handoff_id: outgoing.handoffs[0].id,
    parked_confirmed: true, request_id: g.writes[0].command.request_id });
  assert.deepEqual(g.locationCalls, []);
});

test('each parked handoff retry needs a fresh confirmation and reuses the original request', async () => {
  for (const [role, label, detail] of [['replacement', copy.acceptHandoff, copy.acceptDetail],
    ['original', copy.completeHandoff, copy.completeDetail]]) {
    const data = handoffBoard(role);
    if (role === 'original') data.handoffs[0].accepted_at = stamp(2);
    const f = await mount({ mode: 'driver', read: async () => ready(data), write: async () => ({ status: 'uncertain' }) });
    try {
      await f.press(label); assert.ok(f.alerts.at(-1)[1].includes(detail)); await f.confirm(label);
      assert.ok(!f.has(retryLabel(label)));
      await f.press(copy.refresh); assert.equal(f.props(copy.checkOut).disabled, false);
      await f.press(retryLabel(label)); assert.equal(f.writes.length, 1);
      assert.equal(f.alerts.length, 2); assert.ok(f.alerts.at(-1)[1].includes(detail));
      await f.press(copy.refresh); await f.confirm(label); assert.equal(f.writes.length, 1);
      await f.press(retryLabel(label)); await f.confirm(label);
      assert.equal(f.writes.length, 2); assert.deepEqual(f.writes[0], f.writes[1]);
    } finally { await f.close(); }
  }
});

test('arrivals on a handoff-capable board carry the revision even when the same truck comes back', async t => {
  const data = snapshot('driver', { checkins: [shift({ availability: 'on_trip', relief_revision: 4, relief: null })],
    active_trips: [trip({ driver_id: DRIVER })], handoffs: [] });
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => handoffReceipt(command) });
  t.after(f.close);
  await f.press(copy.endTrip); await f.press(copy.requestPickup);
  assert.equal(f.writes[0].command.action, 'end_trip');
  assert.equal(f.writes[0].command.relief_revision, 4);
  assert.equal(f.writes[0].command.needs_pickup, true);
});

test('Activity preserves the completed handoff names and time even after the trip leaves recent history', async t => {
  const data = handoffBoard('manager'), completed = data.handoffs[0];
  Object.assign(completed, { accepted_at: stamp(3), completed_at: stamp(1) });
  data.drivers[0].name = 'Renamed driver';
  data.active_trips = []; data.recent_trips = []; data.checkins = [];
  const f = await mount({ read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.activity);
  assert.ok(f.text().includes(copy.handoffHistory));
  assert.ok(f.text().includes(formatString(copy.handoffRecord, { from: completed.from_name, unit: 'Truck 12', to: completed.to_name })));
  assert.ok(f.text().includes(formatString(copy.handoffTime, { time: new Date(completed.completed_at).toLocaleString() })));
  assert.ok(!f.has(copy.completeHandoff)); assert.deepEqual(f.writes, []);
});

test('synthetic walkthrough shares a single truck through Manager, Casey, Alex and Activity', async () => {
  const mock = load('./fixtures/fleet-preview-mocks.jsx', { react: React }, {
    structuredClone, Event, window: { dispatchEvent() {} },
  });
  mock.resetHandoffBoard();
  const visit = async (role, interact) => {
    mock.chooseViewer(role);
    const f = await mount({ mode: role === 'manager' ? 'manager' : 'driver', mock });
    try { await interact(f); } finally { await f.close(); }
  };
  await visit('manager', async f => {
    await f.press(formatString(copy.chooseReplacementLabel, { driver: 'Alex Morgan', unit: 'Truck 102' }));
    const candidate = f.text().find(value => value.startsWith('Casey Brooks · '));
    assert.ok(candidate);
    await f.press(candidate); await f.confirm(copy.assignRelief);
    assert.equal(mock.reliefProgress(), 'assigned');
  });
  await visit('replacement', async f => {
    await f.press(copy.acceptHandoff); await f.confirm(copy.acceptHandoff);
    assert.equal(mock.reliefProgress(), 'together');
    assert.equal(mock.handoffOperator(), 'Alex Morgan');
  });
  await visit('driver', async f => {
    await f.press(copy.completeHandoff); await f.confirm(copy.completeHandoff);
    assert.equal(mock.reliefProgress(), 'complete');
    assert.equal(mock.handoffOperator(), 'Casey Brooks');
    assert.ok(f.text().includes(copy.onBreak));
  });
  await visit('manager', async f => {
    await f.press(copy.activity);
    assert.ok(f.text().includes(formatString(copy.handoffRecord, { from: 'Alex Morgan', unit: 'Truck 102', to: 'Casey Brooks' })));
  });
});

async function mount({ mode = 'manager', expectedFleetId, mock, read = async m => ready(snapshot(m)),
  write = async command => receipt(command), location = {} } = {}) {
  const urls = [], routes = [], alerts = [], reads = [], writes = [], locationCalls = [];
  const listeners = new Set(), accounts = new Set(), intervals = new Map(), timeouts = new Map();
  let version = 0, now = NOW, props = { mode, expectedFleetId };
  class Clock extends Date {
    constructor(...args) { if (args.length) super(...args); else super(now); }
    static now() { return now; }
  }
  const timers = {
    setInterval(fn, delay) { const id = Symbol(); intervals.set(id, { fn, delay }); return id; },
    clearInterval(id) { intervals.delete(id); },
    setTimeout(fn, delay) { const id = Symbol(); timeouts.set(id, { fn, at: now + delay }); return id; },
    clearTimeout(id) { timeouts.delete(id); },
  };
  const app = { currentState: 'active', addEventListener(_event, cb) {
    listeners.add(cb); return { remove: () => listeners.delete(cb) };
  } };
  const rn = { AppState: app, Alert: { alert: (...args) => alerts.push(args) },
    Linking: { openURL: async url => { urls.push(url); } }, StyleSheet: { create: value => value } };
  for (const tag of ['ActivityIndicator', 'Text', 'TextInput', 'TouchableOpacity', 'View']) rn[tag] = tag;
  const cloud = {
    getFleetOperations: async selected => { reads.push({ mode: selected, account: version }); return read(selected); },
    writeFleetOperation: async (command, account) => {
      writes.push({ command: structuredClone(command), account }); return write(command, account);
    },
    createFleetOperationRequestId: randomUUID,
    getFleetAccountVersion: () => version,
    subscribeFleetAccount(cb) { accounts.add(cb); return () => accounts.delete(cb); },
  };
  const gps = {
    Accuracy: { Balanced: 'balanced' },
    requestForegroundPermissionsAsync: async () => { locationCalls.push('permission'); return { granted: true, status: 'granted' }; },
    getCurrentPositionAsync: async () => { locationCalls.push('point'); return {
      coords: { latitude: 37.8, longitude: -122.5, accuracy: 6 }, timestamp: now,
    }; },
    ...location,
  };
  const deps = {
    '../lib/fleetActivity': activity,
    react: React, 'react-native': rn,
    'expo-router': { useRouter: () => ({ push: path => routes.push(path) }),
      useFocusEffect: fn => React.useEffect(fn, [fn]) },
    'expo-location': gps,
    '../constants/theme': { colors: {} },
    '../lib/fleetPickupStops': { compareFleetTimes, managerPickupStops, pickupWaitMinutes },
    '../lib/cloudSync': cloud, '../lib/strings': { strings, formatString },
    './simulatorTrace': { SIMULATOR_TRACE: false },
  };
  const globals = { Date: Clock, ...timers };
  deps['../lib/fleetLocation'] = load('../lib/fleetLocation.ts', deps, globals);
  deps['../hooks/useFleetOperations'] = mock ?? load('../hooks/useFleetOperations.ts', deps, globals);
  const { FleetOperationsPanel } = load('../components/FleetOperationsPanel.tsx', deps, globals);
  const renderer = createRoot();
  const { container } = renderer;
  await act(async () => { renderer.render(React.createElement(FleetOperationsPanel, props)); });
  const controls = label => container.queryAll(withProps({ accessibilityLabel: label }));
  const control = label => byProps(container, { accessibilityLabel: label });
  return {
    reads, writes, urls, routes, alerts, locationCalls, cloud, gps,
    text: () => container.queryAll(node => node.type === 'Text').map(node => node.children.join('')),
    has: label => controls(label).length > 0,
    props: label => control(label).props,
    press: label => act(async () => { control(label).props.onPress(); }),
    pressAt: (label, index) => act(async () => { controls(label)[index].props.onPress(); }),
    input: (label, value) => act(async () => { control(label).props.onChangeText(value); }),
    invoke: callback => act(async () => { callback(); }),
    confirm: label => act(async () => {
      const button = alerts.at(-1)?.[2]?.find(item => item.text === label);
      assert.ok(button?.onPress, 'explicit confirmation: ' + label); button.onPress();
    }),
    stat: label => {
      const groups = container.queryAll(node => node.type === 'View' && node.props.accessible === true &&
        node.queryAll(child => child.type === 'Text').some(text => text.children.join('') === label));
      assert.equal(groups.length, 1); return groups[0].queryAll(node => node.type === 'Text')[0].children.join('');
    },
    changeMode: next => act(async () => {
      props = { ...props, mode: next }; renderer.render(React.createElement(FleetOperationsPanel, props));
    }),
    changeAccount: () => act(async () => { version++; accounts.forEach(cb => cb()); }),
    state: next => act(async () => { app.currentState = next; listeners.forEach(cb => cb(next)); }),
    advance: (milliseconds, { render = false } = {}) => act(async () => {
      now += milliseconds;
      for (const [id, timer] of timeouts) if (timer.at <= now) { timeouts.delete(id); timer.fn(); }
      if (render) for (const timer of intervals.values()) timer.fn();
    }),
    close: () => act(async () => { renderer.unmount(); }),
  };
}

test('dispatch updates are opt-in, manager only, and wait 30 seconds after each completed read', async t => {
  const pending = Promise.withResolvers();
  let calls = 0;
  const f = await mount({ read: async mode => ++calls === 2 ? pending.promise : ready(snapshot(mode)) });
  t.after(f.close);
  await f.advance(90000);
  assert.equal(f.reads.length, 1);
  await f.press(copy.startDispatch);
  assert.equal(f.reads.length, 2);
  assert.ok(f.text().includes('Fixture Fleet'), 'the current board stays visible during a dispatch check');
  await f.advance(90000);
  assert.equal(f.reads.length, 2, 'a slow check cannot overlap another check');
  await act(async () => { pending.resolve(ready(snapshot())); });
  await f.advance(29999);
  assert.equal(f.reads.length, 2);
  await f.advance(1);
  assert.equal(f.reads.length, 3);
  await f.press(copy.stopDispatch);
  await f.advance(60000);
  assert.equal(f.reads.length, 3);
  await f.changeMode('driver');
  assert.ok(!f.has(copy.startDispatch) && !f.has(copy.stopDispatch));
  await f.advance(60000);
  assert.deepEqual(f.reads.map(row => row.mode), ['manager', 'manager', 'manager', 'driver']);
  assert.deepEqual([f.writes, f.locationCalls, f.urls, f.alerts], [[], [], [], []]);
});

test('dispatch notices count unacknowledged requests across tabs and opening the queue never acknowledges them', async t => {
  const data = snapshot();
  const f = await mount({ read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.startDispatch);
  await f.press(copy.activity);
  assert.ok(!f.has(copy.reviewDispatch));
  const pickup = waitingShift();
  pickup.pickup.trip_id = randomUUID();
  data.checkins[0] = pickup;
  const parked = data.checkins[1];
  parked.availability = 'break';
  parked.relief_revision = 1;
  parked.relief = { trip_id: TRIP, requested_at: stamp(3), acknowledged_at: null };
  await f.advance(30000);
  const pickups = formatString(copy.dispatchPickups, { count: 1 });
  const relief = formatString(copy.dispatchRelief, { count: 1 });
  for (const label of [copy.dispatchTitle, pickups, relief]) assert.ok(f.text().includes(label), label);
  assert.ok(!f.text().includes(copy.pickupUnseen), 'the current tab stays open until review');
  await f.press(copy.reviewDispatch);
  assert.ok(f.text().includes(copy.pickupUnseen));
  pickup.pickup.acknowledged_at = stamp(1);
  await f.advance(30000);
  assert.ok(!f.text().includes(pickups) && f.text().includes(relief));
  parked.relief.acknowledged_at = stamp(0);
  await f.advance(30000);
  assert.ok(!f.text().includes(copy.dispatchTitle) && f.has(copy.reviewDispatch));
  assert.equal(f.stat(copy.waitingPickup), '1', 'an acknowledged rider is still waiting');
  const waiting = formatString(copy.dispatchWaiting, { count: 1 });
  await f.press(copy.activity);
  assert.ok(f.text().includes(waiting) && !f.text().includes(pickups));
  await f.press(copy.reviewDispatch);
  assert.ok(f.text().includes(copy.pickupNoMatch));
  data.checkins[0] = shift({ availability: 'break' });
  await f.advance(30000);
  assert.ok(!f.text().includes(waiting) && !f.has(copy.reviewDispatch));
  assert.deepEqual([f.writes, f.locationCalls, f.urls, f.alerts], [[], [], [], []]);
});

test('dispatch checks preserve manager drafts and never refresh or retry an unresolved write', async t => {
  const pending = Promise.withResolvers();
  const f = await mount({ write: () => pending.promise }); t.after(f.close);
  await f.press(copy.startDispatch);
  await f.press(copy.trucks);
  await f.press(copy.addTruck); await f.input(copy.unitNumber, 'Truck 19');
  await f.advance(60000);
  assert.equal(f.reads.length, 2);
  assert.equal(f.props(copy.unitNumber).value, 'Truck 19');
  await f.press(copy.cancel);
  await f.confirm(copy.discardDraft);
  await f.advance(29999);
  assert.equal(f.reads.length, 2);
  await f.advance(1);
  assert.equal(f.reads.length, 3);
  await f.press(copy.addTruck); await f.input(copy.unitNumber, 'Truck 19'); await f.press(copy.save);
  await f.advance(60000);
  assert.equal(f.reads.length, 3);
  await act(async () => { pending.resolve({ status: 'uncertain' }); });
  await f.advance(60000);
  assert.equal(f.reads.length, 3);
  assert.ok(!f.has(retryLabel(copy.addTruck)));
  await f.press(copy.refresh);
  assert.ok(f.has(retryLabel(copy.addTruck)));
  await f.advance(60000);
  assert.equal(f.reads.length, 4);
  assert.equal(f.writes.length, 1);
});

test('dispatch waits through a replacement search and confirmation, then resumes after the write', async t => {
  const data = handoffBoard('manager');
  data.handoffs = [];
  const choose = formatString(copy.chooseReplacementLabel, { driver: 'Blair Example', unit: 'Truck 12' });
  const candidate = formatString(copy.replacementShift, { driver: 'Avery Example',
    time: new Date(data.checkins[0].checked_in_at).toLocaleString() });
  const f = await mount({ read: async () => ready(data), write: async command => handoffReceipt(command) });
  t.after(f.close);
  await f.press(copy.startDispatch);
  await f.advance(29999);
  await f.press(choose);
  await f.input(copy.findReplacement, 'avery');
  await f.advance(60000, { render: true });
  assert.equal(f.reads.length, 2);
  assert.ok(f.text().includes(copy.dispatchPaused));
  assert.equal(f.props(copy.findReplacement).value, 'avery');
  await f.press(candidate);
  const previous = f.alerts.at(-1)[2].find(button => button.text === copy.assignRelief);
  await f.confirm(copy.cancel);
  assert.equal(f.props(copy.findReplacement).value, 'avery');
  await f.press(candidate);
  await f.invoke(previous.onPress);
  await f.advance(60000);
  assert.equal(f.reads.length, 2);
  assert.deepEqual(f.writes, []);
  await f.confirm(copy.assignRelief);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].command.action, 'assign_relief');
  assert.equal(f.writes[0].command.replacement_checkin_id, SHIFT);
  assert.ok(!f.has(copy.findReplacement));
  assert.equal(f.reads.length, 3);
  await f.advance(29999);
  assert.equal(f.reads.length, 3);
  await f.advance(1);
  assert.equal(f.reads.length, 4);
});

test('canceling the picker or leaving Overview releases the pause without assigning anyone', async t => {
  const data = handoffBoard('manager');
  data.handoffs = [];
  const choose = formatString(copy.chooseReplacementLabel, { driver: 'Blair Example', unit: 'Truck 12' });
  const f = await mount({ read: async () => ready(data) });
  t.after(f.close);
  await f.press(copy.startDispatch);
  for (const exit of [copy.cancel, copy.activity]) {
    const reads = f.reads.length;
    await f.press(choose);
    await f.advance(30000);
    assert.equal(f.reads.length, reads);
    await f.press(exit);
    assert.ok(!f.text().includes(copy.dispatchPaused));
    await f.advance(30000);
    assert.equal(f.reads.length, reads + 1);
    await f.press(copy.overview);
    assert.ok(f.has(choose));
  }
  assert.deepEqual(f.writes, []);
});

test('dispatch waits for withdrawal and resumes after cancel, native dismissal or confirmation', async t => {
  const data = handoffBoard('manager');
  const withdraw = formatString(copy.withdrawLabel, { unit: 'Truck 12' });
  const f = await mount({ read: async () => ready(data), write: async command => handoffReceipt(command) });
  t.after(f.close);
  await f.press(copy.startDispatch);
  for (const exit of ['cancel', 'dismiss', 'confirm']) {
    const reads = f.reads.length;
    await f.press(withdraw);
    await f.advance(60000);
    assert.equal(f.reads.length, reads);
    assert.deepEqual(f.writes, []);
    if (exit === 'dismiss') await f.invoke(f.alerts.at(-1)[3].onDismiss);
    else await f.confirm(exit === 'cancel' ? copy.cancel : copy.withdrawHandoff);
    assert.ok(!f.text().includes(copy.dispatchPaused));
    await f.advance(30000);
    assert.equal(f.reads.length, reads + (exit === 'confirm' ? 2 : 1));
  }
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].command.action, 'withdraw_handoff');
  assert.equal(f.writes[0].command.handoff_id, data.handoffs[0].id);
});

test('expired access, an account switch or backgrounding invalidate an open manager prompt', async () => {
  for (const exit of ['expired', 'account', 'background']) {
    const data = handoffBoard('manager');
    let expired = false;
    const f = await mount({ read: async () => expired ? { status: 'expired' } : ready(data) });
    try {
      await f.press(copy.startDispatch);
      await f.press(formatString(copy.withdrawLabel, { unit: 'Truck 12' }));
      if (exit === 'expired') {
        expired = true; await f.press(copy.refresh);
        assert.ok(f.text().includes(copy.expired));
        expired = false; await f.press(copy.refresh);
      } else if (exit === 'account') await f.changeAccount();
      else { await f.state('background'); await f.state('active'); }
      assert.ok(f.has(copy.startDispatch));
      await f.confirm(copy.withdrawHandoff);
      assert.deepEqual(f.writes, [], exit);
      const reads = f.reads.length;
      await f.advance(60000);
      assert.equal(f.reads.length, reads, exit);
      await f.press(copy.startDispatch);
      await f.advance(30000);
      assert.equal(f.reads.length, reads + 2, exit);
    } finally { await f.close(); }
  }
});

test('stopping, backgrounding or changing accounts discards an in-flight dispatch read and ends polling', async () => {
  for (const exit of ['stop', 'background', 'account']) {
    const pending = Promise.withResolvers();
    let calls = 0;
    const f = await mount({ read: async () => ++calls === 3 ? pending.promise : ready(snapshot()) });
    try {
      await f.press(copy.startDispatch); await f.advance(30000);
      assert.equal(f.reads.length, 3);
      if (exit === 'stop') {
        assert.ok(!f.props(copy.stopDispatch).disabled);
        await f.press(copy.stopDispatch);
      } else if (exit === 'account') await f.changeAccount();
      else {
        await f.state('background'); await f.advance(60000);
        assert.equal(f.reads.length, 3); assert.ok(!f.text().includes('Fixture Fleet'));
        await f.state('active');
      }
      await act(async () => { pending.resolve(ready(snapshot('manager', {
        fleet: { id: FLEET, company_name: 'Stale fleet' }, checkins: [waitingShift()], active_trips: [],
      }))); });
      assert.ok(f.text().includes('Fixture Fleet') && !f.text().includes('Stale fleet'), exit);
      assert.ok(f.has(copy.startDispatch) && !f.has(copy.reviewDispatch), exit);
      await f.advance(60000);
      assert.equal(f.reads.length, exit === 'stop' ? 3 : 4, exit);
    } finally { await f.close(); }
  }
});

test('a failed or cross-fleet dispatch check clears the board and requires a fresh opt-in after recovery', async () => {
  for (const failure of [{ status: 'unavailable' }, ready(snapshot('manager', {
    fleet: { id: OTHER_FLEET, company_name: 'Unexpected fleet' },
  }))]) {
    const board = ready(snapshot('manager', { checkins: [waitingShift()], active_trips: [] }));
    let result = board;
    const f = await mount({ expectedFleetId: FLEET, read: async () => result });
    try {
      await f.press(copy.startDispatch);
      assert.ok(f.has(copy.reviewDispatch));
      result = failure; await f.advance(30000);
      assert.ok(!f.has(copy.reviewDispatch) && !f.has(copy.trucks));
      assert.ok(!f.text().includes('Fixture Fleet') && !f.text().includes('Unexpected fleet'));
      assert.equal(f.text().includes(copy.dispatchStopped), failure.status === 'unavailable');
      result = board; await f.advance(60000);
      assert.equal(f.reads.length, 3);
      await f.press(failure.status === 'unavailable' ? strings.home.recoveryError.retry : copy.refresh);
      await f.advance(60000);
      assert.ok(!f.text().includes(copy.dispatchStopped));
      assert.ok(f.has(copy.startDispatch));
      assert.equal(f.reads.length, 4);
    } finally { await f.close(); }
  }
});

test('manager work board renders checked-in states, people, truck routes and fuel without inventing a safety status', async t => {
  const f = await mount(); t.after(f.close);
  assert.equal(f.stat(copy.checkedIn), '3'); assert.equal(f.stat(copy.available), '1');
  assert.equal(f.stat(copy.onBreak), '1'); assert.equal(f.stat(copy.activeTrucks), '1');
  assert.ok(f.text().includes(copy.statusNote));
  assert.ok(f.text().includes('North depot → South branch'));
  assert.equal(f.urls.length, 0, 'location is not sent to Maps while merely displaying the board');
  await f.press(copy.people);
  for (const text of ['Avery Example', 'Blair Example', 'Casey Example', 'Devon Example', copy.available,
    copy.onTrip, copy.onBreak, copy.rosterInactive]) assert.ok(f.text().includes(text), text);
  assert.ok(f.has(copy.openMap)); assert.equal(f.urls.length, 0);
  await f.press(copy.trucks);
  assert.ok(f.text().includes('Truck 12')); assert.ok(f.text().includes('Van 3'));
  assert.ok(f.text().includes('East branch → West depot')); assert.ok(f.text().includes(copy.checkedOutTrip));
  await f.press(copy.addTruck); await f.input(copy.unitNumber, '  Truck 19  ');
  await f.input(copy.description, '  Box truck  '); await f.press(copy.save);
  assert.equal(f.writes.length, 1);
  assert.deepEqual({ ...f.writes[0].command, request_id: 'request' }, {
    mode: 'manager', action: 'register_truck', unit_number: 'Truck 19', description: 'Box truck',
    expected_fleet_id: FLEET, request_id: 'request',
  });
  await f.press(copy.activity);
  for (const text of [copy.historyLimit, copy.fuel, copy.notRecorded, '$0.00 USD', 'Company fuel card',
    'Keys collected', 'Truck parked; arrival not confirmed']) assert.ok(f.text().includes(text), text);
});

const rosterLabel = (label, count) => formatString(copy.rosterCount, { label, count });

test('People matches recorded names and current units only, keeping driver snapshots out', () => {
  const data = snapshot();
  data.drivers[0].name = 'José   Cruz';
  data.drivers[2].name = null;
  const roster = activity.managerRoster(data);
  const matches = query => activity.rosterGroups(roster, query).allDrivers.map(row => row.driver.id);
  assert.deepEqual(matches('  JOSE\u0301  cruz '), [DRIVER]);
  assert.deepEqual(matches(' truck  12 '), [PEER]);
  assert.deepEqual(matches('  '), [DRIVER, PEER, BREAK, INACTIVE]);
  for (const value of ['Van 3', 'North depot', 'Company fuel card', '37.7', DRIVER]) assert.deepEqual(matches(value), []);
  assert.deepEqual(activity.managerRoster(snapshot('driver', { checkins: [shift()] })), []);
});

test('People excludes inactive, driving, waiting and assigned drivers from availability', () => {
  const data = handoffBoard('manager');
  const available = () => activity.rosterGroups(activity.managerRoster(data), '').available.map(row => row.driver.id);
  assert.deepEqual(available(), []);
  data.handoffs[0].accepted_at = stamp(2);
  assert.deepEqual(available(), []);
  data.handoffs[0].completed_at = stamp(1);
  assert.deepEqual(available(), [DRIVER]);
  data.checkins[0].pickup = { destination: 'Dock', requested_at: stamp(1) };
  data.checkins[1].availability = 'available';
  data.checkins.push(shift({ id: randomUUID(), driver_id: INACTIVE }));
  assert.deepEqual(available(), []);
  delete data.checkins[1].relief;
  assert.deepEqual(available(), [], 'the active trip still occupies its driver');
});

test('People filters and counts the same drivers as Overview and keeps Maps behind an explicit tap', async t => {
  const f = await mount(); t.after(f.close);
  const checked = rosterLabel(copy.checkedIn, f.stat(copy.checkedIn));
  const available = rosterLabel(copy.available, f.stat(copy.available));
  await f.press(copy.people);
  assert.ok(f.props(rosterLabel(copy.allDrivers, 4)).accessibilityState.selected);
  await f.press(checked);
  assert.ok(!f.text().includes('Devon Example'));
  for (const name of ['Avery Example', 'Blair Example', 'Casey Example']) assert.ok(f.text().includes(name));
  await f.press(available);
  assert.ok(f.text().includes('Avery Example') && f.has(copy.openMap));
  assert.ok(!f.text().includes('Blair Example') && !f.text().includes('Casey Example'));
  await f.input(copy.searchPeople, '  tRuCk 12  ');
  assert.ok(f.text().includes(copy.noPeopleMatch) && !f.has(copy.openMap));
  assert.ok(!f.text().includes(copy.noPeople));
  await f.press(rosterLabel(copy.checkedIn, 1));
  assert.ok(f.text().includes('Blair Example') && f.text().includes('North depot → South branch'));
  await f.press(copy.clearUnit);
  assert.equal(f.props(copy.searchPeople).value, '');
  assert.ok(f.props(checked).accessibilityState.selected);
  assert.equal(f.reads.length, 1);
  assert.deepEqual([f.writes, f.locationCalls, f.urls, f.alerts], [[], [], [], []]);
});

test('People keeps its filter across dispatch reads and drops a driver as soon as a handoff is offered', async t => {
  const data = handoffBoard('manager');
  const [offer] = data.handoffs;
  data.handoffs = [];
  const f = await mount({ read: async () => ready(data) }); t.after(f.close);
  assert.equal(f.stat(copy.onBreak), '1', 'a relief request is distinct from an ordinary break');
  await f.press(copy.startDispatch);
  await f.press(copy.people);
  await f.input(copy.searchPeople, 'Avery');
  await f.press(rosterLabel(copy.available, 1));
  assert.ok(f.has(copy.openMap));
  data.handoffs.push(offer);
  await f.advance(30000);
  assert.equal(f.reads.length, 3);
  assert.equal(f.props(copy.searchPeople).value, 'Avery');
  assert.ok(f.props(rosterLabel(copy.available, 0)).accessibilityState.selected);
  assert.ok(f.text().includes(copy.noPeopleMatch) && !f.has(copy.openMap));
  await f.press(rosterLabel(copy.checkedIn, 1));
  assert.ok(f.text().includes(copy.incomingHandoff));
  assert.deepEqual([f.writes, f.locationCalls, f.urls], [[], [], []]);
});

test('People discards filters on tab and account changes and never shows them to a driver', async t => {
  const f = await mount(); t.after(f.close);
  await f.press(copy.people);
  for (const leave of [async () => { await f.press(copy.trucks); await f.press(copy.people); }, f.changeAccount]) {
    await f.input(copy.searchPeople, 'Avery');
    await f.press(rosterLabel(copy.available, 1));
    await leave();
    assert.equal(f.props(copy.searchPeople).value, '');
    assert.ok(f.props(rosterLabel(copy.allDrivers, 4)).accessibilityState.selected);
  }
  await f.changeMode('driver');
  assert.ok(!f.has(copy.people) && !f.has(copy.searchPeople) && !f.has(copy.openMap));
  assert.deepEqual([f.writes, f.locationCalls, f.urls], [[], [], []]);
});

test('Activity searches the displayed truck number across movements, fuel and completed handoffs without a network call', async t => {
  const data = handoffBoard('manager');
  Object.assign(data.handoffs[0], { accepted_at: stamp(3), completed_at: stamp(1) });
  const f = await mount({ read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.activity);
  const transfer = formatString(copy.handoffRecord, { from: 'Blair Example', unit: 'Truck 12', to: 'Avery Example' });
  const all = f.text();
  assert.ok(all.includes(transfer));
  await f.input(copy.searchUnit, '  vAn 3  ');
  assert.ok(f.text().includes('East branch → West depot'));
  for (const text of [copy.handoffHistory, 'Truck 12', 'Company fuel card', 'North depot → South branch', copy.noFuel]) {
    assert.ok(!f.text().includes(text), text);
  }
  await f.input(copy.searchUnit, '12');
  for (const text of [transfer, 'North depot → South branch', 'Company fuel card']) assert.ok(f.text().includes(text), text);
  assert.ok(!f.text().includes('Van 3'));
  await f.input(copy.searchUnit, 'Company fuel card');
  assert.ok(f.text().includes(copy.noUnitActivity), 'do not search notes or suggest the board is empty');
  assert.ok(!f.text().includes(copy.noTrips) && !f.text().includes(copy.noFuel));
  await f.press(copy.clearUnit);
  assert.deepEqual(f.text(), all);
  assert.equal(f.reads.length, 1);
  assert.deepEqual([f.writes, f.locationCalls, f.urls], [[], [], []]);
});

test('Activity includes both exact limits and excludes records one microsecond outside', () => {
  const data = snapshot('manager', { as_of: '2026-12-11T10:00:00.1234Z' });
  const before = '2026-12-10T10:00:00.123399Z';
  const start = '2026-12-10T02:00:00.123400-08:00';
  const after = '2026-12-11T10:00:00.123401Z';
  data.fuel_entries = [before, start, data.as_of, after].map(recorded_at =>
    ({ ...data.fuel_entries[0], id: randomUUID(), recorded_at, quantity: 1 }));
  data.recent_trips[0].ended_at = before;
  data.handoffs = [{ completed_at: after, truck_id: TRUCK }];
  const day = activity.fleetActivity(data, '', 'rangeDay');
  assert.deepEqual(day.fuel.map(row => row.recorded_at), [start, data.as_of]);
  assert.equal(day.totals.gallons, 2);
  assert.deepEqual(day.trips, data.active_trips);
  assert.deepEqual(day.history, []);
  assert.equal(activity.fleetActivity(data, '', 'rangeAll').fuel.length, 4);
});

test('Activity filters by board time and truck, counting only confirmed arrivals and recorded fuel', async t => {
  const data = handoffBoard('manager');
  const day = 1440;
  const base = data.fuel_entries[0];
  Object.assign(data.handoffs[0], { assigned_at: stamp(3 * day), accepted_at: stamp(2 * day), completed_at: stamp(day + 1) });
  Object.assign(data.active_trips[0], { started_at: stamp(4 * day) });
  data.recent_trips.push(trip({ id: randomUUID(), status: 'completed', started_at: stamp(2 * day),
    ended_at: stamp(day), destination: 'Overnight delivery' }));
  data.fuel_entries.push(
    { ...base, id: randomUUID(), recorded_at: stamp(day), quantity: 0.1, total_cost: 10.50 },
    { ...base, id: randomUUID(), quantity: 0.2, total_cost: null },
    { ...base, id: randomUUID(), unit: 'liters', quantity: 4.75, total_cost: 1.35 },
    { ...base, id: randomUUID(), recorded_at: stamp(day + 1), quantity: 10, total_cost: 76, notes: 'Older fuel' },
    { ...base, id: randomUUID(), recorded_at: stamp(7 * day + 1), quantity: 15, notes: 'Last month' },
    { ...base, id: randomUUID(), recorded_at: stamp(31 * day), quantity: 7, notes: 'Outside month' },
    { ...base, id: randomUUID(), truck_id: SECOND_TRUCK, trip_id: null, quantity: 20, notes: 'Van only' },
  );
  const f = await mount({ read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.activity);
  await f.press(copy.rangeDay);
  assert.ok(f.text().includes(copy.checkedOutTrip));
  assert.ok(f.text().includes('North depot → Overnight delivery'));
  assert.ok(f.text().includes('North depot → South branch'), 'open trip started earlier');
  assert.ok(!f.text().includes(copy.handoffHistory));
  assert.ok(f.text().includes(formatString(copy.activityTotals, { arrivals: 1, stops: 5 })));
  await f.input(copy.searchUnit, '12');
  const rows = f.text();
  for (const label of ['0.3 Gallons', '4.75 Liters', '$11.85 USD',
    formatString(copy.activityTotals, { arrivals: 1, stops: 4 }),
    formatString(copy.amountCoverage, { count: 3, total: 4 }),
    formatString(copy.costCoverage, { count: 3, total: 4 })]) assert.ok(rows.includes(label), label);
  for (const label of ['Van only', 'Older fuel', 'Last month', 'Outside month']) assert.ok(!rows.includes(label), label);
  await f.press(copy.rangeWeek);
  assert.ok(f.text().includes(copy.handoffHistory));
  assert.ok(f.text().includes('Older fuel'));
  assert.ok(!f.text().includes('Last month'));
  await f.press(copy.rangeMonth);
  assert.ok(f.text().includes('Last month'));
  assert.ok(!f.text().includes('Outside month'));
  await f.press(copy.rangeAll);
  assert.ok(f.text().includes('Outside month'));
  assert.equal(f.reads.length, 1);
  assert.deepEqual([f.writes, f.locationCalls, f.urls], [[], [], []]);
});

test('Activity never substitutes zero for missing amounts or costs and resets the range on account change', async t => {
  const data = snapshot('manager', { active_trips: [], recent_trips: [] });
  Object.assign(data.fuel_entries[0], { recorded_at: stamp(1500), total_cost: null });
  const f = await mount({ read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.activity);
  assert.ok(f.text().includes(formatString(copy.amountCoverage, { count: 0, total: 1 })));
  assert.ok(f.text().includes(formatString(copy.costCoverage, { count: 0, total: 1 })));
  assert.ok(!f.text().some(line => /0 (Gallons|Liters)|\$0.00 USD/.test(line)));
  await f.press(copy.rangeDay);
  assert.ok(f.text().includes(copy.noPeriodActivity));
  assert.ok(!f.text().includes(copy.noFuel));
  await f.changeAccount();
  assert.equal(f.props(copy.rangeAll).accessibilityState.selected, true);
  assert.ok(f.text().includes('Company fuel card'));
});

test('draft survives a repeated tab, fuel action or arrival action, including validation feedback', async t => {
  const data = snapshot('driver', { checkins: [shift({ availability: 'on_trip' })], active_trips: [trip({ driver_id: DRIVER })] });
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.addFuel); await f.press('Van 3'); await f.press(copy.liters);
  await f.input(copy.quantity, '10001'); await f.input(copy.notes, 'Keep this note');
  await f.press(copy.save);
  await f.press(copy.overview); await f.press(copy.addFuel);
  assert.equal(f.props(copy.notes).value, 'Keep this note');
  assert.equal(f.props(copy.quantity).value, '10001');
  assert.equal(f.props(copy.liters).accessibilityState.selected, true);
  assert.equal(f.props('Van 3').accessibilityState.selected, true);
  assert.ok(f.text().includes(copy.quantity + ' ≤ ' + (10000).toLocaleString()));
  assert.deepEqual(f.alerts, []);
  await f.press(copy.endTrip); await f.confirm(copy.keepEditing);
  assert.equal(f.props(copy.notes).value, 'Keep this note');
  await f.press(copy.endTrip); await f.confirm(copy.discardDraft);
  assert.ok(!f.has(copy.quantity));
  await f.input(copy.odometerEnd, '15022'); await f.press(copy.endTrip);
  assert.equal(f.props(copy.odometerEnd).value, '15022');
  assert.equal(f.reads.length, 1); assert.deepEqual(f.writes, []);
});

test('draft navigation requires a decision and a dismissed prompt cannot discard a later edit', async t => {
  const f = await mount(); t.after(f.close);
  await f.press(copy.trucks); await f.press(copy.addTruck);
  await f.input(copy.unitNumber, 'Unit 9'); await f.press(copy.addTruck); await f.press(copy.trucks);
  assert.equal(f.props(copy.unitNumber).value, 'Unit 9');
  await f.press(copy.people); await f.press(copy.people);
  assert.equal(f.alerts.length, 1); assert.equal(f.alerts[0][0], copy.discardDraftTitle);
  const stale = f.alerts[0][2].find(option => option.text === copy.discardDraft).onPress;
  await f.invoke(f.alerts[0][3].onDismiss);
  await f.input(copy.description, 'New truck'); await f.invoke(stale);
  assert.equal(f.props(copy.description).value, 'New truck');
  await f.press(copy.refresh); await f.confirm(copy.keepEditing);
  assert.equal(f.reads.length, 1); assert.equal(f.props(copy.unitNumber).value, 'Unit 9');
  await f.press(copy.people); await f.confirm(copy.discardDraft);
  assert.equal(f.props(copy.people).accessibilityState.selected, true);
  await f.press(copy.trucks); await f.press(copy.addTruck);
  assert.equal(f.props(copy.unitNumber).value, '');
  await f.input(copy.unitNumber, 'Unit 30'); await f.press(copy.refresh); await f.confirm(copy.discardDraft);
  assert.equal(f.reads.length, 2); assert.ok(!f.has(copy.unitNumber)); assert.deepEqual(f.writes, []);
});

test('draft changes reject callbacks from an earlier form on the same board', async t => {
  const data = snapshot('driver', { checkins: [shift()] });
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.addFuel); await f.press('Truck 12'); await f.input(copy.quantity, '7.25');
  const staleSave = f.props(copy.save).onPress;
  const staleUnit = f.props(copy.liters).onPress;
  const staleNote = f.props(copy.notes).onChangeText;
  const staleCancel = f.props(copy.cancel).onPress;
  await f.press(copy.startTrip); await f.confirm(copy.discardDraft);
  await f.press('Van 3'); await f.input(copy.notes, 'New note');
  await f.invoke(() => { staleNote('Old note'); staleUnit(); staleCancel(); staleSave(); });
  assert.equal(f.props(copy.notes).value, 'New note');
  assert.equal(f.alerts.length, 1); assert.deepEqual(f.writes, []);
  await f.input(copy.origin, 'South'); await f.input(copy.destination, 'North'); await f.press(copy.save);
  assert.equal(f.writes.length, 1); assert.equal(f.writes[0].command.action, 'start_trip');
  assert.equal(f.writes[0].command.truck_id, SECOND_TRUCK);
  assert.equal(f.writes[0].command.notes, 'New note');
});

test('draft exits invalidate old decisions after a context change and never persist work in another shift', async () => {
  for (const change of ['account', 'background', 'mode']) {
    const f = await mount({ mode: 'driver', read: async m => ready(snapshot(m, { checkins: [shift()] })) });
    try {
      await f.press(copy.addFuel); await f.press('Truck 12'); await f.input(copy.notes, 'Previous note');
      await f.press(copy.activity);
      if (change === 'account') await f.changeAccount();
      if (change === 'mode') await f.changeMode('manager');
      if (change === 'background') { await f.state('background'); await f.state('active'); }
      await f.confirm(copy.discardDraft);
      assert.equal(f.props(copy.overview).accessibilityState.selected, true);
      assert.ok(!f.has(copy.notes));
      if (change !== 'mode') { await f.press(copy.addFuel); assert.equal(f.props(copy.notes).value, ''); }
      assert.deepEqual(f.writes, []);
    } finally { await f.close(); }
  }
});

test('drafts distinguish a second truck from another tap on the selected truck', async t => {
  const data = snapshot('driver', { checkins: [shift()] });
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.trucks); await f.pressAt(copy.startTrip, 0);
  await f.input(copy.origin, 'North'); await f.pressAt(copy.startTrip, 0);
  assert.deepEqual(f.alerts, []);
  assert.equal(f.props(copy.origin).value, 'North');
  await f.pressAt(copy.startTrip, 1); await f.confirm(copy.keepEditing);
  assert.equal(f.props('Truck 12').accessibilityState.selected, true);
  assert.equal(f.props(copy.origin).value, 'North');
  await f.pressAt(copy.startTrip, 1); await f.confirm(copy.discardDraft);
  assert.equal(f.props('Van 3').accessibilityState.selected, true);
  assert.equal(f.props(copy.origin).value, '');
  await f.press(copy.overview); assert.equal(f.alerts.length, 2, 'the untouched form needs no extra prompt');
  assert.deepEqual(f.writes, []);
});

test('keeping a draft prevents the pending shift, Maps or location action and any later replay', async t => {
  const data = snapshot('driver', { checkins: [snapshot().checkins[0]] });
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.addFuel); await f.press(copy.liters);
  for (const action of [copy.takeBreak, copy.openMap, copy.updateLocation]) {
    await f.press(action);
    const confirm = f.alerts.at(-1)[2].find(item => item.text === action);
    assert.ok(confirm);
    await f.confirm(copy.keepEditing);
    await f.invoke(confirm.onPress);
  }
  assert.equal(f.props(copy.liters).accessibilityState.selected, true);
  assert.equal(f.reads.length, 1);
  assert.deepEqual([f.writes, f.locationCalls, f.urls], [[], [], []]);
  await f.press(copy.takeBreak); await f.confirm(copy.takeBreak);
  assert.deepEqual(f.writes.map(entry => entry.command.action), ['set_availability']);
  assert.ok(!f.has(copy.quantity));
});

test('draft guards never delay removal of a shared location or checkout', async t => {
  const data = snapshot('driver', { checkins: [shift({ location_sharing: true })] });
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.addFuel); await f.input(copy.notes, 'Unfinished');
  await f.press(copy.stopLocation); assert.deepEqual(f.alerts, []);
  await f.press(copy.startTrip); await f.input(copy.origin, 'South');
  await f.press(copy.checkOut); await f.confirm(copy.checkOut);
  assert.equal(f.alerts.length, 1);
  assert.deepEqual(f.writes.map(row => row.command.action), ['set_location_sharing', 'check_out']);
});

test('parked trip form reuses distinct recent stops, keeps fields editable and never auto-submits', async t => {
  const data = snapshot('driver', { checkins: [shift()], recent_trips: [
    trip({ status: 'completed', ended_at: stamp(1), origin: 'North 1', destination: 'South branch' }),
    trip({ id: randomUUID(), status: 'completed', ended_at: stamp(2), origin: ' SOUTH   branch ', destination: 'North 2' }),
    trip({ id: randomUUID(), status: 'checked_out', ended_at: stamp(3), destination: 'Unconfirmed' }),
  ] });
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.startTrip); await f.press('Truck 12');
  const choose = (field, stop) => formatString(copy.useStop, { field, stop });
  await f.press(copy.recentOrigins);
  assert.ok(f.has(choose(copy.origin, 'North 1')));
  assert.ok(f.has(choose(copy.origin, 'North 2')));
  assert.ok(!f.has(choose(copy.origin, 'SOUTH   branch')));
  assert.ok(!f.has(choose(copy.origin, 'Unconfirmed')));
  const oldButton = f.props(choose(copy.origin, 'North 1')).onPress;
  await f.press(choose(copy.origin, 'South branch'));
  assert.equal(f.props(copy.origin).value, 'South branch');
  assert.equal(f.props(copy.destination).value, '');
  await f.press(copy.recentDestinations);
  await f.press(choose(copy.destination, 'North 1'));
  const type = f.props(copy.destination).onChangeText;
  await f.invoke(() => { type('North 1 · gate'); type('North 1 · gate 2'); });
  await f.invoke(oldButton);
  assert.equal(f.props(copy.origin).value, 'South branch');
  assert.equal(f.props(copy.destination).value, 'North 1 · gate 2');
  assert.equal(f.reads.length, 1);
  assert.deepEqual([f.writes, f.locationCalls, f.urls], [[], [], []]);
  await f.press(copy.save);
  assert.equal(f.writes[0].command.origin, 'South branch');
  assert.equal(f.writes[0].command.destination, 'North 1 · gate 2');
});

test('fuel uses its own recorder and the exact trip on that truck, even after a driver change', async t => {
  const data = snapshot();
  data.fuel_entries[0].driver_id = DRIVER;
  data.recent_trips.push(trip({ id: randomUUID(), status: 'completed', ended_at: stamp(20),
    started_at: stamp(80), origin: 'Other yard', destination: 'Different route' }));
  const f = await mount({ read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.activity);
  const fuel = () => f.text().slice(f.text().indexOf(copy.fuel));
  const author = formatString(copy.fuelBy, { driver: 'Avery Example' });
  assert.ok(fuel().includes(author));
  assert.ok(fuel().includes('North depot → South branch'));
  assert.ok(!fuel().includes('Other yard → Different route'));
  assert.ok(!fuel().some(line => line.includes('Blair Example')));
  data.fuel_entries[0].trip_id = data.recent_trips[1].id;
  await f.press(copy.refresh);
  assert.ok(fuel().includes('Other yard → Different route'));
  data.drivers = data.drivers.filter(row => row.id !== DRIVER);
  for (const tripId of [null, randomUUID(), data.recent_trips[0].id]) {
    data.fuel_entries[0].trip_id = tripId;
    await f.press(copy.refresh);
    assert.ok(!fuel().some(line => line.includes('→') || line.includes('Example') || line.includes(DRIVER)));
    assert.ok(fuel().includes('Company fuel card'));
  }
});

test('a driver can find a fuel-only unit without disclosing another driver or keeping the search after leaving Activity', async t => {
  const data = snapshot('driver', { fuel_entries: [{ ...snapshot().fuel_entries[0], driver_id: DRIVER, trip_id: null }] });
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.activity);
  await f.input(copy.searchUnit, '12');
  assert.ok(f.text().includes('Company fuel card'));
  assert.ok(!f.text().includes(copy.noUnitActivity));
  assert.ok(!f.text().includes(formatString(copy.activityTotals, { arrivals: 0, stops: 1 })));
  assert.ok(!f.text().some(line => line.includes('Example')));
  await f.press(copy.trucks);
  await f.press(copy.activity);
  assert.equal(f.props(copy.searchUnit).value, '');
  await f.input(copy.searchUnit, '12');
  await f.changeAccount();
  assert.equal(f.props(copy.searchUnit).value, '');
  await f.input(copy.searchUnit, '12');
  await f.state('background'); assert.ok(!f.has(copy.searchUnit));
  await f.state('active'); assert.equal(f.props(copy.searchUnit).value, '');
});

test('Activity filters fresh dispatch data without pausing request checks or losing the search', async t => {
  const data = snapshot();
  const f = await mount({ read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.startDispatch);
  await f.press(copy.activity);
  await f.input(copy.searchUnit, '12');
  await f.press(copy.rangeDay);
  assert.ok(f.text().includes(formatString(copy.activityTotals, { arrivals: 0, stops: 1 })));
  data.as_of = stamp(-1440);
  data.active_trips[0].destination = 'Revised stop';
  await f.advance(30000);
  assert.equal(f.reads.length, 3);
  assert.equal(f.props(copy.searchUnit).value, '12');
  assert.ok(f.text().includes('North depot → Revised stop'));
  assert.equal(f.props(copy.rangeDay).accessibilityState.selected, true);
  assert.ok(f.text().includes(formatString(copy.activityTotals, { arrivals: 0, stops: 0 })));
  assert.ok(!f.text().includes('Van 3'));
  assert.deepEqual(f.writes, []);
});

test('empty and inactive fleets never open a trip or fuel form with no choices', async t => {
  const data = snapshot('driver', { checkins: [shift()], trucks: [] });
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  for (const empty of [true, false]) {
    if (!empty) {
      data.trucks = snapshot().trucks.map(truck => ({ ...truck, active: false }));
      await f.press(copy.refresh);
    }
    assert.equal(f.text().filter(line => line === copy.noTrucks).length, empty ? 1 : 0);
    if (!empty) assert.equal(f.stat(copy.truckInactive), '2');
    for (const action of [copy.startTrip, copy.addFuel]) {
      assert.equal(f.props(action).disabled, true);
      await f.invoke(f.props(action).onPress);
      assert.ok(!f.has(copy.save));
    }
    assert.equal(f.props(copy.checkOut).disabled, false);
  }
  assert.deepEqual(f.writes, []);
});

test('a truck held for relief stays fuel-eligible while only a free truck can start a trip', async t => {
  const data = handoffBoard('replacement');
  data.trucks[1].active = false;
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  assert.equal(f.props(copy.startTrip).disabled, true);
  assert.equal(f.props(copy.addFuel).disabled, false);
  assert.equal(f.stat(copy.truckReady), '0');
  assert.ok(f.has(copy.acceptHandoff));
  await f.press(copy.addFuel);
  assert.ok(f.has('Truck 12')); assert.ok(!f.has('Van 3'));
  await f.press('Truck 12'); await f.press(copy.save);
  assert.equal(f.writes[0].command.truck_id, TRUCK);
  assert.equal(f.writes[0].command.trip_id, null);

  data.trucks[1].active = true;
  await f.press(copy.refresh);
  assert.equal(f.props(copy.startTrip).disabled, false);
  assert.ok(!f.text().includes(copy.truckReady));
  await f.press(copy.startTrip);
  assert.ok(!f.has('Truck 12')); assert.ok(f.has('Van 3'));
  await f.press(copy.trucks);
  await f.press(copy.startTrip);
  assert.equal(f.props('Van 3').accessibilityState.selected, true);
  assert.ok(!f.has('Truck 12'));
});

test('an inactive trip truck can still arrive but cannot be submitted as an invisible fuel choice', async t => {
  const data = snapshot('driver', { checkins: [shift({ availability: 'on_trip' })], active_trips: [trip({ driver_id: DRIVER })] });
  data.trucks[0].active = false;
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  assert.equal(f.props(copy.endTrip).disabled, false);
  await f.press(copy.addFuel);
  assert.ok(!f.has('Truck 12')); assert.ok(f.has('Van 3'));
  await f.press(copy.save);
  assert.deepEqual(f.writes, []);
  await f.press('Van 3'); await f.press(copy.save);
  assert.equal(f.writes[0].command.truck_id, SECOND_TRUCK);
  assert.equal(f.writes[0].command.trip_id, null);
});

test('refresh removes occupied trucks and invalidates prior trip controls without losing the new selection', async t => {
  const data = snapshot('driver', { checkins: [shift()] });
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  const oldStart = f.props(copy.startTrip).onPress;
  await f.press(copy.startTrip);
  const oldSelect = f.props('Truck 12').onPress;
  data.active_trips = [trip()];
  await f.press(copy.refresh); await f.press(copy.startTrip);
  assert.ok(!f.has('Truck 12')); await f.press('Van 3');
  await f.input(copy.origin, 'West depot'); await f.input(copy.destination, 'South yard');
  await f.invoke(oldSelect); await f.invoke(oldStart);
  assert.equal(f.props('Van 3').accessibilityState.selected, true);
  await f.press(copy.save);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].command.truck_id, SECOND_TRUCK);
});

test('trip cards and the fuel log show only recorded odometer readings, including zero and decimals', async t => {
  const data = snapshot();
  data.active_trips[0].odometer_start = 0;
  Object.assign(data.recent_trips[0], { status: 'completed', odometer_start: 8200, odometer_end: 8225.5 });
  data.fuel_entries[0].odometer = 12.75;
  const f = await mount({ read: async () => ready(data) }); t.after(f.close);
  const readings = () => f.text().filter(line => /odometer/i.test(line));
  assert.deepEqual(readings(), ['Starting odometer · 0']);
  await f.press(copy.activity);
  assert.deepEqual(readings(), [
    'Starting odometer · 0', 'Starting odometer · 8200', 'Ending odometer · 8225.5', 'Odometer · 12.75',
  ]);
  data.active_trips[0].odometer_start = null;
  Object.assign(data.recent_trips[0], { odometer_start: null, odometer_end: 0 });
  data.fuel_entries[0].odometer = 0;
  await f.press(copy.refresh);
  assert.deepEqual(readings(), ['Ending odometer · 0', 'Odometer · 0']);
  data.recent_trips[0].odometer_end = null;
  data.fuel_entries[0].odometer = null;
  await f.press(copy.refresh);
  assert.deepEqual(readings(), []);
  assert.deepEqual(f.writes, []);
});

test('driver check-in, break, trip, fuel and checkout dispatch the displayed fleet and shift preconditions', async t => {
  let data = snapshot('driver');
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
    if (command.action === 'check_in') data.checkins = [shift()];
    if (command.action === 'set_availability') data.checkins[0].availability = command.availability;
    if (command.action === 'start_trip') {
      data.active_trips = [trip({ driver_id: DRIVER, driver_name: 'Avery Example',
        origin: command.origin, destination: command.destination, odometer_start: command.odometer_start })];
      data.checkins[0].availability = 'on_trip';
    }
    if (command.action === 'add_fuel') {
      data.fuel_entries = [{ ...snapshot().fuel_entries[0], driver_id: DRIVER, odometer: command.odometer, notes: command.notes }];
    }
    if (command.action === 'end_trip') {
      data.recent_trips = [trip({ ...data.active_trips[0], status: 'completed', ended_at: stamp(0), odometer_end: command.odometer_end })];
      data.active_trips = []; data.checkins[0].availability = 'available';
    }
    if (command.action === 'check_out') data.checkins = [];
    return receipt(command);
  } }); t.after(f.close);
  assert.ok(!f.has(copy.people)); await f.press(copy.checkIn);
  assert.equal(f.writes[0].command.location_sharing, false);
  assert.equal(f.locationCalls.length, 0, 'checking in does not request a position');
  await f.press(copy.takeBreak); assert.ok(f.text().includes(copy.onBreak));
  assert.equal(f.props(copy.startTrip).disabled, true);
  await f.press(copy.markAvailable); await f.press(copy.startTrip); await f.press('Truck 12');
  await f.input(copy.origin, 'North depot'); await f.input(copy.destination, 'South branch');
  await f.input(copy.odometerStart, '15000'); await f.input(copy.notes, 'Keys checked');
  await f.press(copy.save); assert.ok(f.text().includes('North depot → South branch'));
  assert.ok(f.text().includes('Starting odometer · 15000'));
  assert.equal(f.props(copy.takeBreak).disabled, true);
  await f.press(copy.addFuel); await f.input(copy.totalCost, '0');
  await f.input(copy.odometer, '15012.5');
  await f.input(copy.notes, 'Added fuel; receipt unavailable'); await f.press(copy.save);
  const fuel = f.writes.find(row => row.command.action === 'add_fuel').command;
  assert.equal(fuel.quantity, null); assert.equal(fuel.total_cost, 0); assert.equal(fuel.trip_id, TRIP);
  assert.equal(fuel.unit, 'gallons'); assert.equal(fuel.truck_id, TRUCK);
  await f.press(copy.endTrip); await f.input(copy.odometerEnd, '15025'); await f.press(copy.save);
  await f.press(copy.activity);
  for (const text of ['Starting odometer · 15000', 'Ending odometer · 15025', 'Odometer · 15012.5']) {
    assert.ok(f.text().includes(text), text);
  }
  await f.press(copy.overview);
  await f.press(copy.checkOut); assert.equal(f.writes.length, 6, 'checkout waits for explicit confirmation');
  await f.confirm(copy.checkOut); assert.ok(f.has(copy.checkIn));
  assert.deepEqual(f.writes.map(row => row.command.action), [
    'check_in', 'set_availability', 'set_availability', 'start_trip', 'add_fuel', 'end_trip', 'check_out',
  ]);
  assert.equal(new Set(f.writes.map(row => row.command.request_id)).size, f.writes.length);
  for (const { command, account } of f.writes) {
    assert.equal(account, 0); assert.equal(command.mode, 'driver'); assert.equal(command.expected_fleet_id, FLEET);
    if (command.action !== 'check_in') assert.equal(command.checkin_id, SHIFT);
  }
});

test('location consent is explicit and both opt-in and removal carry the captured sharing revision', async t => {
  let data = snapshot('driver', { checkins: [shift()] });
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
    data.checkins[0].location_sharing = command.enabled; data.checkins[0].location_revision++;
    return receipt(command);
  } }); t.after(f.close);
  await f.press(copy.allowLocation); assert.equal(f.writes.length, 0);
  await f.confirm(copy.allow);
  assert.equal(f.writes[0].command.location_revision, 0); assert.equal(f.writes[0].command.enabled, true);
  assert.equal(f.locationCalls.length, 0, 'consent alone does not read or publish a position');
  await f.press(copy.stopLocation);
  assert.equal(f.writes[1].command.location_revision, 1); assert.equal(f.writes[1].command.enabled, false);
  assert.ok(f.text().includes(copy.locationOff));
});

test('a permission-sheet pause hides work details, resumes the same consented request, and backgrounding cancels GPS', async t => {
  const permission = Promise.withResolvers(), position = Promise.withResolvers();
  let permissionCalls = 0, pointCalls = 0;
  const data = snapshot('driver', { checkins: [shift({ location_sharing: true, location_revision: 2 })] });
  const f = await mount({ mode: 'driver', read: async () => ready(data), location: {
    requestForegroundPermissionsAsync: () => { permissionCalls++; return permission.promise; },
    getCurrentPositionAsync: () => { pointCalls++; return position.promise; },
  } }); t.after(f.close);
  await f.press(copy.updateLocation); assert.equal(permissionCalls, 1); assert.equal(pointCalls, 0);
  await f.state('inactive');
  assert.ok(!f.text().includes('Fixture Fleet')); assert.equal(f.writes.length, 0);
  await f.state('active'); assert.ok(f.text().includes('Fixture Fleet'));
  await act(async () => { permission.resolve({ granted: true, status: 'granted' }); });
  assert.equal(pointCalls, 1);
  await act(async () => { position.resolve({ coords: { latitude: 0, longitude: 0, accuracy: 0 }, timestamp: NOW }); });
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].command.action, 'update_location');
  assert.equal(f.writes[0].command.location_revision, 2);
  assert.equal(f.writes[0].command.expected_fleet_id, FLEET);
  assert.equal(f.writes[0].command.latitude, 0);
  const backgroundPoint = Promise.withResolvers();
  f.gps.requestForegroundPermissionsAsync = async () => ({ granted: true, status: 'granted' });
  f.gps.getCurrentPositionAsync = () => backgroundPoint.promise;
  await f.press(copy.updateLocation); await f.state('background');
  assert.ok(!f.text().includes('Fixture Fleet'));
  await act(async () => { backgroundPoint.resolve({ coords: { latitude: 1, longitude: 2, accuracy: 3 }, timestamp: NOW }); });
  assert.equal(f.writes.length, 1, 'a position obtained after backgrounding is never published');
  await f.state('active'); assert.ok(f.text().includes('Fixture Fleet'));
});

test('mode changes, account changes and ordinary inactive transitions discard stale responses and stale controls', async t => {
  const waits = [];
  const f = await mount({ read: selected => {
    const pending = Promise.withResolvers(); waits.push({ ...pending, mode: selected }); return pending.promise;
  } }); t.after(f.close);
  assert.equal(waits.length, 1); await f.changeMode('driver'); assert.equal(waits.length, 2);
  await act(async () => { waits[0].resolve(ready(snapshot('manager', { fleet: { id: FLEET, company_name: 'Stale manager' } }))); });
  assert.ok(!f.text().includes('Stale manager'));
  await act(async () => { waits[1].resolve(ready(snapshot('driver'))); });
  const oldCheckIn = f.props(copy.checkIn).onPress;
  await f.changeAccount(); assert.ok(!f.text().includes('Fixture Fleet')); assert.equal(waits.length, 3);
  await act(async () => { waits[2].resolve(ready(snapshot('driver', { fleet: { id: OTHER_FLEET, company_name: 'Current account fleet' } }))); });
  await f.invoke(oldCheckIn); assert.equal(f.writes.length, 0, 'old account controls cannot dispatch for the new account');
  const pendingWrite = Promise.withResolvers();
  f.cloud.writeFleetOperation = async (command, account) => {
    f.writes.push({ command: structuredClone(command), account }); return pendingWrite.promise;
  };
  await f.press(copy.checkIn); assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].account, 1); assert.equal(f.writes[0].command.expected_fleet_id, OTHER_FLEET);
  await f.state('inactive'); assert.ok(!f.text().includes('Current account fleet'));
  await act(async () => { pendingWrite.resolve(receipt(f.writes[0].command)); });
  assert.ok(!f.text().includes(copy.saved)); assert.equal(waits.length, 3);
  await f.state('active'); assert.equal(waits.length, 4);
  await act(async () => { waits[3].resolve({ status: 'signed_out' }); });
  assert.ok(f.text().includes(copy.signedOut)); assert.ok(!f.has(copy.checkIn));
});

test('the permission-sheet exception expires and a late grant cannot start GPS or publish a position', async t => {
  const permission = Promise.withResolvers();
  let pointCalls = 0;
  const data = snapshot('driver', { checkins: [shift({ location_sharing: true })] });
  const f = await mount({ mode: 'driver', read: async () => ready(data), location: {
    requestForegroundPermissionsAsync: () => permission.promise,
    getCurrentPositionAsync: async () => {
      pointCalls++; return { coords: { latitude: 1, longitude: 2, accuracy: 3 }, timestamp: NOW };
    },
  } }); t.after(f.close);
  await f.press(copy.updateLocation); await f.state('inactive'); await f.advance(31000);
  await act(async () => { permission.resolve({ granted: true, status: 'granted' }); });
  assert.equal(pointCalls, 0); assert.equal(f.writes.length, 0);
  await f.state('active'); assert.ok(f.text().includes('Fixture Fleet'));
  assert.equal(f.props(copy.updateLocation).disabled, false, 'a timed-out native prompt does not leave work controls busy');
});

test('changing the account during the native permission prompt invalidates its consented operation', async t => {
  const permission = Promise.withResolvers();
  let pointCalls = 0;
  const data = snapshot('driver', { checkins: [shift({ location_sharing: true })] });
  const f = await mount({ mode: 'driver', read: async () => ready(data), location: {
    requestForegroundPermissionsAsync: () => permission.promise,
    getCurrentPositionAsync: async () => {
      pointCalls++; return { coords: { latitude: 1, longitude: 2, accuracy: 3 }, timestamp: NOW };
    },
  } }); t.after(f.close);
  await f.press(copy.updateLocation); await f.state('inactive'); await f.changeAccount(); await f.state('active');
  await act(async () => { permission.resolve({ granted: true, status: 'granted' }); });
  assert.equal(pointCalls, 0); assert.equal(f.writes.length, 0);
  assert.equal(f.props(copy.updateLocation).disabled, false);
});

test('an unknown write blocks new changes after refresh and explicit retry reuses the exact original UUID and payload', async t => {
  let data = snapshot('driver'), attempts = 0;
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
    attempts++;
    if (attempts === 1) return { status: 'uncertain' };
    data.checkins = [shift()]; return { ...receipt(command), data: { ...receipt(command).data, replayed: true } };
  } }); t.after(f.close);
  const oldCheckIn = f.props(copy.checkIn).onPress;
  await f.press(copy.checkIn); assert.equal(f.writes.length, 1);
  assert.ok(f.text().includes(copy.uncertain)); assert.equal(f.props(copy.checkIn).disabled, true);
  assert.ok(!f.has(retryLabel(copy.checkIn)), 'the original result must be inspected before retry');
  await f.press(copy.refresh); assert.equal(f.writes.length, 1, 'refresh never retries a write');
  assert.equal(f.props(copy.checkIn).disabled, true);
  await f.invoke(oldCheckIn); assert.equal(f.writes.length, 1);
  assert.ok(f.has(retryLabel(copy.checkIn))); await f.press(retryLabel(copy.checkIn));
  assert.equal(f.writes.length, 2); assert.deepEqual(f.writes[1], f.writes[0]);
  assert.ok(f.text().includes(copy.saved)); assert.ok(!f.has(retryLabel(copy.checkIn)));
  assert.equal(f.props(copy.takeBreak).disabled, false);
});

test('freshly read privacy exits stay available while an unrelated unknown update retains its exact retry', async t => {
  const data = snapshot('driver', { checkins: [shift({ location_sharing: true, location_revision: 2,
    location: { latitude: 1, longitude: 2, accuracy_m: 3, observed_at: stamp(0) } })] });
  let availabilityAttempts = 0;
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
    if (command.action === 'set_availability') {
      if (++availabilityAttempts === 1) return { status: 'uncertain' };
      data.checkins[0].availability = command.availability;
    } else if (command.action === 'set_location_sharing') {
      data.checkins[0].location_sharing = false; data.checkins[0].location = null;
      data.checkins[0].location_revision++;
    }
    return receipt(command);
  } }); t.after(f.close);
  await f.press(copy.takeBreak);
  assert.equal(f.props(copy.stopLocation).disabled, true, 'the unknown result first needs a current read');
  assert.equal(f.props(copy.checkOut).disabled, true);
  await f.press(copy.refresh);
  assert.equal(f.props(copy.stopLocation).disabled, false);
  assert.equal(f.props(copy.checkOut).disabled, false);
  assert.equal(f.props(copy.takeBreak).disabled, true);
  assert.equal(f.props(copy.startTrip).disabled, true);
  assert.equal(f.props(copy.addFuel).disabled, true);
  await f.press(copy.stopLocation);
  assert.equal(f.writes.length, 2); assert.equal(f.writes[1].command.location_revision, 2);
  assert.ok(f.text().includes(copy.locationOff));
  assert.ok(f.has(retryLabel(copy.takeBreak)), 'the successful privacy exit preserves the original unresolved request');
  assert.equal(f.props(copy.allowLocation).disabled, true);
  await f.press(retryLabel(copy.takeBreak));
  assert.deepEqual(f.writes[2], f.writes[0]);
  assert.equal(data.checkins[0].location_sharing, false); assert.equal(data.checkins[0].location, null);
  assert.equal(data.checkins[0].location_revision, 3);
  assert.ok(!f.has(retryLabel(copy.takeBreak)));
  assert.equal(f.locationCalls.length, 0);
});

test('unknown privacy exits retain distinct named receipts, reuse their UUIDs and resolve without dropping the first update', async t => {
  const data = snapshot('driver', { checkins: [shift({ location_sharing: true, location_revision: 2 })] });
  let availabilityAttempts = 0, removalAttempts = 0, checkoutAttempts = 0;
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
    if (command.action === 'set_availability') {
      if (++availabilityAttempts === 1) return { status: 'uncertain' };
      data.checkins[0].availability = command.availability;
      return receipt(command);
    }
    if (command.action === 'set_location_sharing') {
      removalAttempts++;
      if (removalAttempts === 1) return { status: 'uncertain' };
      if (removalAttempts === 2) return { status: 'unavailable' };
      data.checkins[0].location_sharing = false; data.checkins[0].location_revision++;
      return receipt(command);
    }
    if (command.action === 'check_out') {
      if (++checkoutAttempts === 1) return { status: 'uncertain' };
      data.checkins = [];
      return receipt(command);
    }
    assert.fail('unexpected new mutation: ' + command.action);
  } }); t.after(f.close);
  await f.press(copy.takeBreak); await f.press(copy.refresh);
  await f.press(copy.stopLocation); await f.press(copy.refresh);
  assert.ok(f.has(retryLabel(copy.takeBreak))); assert.ok(f.has(retryLabel(copy.stopLocation)));
  await f.press(copy.stopLocation);
  assert.deepEqual(f.writes[2], f.writes[1], 'the same pending privacy action cannot mint another UUID');
  await f.press(copy.refresh);
  assert.ok(f.has(retryLabel(copy.stopLocation)), 'a retry that failed before dispatch does not resolve the original result');
  await f.press(copy.checkOut); await f.confirm(copy.checkOut); await f.press(copy.refresh);
  assert.equal(f.props(copy.addFuel).disabled, true);
  for (const action of [copy.takeBreak, copy.stopLocation, copy.checkOut]) assert.ok(f.has(retryLabel(action)));
  assert.equal(new Set(f.writes.map(row => row.command.request_id)).size, 3, 'pending work remains bounded to the original plus two privacy exits');
  await f.press(retryLabel(copy.stopLocation));
  assert.deepEqual(f.writes[4], f.writes[1]);
  assert.ok(f.has(retryLabel(copy.takeBreak))); assert.ok(f.has(retryLabel(copy.checkOut)));
  await f.press(retryLabel(copy.takeBreak)); assert.deepEqual(f.writes[5], f.writes[0]);
  assert.ok(f.has(retryLabel(copy.checkOut))); assert.equal(f.props(copy.addFuel).disabled, true);
  await f.press(retryLabel(copy.checkOut)); assert.deepEqual(f.writes[6], f.writes[3]);
  assert.equal(f.props(copy.checkIn).disabled, false);
  for (const action of [copy.takeBreak, copy.stopLocation, copy.checkOut]) assert.ok(!f.has(retryLabel(action)));
});

test('an unknown checkout for an old shift is retired before checking out a newly displayed shift', async t => {
  const nextShift = '99999999-9999-4999-8999-999999999999';
  const data = snapshot('driver', { checkins: [shift()] });
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
    if (command.action === 'set_availability' || command.checkin_id === SHIFT) return { status: 'uncertain' };
    assert.equal(command.action, 'check_out'); assert.equal(command.checkin_id, nextShift);
    data.checkins = []; return receipt(command);
  } }); t.after(f.close);
  await f.press(copy.takeBreak); await f.press(copy.refresh);
  await f.press(copy.checkOut); await f.confirm(copy.checkOut); await f.press(copy.refresh);
  const oldRetry = f.props(retryLabel(copy.checkOut)).onPress;
  data.checkins = [shift({ id: nextShift })];
  await f.press(copy.refresh);
  assert.ok(f.text().includes(copy.privacyExitRetired));
  assert.ok(!f.has(retryLabel(copy.checkOut)));
  assert.ok(f.has(retryLabel(copy.takeBreak)), 'a changed shift does not silently drop unrelated pending work');
  await f.invoke(oldRetry); assert.equal(f.writes.length, 2);
  assert.equal(f.props(copy.checkOut).disabled, false);
  await f.press(copy.checkOut); await f.confirm(copy.checkOut);
  assert.equal(f.writes[2].command.checkin_id, nextShift);
  assert.notEqual(f.writes[2].command.request_id, f.writes[1].command.request_id);
  assert.equal(data.checkins.length, 0);
  assert.ok(f.has(retryLabel(copy.takeBreak)));
});

test('an unknown removal from an older consent revision is retired before removing newly shared location', async t => {
  const data = snapshot('driver', { checkins: [shift({ location_sharing: true, location_revision: 2 })] });
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
    assert.equal(command.action, 'set_location_sharing'); assert.equal(command.enabled, false);
    if (command.location_revision === 2) return { status: 'uncertain' };
    assert.equal(command.location_revision, 4);
    data.checkins[0].location_sharing = false; data.checkins[0].location_revision++;
    return receipt(command);
  } }); t.after(f.close);
  await f.press(copy.stopLocation); await f.press(copy.refresh);
  const oldRetry = f.props(retryLabel(copy.stopLocation)).onPress;
  // A different device turned sharing off, then opted in again in this shift.
  data.checkins[0].location_revision = 4;
  await f.press(copy.refresh);
  assert.ok(f.text().includes(copy.privacyExitRetired));
  assert.ok(!f.has(retryLabel(copy.stopLocation)));
  await f.invoke(oldRetry); assert.equal(f.writes.length, 1);
  await f.press(copy.stopLocation);
  assert.equal(f.writes[1].command.checkin_id, SHIFT); assert.equal(f.writes[1].command.location_revision, 4);
  assert.notEqual(f.writes[1].command.request_id, f.writes[0].command.request_id);
  assert.equal(data.checkins[0].location_sharing, false);
  assert.ok(f.text().includes(copy.locationOff));
});

test('removing sharing retires an unknown GPS payload with notice and a captured retry cannot resend its coordinates', async t => {
  const data = snapshot('driver', { checkins: [shift({ location_sharing: true, location_revision: 2 })] });
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
    if (command.action === 'update_location') return { status: 'uncertain' };
    assert.equal(command.action, 'set_location_sharing'); assert.equal(command.enabled, false);
    data.checkins[0].location_sharing = false; data.checkins[0].location = null;
    data.checkins[0].location_revision++;
    return receipt(command);
  } }); t.after(f.close);
  await f.press(copy.updateLocation); await f.press(copy.refresh);
  const oldRetry = f.props(retryLabel(copy.updateLocation)).onPress;
  await f.press(copy.stopLocation); assert.equal(f.writes.length, 2);
  assert.ok(f.text().includes(copy.locationRequestRetired));
  assert.ok(!f.has(retryLabel(copy.updateLocation)));
  await f.invoke(oldRetry); assert.equal(f.writes.length, 2, 'the old GPS payload is never resubmitted after opt-out');
  assert.equal(data.checkins[0].location_sharing, false); assert.equal(data.checkins[0].location, null);
  assert.equal(f.props(copy.allowLocation).disabled, false, 'retired location work does not permanently block new explicit consent');
});

test('a changed consent revision retires an unknown opt-in without retrying it and keeps unrelated pending work', async t => {
  const data = snapshot('driver', { checkins: [shift()] });
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async () => ({ status: 'uncertain' }) });
  t.after(f.close);
  await f.press(copy.allowLocation); await f.confirm(copy.allow); await f.press(copy.refresh);
  const oldRetry = f.props(retryLabel(copy.allowLocation)).onPress;
  // Another device changed consent while the original result was unknown.
  data.checkins[0].location_revision = 2;
  await f.press(copy.refresh);
  assert.ok(f.text().includes(copy.locationRequestRetired));
  assert.ok(!f.has(retryLabel(copy.allowLocation)));
  await f.invoke(oldRetry); assert.equal(f.writes.length, 1);
  assert.equal(f.props(copy.takeBreak).disabled, false);
  await f.press(copy.takeBreak); await f.press(copy.refresh);
  assert.ok(f.has(retryLabel(copy.takeBreak)));
  data.checkins[0].location_revision = 3; await f.press(copy.refresh);
  assert.ok(f.has(retryLabel(copy.takeBreak)), 'a location revision never retires an unrelated work receipt');
});

test('an unresolved privacy exit blocks older location retries until its confirmed revision retires the payload', async t => {
  const data = snapshot('driver', { checkins: [shift({ location_sharing: true, location_revision: 2 })] });
  let removalAttempts = 0;
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
    if (command.action === 'update_location') return { status: 'uncertain' };
    assert.equal(command.action, 'set_location_sharing'); assert.equal(command.enabled, false);
    if (++removalAttempts === 1) return { status: 'uncertain' };
    data.checkins[0].location_sharing = false; data.checkins[0].location = null;
    data.checkins[0].location_revision++;
    return receipt(command);
  } }); t.after(f.close);
  await f.press(copy.updateLocation); await f.press(copy.refresh);
  const oldRetry = f.props(retryLabel(copy.updateLocation)).onPress;
  await f.press(copy.stopLocation); await f.press(copy.refresh);
  assert.equal(f.props(retryLabel(copy.updateLocation)).disabled, true);
  assert.equal(f.props(retryLabel(copy.stopLocation)).disabled, false);
  await f.invoke(oldRetry); assert.equal(f.writes.length, 2);
  await f.press(retryLabel(copy.stopLocation)); assert.deepEqual(f.writes[2], f.writes[1]);
  assert.ok(f.text().includes(copy.locationRequestRetired));
  assert.ok(!f.has(retryLabel(copy.updateLocation))); assert.ok(!f.has(retryLabel(copy.stopLocation)));
  await f.invoke(oldRetry); assert.equal(f.writes.length, 3);
});

test('checkout can close a trip with an unknown arrival request, and its later retry cannot fabricate an arrival', async t => {
  const data = snapshot('driver', { checkins: [shift({ availability: 'on_trip', location_sharing: true, location_revision: 2 })],
    active_trips: [trip({ driver_id: DRIVER, driver_name: 'Avery Example' })] });
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
    if (command.action === 'end_trip') return data.checkins.length
      ? { status: 'uncertain' } : { status: 'rejected', reason: 'not_checked_in' };
    if (command.action === 'check_out') {
      data.recent_trips = [trip({ ...data.active_trips[0], status: 'checked_out', ended_at: stamp(0) })];
      data.active_trips = []; data.checkins = [];
      return receipt(command);
    }
    assert.fail('unexpected mutation: ' + command.action);
  } }); t.after(f.close);
  await f.press(copy.endTrip); await f.press(copy.save);
  await f.press(copy.refresh); assert.equal(f.props(copy.checkOut).disabled, false);
  await f.press(copy.checkOut); await f.confirm(copy.checkOut);
  assert.ok(f.has(retryLabel(copy.endTrip)));
  await f.press(retryLabel(copy.endTrip)); assert.deepEqual(f.writes[2], f.writes[0]);
  assert.equal(data.recent_trips[0].status, 'checked_out');
  await f.press(copy.activity);
  assert.ok(f.text().includes(copy.checkedOutTrip)); assert.ok(!f.text().includes(copy.completed));
  assert.equal(data.checkins.length, 0);
});

test('account changes and backgrounding clear every retained receipt and invalidate its captured retry control', async () => {
  for (const boundary of ['account', 'background']) {
    const data = snapshot('driver', { checkins: [shift({ location_sharing: true, location_revision: 2 })] });
    const f = await mount({ mode: 'driver', read: async () => ready(data), write: async () => ({ status: 'uncertain' }) });
    try {
      await f.press(copy.takeBreak); await f.press(copy.refresh);
      await f.press(copy.stopLocation); await f.press(copy.refresh);
      const callbacks = [f.props(retryLabel(copy.takeBreak)).onPress, f.props(retryLabel(copy.stopLocation)).onPress];
      if (boundary === 'account') await f.changeAccount();
      else { await f.state('background'); await f.state('active'); }
      for (const callback of callbacks) await f.invoke(callback);
      assert.equal(f.writes.length, 2, 'old pending receipts cannot dispatch after ' + boundary);
      assert.ok(!f.has(retryLabel(copy.takeBreak))); assert.ok(!f.has(retryLabel(copy.stopLocation)));
      assert.equal(f.props(copy.takeBreak).disabled, false);
    } finally { await f.close(); }
  }
});

test('Maps opens only on an explicit current tap and refuses a location that expires after render or an old-account handler', async t => {
  let data = snapshot('manager');
  data.checkins[0].location.observed_at = stamp(14);
  const f = await mount({ read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.people);
  assert.equal(f.urls.length, 0); await f.press(copy.openMap);
  assert.deepEqual(f.urls, ['https://maps.apple.com/?ll=37.7%2C-122.4']);
  const openOldPoint = f.props(copy.openMap).onPress, readsBeforeExpiry = f.reads.length;
  await f.advance(120000); await f.invoke(openOldPoint);
  assert.equal(f.urls.length, 1, 'expiry is checked at the tap, before the next periodic render');
  assert.equal(f.reads.length, readsBeforeExpiry, 'a point already expired at tap time is rejected before revalidation');
  await f.advance(0, { render: true }); assert.ok(!f.has(copy.openMap));
  data = snapshot('manager'); data.as_of = new Date(NOW + 120000).toISOString();
  data.checkins[0].location.observed_at = data.as_of;
  await f.press(copy.refresh); const oldAccountMap = f.props(copy.openMap).onPress;
  await f.changeAccount(); await f.invoke(oldAccountMap);
  assert.equal(f.urls.length, 1, 'an old account handler cannot send its coordinates to Maps');
});

test('Maps revalidates consent and refuses revoked, revised, replaced or unreadable check-ins', async () => {
  for (const change of ['off', 'revision', 'shift', 'unavailable']) {
    let reads = 0;
    const updated = snapshot('manager');
    if (change === 'off') {
      updated.checkins[0].location_sharing = false;
      updated.checkins[0].location_revision++;
      updated.checkins[0].location = null;
    }
    if (change === 'revision') updated.checkins[0].location_revision++;
    if (change === 'shift') updated.checkins[0].id = randomUUID();
    const f = await mount({ read: async () => {
      reads++;
      if (reads === 1) return ready(snapshot('manager'));
      return change === 'unavailable' ? { status: 'unavailable' } : ready(updated);
    } });
    try {
      await f.press(copy.people); assert.ok(f.has(copy.openMap));
      await f.press(copy.openMap);
      assert.equal(reads, 2, 'a current server snapshot is required before Maps: ' + change);
      assert.equal(f.urls.length, 0, 'the previous point must not be opened: ' + change);
      if (change === 'off') assert.ok(f.text().includes(copy.locationOff));
      if (change === 'unavailable') {
        assert.ok(f.text().includes(copy.unavailable)); assert.ok(!f.text().includes('Fixture Fleet'));
      }
    } finally { await f.close(); }
  }
});

test('Maps uses the freshly read point when the same check-in still has the same sharing consent', async t => {
  let reads = 0;
  const updated = snapshot('manager');
  updated.checkins[0].location = { latitude: 0, longitude: 0, accuracy_m: 5, observed_at: stamp(0) };
  const f = await mount({ read: async () => ready(++reads === 1 ? snapshot('manager') : updated) }); t.after(f.close);
  await f.press(copy.people); await f.press(copy.openMap);
  assert.equal(reads, 2);
  assert.deepEqual(f.urls, ['https://maps.apple.com/?ll=0%2C0']);
});

test('an account change during Maps revalidation discards the old location response', async t => {
  const pending = Promise.withResolvers();
  let reads = 0;
  const other = snapshot('manager', { fleet: { id: OTHER_FLEET, company_name: 'Other account fleet' } });
  const f = await mount({ read: async () => {
    reads++;
    if (reads === 1) return ready(snapshot('manager'));
    if (reads === 2) return pending.promise;
    return ready(other);
  } }); t.after(f.close);
  await f.press(copy.people); await f.press(copy.openMap); assert.equal(reads, 2);
  assert.equal(f.urls.length, 0);
  await f.changeAccount(); assert.equal(reads, 3);
  assert.ok(f.text().includes('Other account fleet'));
  await act(async () => { pending.resolve(ready(snapshot('manager'))); });
  assert.equal(f.urls.length, 0);
  assert.ok(f.text().includes('Other account fleet'));
  assert.ok(!f.text().includes('Fixture Fleet'));
});

test('disabled operations, outages and a mismatched displayed fleet remain distinct and never render write controls', async t => {
  let result = { status: 'disabled' };
  const f = await mount({ expectedFleetId: FLEET, read: async () => result }); t.after(f.close);
  assert.ok(f.text().includes(copy.disabled)); assert.ok(!f.text().includes(copy.unavailable));
  result = { status: 'unavailable' }; await f.press(copy.refresh);
  assert.ok(f.text().includes(copy.unavailable)); assert.ok(!f.has(copy.addTruck));
  result = ready(snapshot('manager', { fleet: { id: OTHER_FLEET, company_name: 'Unexpected fleet' } }));
  await f.press(copy.refresh);
  assert.ok(f.text().includes(copy.errors.fleetChanged)); assert.ok(!f.text().includes('Unexpected fleet'));
  assert.ok(!f.has(copy.trucks));
});

const waitingShift = (acknowledged_at = null) => shift({ availability: 'break',
  pickup: { trip_id: TRIP, destination: 'South branch', requested_at: stamp(5), acknowledged_at } });
const acknowledgeLabel = (driver, destination = 'South branch') => formatString(copy.pickupAckLabel, { driver, destination });

for (const [button, lowerReading] of [[copy.save, '14999.9'], [copy.requestPickup, '0']]) {
  test(button + ' keeps arrival notes and the draft when the ending odometer is too low', async t => {
    const data = snapshot('driver', { active_trips: [trip({ driver_id: DRIVER, odometer_start: 15000 })],
      checkins: [shift({ availability: 'on_trip' })] });
    const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
    await f.press(copy.endTrip);
    await f.input(copy.notes, 'Keys left at the counter');
    await f.input(copy.odometerEnd, lowerReading);
    await f.press(button);
    assert.deepEqual(f.writes, []);
    assert.equal(f.reads.length, 1, 'a local correction must not reload the work board');
    assert.ok(f.text().includes(copy.errors.odometerReversed));
    assert.equal(f.props(copy.odometerEnd).value, lowerReading);
    assert.equal(f.props(copy.notes).value, 'Keys left at the counter');

    await f.input(copy.odometerEnd, '15000');
    await f.press(button);
    assert.equal(f.writes.length, 1);
    const { command } = f.writes[0];
    assert.equal(command.action, 'end_trip');
    assert.equal(command.odometer_end, 15000);
    assert.equal(command.notes, 'Keys left at the counter');
    assert.equal(command.needs_pickup, button === copy.requestPickup ? true : undefined);
    assert.ok(!f.text().includes(copy.errors.odometerReversed));
  });
}

for (const [open, submit, field, key, maximum] of [
  [copy.startTrip, copy.save, copy.odometerStart, 'odometer_start', 10_000_000],
  [copy.endTrip, copy.save, copy.odometerEnd, 'odometer_end', 10_000_000],
  [copy.endTrip, copy.requestPickup, copy.odometerEnd, 'odometer_end', 10_000_000],
  [copy.addFuel, copy.save, copy.odometer, 'odometer', 10_000_000],
  [copy.addFuel, copy.save, copy.quantity, 'quantity', 10_000],
  [copy.addFuel, copy.save, copy.totalCost, 'total_cost', 100_000],
]) {
  test(submit + ' preserves the draft when ' + field + ' exceeds its limit', async t => {
    const data = snapshot('driver', open === copy.endTrip
      ? { active_trips: [trip({ driver_id: DRIVER })], checkins: [shift({ availability: 'on_trip' })] }
      : { checkins: [shift()] });
    const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
    await f.press(open);
    if (open !== copy.endTrip) await f.press('Truck 12');
    if (open === copy.startTrip) {
      await f.input(copy.origin, 'North depot');
      await f.input(copy.destination, 'South branch');
    }
    await f.input(copy.notes, 'Keep this note');
    const tooHigh = String(maximum + 0.01);
    await f.input(field, tooHigh);
    await f.press(submit);
    assert.equal(f.writes.length, 0);
    assert.equal(f.reads.length, 1);
    assert.ok(f.text().includes(field + ' ≤ ' + maximum.toLocaleString()));
    assert.equal(f.props(field).value, tooHigh);
    assert.equal(f.props(copy.notes).value, 'Keep this note');

    await f.input(field, String(maximum));
    await f.press(submit);
    assert.equal(f.writes.length, 1);
    const { command } = f.writes[0];
    assert.equal(command[key], maximum);
    assert.equal(command.notes, 'Keep this note');
    assert.equal(command.needs_pickup, submit === copy.requestPickup ? true : undefined);
  });
}

test('arrival keeps missing readings optional and accepts a recorded zero', async t => {
  const data = snapshot('driver', { active_trips: [trip({ driver_id: DRIVER })], checkins: [shift({ availability: 'on_trip' })] });
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.endTrip); await f.press(copy.save);
  assert.equal(f.writes[0].command.odometer_end, null);
  for (const start of [null, 0]) {
    data.active_trips[0].odometer_start = start;
    await f.press(copy.refresh); await f.press(copy.endTrip);
    await f.input(copy.odometerEnd, '0'); await f.press(copy.requestPickup);
  }
  assert.deepEqual(f.writes.map(row => row.command.odometer_end), [null, 0, 0]);
});

test('driver can request pickup at arrival without GPS, then explicitly close it and remain on break', async t => {
  const data = snapshot('driver', { active_trips: [trip({ driver_id: DRIVER })], checkins: [shift({ availability: 'on_trip' })] });
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
    if (command.action === 'end_trip') {
      data.active_trips = [];
      data.checkins = [waitingShift()];
    } else if (command.action === 'confirm_pickup') data.checkins = [shift({ availability: 'break', pickup: null })];
    return receipt(command);
  } }); t.after(f.close);
  assert.ok(!f.has(copy.requestPickup));
  await f.press(copy.endTrip);
  await f.input(copy.odometerEnd, '15001');
  await f.press(copy.requestPickup);
  assert.equal(f.writes.length, 1);
  const delivery = f.writes[0].command;
  assert.deepEqual(delivery, { mode: 'driver', action: 'end_trip', checkin_id: SHIFT, trip_id: TRIP,
    odometer_end: 15001, notes: '', needs_pickup: true, expected_fleet_id: FLEET, request_id: delivery.request_id });
  assert.ok(f.text().includes(copy.waitingPickup)); assert.ok(f.text().includes(copy.pickupUnseen));
  assert.ok(!f.has(acknowledgeLabel('Avery Example')));
  assert.ok(!f.text().includes(copy.pickupNoMatch));
  assert.equal(f.props(copy.markAvailable).disabled, true);
  assert.equal(f.props(copy.startTrip).disabled, true);
  data.checkins = [waitingShift(stamp(2))];
  await f.press(copy.refresh);
  assert.ok(!f.text().includes(copy.pickupUnseen)); assert.ok(f.text().includes(copy.pickupHint));
  assert.ok(f.has(copy.confirmPickup)); assert.equal(f.props(copy.markAvailable).disabled, true);
  await f.press(copy.confirmPickup); assert.equal(f.writes.length, 1);
  await f.confirm(copy.confirmPickup);
  assert.equal(f.writes[1].command.action, 'confirm_pickup');
  assert.equal(f.writes[1].command.trip_id, TRIP);
  assert.ok(f.text().includes(copy.onBreak));
  assert.equal(f.props(copy.markAvailable).disabled, false);
  assert.equal(f.props(copy.startTrip).disabled, true);
  assert.deepEqual(f.locationCalls, []);
});

test('manager acknowledgment is never boarding and does not hide the waiting driver', async t => {
  const data = snapshot('manager', { checkins: [waitingShift()], active_trips: [], recent_trips: [] });
  const f = await mount({ read: async () => ready(data), write: async command => {
    data.checkins = [waitingShift(stamp(1))]; return receipt(command);
  } }); t.after(f.close);
  assert.equal(f.stat(copy.waitingPickup), '1'); assert.equal(f.stat(copy.onBreak), '0');
  assert.equal(f.stat(copy.available), '0');
  assert.ok(f.text().includes('Avery Example'));
  assert.ok(f.text().includes(formatString(copy.pickupPlace, { destination: 'South branch' })));
  assert.ok(!f.has(copy.confirmPickup)); assert.ok(!f.has(copy.cancelPickup));
  assert.ok(f.text().includes(copy.pickupNoMatch));
  await f.press(acknowledgeLabel('Avery Example'));
  assert.deepEqual(f.writes[0].command, { action: 'acknowledge_pickup', mode: 'manager',
    expected_fleet_id: FLEET, checkin_id: SHIFT, trip_id: TRIP, request_id: f.writes[0].command.request_id });
  assert.ok(!f.has(acknowledgeLabel('Avery Example')));
  assert.equal(f.stat(copy.waitingPickup), '1');
  await f.press(copy.people); assert.ok(f.text().includes(copy.waitingPickup));
  await f.press(copy.activity); assert.ok(!f.text().includes(copy.waitingPickup));
});

test('manager groups riders at a shared stop and acknowledges only the selected request', async t => {
  const data = snapshot();
  const later = data.checkins[2];
  data.checkins[0] = waitingShift();
  data.active_trips[0].id = randomUUID();
  later.pickup = { ...waitingShift().pickup, trip_id: randomUUID(), destination: '  SOUTH   branch ', requested_at: stamp(2) };
  data.checkins.reverse();
  const f = await mount({ read: async () => ready(data), write: async command => {
    later.pickup.acknowledged_at = stamp(1); return receipt(command);
  } }); t.after(f.close);
  const match = formatString(copy.pickupMatchUnit, { unit: 'Truck 12', driver: 'Blair Example' });
  assert.equal(f.stat(copy.waitingPickup), '2');
  assert.ok(f.text().includes(formatString(copy.pickupGroupCount, { count: 2 })));
  assert.deepEqual(f.text().filter(name => ['Avery Example', 'Casey Example'].includes(name)), ['Avery Example', 'Casey Example']);
  assert.deepEqual(f.text().filter(text => text === match), [match]);
  assert.ok(f.text().includes(copy.pickupMatchHint));
  assert.ok(f.text().includes(formatString(copy.pickupWait, { minutes: 5 })));
  assert.deepEqual([f.writes, f.locationCalls, f.urls], [[], [], []]);
  await f.press(acknowledgeLabel('Casey Example'));
  assert.deepEqual(f.writes.map(({ command }) => [command.action, command.checkin_id, command.trip_id]),
    [['acknowledge_pickup', later.id, later.pickup.trip_id]]);
  assert.ok(f.has(acknowledgeLabel('Avery Example')));
  assert.ok(!f.has(acknowledgeLabel('Casey Example')));
  assert.equal(f.stat(copy.waitingPickup), '2');
  data.active_trips = [];
  data.as_of = stamp(-4);
  await f.press(copy.refresh);
  assert.ok(!f.text().includes(match)); assert.ok(f.text().includes(copy.pickupNoMatch));
  assert.ok(f.text().includes(formatString(copy.pickupWait, { minutes: 9 })));
});

test('destination matching preserves branch numbers, accents and punctuation and excludes invalid trips', () => {
  const fixture = () => {
    const data = snapshot();
    data.checkins[0] = waitingShift();
    data.checkins[0].pickup.destination = 'Café · Yard 1';
    data.active_trips[0] = trip({ id: randomUUID(), destination: '  CAFE\u0301 ·  YARD 1 ' });
    return data;
  };
  const data = fixture();
  assert.equal(managerPickupStops(data)[0].trips.length, 1);
  for (const destination of ['Café · Yard 10', 'Café · Yard 1 South', 'Cafe · Yard 1', 'Café Yard 1', 'Yard 1']) {
    data.active_trips[0].destination = destination;
    assert.deepEqual(managerPickupStops(data)[0].trips, [], destination);
  }
  for (const edit of [
    d => { d.active_trips[0].driver_id = DRIVER; }, d => { d.active_trips[0].id = TRIP; },
    d => { d.active_trips[0].status = 'completed'; }, d => { d.active_trips[0].ended_at = stamp(1); },
    d => { d.drivers[1].active = false; }, d => { d.trucks[0].active = false; },
    d => { d.checkins[1].availability = 'break'; }, d => { d.checkins.splice(1, 1); },
  ]) {
    const invalid = fixture(); edit(invalid);
    assert.deepEqual(managerPickupStops(invalid)[0].trips, [], String(edit));
  }
  assert.deepEqual(managerPickupStops({ ...fixture(), viewer: { role: 'driver', driver_id: DRIVER } }), []);
});

test('multiple matching trucks retain their own routes without using positions or trip history', () => {
  const data = snapshot();
  data.checkins[0] = waitingShift();
  data.checkins[2].availability = 'on_trip';
  data.active_trips[0].id = randomUUID();
  data.active_trips.push(trip({ id: randomUUID(), truck_id: SECOND_TRUCK, driver_id: BREAK, driver_name: 'Casey Example',
    origin: 'West yard', destination: 'South Branch' }));
  data.recent_trips[0].destination = 'South branch';
  Object.defineProperty(data.checkins[1], 'location', { get() { assert.fail('must not access a location'); } });
  const [stop] = managerPickupStops(data);
  assert.deepEqual(stop.trips.map(row => [row.unit, row.origin, row.destination]), [
    ['Truck 12', 'North depot', 'South branch'], ['Van 3', 'West yard', 'South Branch'],
  ]);
});

test('pickup waits count only whole minutes at microsecond boundaries', () => {
  const asOf = '2026-12-11T10:00:00.0001Z';
  assert.equal(pickupWaitMinutes(asOf, '2026-12-11T09:59:00.000101Z'), 0);
  assert.equal(pickupWaitMinutes(asOf, '2026-12-11T01:59:00.000100-08:00'), 1);
  assert.equal(pickupWaitMinutes(asOf, '2026-12-11T10:00:00.000101Z'), null);
  assert.equal(pickupWaitMinutes(asOf, 'invalid'), null);
});

test('pickup requests within the same millisecond use the oldest server timestamp first', () => {
  const data = snapshot();
  data.checkins[0] = waitingShift();
  data.checkins[0].pickup.requested_at = '2026-12-11T09:55:00.12346Z';
  data.checkins[2].pickup = { ...waitingShift().pickup, trip_id: randomUUID(), requested_at: '2026-12-11T09:55:00.123459Z' };
  const [stop] = managerPickupStops(data);
  assert.deepEqual(stop.requests.map(row => row.checkinId), [data.checkins[2].id, SHIFT]);
});

test('pickup groups use oldest requests first and disappear on role change or failed refresh', async t => {
  const data = snapshot();
  data.checkins[0] = waitingShift(stamp(1));
  data.active_trips[0].id = randomUUID();
  data.checkins[2].pickup = { ...waitingShift().pickup, trip_id: randomUUID(), destination: 'Other stop', requested_at: stamp(30) };
  const original = structuredClone(data);
  assert.deepEqual(managerPickupStops(data).map(stop => stop.destination), ['Other stop', 'South branch']);
  assert.deepEqual(data, original);
  let offline = false;
  const f = await mount({ read: async mode => offline ? { status: 'unavailable' } : ready(mode === 'driver'
    ? snapshot('driver', { checkins: [waitingShift()], active_trips: data.active_trips }) : data) }); t.after(f.close);
  assert.ok(f.text().includes(copy.pickupMatches));
  await f.changeMode('driver');
  assert.ok(f.text().includes(copy.pickupHint));
  assert.ok(!f.text().includes(copy.pickupMatches)); assert.ok(!f.text().includes(copy.pickupNoMatch));
  assert.ok(!f.text().includes('Casey Example'));
  await f.changeMode('manager');
  assert.ok(f.text().includes(copy.pickupMatches));
  offline = true;
  await f.press(copy.refresh);
  assert.ok(!f.text().includes(copy.pickupMatches)); assert.ok(!f.text().includes('Casey Example'));
  assert.deepEqual([f.writes, f.urls, f.locationCalls], [[], [], []]);
});

test('pickup cancellation targets the displayed request, guards stale prompts and retains privacy exits', async t => {
  const data = snapshot('driver', { checkins: [waitingShift()] });
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.checkOut); assert.equal(f.alerts.at(-1)[1], copy.checkoutPickup);
  await f.confirm(copy.cancel);
  await f.press(copy.cancelPickup); assert.equal(f.writes.length, 0);
  await f.press(copy.refresh); await f.confirm(copy.cancelPickup);
  assert.equal(f.writes.length, 0, 'stale dialog cannot close a newer request');
  await f.press(copy.cancelPickup); await f.confirm(copy.cancelPickup);
  assert.equal(f.writes.length, 1); assert.equal(f.writes[0].command.action, 'cancel_pickup');
  assert.equal(f.writes[0].command.trip_id, TRIP);
});

test('uncertain arrival with pickup can only retry the same request after a fresh read', async t => {
  const data = snapshot('driver', { active_trips: [trip({ driver_id: DRIVER })], checkins: [shift({ availability: 'on_trip' })] });
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async () => ({ status: 'uncertain' }) });
  t.after(f.close);
  await f.press(copy.endTrip); await f.press(copy.requestPickup);
  assert.ok(!f.has(retryLabel(copy.requestPickup)));
  await f.press(copy.refresh);
  assert.equal(f.writes.length, 1); assert.equal(f.props(copy.checkOut).disabled, false);
  await f.press(retryLabel(copy.requestPickup));
  assert.deepEqual(f.writes[1], f.writes[0]);
});

function reliefTripSnapshot() {
  return snapshot('driver', {
    checkins: [shift({ availability: 'on_trip', relief: null, relief_revision: 0 })],
    active_trips: [trip({ driver_id: DRIVER, driver_name: 'Avery Example' })],
  });
}
const openRelief = (trip_id = TRIP, minutes = 4) => ({ trip_id, requested_at: stamp(minutes), acknowledged_at: null });
const ackRelief = (driver = 'Blair Example', unit = 'Truck 12') => formatString(copy.reliefAckLabel, { driver, unit });

test('a parked driver can request and close relief without releasing the truck, claiming an arrival or requesting GPS', async t => {
  const data = reliefTripSnapshot();
  const checkin = data.checkins[0];
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
    if (command.action === 'request_relief') Object.assign(checkin, { availability: 'break', relief: openRelief(), relief_revision: 1 });
    if (command.action === 'close_relief') Object.assign(checkin, { availability: 'on_trip', relief: null, relief_revision: 2 });
    return receipt(command);
  } }); t.after(f.close);
  await f.press(copy.requestRelief);
  assert.equal(f.writes.length, 0);
  assert.ok(f.alerts.at(-1)[1].includes(copy.reliefConsent)); assert.ok(f.alerts.at(-1)[1].includes(copy.reliefHint));
  await f.confirm(copy.parkedRelief);
  const request = f.writes[0].command;
  assert.deepEqual(request, { mode: 'driver', action: 'request_relief', parked_confirmed: true, relief_revision: 0,
    checkin_id: SHIFT, trip_id: TRIP, expected_fleet_id: FLEET, request_id: request.request_id });
  assert.ok(f.text().includes(copy.reliefWaiting)); assert.ok(f.text().includes(copy.reliefTrip));
  assert.equal(f.props(copy.markAvailable).disabled, true);
  assert.equal(f.props(copy.endTrip).disabled, true);
  assert.equal(f.props(copy.checkOut).disabled, false);
  assert.ok(!f.has(copy.requestRelief)); assert.ok(!f.has(ackRelief()));
  await f.press(copy.checkOut); assert.equal(f.alerts.at(-1)[1], copy.checkoutRelief);
  checkin.relief.acknowledged_at = stamp(1);
  await f.press(copy.refresh);
  assert.ok(f.text().includes(formatString(copy.reliefSeen, { time: new Date(stamp(1)).toLocaleString() })));
  await f.press(copy.closeRelief); assert.equal(f.writes.length, 1);
  assert.equal(f.alerts.at(-1)[1], copy.reliefCloseDetail);
  await f.confirm(copy.closeRelief);
  const close = f.writes[1].command;
  assert.deepEqual(close, { mode: 'driver', action: 'close_relief', checkin_id: SHIFT, trip_id: TRIP,
    relief_revision: 1, expected_fleet_id: FLEET, request_id: close.request_id });
  assert.ok(f.has(copy.requestRelief)); assert.ok(!f.has(copy.closeRelief));
  assert.equal(f.props(copy.markAvailable).disabled, true); assert.equal(f.props(copy.endTrip).disabled, false);
  assert.deepEqual([f.locationCalls, f.urls], [[], []]);
});

test('manager relief queue orders requests one microsecond apart', async t => {
  const data = snapshot();
  const other = randomUUID();
  const relief = (id, requested_at) => ({ availability: 'break', relief_revision: 1,
    relief: { ...openRelief(id), requested_at } });
  Object.assign(data.checkins[0], relief(other, '2026-12-11T09:56:00.000001Z'));
  Object.assign(data.checkins[1], relief(TRIP, '2026-12-11T09:56:00Z'));
  data.active_trips.push(trip({ id: other, driver_id: DRIVER, driver_name: 'Avery Example', truck_id: SECOND_TRUCK }));
  const f = await mount({ read: async () => ready(data) }); t.after(f.close);
  assert.deepEqual(f.text().filter(v => ['Blair Example', 'Avery Example'].includes(v)).slice(0, 2), ['Blair Example', 'Avery Example']);
});

test('the manager sees oldest relief first, acknowledges only the correct driver and cannot close the request', async t => {
  const data = snapshot();
  const first = data.checkins[1], second = data.checkins[0];
  Object.assign(first, { availability: 'break', relief: openRelief(TRIP, 12), relief_revision: 3 });
  const other = randomUUID();
  Object.assign(second, { availability: 'break', relief: openRelief(other), relief_revision: 1 });
  data.active_trips.push(trip({ id: other, driver_id: DRIVER, driver_name: 'Avery Example', truck_id: SECOND_TRUCK }));
  const f = await mount({ read: async () => ready(data), write: async command => {
    first.relief.acknowledged_at = stamp(1); return receipt(command);
  } }); t.after(f.close);
  assert.deepEqual(f.text().filter(v => ['Blair Example', 'Avery Example'].includes(v)).slice(0, 2), ['Blair Example', 'Avery Example']);
  assert.equal(f.stat(copy.available), '0');
  assert.ok(!f.has(copy.closeRelief)); assert.ok(!f.has(copy.requestRelief));
  await f.press(ackRelief());
  const ack = f.writes[0].command;
  assert.deepEqual(ack, { mode: 'manager', action: 'acknowledge_relief', expected_fleet_id: FLEET,
    request_id: ack.request_id, trip_id: TRIP, checkin_id: first.id, relief_revision: 3 });
  assert.ok(!f.has(ackRelief())); assert.ok(f.has(ackRelief('Avery Example', 'Van 3')));
  assert.equal(f.text().filter(v => v === copy.reliefTrip).length, 2);
  await f.press(copy.activity);
  assert.ok(!f.has(ackRelief('Avery Example', 'Van 3'))); assert.ok(!f.text().includes(copy.reliefWaiting));
  assert.deepEqual([f.urls, f.locationCalls], [[], []]);
});

test('stale parked prompts, stale close prompts and legacy or off-trip snapshots cannot submit relief', async t => {
  const data = reliefTripSnapshot();
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.requestRelief); await f.changeAccount(); await f.confirm(copy.parkedRelief);
  data.checkins[0] = shift({ availability: 'break', relief: openRelief(), relief_revision: 1 });
  await f.press(copy.refresh); await f.press(copy.closeRelief);
  data.checkins[0].relief_revision = 3; await f.press(copy.refresh); await f.confirm(copy.closeRelief);
  data.checkins[0] = shift({ availability: 'on_trip' }); await f.press(copy.refresh);
  assert.ok(!f.has(copy.requestRelief));
  data.active_trips = []; data.checkins[0] = shift({ relief_revision: 0, relief: null });
  await f.press(copy.refresh); assert.ok(!f.has(copy.requestRelief));
  assert.deepEqual(f.writes, []);
});

test('a lost relief response needs a fresh read and parked reconfirmation before retrying the same command', async t => {
  const data = reliefTripSnapshot();
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async () => ({ status: 'uncertain' }) });
  t.after(f.close);
  const retry = retryLabel(copy.requestRelief);
  await f.press(copy.requestRelief); await f.confirm(copy.parkedRelief);
  assert.ok(!f.has(retry));
  await f.press(copy.refresh); assert.equal(f.props(copy.checkOut).disabled, false);
  await f.press(retry); assert.equal(f.writes.length, 1);
  await f.press(copy.refresh); await f.confirm(copy.parkedRelief); assert.equal(f.writes.length, 1);
  await f.press(retry); await f.confirm(copy.parkedRelief);
  assert.equal(f.writes.length, 2); assert.deepEqual(f.writes[1], f.writes[0]);
});

test('a waiting driver sees server wait time and acknowledgment, then polling ends when pickup closes', async t => {
  const data = snapshot('driver', { checkins: [waitingShift()] });
  const f = await mount({ mode: 'driver', read: async () => ready(data) });
  t.after(f.close);
  assert.ok(f.text().includes(copy.pickupUpdating));
  assert.ok(f.text().includes(formatString(copy.pickupWait, { minutes: 5 })));
  await f.advance(29999); assert.equal(f.reads.length, 1);
  data.checkins[0].pickup.acknowledged_at = stamp(0);
  data.as_of = stamp(-2);
  await f.advance(1);
  assert.equal(f.reads.length, 2);
  assert.ok(!f.text().includes(copy.pickupUnseen));
  assert.ok(f.text().includes(copy.pickupHint));
  assert.ok(f.text().includes(formatString(copy.pickupWait, { minutes: 7 })));
  assert.ok(f.has(copy.confirmPickup), 'acknowledgment does not confirm boarding');
  data.checkins = [shift({ availability: 'break' })];
  await f.advance(30000); await f.advance(60000);
  assert.equal(f.reads.length, 3);
  assert.ok(!f.has(copy.confirmPickup) && !f.text().includes(copy.pickupUpdating));
  assert.deepEqual([f.writes, f.locationCalls, f.urls, f.alerts], [[], [], [], []]);
});

test('pickup checks pause on other tabs, fuel entry, confirmation and unresolved writes', async t => {
  const data = snapshot('driver', { checkins: [waitingShift()] });
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async () => ({ status: 'uncertain' }) });
  t.after(f.close);
  await f.press(copy.trucks); await f.advance(60000);
  await f.press(copy.overview); await f.press(copy.addFuel); await f.advance(60000);
  await f.press(copy.cancel);
  for (const action of [copy.confirmPickup, copy.checkOut, copy.allowLocation, copy.cancelPickup]) {
    await f.press(action); await f.advance(60000);
    await f.confirm(copy.cancel);
  }
  assert.equal(f.reads.length, 1);
  await f.advance(30000); assert.equal(f.reads.length, 2);
  await f.press(copy.cancelPickup); await f.confirm(copy.cancelPickup);
  await f.advance(60000); assert.equal(f.reads.length, 2);
  await f.press(copy.refresh); await f.advance(60000); assert.equal(f.reads.length, 3);
  assert.ok(f.has(retryLabel(copy.cancelPickup)));
  assert.equal(f.writes.length, 1);
});

test('a slow pickup read never blocks checkout, overlaps the next check or replaces newer controls', async () => {
  for (const exit of ['checkout', 'refresh', 'background', 'account', 'mode', 'unmount']) {
    const pending = Promise.withResolvers();
    let calls = 0;
    const data = snapshot('driver', { checkins: [waitingShift()] });
    const f = await mount({ mode: 'driver', read: async mode => ++calls === 2 ? pending.promise
      : ready(mode === 'driver' ? data : snapshot()), write: async command => {
        data.checkins = [];
        return receipt(command);
      } });
    try {
      await f.advance(30000); await f.advance(60000);
      assert.equal(f.reads.length, 2);
      assert.equal(f.props(copy.checkOut).disabled, false);
      if (exit === 'checkout') { await f.press(copy.checkOut); await f.confirm(copy.checkOut); }
      else if (exit === 'refresh') await f.press(copy.refresh);
      else if (exit === 'account') await f.changeAccount();
      else if (exit === 'mode') await f.changeMode('manager');
      else if (exit === 'unmount') await f.close();
      else { await f.state('background'); await f.advance(60000); assert.equal(f.reads.length, 2); }
      await act(async () => { pending.resolve(ready(snapshot('driver', {
        fleet: { id: FLEET, company_name: 'Stale read' }, checkins: [waitingShift(stamp(0))],
      }))); });
      assert.equal(f.writes.length, exit === 'checkout' ? 1 : 0);
      if (exit === 'unmount') { await f.advance(60000); assert.equal(f.reads.length, 2); continue; }
      assert.ok(!f.text().includes('Stale read'), exit);
      if (exit === 'checkout') assert.ok(f.has(copy.checkIn));
      else if (exit === 'refresh' || exit === 'account') assert.ok(f.text().includes(copy.pickupUnseen));
      else if (exit === 'mode') assert.ok(f.has(copy.startDispatch));
      else assert.ok(!f.text().includes('Fixture Fleet'));
    } finally { if (exit !== 'unmount') await f.close(); }
  }
});

test('failed, older and wrong-scope pickup reads retire the board until a manual refresh', async () => {
  const board = snapshot('driver', { checkins: [waitingShift()] });
  for (const result of [{ status: 'unavailable' }, { status: 'expired' }, ready({ ...board, as_of: stamp(1) }),
    ready({ ...board, fleet: { id: OTHER_FLEET, company_name: 'Other fleet' } }),
    ready({ ...board, viewer: { role: 'driver', driver_id: PEER } })]) {
    let response = ready(board);
    const f = await mount({ mode: 'driver', read: async () => response });
    try {
      response = result; await f.advance(30000); await f.advance(60000);
      assert.equal(f.reads.length, 2);
      assert.ok(!f.has(copy.confirmPickup) && !f.has(copy.trucks) && !f.text().includes('Other fleet'));
      response = ready(board); await f.press(copy.refresh);
      assert.ok(f.has(copy.confirmPickup)); assert.equal(f.writes.length, 0);
    } finally { await f.close(); }
  }
});

const RIDE_TRIP = '99999999-9999-4999-8999-999999999999';
const RIDE = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const OFFER_SHIFT = '55555555-5555-4555-8555-555555555555';
const rideOffer = () => ({ id: RIDE, trip_id: TRIP, ride_trip_id: RIDE_TRIP, rider_driver_id: DRIVER,
  driver_id: PEER, offered_at: stamp(3), accepted_at: null, eta_minutes: null, seats: null });
function rideBoard(role) {
  const data = snapshot();
  data.checkins[0] = waitingShift(stamp(3));
  data.checkins[0].pickup.offers_allowed = true;
  Object.assign(data.checkins[1], { relief: null, relief_revision: 2 });
  Object.assign(data.checkins[2], { relief: null, relief_revision: 0 });
  data.active_trips[0].id = RIDE_TRIP;
  data.recent_trips = [trip({ id: TRIP, driver_id: DRIVER, driver_name: 'Avery Example',
    truck_id: SECOND_TRUCK, status: 'completed', ended_at: stamp(5) })];
  data.rides = [rideOffer()];
  data.fuel_entries = [];
  if (role !== 'manager') {
    const id = role === 'rider' ? DRIVER : PEER;
    data.viewer = { role: 'driver', driver_id: id };
    data.checkins = data.checkins.filter(row => row.driver_id === id);
    data.drivers = data.drivers.filter(row => row.id === id);
  }
  return data;
}
const rideChoice = formatString(copy.pickupMatchUnit, { driver: 'Blair Example', unit: 'Truck 12' });
const offerFor = rider => formatString(copy.offerLabel, { rider, destination: 'South branch' });
const withdrawFor = rider => formatString(copy.withdrawPickupLabel, { rider, destination: 'South branch' });

for (const role of ['manager', 'rider', 'driver']) {
  test(`a fleet server without pickup offers preserves the existing ${role} board`, async t => {
    const data = rideBoard(role);
    delete data.rides;
    for (const shift of data.checkins) {
      if (shift.pickup) {
        delete shift.pickup.offers_allowed;
        shift.pickup.acknowledged_at = null;
      }
    }
    const f = await mount({ mode: role === 'manager' ? 'manager' : 'driver', read: async () => ready(data) });
    t.after(f.close);
    for (const label of [copy.allowPickupOffer, offerFor('Avery Example'), withdrawFor('Avery Example'),
      copy.acceptRide, copy.declineRide, copy.cancelRide, copy.rideSeats, copy.rideEtaLabel]) {
      assert.equal(f.has(label), false, label);
    }
    if (role === 'manager') assert.ok(f.has(acknowledgeLabel('Avery Example')));
    if (role === 'rider') assert.ok(f.has(copy.confirmPickup) && f.has(copy.cancelPickup));
    if (role === 'driver') assert.ok(f.has(copy.endTrip) && f.has(copy.addFuel));
    await f.advance(30000);
    assert.deepEqual([f.writes, f.locationCalls, f.urls, f.alerts], [[], [], [], []]);
  });
}

test('ride controls require support, a matching eligible trip and the selected request, with explicit offer and withdrawal', async t => {
  const data = rideBoard('manager');
  data.checkins[0].pickup.acknowledged_at = null;
  delete data.rides;
  const f = await mount({ read: async () => ready(data), write: async command => {
    if (command.action === 'offer_pickup') {
      data.rides = [rideOffer()]; data.checkins[0].pickup.acknowledged_at = stamp(3);
    } else if (command.action === 'withdraw_pickup') data.rides = [];
    return receipt(command);
  } }); t.after(f.close);
  const choose = offerFor('Avery Example');
  assert.ok(!f.has(choose));
  data.rides = [];
  data.active_trips[0].destination = 'South branch 2';
  await f.press(copy.refresh); assert.ok(!f.has(choose));
  data.active_trips[0].destination = 'SOUTH  BRANCH';
  data.checkins[1].availability = 'break';
  await f.press(copy.refresh); assert.ok(!f.has(choose));
  data.checkins[1].availability = 'on_trip';
  delete data.checkins[1].relief_revision;
  await f.press(copy.refresh); assert.ok(!f.has(choose), 'an old board cannot identify the current operator stint');
  data.checkins[1].relief_revision = 2;
  await f.press(copy.refresh);
  await f.press(choose); await f.press(rideChoice);
  assert.ok(f.alerts.at(-1)[1].includes('Avery Example'));
  assert.ok(f.alerts.at(-1)[1].includes('Truck 12'));
  assert.equal(f.writes.length, 0);
  await f.confirm(copy.offerPickup);
  assert.deepEqual(f.writes[0].command, { action: 'offer_pickup', mode: 'manager', expected_fleet_id: FLEET,
    checkin_id: SHIFT, trip_id: TRIP, ride_trip_id: RIDE_TRIP, ride_checkin_id: OFFER_SHIFT,
    ride_relief_revision: 2, request_id: f.writes[0].command.request_id });
  assert.ok(!f.has(choose)); assert.ok(!f.has(acknowledgeLabel('Avery Example')));
  data.checkins[2].pickup = { ...waitingShift().pickup, trip_id: randomUUID(), offers_allowed: true };
  Object.assign(data.rides[0], { accepted_at: stamp(1), seats: 2, eta_minutes: 15 });
  await f.press(copy.refresh);
  assert.ok(!f.has(offerFor('Casey Example')), 'occupied trip is reserved for one rider');
  assert.ok(f.text().includes(formatString(copy.rideAccepted, { time: new Date(stamp(1)).toLocaleString(), seats: 2 })));
  await f.press(withdrawFor('Avery Example')); await f.confirm(copy.withdrawPickup);
  assert.deepEqual(f.writes[1].command, { action: 'withdraw_pickup', mode: 'manager', expected_fleet_id: FLEET,
    checkin_id: SHIFT, trip_id: TRIP, ride_id: RIDE, request_id: f.writes[1].command.request_id });
  assert.ok(f.has(choose) && f.has(offerFor('Casey Example')));
  assert.deepEqual([f.locationCalls, f.urls], [[], []]);
});

test('a waiting rider sees the offered unit and timestamp, then the accepted ETA without assuming boarding', async t => {
  const data = rideBoard('rider');
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  assert.ok(f.text().includes(rideChoice));
  assert.ok(f.text().includes(formatString(copy.ridePending, { time: new Date(stamp(3)).toLocaleString() })));
  assert.ok(!f.has(copy.declineRide) && !f.has(copy.acceptRide));
  Object.assign(data.rides[0], { accepted_at: stamp(2), eta_minutes: 12, seats: 3 });
  await f.advance(30000);
  assert.ok(f.text().includes(formatString(copy.rideEta, { time: new Date(stamp(-10)).toLocaleString() })));
  assert.ok(!f.text().includes(copy.rideOverdue));
  data.as_of = stamp(-11);
  await f.advance(30000); assert.ok(f.text().includes(copy.rideOverdue));
  data.rides = []; await f.advance(30000);
  assert.ok(!f.text().includes(rideChoice) && !f.text().includes(copy.rideOverdue));
  assert.ok(f.has(copy.confirmPickup) && f.has(copy.cancelPickup));
  assert.deepEqual([f.writes, f.locationCalls, f.urls, f.alerts], [[], [], [], []]);
});

test('only the offered driver can accept while parked, with valid whole minutes and seats, then cancel', async t => {
  const data = rideBoard('driver');
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
    if (command.action === 'accept_pickup_ride') Object.assign(data.rides[0],
      { accepted_at: stamp(0), eta_minutes: command.eta_minutes, seats: command.seats });
    if (command.action === 'decline_pickup_ride') data.rides = [];
    return receipt(command);
  } }); t.after(f.close);
  assert.ok(f.text().includes('Avery Example'));
  assert.ok(!f.has(copy.confirmPickup) && !f.has(copy.cancelPickup));
  await f.press(copy.acceptRide);
  for (const [eta, seats] of [['', ''], ['0', '1'], ['181', '2'], ['45', '13'], ['1', '0'], ['1.5', '1'], ['1e2', '2'], ['1', '1.5']]) {
    await f.input(copy.rideEtaLabel, eta); await f.input(copy.rideSeats, seats);
    await f.press(copy.parkedAccept);
    assert.ok(f.text().includes(copy.rideInvalid));
  }
  await f.advance(30000);
  assert.equal(f.reads.length, 1);
  assert.deepEqual([f.alerts, f.writes], [[], []]);
  await f.input(copy.rideEtaLabel, '180'); await f.input(copy.rideSeats, '12');
  await f.press(copy.parkedAccept);
  assert.ok(f.alerts.at(-1)[1].includes('180'));
  assert.equal(f.writes.length, 0);
  await f.confirm(copy.parkedAccept);
  const target = { mode: 'driver', checkin_id: OFFER_SHIFT, trip_id: TRIP, ride_id: RIDE, expected_fleet_id: FLEET };
  assert.deepEqual(f.writes[0].command, { ...target, action: 'accept_pickup_ride', parked_confirmed: true,
    eta_minutes: 180, seats: 12, request_id: f.writes[0].command.request_id });
  assert.ok(!f.has(copy.acceptRide));
  await f.press(copy.cancelRide); await f.confirm(copy.cancelRide);
  assert.deepEqual(f.writes[1].command, { ...target, action: 'decline_pickup_ride', request_id: f.writes[1].command.request_id });
  assert.ok(f.text().includes(copy.rideRefresh));
  await f.advance(30000); assert.equal(f.reads.length, 3);
  assert.deepEqual([f.locationCalls, f.urls], [[], []]);
});

test('a parked ride draft cannot be replaced by an arrival or fuel form', async t => {
  const data = rideBoard('driver');
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  await f.press(copy.acceptRide);
  await f.input(copy.rideEtaLabel, '11'); await f.input(copy.rideSeats, '2');
  for (const label of [copy.addFuel, copy.endTrip]) assert.equal(f.props(label).disabled, true);
  assert.equal(f.props(copy.rideEtaLabel).value, '11');
  assert.equal(f.props(copy.rideSeats).value, '2');
  await f.press(copy.cancel);
  for (const label of [copy.addFuel, copy.endTrip]) assert.equal(f.props(label).disabled, false);
  await f.press(copy.addFuel);
  assert.equal(f.props(copy.acceptRide).disabled, true);
  assert.deepEqual(f.writes, []);
});

test('the pickup driver sees a name fallback and contact reminder once the delivery leaves recent history', async t => {
  const data = rideBoard('driver');
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  assert.ok(f.text().includes('Avery Example'));
  data.recent_trips = [];
  await f.advance(30000);
  assert.ok(!f.text().includes('Avery Example'));
  assert.ok(f.text().includes(copy.riderUnavailable));
  assert.ok(f.text().includes(copy.rideContact));
  assert.ok(f.has(copy.acceptRide) && f.has(copy.declineRide));
  assert.deepEqual(f.writes, []);
});

test('ride forms and confirmations expire with the board, and another driver’s route never supplies the rider name', async t => {
  const data = rideBoard('driver');
  data.recent_trips[0].driver_id = BREAK;
  const f = await mount({ mode: 'driver', read: async () => ready(data) }); t.after(f.close);
  assert.ok(!f.text().includes('Avery Example'));
  await f.press(copy.acceptRide); await f.input(copy.rideEtaLabel, '1'); await f.input(copy.rideSeats, '1');
  await f.press(copy.parkedAccept); await f.changeAccount(); await f.confirm(copy.parkedAccept);
  assert.ok(!f.has(copy.rideEtaLabel));
  await f.press(copy.declineRide); await f.press(copy.refresh); await f.confirm(copy.declineRide);
  assert.equal(f.writes.length, 0);
  data.rides = [];
  await f.advance(30000);
  assert.ok(!f.has(copy.acceptRide));
  assert.ok(f.text().includes(copy.rideRefresh));
  assert.equal(f.writes.length, 0);
});

test('declining an offer uses the displayed ride and an uncertain result only retries that UUID explicitly', async t => {
  const data = rideBoard('driver');
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async () => ({ status: 'uncertain' }) }); t.after(f.close);
  await f.press(copy.declineRide); await f.confirm(copy.declineRide);
  assert.deepEqual(f.writes[0].command, { mode: 'driver', checkin_id: OFFER_SHIFT, trip_id: TRIP, ride_id: RIDE,
    action: 'decline_pickup_ride', expected_fleet_id: FLEET, request_id: f.writes[0].command.request_id });
  await f.press(copy.refresh);
  await f.advance(60000); assert.equal(f.writes.length, 1);
  assert.equal(f.props(copy.checkOut).disabled, false);
  await f.press(retryLabel(copy.declineRide));
  assert.deepEqual(f.writes[1], f.writes[0]);
});

test('a truck handoff preserves the trip ID but a fresh pickup offer pins the new driver’s check-in', async t => {
  const data = rideBoard('manager');
  data.rides = [];
  const f = await mount({ read: async () => ready(data), write: async () => ({ status: 'rejected', reason: 'pickup_changed' }) });
  t.after(f.close);
  await f.press(offerFor('Avery Example')); await f.press(rideChoice);
  data.checkins[1].availability = 'break';
  data.checkins[2].availability = 'on_trip';
  Object.assign(data.active_trips[0], { driver_id: BREAK, driver_name: 'Casey Example' });
  await f.press(copy.refresh); await f.confirm(copy.offerPickup);
  assert.equal(f.writes.length, 0, 'stale prompt is no longer actionable');
  await f.press(offerFor('Avery Example'));
  await f.press(formatString(copy.pickupMatchUnit, { driver: 'Casey Example', unit: 'Truck 12' }));
  await f.confirm(copy.offerPickup);
  assert.equal(f.writes[0].command.ride_trip_id, RIDE_TRIP);
  assert.equal(f.writes[0].command.ride_checkin_id, data.checkins[2].id);
  assert.equal(f.writes[0].command.ride_relief_revision, 0);
  assert.ok(f.text().includes(copy.pickupChanged));
  assert.equal(f.writes.length, 1);
});

test('a retry of uncertain ride acceptance requires parked confirmation of the original seats and estimate', async t => {
  const data = rideBoard('driver');
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async () => ({ status: 'uncertain' }) });
  t.after(f.close);
  await f.press(copy.acceptRide); await f.input(copy.rideEtaLabel, '12'); await f.input(copy.rideSeats, '1');
  await f.press(copy.parkedAccept); await f.confirm(copy.parkedAccept);
  assert.equal(f.writes.length, 1);
  await f.press(copy.refresh); await f.press(retryLabel(copy.acceptRide));
  assert.equal(f.alerts.at(-1)[1], formatString(copy.rideConsent, { minutes: 12, seats: 1 }));
  assert.equal(f.writes.length, 1);
  await f.press(copy.refresh); await f.confirm(copy.parkedAccept);
  assert.equal(f.writes.length, 1, 'refresh makes the earlier retry stale');
  await f.press(retryLabel(copy.acceptRide)); await f.confirm(copy.parkedAccept);
  assert.deepEqual(f.writes[1], f.writes[0]);
});

for (const [reason, action, change] of [
  ['the rider cancels', copy.acceptRide, data => { data.rides = []; }],
  ['the ride is already accepted', copy.acceptRide, data => {
    Object.assign(data.rides[0], { accepted_at: stamp(0), eta_minutes: 12, seats: 1 });
  }],
  ['a different ride replaces it', copy.declineRide, data => { data.rides[0].id = randomUUID(); }],
  ['the driver shift changes', copy.declineRide, data => { data.checkins[0].id = randomUUID(); }],
  ['ride support is disabled', copy.withdrawPickup, data => { delete data.rides; delete data.checkins[0].pickup.offers_allowed; }],
  ['the withdrawal is visible', copy.withdrawPickup, data => { data.rides = []; }],
]) {
  test('an uncertain ' + action + ' retry expires when ' + reason, async t => {
    const mode = action === copy.withdrawPickup ? 'manager' : 'driver';
    const data = rideBoard(mode);
    const f = await mount({ mode, read: async () => ready(data), write: async () => ({ status: 'uncertain' }) });
    t.after(f.close);
    await f.press(mode === 'manager' ? withdrawFor('Avery Example') : action);
    if (action === copy.acceptRide) {
      await f.input(copy.rideEtaLabel, '12'); await f.input(copy.rideSeats, '1');
      await f.press(copy.parkedAccept); await f.confirm(copy.parkedAccept);
    } else await f.confirm(action);
    await f.press(copy.refresh);
    const retry = retryLabel(action);
    const oldRetry = f.props(retry).onPress;
    const ordinaryAction = mode === 'manager' ? copy.startDispatch : copy.addFuel;
    assert.equal(f.props(ordinaryAction).disabled, true);
    change(data);
    await f.press(copy.refresh);
    assert.ok(!f.has(retry));
    assert.ok(f.text().includes(copy.pickupRetryRetired));
    assert.equal(f.props(ordinaryAction).disabled, false);
    await f.invoke(oldRetry);
    if (action === copy.acceptRide) await f.confirm(copy.parkedAccept);
    assert.equal(f.writes.length, 1, 'the retired action is never sent again');
  });
}

for (const [reason, change] of [
  ['same operator returns after relief', data => { data.checkins[1].relief_revision += 2; }],
  ['selected shift changes', data => { data.checkins[1].id = randomUUID(); }],
  ['truck trip ends', data => { data.active_trips = []; data.checkins[1].availability = 'available'; }],
  ['pickup has an offer', data => { data.rides = [rideOffer()]; }],
  ['truck trip is reserved for another rider', data => {
    data.checkins[2].pickup = { ...waitingShift(stamp(3)).pickup, trip_id: randomUUID(), offers_allowed: true };
    data.rides = [{ ...rideOffer(), rider_driver_id: BREAK, trip_id: data.checkins[2].pickup.trip_id }];
  }],
]) {
  test('a manager can retry the same unresolved pickup offer only until the ' + reason, async t => {
    const data = rideBoard('manager');
    data.rides = [];
    const f = await mount({ read: async () => ready(data), write: async () => ({ status: 'uncertain' }) });
    t.after(f.close);
    await f.press(offerFor('Avery Example')); await f.press(rideChoice); await f.confirm(copy.offerPickup);
    await f.press(copy.refresh);
    const retry = retryLabel(copy.offerPickup);
    await f.press(retry);
    assert.equal(f.writes.length, 2);
    assert.deepEqual(f.writes[1], f.writes[0], 'same command, shift, relief revision and request ID');
    change(data);
    await f.press(copy.refresh);
    assert.ok(!f.has(retry));
    assert.ok(f.text().includes(copy.pickupRetryRetired));
    assert.equal(f.props(copy.startDispatch).disabled, false);
    assert.equal(f.writes.length, 2);
  });
}

test('pickup offers stay private without an explicit per-request opt-in and acknowledgment stays available', async t => {
  const data = rideBoard('manager');
  const pickup = data.checkins[0].pickup;
  data.rides = []; pickup.acknowledged_at = null; delete pickup.offers_allowed;
  const f = await mount({ read: async () => ready(data) }); t.after(f.close);
  assert.ok(!f.has(offerFor('Avery Example')));
  pickup.offers_allowed = false;
  await f.press(copy.refresh);
  assert.ok(f.text().includes(copy.pickupPrivate));
  assert.ok(!f.has(offerFor('Avery Example')) && !f.has(copy.allowPickupOffer));
  await f.press(acknowledgeLabel('Avery Example'));
  assert.equal(f.writes[0].command.action, 'acknowledge_pickup');
  assert.ok(!f.has(offerFor('Avery Example')));
  pickup.offers_allowed = true;
  await f.press(copy.refresh);
  assert.ok(f.has(offerFor('Avery Example')));
});

test('the waiting driver must opt in at each stop and can cancel or dismiss a stale consent prompt', async t => {
  const data = rideBoard('rider');
  const pickup = data.checkins[0].pickup;
  delete data.rides; pickup.offers_allowed = false;
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
    if (command.action === 'allow_pickup_offer') pickup.offers_allowed = true;
    return receipt(command);
  } }); t.after(f.close);
  assert.ok(!f.has(copy.allowPickupOffer));
  data.rides = []; delete pickup.offers_allowed;
  await f.press(copy.refresh); assert.ok(!f.has(copy.allowPickupOffer));
  pickup.offers_allowed = false; await f.press(copy.refresh);
  assert.ok(f.text().includes(copy.pickupPrivate));
  await f.press(copy.allowPickupOffer); await f.advance(30000);
  assert.equal(f.reads.length, 3, 'consent pauses automatic checks');
  assert.equal(f.alerts.at(-1)[1], copy.pickupSharingDetail);
  await f.confirm(copy.cancel);
  await f.press(copy.allowPickupOffer); await f.changeAccount(); await f.confirm(copy.allowPickupOffer);
  assert.equal(f.writes.length, 0);
  await f.press(copy.allowPickupOffer); await f.confirm(copy.allowPickupOffer);
  assert.deepEqual(f.writes[0].command, { mode: 'driver', action: 'allow_pickup_offer', trip_id: TRIP, checkin_id: SHIFT,
    sharing_confirmed: true, expected_fleet_id: FLEET, request_id: f.writes[0].command.request_id });
  assert.ok(!f.has(copy.allowPickupOffer));
  assert.ok(f.text().includes(copy.pickupSharingOn) && f.has(copy.cancelPickup));
  pickup.trip_id = randomUUID(); pickup.offers_allowed = false;
  await f.advance(30000);
  assert.ok(f.has(copy.allowPickupOffer));
  assert.equal(f.writes.length, 1);
  assert.deepEqual([f.locationCalls, f.urls], [[], []]);
});

test('uncertain pickup opt-in needs re-confirmation, permits cancellation and cannot follow a later pickup', async t => {
  const data = rideBoard('rider');
  data.rides = []; data.checkins[0].pickup.offers_allowed = false;
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
    if (command.action !== 'cancel_pickup') return { status: 'uncertain' };
    data.checkins[0].pickup = null;
    return receipt(command);
  } }); t.after(f.close);
  await f.press(copy.allowPickupOffer); await f.confirm(copy.allowPickupOffer);
  await f.press(copy.refresh);
  const retry = retryLabel(copy.allowPickupOffer);
  await f.press(retry);
  assert.equal(f.alerts.at(-1)[1], copy.pickupSharingDetail);
  assert.equal(f.writes.length, 1);
  await f.press(copy.refresh); await f.confirm(copy.allowPickupOffer);
  assert.equal(f.writes.length, 1);
  await f.press(retry); await f.confirm(copy.allowPickupOffer);
  assert.deepEqual(f.writes[0], f.writes[1]);
  await f.press(copy.refresh);
  assert.equal(f.props(copy.cancelPickup).disabled, false);
  await f.press(copy.cancelPickup); await f.confirm(copy.cancelPickup);
  assert.equal(f.writes[2].command.action, 'cancel_pickup');
  assert.ok(!f.has(retry));
  assert.equal(f.props(copy.markAvailable).disabled, false);
  data.checkins[0] = waitingShift();
  data.checkins[0].pickup = { ...data.checkins[0].pickup, trip_id: randomUUID(), offers_allowed: false };
  await f.press(copy.refresh);
  assert.ok(!f.has(retry) && f.has(copy.allowPickupOffer));
});

test('a pending checkout blocks sharing an earlier estimate and seats until the driver shift closes', async t => {
  const data = rideBoard('driver');
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async () => ({ status: 'uncertain' }) });
  t.after(f.close);
  await f.press(copy.acceptRide); await f.input(copy.rideEtaLabel, '8'); await f.input(copy.rideSeats, '2');
  await f.press(copy.parkedAccept); await f.confirm(copy.parkedAccept); await f.press(copy.refresh);
  await f.press(copy.checkOut); await f.confirm(copy.checkOut); await f.press(copy.refresh);
  assert.equal(f.props(retryLabel(copy.acceptRide)).disabled, true);
  assert.equal(f.props(retryLabel(copy.checkOut)).disabled, false);
  await f.press(retryLabel(copy.acceptRide)); await f.confirm(copy.parkedAccept);
  assert.equal(f.writes.length, 2);
  data.checkins = []; data.active_trips = []; data.rides = [];
  await f.press(copy.refresh);
  assert.ok(!f.has(retryLabel(copy.acceptRide)) && !f.has(retryLabel(copy.checkOut)));
  assert.equal(f.props(copy.checkIn).disabled, false);
});

for (const exit of [copy.cancelPickup, copy.checkOut]) {
  test('a pending ' + exit + ' blocks the earlier pickup sharing retry until the request closes', async t => {
    const data = rideBoard('rider');
    data.rides = []; data.checkins[0].pickup.offers_allowed = false;
    let attempts = 0;
    const f = await mount({ mode: 'driver', read: async () => ready(data), write: async command => {
      if (command.action === 'allow_pickup_offer' || ++attempts === 1) return { status: 'uncertain' };
      if (command.action === 'check_out') data.checkins = [];
      else data.checkins[0].pickup = null;
      return receipt(command);
    } });
    t.after(f.close);
    await f.press(copy.allowPickupOffer); await f.confirm(copy.allowPickupOffer); await f.press(copy.refresh);
    await f.press(exit); await f.confirm(exit); await f.press(copy.refresh);
    const sharingRetry = retryLabel(copy.allowPickupOffer);
    assert.equal(f.props(sharingRetry).disabled, true);
    assert.equal(f.props(retryLabel(exit)).disabled, false);
    // Exercise the hook guard independently of the disabled button.
    await f.press(sharingRetry); await f.confirm(copy.allowPickupOffer);
    assert.equal(f.writes.length, 2);
    await f.press(retryLabel(exit));
    assert.deepEqual(f.writes[2], f.writes[1]);
    assert.ok(!f.has(sharingRetry) && !f.has(retryLabel(exit)));
    assert.equal(f.props(exit === copy.checkOut ? copy.checkIn : copy.markAvailable).disabled, false);
  });
}

test('a fresh board showing opt-in already granted retires the old permission request without retrying', async t => {
  const data = rideBoard('rider');
  data.rides = []; data.checkins[0].pickup.offers_allowed = false;
  const f = await mount({ mode: 'driver', read: async () => ready(data), write: async () => ({ status: 'uncertain' }) });
  t.after(f.close);
  await f.press(copy.allowPickupOffer); await f.confirm(copy.allowPickupOffer);
  data.checkins[0].pickup.offers_allowed = true;
  await f.press(copy.refresh);
  assert.ok(!f.has(retryLabel(copy.allowPickupOffer)) && !f.has(copy.allowPickupOffer));
  assert.ok(f.text().includes(copy.pickupSharingOn));
  assert.equal(f.props(copy.confirmPickup).disabled, false);
  assert.equal(f.writes.length, 1);
});
