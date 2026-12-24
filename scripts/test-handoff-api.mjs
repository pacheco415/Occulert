import assert from 'node:assert/strict';
import { randomUUID as uuid } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { parseOperation, projectMutation, projectSnapshot, ERROR_STATUS } = require('../api/_lib/fleet-operations');
const invalid = /invalid_operations_response/;
const at = minute => new Date(Date.UTC(2026, 11, 17, 10, minute)).toISOString();

test('handoff writes require exact roles, identities, deliberate parked confirmations and trip-bound receipts', () => {
  const original = uuid(), replacement = uuid(), handoff_id = uuid();
  for (const [action, mode, checkin_id, fields] of [
    ['assign_relief', 'manager', original, { replacement_checkin_id: replacement, relief_revision: 2 }],
    ['withdraw_handoff', 'manager', original, { handoff_id }],
    ['accept_handoff', 'driver', replacement, { handoff_id, parked_confirmed: true }],
    ['decline_handoff', 'driver', replacement, { handoff_id }],
    ['complete_handoff', 'driver', original, { handoff_id, parked_confirmed: true }],
  ]) {
    const request_id = uuid(), trip_id = uuid();
    const data = { expected_fleet_id: uuid(), checkin_id, trip_id, ...fields };
    const command = { mode, action, request_id, ...data };
    const parsed = parseOperation(command);
    assert.deepEqual(parsed, { mode, action, request_id, data });
    for (const key of Object.keys(command)) {
      const missing = { ...command };
      delete missing[key];
      assert.equal(parseOperation(missing), null);
      assert.equal(parseOperation({ ...command, [key]: null }), null);
    }
    for (const changes of [{ mode: mode === 'manager' ? 'driver' : 'manager' }, { driver_id: uuid() },
      { owner_user_id: uuid() }, { accepted_at: at(1) }, { latitude: 0 }, { notes: 'private' },
      { parked_confirmed: false }, { parked_confirmed: 'true' }, { parked_confirmed: 1 }]) {
      assert.equal(parseOperation({ ...command, ...changes }), null);
    }
    if (!fields.parked_confirmed) assert.equal(parseOperation({ ...command, parked_confirmed: true }), null);
    if (action === 'assign_relief') {
      for (const relief_revision of [-1, 1.5, '0', 2147483648]) assert.equal(parseOperation({ ...command, relief_revision }), null);
      assert.equal(parseOperation({ ...command, handoff_id }), null);
      assert.equal(parseOperation({ ...command, replacement_checkin_id: original.toUpperCase() }), null);
    } else {
      assert.equal(parseOperation({ ...command, relief_revision: 1 }), null);
      assert.equal(parseOperation({ ...command, replacement_checkin_id: replacement }), null);
    }
    for (const replayed of [true, false]) {
      const receipt = { request_id, action, entity_id: trip_id, replayed };
      assert.deepEqual(projectMutation({ ...receipt, private_notes: 'hidden' }, parsed), receipt);
      for (const changes of [{ action: 'end_trip' }, { request_id: uuid() }, { entity_id: handoff_id }, { replayed: 1 }]) {
        assert.throws(() => projectMutation({ ...receipt, ...changes }, parsed), invalid);
      }
    }
  }
  assert.equal(ERROR_STATUS.handoff_changed, 409);
  assert.equal(ERROR_STATUS.replacement_unavailable, 409);
});

test('arrivals preserve omitted revisions and bind each explicit revision to its trip, including zero', () => {
  const request_id = uuid(), trip_id = uuid(), checkin_id = uuid();
  const data = { expected_fleet_id: uuid(), checkin_id, trip_id, odometer_end: 430, notes: 'Arrived' };
  const command = { mode: 'driver', action: 'end_trip', request_id, ...data };
  assert.deepEqual(parseOperation(command).data, data);
  for (const relief_revision of [null, undefined, -1, 0.5, '1', true, 2147483648, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(parseOperation({ ...command, relief_revision }), null);
  }
  for (const relief_revision of [0, 3, 2147483647]) {
    for (const needs_pickup of [false, true]) {
      const parsed = parseOperation({ ...command, relief_revision, needs_pickup });
      assert.deepEqual(parsed.data, { ...data, relief_revision, needs_pickup });
      for (const replayed of [true, false]) {
        const receipt = { request_id, action: 'end_trip', entity_id: trip_id, replayed };
        assert.deepEqual(projectMutation(receipt, parsed), receipt);
        assert.throws(() => projectMutation({ ...receipt, entity_id: checkin_id }, parsed), invalid);
      }
    }
  }
});

function board() {
  const truck = { id: uuid(), unit_number: 'R12', description: '', active: true, created_at: at(0) };
  const drivers = ['Jo', 'Lee'].map(name => ({ id: uuid(), name, active: true }));
  const trip = { id: uuid(), truck_id: truck.id, driver_id: drivers[0].id, driver_name: drivers[0].name,
    origin: 'West', destination: 'East', started_at: at(2), ended_at: null, status: 'active',
    odometer_start: null, odometer_end: null, start_notes: '', end_notes: '' };
  const checkins = drivers.map((driver, index) => ({
    id: uuid(), driver_id: driver.id, checked_in_at: at(index ? 3 : 1), availability: index ? 'available' : 'break',
    pickup: null, relief_revision: index ? 0 : 2, location_sharing: false, location_revision: 0, location: null,
    relief: index ? null : { trip_id: trip.id, requested_at: at(4), acknowledged_at: at(5) },
  }));
  const handoff = { id: uuid(), trip_id: trip.id, truck_id: truck.id, from_driver_id: drivers[0].id,
    to_driver_id: drivers[1].id, from_name: 'Jo', to_name: 'Lee', assigned_at: at(6), accepted_at: null, completed_at: null };
  return { version: 1, as_of: at(10), fleet: { id: uuid(), company_name: 'Example' }, viewer: { role: 'manager', driver_id: null },
    trucks: [truck], drivers, checkins, active_trips: [trip], recent_trips: [], fuel_entries: [], handoffs: [handoff],
    limits: { recent_trips: 100, fuel_entries: 100 } };
}
function forDriver(snapshot, id) {
  return { ...snapshot, viewer: { role: 'driver', driver_id: id },
    drivers: snapshot.drivers.filter(d => d.id === id), checkins: snapshot.checkins.filter(c => c.driver_id === id) };
}

test('only a manager or participant sees the assignment and no extra fields escape the projection', () => {
  const snapshot = board();
  for (const accepted_at of [null, at(7)]) {
    snapshot.handoffs[0].accepted_at = accepted_at;
    for (const view of [snapshot, ...snapshot.drivers.map(d => forDriver(snapshot, d.id))]) {
      const raw = structuredClone(view);
      Object.assign(raw.handoffs[0], { latitude: 5, reason: 'private', checkin_id: uuid(), token: 'hidden', fatigue_score: 90 });
      assert.deepEqual(projectSnapshot(raw, view.viewer.role), view);
    }
    assert.throws(() => projectSnapshot(forDriver(snapshot, uuid()), 'driver'), invalid);
  }
  for (const driver of snapshot.drivers) {
    const view = forDriver(snapshot, driver.id);
    assert.throws(() => projectSnapshot({ ...view, checkins: [] }, 'driver'), invalid);
  }
});

test('an open assignment must match a live trip, acknowledged request and available replacement', () => {
  const view = board();
  const row = view.handoffs[0];
  const reject = changes => assert.throws(() => projectSnapshot({ ...view, ...changes }, 'manager'), invalid);
  for (const change of [{ trip_id: uuid() }, { truck_id: uuid() }, { from_driver_id: uuid() }, { to_driver_id: uuid() },
    { to_driver_id: row.from_driver_id.toUpperCase() }, { from_name: 'x'.repeat(501) }, { to_name: 5 },
    { assigned_at: at(4) }, { assigned_at: at(11) }, { accepted_at: at(5) }, { accepted_at: at(11) },
    { accepted_at: 'bad' }, { completed_at: at(8) }, { accepted_at: at(8), completed_at: at(7) },
    { accepted_at: at(8), completed_at: at(11) }]) reject({ handoffs: [{ ...row, ...change }] });
  for (const key of Object.keys(row)) {
    const missing = { ...row };
    delete missing[key];
    reject({ handoffs: [missing] });
  }
  const [original, replacement] = view.checkins;
  reject({ checkins: [{ ...original, relief: { ...original.relief, acknowledged_at: null } }, replacement] });
  reject({ checkins: [original, { ...replacement, availability: 'break' }] });
  reject({ checkins: [original, { ...replacement, checked_in_at: at(7) }] });
  reject({ drivers: view.drivers.map(d => ({ ...d, active: false })) });
  reject({ active_trips: [...view.active_trips, { ...view.active_trips[0], id: uuid(), driver_id: row.to_driver_id }] });
  reject({ handoffs: null });
  reject({ handoffs: [row, { ...row, id: uuid() }] });
  const other = board();
  const duplicateReplacement = { ...other.handoffs[0], to_driver_id: row.to_driver_id };
  reject({ trucks: [...view.trucks, ...other.trucks], drivers: [...view.drivers, other.drivers[0]],
    checkins: [...view.checkins, other.checkins[0]], active_trips: [...view.active_trips, ...other.active_trips],
    handoffs: [row, duplicateReplacement] });
});

test('completion history is capped and ordered independently of the visible trip window and current roster', () => {
  const view = board();
  const done = { ...view.handoffs[0], accepted_at: at(7), completed_at: at(8), to_name: null };
  view.drivers = []; view.checkins = []; view.active_trips = [];
  view.handoffs = Array.from({ length: 50 }, () => ({ ...done, id: uuid(), trip_id: uuid() }));
  assert.deepEqual(projectSnapshot(view, 'manager'), view);
  const former = forDriver(view, done.from_driver_id);
  assert.deepEqual(projectSnapshot(former, 'driver'), former);
  assert.throws(() => projectSnapshot(forDriver(view, uuid()), 'driver'), invalid);
  for (const handoffs of [[...view.handoffs, done], [done, { ...done, id: done.id.toUpperCase() }],
    [done, { ...done, id: uuid(), completed_at: at(9) }]]) {
    assert.throws(() => projectSnapshot({ ...view, handoffs }, 'manager'), invalid);
  }
});

test('legacy responses omit handoffs and a later replacement can request relief on the original route', () => {
  const view = board();
  delete view.handoffs;
  assert.deepEqual(projectSnapshot(view, 'manager'), view);
  view.checkins[0].checked_in_at = at(3);
  assert.throws(() => projectSnapshot(view, 'manager'), invalid);
  view.handoffs = [];
  assert.deepEqual(projectSnapshot(view, 'manager'), view);
  view.checkins[0].checked_in_at = at(5);
  assert.throws(() => projectSnapshot(view, 'manager'), invalid);
});

test('ride offers, driver replies and withdrawal share the exact native and API contract', async () => {
  const { fleetOperationCommandFrom, fleetOperationReceiptFrom } = await import('../native-app/lib/fleetOperationsModel.ts');
  const base = { trip_id: uuid(), checkin_id: uuid(), expected_fleet_id: uuid(), request_id: uuid() };
  for (const fields of [
    { mode: 'driver', action: 'allow_pickup_offer', sharing_confirmed: true },
    { mode: 'manager', action: 'offer_pickup', ride_trip_id: uuid(), ride_checkin_id: uuid(), ride_relief_revision: 0 },
    { mode: 'manager', action: 'withdraw_pickup', ride_id: uuid() },
    { mode: 'driver', action: 'accept_pickup_ride', ride_id: uuid(), parked_confirmed: true, eta_minutes: 12, seats: 2 },
    { mode: 'driver', action: 'decline_pickup_ride', ride_id: uuid() },
  ]) {
    const command = { ...base, ...fields };
    const parsed = parseOperation(command);
    const { mode, action, request_id, ...data } = command;
    assert.deepEqual(parsed, { mode, action, request_id, data });
    assert.deepEqual(fleetOperationCommandFrom(command), command);
    const receipt = { request_id, action, entity_id: command.trip_id, replayed: true };
    assert.deepEqual(projectMutation(receipt, parsed), receipt);
    assert.deepEqual(fleetOperationReceiptFrom(receipt, command), receipt);
    assert.throws(() => projectMutation({ ...receipt, entity_id: uuid() }, parsed), invalid);
    const changes = [{ mode: mode === 'driver' ? 'manager' : 'driver' }, { driver_id: uuid() }, { latitude: 1 },
      { checkin_id: null }, { trip_id: null }, { parked_confirmed: false }, { eta_minutes: '2' }, { seats: 1.5 }];
    if (command.sharing_confirmed) changes.push({ sharing_confirmed: undefined }, { sharing_confirmed: false });
    if (command.ride_trip_id) {
      changes.push({ ride_checkin_id: null }, { ride_checkin_id: base.checkin_id }, { ride_trip_id: base.trip_id }, { ride_trip_id: null });
      for (const ride_relief_revision of [null, undefined, '0', -1, 1.5, 2147483648]) changes.push({ ride_relief_revision });
    }
    if (command.ride_id) changes.push({ ride_id: null });
    if (command.parked_confirmed) changes.push({ parked_confirmed: undefined }, { eta_minutes: 0 }, { eta_minutes: 181 },
      { eta_minutes: 2.5 }, { seats: 13 }, { seats: 0 }, { seats: '1' });
    for (const patch of changes) {
      const bad = { ...command, ...patch };
      assert.equal(parseOperation(bad), null);
      assert.throws(() => fleetOperationCommandFrom(bad));
    }
  }
});

test('ride snapshots use current check-ins, disclose no extra fields and cannot turn an offer into a confirmed ride', async () => {
  const { fleetOperationsFrom } = await import('../native-app/lib/fleetOperationsModel.ts');
  const snapshot = board();
  snapshot.handoffs = [];
  const [driver, rider] = snapshot.checkins;
  Object.assign(driver, { availability: 'on_trip', relief: null });
  Object.assign(rider, { availability: 'break', pickup: {
    trip_id: uuid(), destination: 'East', requested_at: at(4), acknowledged_at: at(5), offers_allowed: true,
  } });
  const ride = { id: uuid(), trip_id: rider.pickup.trip_id, ride_trip_id: snapshot.active_trips[0].id,
    rider_driver_id: rider.driver_id, driver_id: driver.driver_id, offered_at: at(6), accepted_at: null, eta_minutes: null, seats: null };
  assert.equal(fleetOperationsFrom(snapshot, 'manager').rides, undefined);
  const rejectBoth = view => {
    assert.throws(() => projectSnapshot(view, view.viewer.role), invalid);
    assert.throws(() => fleetOperationsFrom(view, view.viewer.role));
  };
  for (const accepted of [false, true]) {
    const row = accepted ? { ...ride, accepted_at: at(7), eta_minutes: 15, seats: 2 } : ride;
    snapshot.rides = [row];
    for (const view of [snapshot, ...snapshot.drivers.map(d => forDriver(snapshot, d.id))]) {
      const raw = structuredClone(view);
      Object.assign(raw.rides[0], { token: 'private', checkin_id: uuid(), longitude: 42 });
      assert.deepEqual(projectSnapshot(raw, view.viewer.role).rides, [row]);
      assert.deepEqual(fleetOperationsFrom(raw, view.viewer.role).rides, [row]);
    }
    rejectBoth(forDriver(snapshot, uuid()));
    rejectBoth({ ...snapshot, rides: [row, { ...row, id: uuid() }] });
    for (const changes of [{ offered_at: at(4) }, { offered_at: at(11) }, { accepted_at: at(5) }, { accepted_at: at(12) },
      { rider_driver_id: driver.driver_id }, { driver_id: uuid() }, { ride_trip_id: uuid() }, { trip_id: uuid() },
      { eta_minutes: accepted ? null : 2 }, { seats: accepted ? 0 : 1 }]) {
      rejectBoth({ ...snapshot, rides: [{ ...row, ...changes }] });
    }
    rejectBoth({ ...snapshot, active_trips: [] });
    rejectBoth({ ...snapshot, checkins: [driver, { ...rider, pickup: { ...rider.pickup, offers_allowed: false } }] });
    rejectBoth({ ...snapshot, checkins: [driver] });
    rejectBoth({ ...snapshot, checkins: [rider] });
  }
});
