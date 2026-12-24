import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const require = createRequire(import.meta.url);
const { parseOperation, projectSnapshot, projectMutation } = require('../api/_lib/fleet-operations');
const OWNER = '11111111-1111-4111-8111-111111111111', OTHER_OWNER = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333', PEER = '44444444-4444-4444-8444-444444444444', INACTIVE = '55555555-5555-4555-8555-555555555555';
const FLEET = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', OTHER_FLEET = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DRIVER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', PEER_DRIVER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const OWNER_DRIVER = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', INACTIVE_DRIVER = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const migration = readFileSync(new URL('../supabase/migrations/20261211050208_fleet_operations.sql', import.meta.url), 'utf8');
const reliefMigration = readFileSync(new URL('../supabase/migrations/20261218050500_fleet_driver_relief.sql', import.meta.url), 'utf8');
const tables = ['trucks', 'checkins', 'trips', 'fuel', 'requests'].map(suffix => 'fleet_operation_' + suffix);

async function fixture({ beforeRelief = false } = {}) {
  const db = new PGlite();
  await db.exec(`create schema auth; create role anon; create role authenticated; create role service_role bypassrls;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;`);
  const schema = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8').replace('create extension if not exists "pgcrypto";', '');
  await db.exec(schema);
  await db.exec(migration);
  if (!beforeRelief) await db.exec(reliefMigration);
  await db.exec(`grant usage on schema public,auth to anon,authenticated,service_role;
    grant select,insert,update,delete on fleets,drivers to service_role;
    insert into auth.users values ('${OWNER}'),('${OTHER_OWNER}'),('${USER}'),('${PEER}'),('${INACTIVE}');
    insert into fleets(id,owner_user_id,company_name) values ('${FLEET}','${OWNER}','Fixture Alpha'),('${OTHER_FLEET}','${OTHER_OWNER}','Fixture Beta');
    insert into drivers(id,fleet_id,user_id,name,active) values
      ('${DRIVER}','${FLEET}','${USER}','Driver One',true),('${PEER_DRIVER}','${FLEET}','${PEER}','Driver Two',true),
      ('${OWNER_DRIVER}','${OTHER_FLEET}','${OWNER}','Manager driving elsewhere',true),('${INACTIVE_DRIVER}','${FLEET}','${INACTIVE}','Inactive',false);
    set role service_role;`);
  const run = async (actor, mode, action, data = {}, id = randomUUID(), expectedFleet = mode === 'driver' && actor === OWNER ? OTHER_FLEET : actor === OTHER_OWNER ? OTHER_FLEET : FLEET) =>
    (await db.query('select public.fleet_operations_mutate($1::uuid,$2::text,$3::uuid,$4::text,$5::jsonb) as value',
      [actor, mode, id, action, JSON.stringify({ expected_fleet_id: expectedFleet, ...data })])).rows[0].value;
  const read = async (actor = OWNER, mode = 'manager') => {
    const value = (await db.query('select public.fleet_operations_snapshot($1::uuid,$2::text) as value', [actor, mode])).rows[0].value;
    assert.deepEqual(projectSnapshot(value, mode), value);
    return value;
  };
  return { db, run, read };
}

test('operations RPCs enforce roles, resolve manager and driver context separately, and keep direct clients out', async t => {
  const f = await fixture(); t.after(() => f.db.close());
  const managed = await f.read(), driven = await f.read(OWNER, 'driver');
  assert.equal(managed.fleet.id, FLEET); assert.equal(managed.viewer.role, 'manager'); assert.equal(managed.viewer.driver_id, null);
  assert.equal(driven.fleet.id, OTHER_FLEET); assert.equal(driven.viewer.driver_id, OWNER_DRIVER);
  assert.deepEqual(driven.drivers.map(d => d.id), [OWNER_DRIVER]);
  await assert.rejects(f.read(USER, 'manager'), /fleet_not_found/);
  await assert.rejects(f.read(INACTIVE, 'driver'), /driver_not_in_active_fleet/);
  await assert.rejects(f.run(USER, 'driver', 'register_truck', { unit_number: 'BAD' }), /manager_required/);
  await assert.rejects(f.run(OWNER, 'manager', 'check_in', { location_sharing: false }), /driver_required/);
  await assert.rejects(f.run(OWNER, 'manager', 'register_truck', { unit_number: 'Wrong context' }, randomUUID(), OTHER_FLEET), /fleet_changed/);
  await assert.rejects(f.run(OWNER, 'manager', 'register_truck', { unit_number: 'Injected', owner_id: OWNER }), /invalid_request/);
  assert.equal((await f.read()).trucks.length, 0);
  await f.db.exec('reset role');
  for (const role of ['anon', 'authenticated']) {
    for (const table of tables) {
      const p = (await f.db.query('select has_table_privilege($1,$2,\'SELECT\') as allowed', [role, table])).rows[0];
      assert.equal(p.allowed, false, role + ' ' + table);
    }
    await f.db.exec(`set role ${role}`);
    await assert.rejects(f.read(), /permission denied/);
    await assert.rejects(f.run(USER, 'driver', 'check_in', { location_sharing: false }), /permission denied/);
    await f.db.exec('reset role');
  }
  await f.db.exec('grant select on fleet_operation_trucks to authenticated; set role authenticated');
  assert.deepEqual((await f.db.query('select * from fleet_operation_trucks')).rows, []);
  await f.db.exec('reset role');
  const functions = (await f.db.query("select prosecdef,proconfig from pg_proc where proname like 'fleet_operations_%'")).rows;
  assert.equal(functions.length, 7);
  assert.ok(functions.every(row => row.prosecdef === false && row.proconfig.includes('search_path=public, pg_temp')));
});

test('check-ins preserve explicit consent, reject stale shift IDs and keep replayed requests from changing a new shift', async t => {
  const f = await fixture(); t.after(() => f.db.close());
  const request = randomUUID();
  const first = await f.run(USER, 'driver', 'check_in', { location_sharing: false }, request);
  const replay = await f.run(USER, 'driver', 'check_in', { location_sharing: false }, request);
  assert.equal(replay.replayed, true); assert.equal(replay.entity_id, first.entity_id);
  const shift = first.entity_id;
  assert.equal((await f.read(USER, 'driver')).checkins[0].location_sharing, false);
  await assert.rejects(f.run(USER, 'driver', 'check_in', { location_sharing: true }, request), /request_conflict/);
  await assert.rejects(f.run(USER, 'driver', 'check_in', { location_sharing: false }), /already_checked_in/);
  await assert.rejects(f.run(USER, 'driver', 'set_availability', { checkin_id: randomUUID(), availability: 'break' }), /checkin_changed/);
  await f.run(USER, 'driver', 'check_out', { checkin_id: shift });
  const next = await f.run(USER, 'driver', 'check_in', { location_sharing: false });
  await assert.rejects(f.run(USER, 'driver', 'check_out', { checkin_id: shift }), /checkin_changed/);
  assert.equal((await f.read(USER, 'driver')).checkins[0].id, next.entity_id);
  // Repeating a successful old request acknowledges it without reopening its shift.
  assert.equal((await f.run(USER, 'driver', 'check_in', { location_sharing: false }, request)).entity_id, shift);
  assert.equal((await f.read(USER, 'driver')).checkins[0].id, next.entity_id);
});

test('only the owner and reporting driver see the latest explicitly shared point; stale points are erased', async t => {
  const f = await fixture(); t.after(() => f.db.close());
  const { entity_id: shift } = await f.run(USER, 'driver', 'check_in', { location_sharing: false });
  await f.run(PEER, 'driver', 'check_in', { location_sharing: false });
  const point = { checkin_id: shift, location_revision: 0, latitude: 37.77, longitude: -122.42, accuracy_m: 12, observed_at: new Date().toISOString() };
  await assert.rejects(f.run(USER, 'driver', 'update_location', point), /location_sharing_off/);
  await f.run(USER, 'driver', 'set_location_sharing', { checkin_id: shift, location_revision: 0, enabled: true });
  point.location_revision = 1;
  const pointRequest = randomUUID();
  await f.run(USER, 'driver', 'update_location', point, pointRequest);
  const mine = (await f.read(USER, 'driver')).checkins;
  assert.equal(mine[0].location.latitude, point.latitude);
  assert.equal((await f.read()).checkins.find(c => c.driver_id === DRIVER).location.longitude, point.longitude);
  const peer = await f.read(PEER, 'driver');
  assert.equal(peer.checkins.length, 1); assert.equal(peer.checkins[0].driver_id, PEER_DRIVER); assert.equal(peer.checkins[0].location, null);
  assert.equal((await f.read(OTHER_OWNER, 'manager')).checkins.length, 0);
  await assert.rejects(f.run(USER, 'driver', 'update_location', point), /stale_location/);
  await assert.rejects(f.run(USER, 'driver', 'update_location', { ...point, observed_at: new Date(Date.now() + 120000).toISOString() }), /invalid_location/);
  await f.run(USER, 'driver', 'set_location_sharing', { checkin_id: shift, location_revision: 1, enabled: false });
  assert.equal((await f.run(USER, 'driver', 'update_location', point, pointRequest)).replayed, true);
  await assert.rejects(f.run(USER, 'driver', 'set_location_sharing', { checkin_id: shift, location_revision: 1, enabled: true }), /location_changed/);
  assert.equal((await f.read(USER, 'driver')).checkins[0].location_sharing, false);
  let stored = (await f.db.query('select latitude,longitude,accuracy_m,location_observed_at from fleet_operation_checkins where id=$1', [shift])).rows[0];
  assert.deepEqual(stored, { latitude: null, longitude: null, accuracy_m: null, location_observed_at: null });
  await f.run(USER, 'driver', 'set_location_sharing', { checkin_id: shift, location_revision: 2, enabled: true });
  await assert.rejects(f.run(USER, 'driver', 'update_location', { ...point, observed_at: new Date().toISOString() }), /location_changed/);
  await assert.rejects(f.run(USER, 'driver', 'set_location_sharing', { checkin_id: shift, location_revision: 1, enabled: true }), /location_changed/);
  assert.equal((await f.read(USER, 'driver')).checkins[0].location, null);
  assert.equal((await f.read(USER, 'driver')).checkins[0].location_revision, 3);
  await f.run(USER, 'driver', 'update_location', { ...point, location_revision: 3, observed_at: new Date().toISOString() });
  await f.db.query("update fleet_operation_checkins set location_observed_at=now()-interval '16 minutes' where id=$1", [shift]);
  assert.equal((await f.read()).checkins.find(c => c.driver_id === DRIVER).location, null);
  stored = (await f.db.query('select latitude,longitude,accuracy_m,location_observed_at from fleet_operation_checkins where id=$1', [shift])).rows[0];
  assert.deepEqual(stored, { latitude: null, longitude: null, accuracy_m: null, location_observed_at: null });
  const ledger = (await f.db.query('select * from fleet_operation_requests')).rows;
  assert.ok(ledger.every(r => /^[0-9a-f]{64}$/.test(r.request_hash)));
  assert.equal(JSON.stringify(ledger).includes('37.77'), false);
  assert.equal(JSON.stringify(ledger).includes('latitude'), false);
});

test('truck claims are atomic, trip endpoints are owner-scoped, and checkout releases assignments without claiming arrival', async t => {
  const f = await fixture(); t.after(() => f.db.close());
  const truck = (await f.run(OWNER, 'manager', 'register_truck', { unit_number: 'A-12', description: 'Fixture truck' })).entity_id;
  const secondTruck = (await f.run(OWNER, 'manager', 'register_truck', { unit_number: 'A-13' })).entity_id;
  const foreignTruck = (await f.run(OTHER_OWNER, 'manager', 'register_truck', { unit_number: 'B-12' })).entity_id;
  await assert.rejects(f.run(OWNER, 'manager', 'register_truck', { unit_number: 'a-12' }), /truck_exists/);
  const shifts = await Promise.all([f.run(USER, 'driver', 'check_in', { location_sharing: false }), f.run(PEER, 'driver', 'check_in', { location_sharing: false })]);
  const data = n => ({ checkin_id: shifts[n].entity_id, truck_id: truck, origin: 'Fixture Oakland', destination: 'Fixture San Jose', odometer_start: 12000, notes: 'Inspect before leaving' });
  // PGlite runs one connection. These competing calls execute the actual SQL
  // transaction and uniqueness constraints; this is not multi-connection stress evidence.
  const races = await Promise.allSettled([f.run(USER, 'driver', 'start_trip', data(0)), f.run(PEER, 'driver', 'start_trip', data(1))]);
  assert.equal(races.filter(r => r.status === 'fulfilled').length, 1);
  assert.match(String(races.find(r => r.status === 'rejected').reason), /truck_unavailable/);
  const winner = races[0].status === 'fulfilled' ? 0 : 1, actor = winner === 0 ? USER : PEER, other = winner === 0 ? PEER : USER;
  const trip = races[winner].value.entity_id, shift = shifts[winner].entity_id, otherShift = shifts[1 - winner].entity_id;
  assert.equal((await f.read()).active_trips.length, 1);
  assert.equal((await f.read(other, 'driver')).active_trips[0].destination, 'Fixture San Jose');
  await assert.rejects(f.run(actor, 'driver', 'start_trip', { ...data(winner), truck_id: secondTruck }), /driver_unavailable/);
  await assert.rejects(f.run(other, 'driver', 'start_trip', { ...data(1 - winner), truck_id: foreignTruck }), /truck_not_found/);
  await assert.rejects(f.run(actor, 'driver', 'set_availability', { checkin_id: shift, availability: 'break' }), /trip_active/);
  await assert.rejects(f.run(other, 'driver', 'end_trip', { checkin_id: otherShift, trip_id: trip }), /trip_not_found/);
  await assert.rejects(f.run(actor, 'driver', 'end_trip', { checkin_id: shift, trip_id: trip, odometer_end: 11999 }), /odometer_reversed/);
  await f.run(actor, 'driver', 'end_trip', { checkin_id: shift, trip_id: trip, odometer_end: 12040, notes: 'Parked at destination' });
  assert.equal((await f.read(actor, 'driver')).checkins[0].availability, 'available');
  assert.equal((await f.read(actor, 'driver')).checkins[0].pickup, null);
  assert.equal((await f.read()).recent_trips[0].status, 'completed');
  await f.run(actor, 'driver', 'set_location_sharing', { checkin_id: shift, location_revision: 0, enabled: true });
  await f.run(actor, 'driver', 'update_location', { checkin_id: shift, location_revision: 1, latitude: 0, longitude: 0, accuracy_m: 0, observed_at: new Date().toISOString() });
  const next = await f.run(actor, 'driver', 'start_trip', data(winner));
  await f.run(actor, 'driver', 'check_out', { checkin_id: shift });
  const final = await f.read();
  assert.equal(final.active_trips.length, 0);
  assert.equal(final.recent_trips.find(r => r.id === next.entity_id).status, 'checked_out');
  assert.equal(final.checkins.some(c => c.id === shift), false);
  assert.deepEqual((await f.db.query('select latitude,location_sharing from fleet_operation_checkins where id=$1', [shift])).rows[0], { latitude: null, location_sharing: false });
  await assert.rejects(f.run(actor, 'driver', 'end_trip', { checkin_id: shift, trip_id: next.entity_id }), /not_checked_in/);
  assert.equal((await f.read()).recent_trips.find(r => r.id === next.entity_id).status, 'checked_out');
});

async function pickupFixture(t, options) {
  const f = await fixture(options); t.after(() => f.db.close());
  const truck_id = (await f.run(OWNER, 'manager', 'register_truck', { unit_number: 'Pickup-1' })).entity_id;
  const driver = (action, data, id) => f.run(USER, 'driver', action, data, id);
  const acknowledge = (data, id) => f.run(OWNER, 'manager', 'acknowledge_pickup', data, id);
  const checkIn = async () => (await driver('check_in', { location_sharing: false })).entity_id;
  const start = async checkin_id => ({
    checkin_id,
    trip_id: (await driver('start_trip', { checkin_id, truck_id, origin: 'Depot', destination: 'Branch', odometer_start: 120 })).entity_id,
  });
  const mine = async () => (await f.read(USER, 'driver')).checkins[0];
  return { ...f, driver, acknowledge, checkIn, start, mine };
}

test('delivery with pickup is atomic and only the requesting driver and fleet owner see the request', async t => {
  const f = await pickupFixture(t);
  const checkin_id = await f.checkIn(), trip = await f.start(checkin_id);
  const peer = (await f.run(PEER, 'driver', 'check_in', { location_sharing: false })).entity_id;
  const end = { ...trip, needs_pickup: true }, request = randomUUID();
  for (const needs_pickup of [null, 1, 'true']) {
    await assert.rejects(f.driver('end_trip', { ...trip, needs_pickup }), /invalid_request/);
  }
  await assert.rejects(f.driver('end_trip', { ...end, odometer_end: 119 }, request), /odometer_reversed/);
  assert.equal((await f.mine()).availability, 'on_trip');
  assert.equal((await f.mine()).pickup, null);
  assert.equal((await f.driver('end_trip', end, request)).entity_id, trip.trip_id);
  await assert.rejects(f.driver('end_trip', { ...trip, needs_pickup: false }, request), /request_conflict/);
  const manager = await f.read(), own = await f.mine();
  assert.equal(manager.active_trips.length, 0);
  assert.equal(manager.recent_trips[0].status, 'completed');
  assert.equal(own.availability, 'break');
  assert.deepEqual(own.pickup, { trip_id: trip.trip_id, destination: 'Branch',
    requested_at: manager.recent_trips[0].ended_at, acknowledged_at: null });
  assert.deepEqual(manager.checkins.find(row => row.id === checkin_id).pickup, own.pickup);
  const other = await f.read(PEER, 'driver');
  assert.deepEqual(other.checkins.map(row => row.pickup), [null]);
  assert.equal(other.recent_trips[0].id, trip.trip_id);
  assert.doesNotMatch(JSON.stringify(other.recent_trips), /pickup|acknowledged_at|requested_at/);
  assert.deepEqual((await f.read(OTHER_OWNER, 'manager')).checkins, []);
  await assert.rejects(f.driver('set_availability', { checkin_id, availability: 'available' }), /pickup_pending/);
  await assert.rejects(f.start(checkin_id), /driver_unavailable/);
  await assert.rejects(f.driver('acknowledge_pickup', trip), /manager_required/);
  await assert.rejects(f.run(OTHER_OWNER, 'manager', 'acknowledge_pickup', trip), /pickup_changed/);
  await assert.rejects(f.acknowledge({ ...trip, checkin_id: peer }), /pickup_changed/);
  await assert.rejects(f.acknowledge({ ...trip, acknowledged_at: own.pickup.requested_at }), /invalid_request/);
  for (const action of ['confirm_pickup', 'cancel_pickup']) {
    await assert.rejects(f.run(OWNER, 'manager', action, trip), /driver_required/);
    await assert.rejects(f.run(PEER, 'driver', action, trip), /pickup_changed/);
    await assert.rejects(f.run(PEER, 'driver', action, { ...trip, checkin_id: peer }), /pickup_changed/);
  }
  assert.deepEqual(await f.mine(), own);
  const ack = randomUUID();
  assert.equal((await f.acknowledge(trip, ack)).entity_id, trip.trip_id);
  const seen = await f.mine();
  assert.ok(Date.parse(seen.pickup.acknowledged_at) >= Date.parse(own.pickup.requested_at));
  assert.deepEqual(seen, { ...own, pickup: { ...own.pickup, acknowledged_at: seen.pickup.acknowledged_at } });
  assert.equal((await f.acknowledge(trip, ack)).replayed, true);
  await f.acknowledge(trip);
  assert.deepEqual(await f.mine(), seen);
  const confirm = randomUUID();
  assert.equal((await f.driver('confirm_pickup', trip, confirm)).entity_id, trip.trip_id);
  assert.deepEqual(await f.mine(), { ...own, pickup: null });
  await assert.rejects(f.start(checkin_id), /driver_unavailable/);
  await f.driver('set_availability', { checkin_id, availability: 'available' });
  const next = await f.start(checkin_id);
  await f.driver('end_trip', { ...next, needs_pickup: true });
  const pending = await f.mine();
  // A lost response for an earlier delivery must never replace or close a later request.
  assert.equal((await f.driver('end_trip', end, request)).replayed, true);
  assert.equal((await f.acknowledge(trip, ack)).replayed, true);
  assert.equal((await f.driver('confirm_pickup', trip, confirm)).replayed, true);
  await assert.rejects(f.acknowledge(trip), /pickup_changed/);
  await assert.rejects(f.driver('cancel_pickup', trip), /pickup_changed/);
  await assert.rejects(f.driver('confirm_pickup', trip), /pickup_changed/);
  assert.deepEqual(await f.mine(), pending);
  assert.equal((await f.driver('cancel_pickup', next)).entity_id, next.trip_id);
  assert.deepEqual(await f.mine(), { ...own, pickup: null });
});

test('pickup can be confirmed before acknowledgement and is cleared on checkout or membership changes', async t => {
  const f = await pickupFixture(t);
  const shift = await f.checkIn(), first = await f.start(shift);
  await f.driver('end_trip', { ...first, needs_pickup: false });
  assert.equal((await f.mine()).availability, 'available');
  assert.equal((await f.mine()).pickup, null);
  const second = await f.start(shift);
  await f.driver('end_trip', { ...second, needs_pickup: true });
  await f.driver('confirm_pickup', second);
  assert.equal((await f.mine()).availability, 'break');
  assert.equal((await f.mine()).pickup, null);
  await assert.rejects(f.acknowledge(second), /pickup_changed/);
  await f.driver('set_availability', { checkin_id: shift, availability: 'available' });
  const third = await f.start(shift);
  await f.driver('end_trip', { ...third, needs_pickup: true });
  await f.acknowledge(third);
  await f.driver('check_out', { checkin_id: shift });
  assert.deepEqual((await f.read()).checkins, []);
  const newShift = await f.checkIn();
  assert.equal((await f.mine()).pickup, null);
  await assert.rejects(f.acknowledge(third), /pickup_changed/);
  const fourth = await f.start(newShift);
  await f.driver('end_trip', { ...fourth, needs_pickup: true });
  await f.db.query('update drivers set fleet_id=$1 where id=$2', [OTHER_FLEET, DRIVER]);
  assert.deepEqual((await f.read()).checkins, []);
  assert.deepEqual((await f.read(OTHER_OWNER, 'manager')).checkins, []);
  await assert.rejects(f.acknowledge(fourth), /pickup_changed/);
  const stored = (await f.db.query('select status,pickup_pending,pickup_acknowledged_at from fleet_operation_trips')).rows;
  assert.equal(stored.length, 4);
  assert.ok(stored.every(row => row.status === 'completed' && !row.pickup_pending && row.pickup_acknowledged_at === null));
});

test('an open pickup outlives the 100-trip movement window and does not reserve the truck', async t => {
  const f = await pickupFixture(t);
  const trip = await f.start(await f.checkIn());
  await f.driver('end_trip', { ...trip, needs_pickup: true });
  const peer = (await f.run(PEER, 'driver', 'check_in', { location_sharing: false })).entity_id;
  const truck = (await f.read()).trucks[0].id;
  const next = (await f.run(PEER, 'driver', 'start_trip', {
    checkin_id: peer, truck_id: truck, origin: 'Branch', destination: 'Depot',
  })).entity_id;
  await f.run(PEER, 'driver', 'end_trip', { checkin_id: peer, trip_id: next });
  await f.db.query(`insert into fleet_operation_trips
    (fleet_id,truck_id,driver_id,driver_name,checkin_id,origin,destination,status,started_at,ended_at)
    select $1,$2,$3,'Driver Two',$4,'Depot','Branch','completed',now(),now() from generate_series(1,100)`,
    [FLEET, truck, PEER_DRIVER, peer]);
  for (const snapshot of [await f.read(), await f.read(USER, 'driver')]) {
    assert.equal(snapshot.recent_trips.length, 100);
    assert.equal(snapshot.recent_trips.some(row => row.id === trip.trip_id), false);
    assert.equal(snapshot.checkins.find(row => row.id === trip.checkin_id).pickup.trip_id, trip.trip_id);
  }
  await f.acknowledge(trip);
  assert.ok((await f.mine()).pickup.acknowledged_at);
});

test('pickup commands require explicit booleans, matching roles, scoped IDs and trip-bound receipts', () => {
  const ids = { expected_fleet_id: FLEET, checkin_id: randomUUID(), trip_id: randomUUID() };
  const end = { ...ids, mode: 'driver', action: 'end_trip', request_id: randomUUID() };
  assert.deepEqual(parseOperation(end).data, ids);
  assert.deepEqual(parseOperation({ ...end, needs_pickup: false }).data, { ...ids, needs_pickup: false });
  for (const needs_pickup of [null, 0, 1, 'true', 'false', []]) assert.equal(parseOperation({ ...end, needs_pickup }), null);
  for (const action of ['end_trip', 'acknowledge_pickup', 'confirm_pickup', 'cancel_pickup']) {
    const mode = action === 'acknowledge_pickup' ? 'manager' : 'driver';
    const data = action === 'end_trip' ? { ...ids, needs_pickup: true } : ids;
    const request_id = randomUUID(), command = { action, mode, request_id, ...data };
    const parsed = parseOperation(command);
    assert.deepEqual(parsed, { action, mode, request_id, data });
    for (const invalid of [{ mode: mode === 'manager' ? 'driver' : 'manager' }, { trip_id: null },
      { checkin_id: 'bad' }, { expected_fleet_id: undefined }, { driver_id: DRIVER }, { acknowledged_at: null }, { destination: 'Override' }]) {
      assert.equal(parseOperation({ ...command, ...invalid }), null);
    }
    if (action !== 'end_trip') assert.equal(parseOperation({ ...command, needs_pickup: true }), null);
    const receipt = { request_id, action, entity_id: ids.trip_id, replayed: false };
    assert.deepEqual(projectMutation(receipt, parsed), receipt);
    assert.throws(() => projectMutation({ ...receipt, entity_id: ids.checkin_id }, parsed), /invalid_operations_response/);
  }
});

test('relief upgrades existing trips, keeps the truck claimed and limits the request to the driver and owner', async t => {
  const f = await pickupFixture(t, { beforeRelief: true });
  const trip = await f.start(await f.checkIn());
  const peer = (await f.run(PEER, 'driver', 'check_in', { location_sharing: false })).entity_id;
  const before = await f.mine();
  const board = await f.read(PEER, 'driver');
  await f.db.exec('reset role');
  await f.db.exec(reliefMigration);
  await f.db.exec('set role service_role');
  assert.deepEqual(await f.mine(), { ...before, relief_revision: 0, relief: null });
  const open = { ...trip, relief_revision: 0, parked_confirmed: true };
  for (const parked_confirmed of [undefined, null, false, 'true', 1]) {
    await assert.rejects(f.driver('request_relief', { ...open, parked_confirmed }), /invalid_request/);
  }
  for (const extra of [{ reason: 'private' }, { latitude: 0 }, { relief_revision: 0.5 }, { relief_revision: '0' }]) {
    await assert.rejects(f.driver('request_relief', { ...open, ...extra }), /invalid_request/);
  }
  await assert.rejects(f.run(OWNER, 'manager', 'request_relief', open), /driver_required/);
  await assert.rejects(f.run(PEER, 'driver', 'request_relief', open), /relief_changed/);
  await assert.rejects(f.driver('request_relief', { ...open, trip_id: randomUUID() }), /relief_changed/);
  const receipt = await f.driver('request_relief', open);
  assert.equal(receipt.entity_id, trip.trip_id);
  const own = await f.mine(), pending = { ...trip, relief_revision: 1 };
  assert.ok(Date.parse(own.relief.requested_at) >= Date.parse(board.active_trips[0].started_at));
  assert.deepEqual(own, { ...before, availability: 'break', relief_revision: 1,
    relief: { trip_id: trip.trip_id, requested_at: own.relief.requested_at, acknowledged_at: null } });
  assert.deepEqual((await f.read()).checkins.find(row => row.id === trip.checkin_id), own);
  const other = await f.read(PEER, 'driver');
  assert.deepEqual(other.checkins.map(row => row.relief), [null]);
  assert.deepEqual(other.active_trips, board.active_trips);
  assert.deepEqual((await f.read(OTHER_OWNER, 'manager')).checkins, []);
  await assert.rejects(f.run(OTHER_OWNER, 'manager', 'acknowledge_relief', pending), /relief_changed/);
  await assert.rejects(f.driver('acknowledge_relief', pending), /manager_required/);
  await assert.rejects(f.run(OWNER, 'manager', 'close_relief', pending), /driver_required/);
  await assert.rejects(f.run(PEER, 'driver', 'close_relief', pending), /relief_changed/);
  await assert.rejects(f.run(OWNER, 'manager', 'acknowledge_relief', { ...pending, checkin_id: peer }), /relief_changed/);
  await assert.rejects(f.driver('request_relief', { ...open, relief_revision: 1 }), /relief_pending/);
  await assert.rejects(f.driver('end_trip', { ...trip, needs_pickup: true }), /relief_pending/);
  await assert.rejects(f.driver('set_availability', { checkin_id: trip.checkin_id, availability: 'available' }), /trip_active/);
  await assert.rejects(f.start(trip.checkin_id), /driver_unavailable/);
  await assert.rejects(f.run(PEER, 'driver', 'start_trip', {
    checkin_id: peer, truck_id: board.active_trips[0].truck_id, origin: 'Depot', destination: 'Branch',
  }), /truck_unavailable/);
  assert.deepEqual(await f.mine(), own);
});

test('first acknowledgment is stable and delayed relief commands cannot affect a reopened request on the same trip', async t => {
  const f = await pickupFixture(t);
  const trip = await f.start(await f.checkIn());
  const start = { ...trip, parked_confirmed: true, relief_revision: 0 }, first = { ...trip, relief_revision: 1 };
  const request = randomUUID(), ack = randomUUID(), close = randomUUID();
  const acknowledge = (data, id) => f.run(OWNER, 'manager', 'acknowledge_relief', data, id);
  await f.driver('request_relief', start, request);
  const opened = await f.mine();
  assert.equal((await acknowledge(first, ack)).entity_id, trip.trip_id);
  const seen = await f.mine();
  assert.ok(Date.parse(seen.relief.acknowledged_at) >= Date.parse(opened.relief.requested_at));
  assert.deepEqual(seen, { ...opened, relief: { ...opened.relief, acknowledged_at: seen.relief.acknowledged_at } });
  await acknowledge(first);
  assert.deepEqual(await f.mine(), seen);
  assert.equal((await f.driver('close_relief', first, close)).entity_id, trip.trip_id);
  const closed = await f.mine();
  assert.deepEqual(closed, { ...opened, availability: 'on_trip', relief: null, relief_revision: 2 });
  assert.equal((await f.read()).active_trips[0].id, trip.trip_id);
  await assert.rejects(f.driver('request_relief', start), /relief_changed/);
  const second = { ...start, relief_revision: 2 };
  await assert.rejects(f.driver('request_relief', second, request), /request_conflict/);
  await f.driver('request_relief', second);
  const pending = await f.mine();
  assert.equal(pending.relief_revision, 3);
  assert.equal(pending.relief.acknowledged_at, null);
  assert.equal((await f.driver('request_relief', start, request)).replayed, true);
  assert.equal((await acknowledge(first, ack)).replayed, true);
  assert.equal((await f.driver('close_relief', first, close)).replayed, true);
  await assert.rejects(acknowledge(first), /relief_changed/);
  await assert.rejects(f.driver('close_relief', first), /relief_changed/);
  assert.deepEqual(await f.mine(), pending);
  await f.driver('close_relief', { ...trip, relief_revision: 3 });
  await f.driver('end_trip', { ...trip, needs_pickup: true });
  const delivered = await f.mine();
  assert.equal(delivered.pickup.trip_id, trip.trip_id);
  assert.equal(delivered.relief, null);
  await assert.rejects(f.driver('request_relief', { ...start, relief_revision: 4 }), /relief_changed/);
});

test('checkout and membership changes clear pending relief without recording an arrival or leaking into history', async t => {
  const f = await pickupFixture(t);
  for (const status of ['checked_out', 'membership_changed']) {
    const trip = await f.start(await f.checkIn());
    await f.driver('request_relief', { ...trip, relief_revision: 0, parked_confirmed: true });
    const pending = { ...trip, relief_revision: 1 };
    await f.run(OWNER, 'manager', 'acknowledge_relief', pending);
    if (status === 'checked_out') await f.driver('check_out', { checkin_id: trip.checkin_id });
    else await f.db.query('update drivers set fleet_id=$1 where id=$2', [OTHER_FLEET, DRIVER]);
    const record = (await f.db.query('select status,relief_requested_at,relief_acknowledged_at from fleet_operation_trips where id=$1', [trip.trip_id])).rows[0];
    assert.deepEqual(record, { status, relief_requested_at: null, relief_acknowledged_at: null });
    const view = await f.read();
    assert.deepEqual(view.checkins, []);
    assert.deepEqual(view.active_trips, []);
    assert.doesNotMatch(JSON.stringify(view.recent_trips), /relief|requested_at|acknowledged_at/);
    await assert.rejects(f.run(OWNER, 'manager', 'acknowledge_relief', pending), /relief_changed/);
  }
  assert.deepEqual((await f.read(OTHER_OWNER, 'manager')).checkins, []);
});

test('relief payloads require exact roles, parked confirmation, identifiers, integer revisions and trip-bound receipts', () => {
  for (const action of ['request_relief', 'acknowledge_relief', 'close_relief']) {
    const data = { expected_fleet_id: FLEET, checkin_id: randomUUID(), trip_id: randomUUID(), relief_revision: 0 };
    if (action === 'request_relief') data.parked_confirmed = true;
    const mode = action === 'acknowledge_relief' ? 'manager' : 'driver';
    const request_id = randomUUID(), command = { action, mode, request_id, ...data };
    const operation = parseOperation(command);
    assert.deepEqual(operation, { action, mode, request_id, data });
    for (const invalid of [{ mode: mode === 'driver' ? 'manager' : 'driver' }, { checkin_id: null }, { trip_id: null },
      { expected_fleet_id: null }, { driver_id: DRIVER }, { notes: 'private' }, { reason: 'private' }, { latitude: 0 },
      { acknowledged_at: null }, { relief_revision: undefined }, { relief_revision: -1 }, { relief_revision: 1.1 },
      { relief_revision: '0' }, { relief_revision: 2147483648 }]) assert.equal(parseOperation({ ...command, ...invalid }), null);
    for (const parked_confirmed of action === 'request_relief' ? [undefined, null, 'true', 1, false] : [true]) {
      assert.equal(parseOperation({ ...command, parked_confirmed }), null);
    }
    const receipt = { request_id, action, entity_id: data.trip_id, replayed: false };
    assert.deepEqual(projectMutation(receipt, operation), receipt);
    assert.throws(() => projectMutation({ ...receipt, entity_id: data.checkin_id }, operation), /invalid_operations_response/);
  }
});

test('relief responses must refer to the same active driver and trip, with no embedded health or position details', async t => {
  const f = await pickupFixture(t);
  const trip = await f.start(await f.checkIn());
  await f.driver('request_relief', { ...trip, parked_confirmed: true, relief_revision: 0 });
  const view = await f.read(USER, 'driver'), shift = view.checkins[0];
  const project = (changes, active_trips = view.active_trips) =>
    projectSnapshot({ ...view, checkins: [{ ...shift, ...changes }], active_trips }, 'driver');
  assert.deepEqual(project({ relief: { ...shift.relief, reason: 'private', latitude: 5, fatigue_score: 20 } }), view);
  for (const changes of [{ relief: undefined }, { relief_revision: undefined }, { relief_revision: 1.5 }, { availability: 'on_trip' },
    { pickup: { ...shift.relief, destination: 'Depot' } }]) assert.throws(() => project(changes), /invalid_operations_response/);
  const future = new Date(Date.parse(view.as_of) + 60000).toISOString();
  for (const invalid of [{ trip_id: randomUUID() }, { requested_at: 'unknown' }, { requested_at: '1970-01-01T00:00:00Z' },
    { acknowledged_at: '1970-01-01T00:00:00Z' }, { requested_at: future }, { acknowledged_at: future }]) {
    assert.throws(() => project({ relief: { ...shift.relief, ...invalid } }), /invalid_operations_response/);
  }
  assert.throws(() => project({}, []), /invalid_operations_response/);
  assert.throws(() => project({}, [{ ...view.active_trips[0], driver_id: PEER_DRIVER }]), /invalid_operations_response/);
});

test('fuel supports unknown quantity, actual zero cost, owned trip scope and stable UUID retries', async t => {
  const f = await fixture(); t.after(() => f.db.close());
  const truck = (await f.run(OWNER, 'manager', 'register_truck', { unit_number: 'Fuel-1' })).entity_id;
  const shift = (await f.run(USER, 'driver', 'check_in', { location_sharing: false })).entity_id;
  const peerShift = (await f.run(PEER, 'driver', 'check_in', { location_sharing: false })).entity_id;
  const trip = (await f.run(USER, 'driver', 'start_trip', { checkin_id: shift, truck_id: truck, origin: 'Depot', destination: 'Branch' })).entity_id;
  const payload = { checkin_id: shift, truck_id: truck, trip_id: trip, notes: 'Fuel added; quantity not recorded', total_cost: 0 };
  const id = randomUUID();
  const saved = await f.run(USER, 'driver', 'add_fuel', payload, id);
  const repeated = await f.run(USER, 'driver', 'add_fuel', payload, id);
  assert.equal(repeated.replayed, true); assert.equal(repeated.entity_id, saved.entity_id);
  assert.equal((await f.read()).fuel_entries.length, 1);
  const fuel = (await f.read(USER, 'driver')).fuel_entries[0];
  assert.equal(fuel.quantity, null); assert.equal(fuel.unit, 'gallons'); assert.equal(fuel.total_cost, 0);
  assert.equal((await f.read(PEER, 'driver')).fuel_entries.length, 0);
  await assert.rejects(f.run(USER, 'driver', 'add_fuel', { ...payload, quantity: 2 }, id), /request_conflict/);
  await assert.rejects(f.run(PEER, 'driver', 'add_fuel', { ...payload, checkin_id: peerShift }), /trip_not_found/);
  for (const quantity of [0, -1, 10001, '3']) await assert.rejects(f.run(USER, 'driver', 'add_fuel', { ...payload, quantity }), /invalid_request/);
  await f.run(USER, 'driver', 'check_out', { checkin_id: shift });
  await assert.rejects(f.run(USER, 'driver', 'add_fuel', payload), /not_checked_in/);
});

test('fleet membership changes immediately close shifts and trips and erase location, including different context consent', async t => {
  const f = await fixture(); t.after(() => f.db.close());
  const truck = (await f.run(OWNER, 'manager', 'register_truck', { unit_number: 'Transfer-1' })).entity_id;
  const shift = (await f.run(USER, 'driver', 'check_in', { location_sharing: true })).entity_id;
  await f.run(USER, 'driver', 'update_location', { checkin_id: shift, location_revision: 0, latitude: 20, longitude: 30, accuracy_m: 8, observed_at: new Date().toISOString() });
  const trip = (await f.run(USER, 'driver', 'start_trip', { checkin_id: shift, truck_id: truck, origin: 'A', destination: 'B' })).entity_id;
  await f.db.query('update drivers set fleet_id=$1 where id=$2', [OTHER_FLEET, DRIVER]);
  const stale = (await f.db.query('select checked_out_at,latitude,location_sharing from fleet_operation_checkins where id=$1', [shift])).rows[0];
  assert.ok(stale.checked_out_at); assert.equal(stale.latitude, null); assert.equal(stale.location_sharing, false);
  assert.equal((await f.db.query('select status from fleet_operation_trips where id=$1', [trip])).rows[0].status, 'membership_changed');
  assert.equal((await f.read()).checkins.length, 0);
  const changed = await f.read(USER, 'driver');
  assert.equal(changed.fleet.id, OTHER_FLEET); assert.equal(changed.checkins.length, 0); assert.equal(changed.recent_trips.length, 0);
  await assert.rejects(f.run(USER, 'driver', 'check_in', { location_sharing: true }), /fleet_changed/);
  const newShift = await f.run(USER, 'driver', 'check_in', { location_sharing: false }, randomUUID(), OTHER_FLEET);
  await f.db.query('update drivers set active=false where id=$1', [DRIVER]);
  await assert.rejects(f.read(USER, 'driver'), /driver_not_in_active_fleet/);
  assert.ok((await f.db.query('select checked_out_at from fleet_operation_checkins where id=$1', [newShift.entity_id])).rows[0].checked_out_at);
});

test('trip operator names are captured from the locked driver and do not expose later other-fleet profile changes', async t => {
  const f = await fixture(); t.after(() => f.db.close());
  const truck = (await f.run(OWNER, 'manager', 'register_truck', { unit_number: 'Name-1' })).entity_id;
  const shift = (await f.run(USER, 'driver', 'check_in', { location_sharing: false })).entity_id;
  const command = { checkin_id: shift, truck_id: truck, origin: 'First depot', destination: 'First branch' };
  await assert.rejects(f.run(USER, 'driver', 'start_trip', { ...command, driver_name: 'Caller-selected operator' }), /invalid_request/);
  assert.equal(parseOperation({ mode: 'driver', action: 'start_trip', request_id: randomUUID(), expected_fleet_id: FLEET,
    ...command, driver_name: 'Caller-selected operator' }), null);
  const firstRequest = randomUUID();
  const first = (await f.run(USER, 'driver', 'start_trip', command, firstRequest)).entity_id;
  await f.db.query('update drivers set name=$1 where id=$2', ['Renamed current driver', DRIVER]);
  assert.equal((await f.run(USER, 'driver', 'start_trip', command, firstRequest)).replayed, true);
  const current = await f.read();
  assert.equal(current.drivers.find(row => row.id === DRIVER).name, 'Renamed current driver');
  assert.equal(current.active_trips[0].driver_name, 'Driver One');
  await f.run(USER, 'driver', 'end_trip', { checkin_id: shift, trip_id: first });
  const second = (await f.run(USER, 'driver', 'start_trip', command)).entity_id;
  assert.equal((await f.read()).active_trips[0].driver_name, 'Renamed current driver');

  await f.db.query('update drivers set fleet_id=$1 where id=$2', [OTHER_FLEET, DRIVER]);
  await f.db.query('update drivers set name=$1 where id=$2', ['Private new-fleet profile', DRIVER]);
  for (const [actor, mode] of [[OWNER, 'manager'], [PEER, 'driver']]) {
    const formerFleet = await f.read(actor, mode);
    assert.ok(!formerFleet.drivers.some(row => row.id === DRIVER));
    assert.equal(formerFleet.recent_trips.find(row => row.id === first).driver_name, 'Driver One');
    assert.equal(formerFleet.recent_trips.find(row => row.id === second).driver_name, 'Renamed current driver');
    assert.equal(formerFleet.recent_trips.find(row => row.id === second).status, 'membership_changed');
    assert.equal(JSON.stringify(formerFleet).includes('Private new-fleet profile'), false);
  }
  const newTruck = (await f.run(OTHER_OWNER, 'manager', 'register_truck', { unit_number: 'Name-2' })).entity_id;
  const newShift = (await f.run(USER, 'driver', 'check_in', { location_sharing: false }, randomUUID(), OTHER_FLEET)).entity_id;
  const nextCommand = { checkin_id: newShift, truck_id: newTruck, origin: 'New depot', destination: 'New branch' };
  await f.run(USER, 'driver', 'start_trip', nextCommand, randomUUID(), OTHER_FLEET);
  assert.equal((await f.read(OTHER_OWNER, 'manager')).active_trips[0].driver_name, 'Private new-fleet profile');

  const peerShift = (await f.run(PEER, 'driver', 'check_in', { location_sharing: false })).entity_id;
  await f.db.query('update drivers set name=$1 where id=$2', ['x'.repeat(501), PEER_DRIVER]);
  await assert.rejects(f.run(PEER, 'driver', 'start_trip', { ...command, checkin_id: peerShift }), /invalid_request/);
  assert.equal((await f.db.query('select count(*)::integer as count from fleet_operation_trips where driver_id=$1', [PEER_DRIVER])).rows[0].count, 0);
});

test('API gate, strict queries and write projection derive all identity from the verified token', async t => {
  const f = await fixture(); t.after(() => f.db.close());
  const env = { SUPABASE_URL: 'https://fixture.invalid', SUPABASE_SERVICE_ROLE_KEY: 'fixture-only' };
  let actor = OWNER, calls = [], verified = true, failure = null;
  const routeRequire = createRequire(new URL('../api/_lib/routes/fleet-operations.js', import.meta.url));
  const context = { module: { exports: {} }, process: { env }, URL, require(name) {
    if (name !== '../supabase') return routeRequire(name);
    return { bearerToken: () => 'fixture-token', verifyAccessToken: async (_token, options) => {
      assert.equal(options.freshUser, true); return actor ? { id: actor, email: 'fixture@example.com', email_confirmed_at: verified ? '2026-01-01' : null } : null;
    }, pgFetch: async (table, options) => {
      calls.push({ table, options }); if (failure) throw failure;
      const b = options.body;
      try {
        if (table === 'rpc/fleet_operations_snapshot') {
          const snapshot = (await f.db.query('select fleet_operations_snapshot($1,$2) as value', [b.p_actor_id, b.p_mode])).rows[0].value;
          // An upgraded database can precede feature activation.
          return { ...snapshot, rides: [] };
        }
        assert.equal(table, 'rpc/fleet_operations_mutate');
        return (await f.db.query('select fleet_operations_mutate($1,$2,$3,$4,$5) as value', [b.p_actor_id, b.p_mode, b.p_request_id, b.p_action, JSON.stringify(b.p_data)])).rows[0].value;
      } catch (error) { error.details = { code: error.code, message: error.message }; throw error; }
    } };
  } };
  vm.runInNewContext(readFileSync(new URL('../api/_lib/routes/fleet-operations.js', import.meta.url), 'utf8'), context);
  const invoke = async (method, suffix = '', body) => {
    const response = { headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(v) { this.body = JSON.parse(v); } };
    await context.module.exports({ method, url: '/api/fleet-operations' + suffix, headers: { 'content-type': 'application/json' }, body }, response);
    return response;
  };
  assert.equal((await invoke('GET', '?mode=manager')).body.error, 'operations_disabled'); assert.equal(calls.length, 0);
  env.OCCULERT_FLEET_OPERATIONS_ENABLED = '1';
  for (const query of ['', '?mode=manager&mode=driver', '?mode=manager&fleet_id=' + FLEET, '?mode=admin']) {
    assert.equal((await invoke('GET', query)).statusCode, 400);
  }
  const good = await invoke('GET', '?mode=manager'); assert.equal(good.statusCode, 200); assert.equal(good.headers['cache-control'], 'no-store'); assert.equal(good.headers.vary, 'Authorization');
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].options.body)), { p_actor_id: OWNER, p_mode: 'manager' });
  assert.equal(Object.hasOwn(good.body.operations, 'rides'), false);
  const offer = { mode: 'manager', action: 'offer_pickup', request_id: randomUUID(), expected_fleet_id: FLEET,
    trip_id: randomUUID(), checkin_id: randomUUID(), ride_trip_id: randomUUID(), ride_checkin_id: randomUUID(), ride_relief_revision: 3 };
  const priorCalls = calls.length;
  assert.equal((await invoke('POST', '', offer)).body.error, 'operations_disabled');
  assert.equal(calls.length, priorCalls, 'off means no ride write reaches the database');
  env.OCCULERT_FLEET_PICKUP_RIDES_ENABLED = '1';
  assert.deepEqual((await invoke('GET', '?mode=manager')).body.operations.rides, []);
  failure = { details: { code: 'P0001', message: 'pickup_changed' } };
  assert.equal((await invoke('POST', '', offer)).statusCode, 409);
  assert.equal(calls.at(-1).options.body.p_actor_id, OWNER);
  assert.equal(calls.at(-1).options.body.p_data.ride_checkin_id, offer.ride_checkin_id);
  assert.equal(calls.at(-1).options.body.p_data.ride_relief_revision, 3);
  failure = null;
  delete env.OCCULERT_FLEET_PICKUP_RIDES_ENABLED;
  const payload = { mode: 'manager', action: 'register_truck', request_id: 'AbCDef12-1234-4123-8123-123456789ABC', expected_fleet_id: FLEET, unit_number: 'API-1' };
  assert.equal((await invoke('POST', '', { ...payload, owner_id: OTHER_OWNER })).statusCode, 400);
  const saved = await invoke('POST', '', payload);
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.body.result.request_id, payload.request_id.toLowerCase());
  assert.equal(saved.body.result.replayed, false);
  const retried = await invoke('POST', '', { ...payload, request_id: payload.request_id.toLowerCase() });
  assert.deepEqual(retried.body.result, { ...saved.body.result, replayed: true });
  assert.equal((await f.read()).trucks.length, 1);
  assert.equal(calls.at(-1).options.body.p_actor_id, OWNER);
  actor = USER;
  assert.equal((await invoke('POST', '', { ...payload, request_id: randomUUID(), unit_number: 'Unauthorized' })).statusCode, 403);
  const checkin_id = (await f.run(USER, 'driver', 'check_in', { location_sharing: false })).entity_id;
  const trip_id = (await f.run(USER, 'driver', 'start_trip', {
    checkin_id, truck_id: (await f.read()).trucks[0].id, origin: 'Depot', destination: 'Branch',
  })).entity_id;
  const relief = { mode: 'driver', action: 'request_relief', request_id: randomUUID(),
    expected_fleet_id: FLEET, checkin_id, trip_id, parked_confirmed: true, relief_revision: 0 };
  assert.equal((await invoke('POST', '', { ...relief, reason: 'private' })).statusCode, 400);
  assert.equal((await invoke('POST', '', relief)).body.result.entity_id, trip_id);
  assert.equal((await invoke('POST', '', relief)).body.result.replayed, true);
  assert.equal((await invoke('GET', '?mode=driver')).body.operations.checkins[0].relief.trip_id, trip_id);
  for (const [relief_revision, error] of [[0, 'relief_changed'], [1, 'relief_pending']]) {
    const conflict = await invoke('POST', '', { ...relief, relief_revision, request_id: randomUUID() });
    assert.equal(conflict.statusCode, 409); assert.equal(conflict.body.error, error);
  }
  actor = null; assert.equal((await invoke('GET', '?mode=manager')).statusCode, 401);
  actor = OWNER; verified = false; assert.equal((await invoke('GET', '?mode=manager')).body.error, 'email_not_verified');
  verified = true; failure = { details: { code: 'PGRST202' } };
  assert.equal((await invoke('GET', '?mode=manager')).body.error, 'operations_not_ready');
  for (const message of ['pickup_pending', 'pickup_changed']) {
    failure = { details: { code: 'P0001', message } };
    const conflict = await invoke('POST', '', { mode: 'manager', action: 'acknowledge_pickup', request_id: randomUUID(),
      expected_fleet_id: FLEET, checkin_id: randomUUID(), trip_id: randomUUID() });
    assert.equal(conflict.statusCode, 409); assert.equal(conflict.body.error, message);
  }
  failure = { details: { code: 'P0001', message: 'operations_rate_limited' } };
  const limited = await invoke('POST', '', payload); assert.equal(limited.statusCode, 429); assert.equal(limited.headers['retry-after'], '3600');
});

test('shift updates and ordinary arrivals require receipts for the selected check-in or trip', () => {
  const checkin_id = randomUUID(), trip_id = randomUUID();
  const base = { mode: 'driver', expected_fleet_id: FLEET, checkin_id: checkin_id.toUpperCase() };
  for (const fields of [
    { action: 'check_out' },
    { action: 'set_availability', availability: 'break' },
    { action: 'set_location_sharing', location_revision: 1, enabled: false },
    { action: 'update_location', location_revision: 1, latitude: 0, longitude: 0, accuracy_m: 5, observed_at: new Date().toISOString() },
    { action: 'end_trip', trip_id: trip_id.toUpperCase() },
    { action: 'end_trip', trip_id, needs_pickup: false },
  ]) {
    const request_id = randomUUID();
    const operation = parseOperation({ ...base, ...fields, request_id });
    const entity_id = fields.action === 'end_trip' ? trip_id : checkin_id;
    for (const replayed of [false, true]) {
      const receipt = { request_id, action: fields.action, entity_id, replayed };
      assert.deepEqual(projectMutation(receipt, operation), receipt);
      assert.throws(() => projectMutation({ ...receipt, entity_id: randomUUID() }, operation), /invalid_operations_response/);
    }
  }
  // A fuel entry has its own ID even when linked to a trip.
  const fuel = parseOperation({ ...base, action: 'add_fuel', request_id: randomUUID(), truck_id: randomUUID(), trip_id });
  const receipt = { request_id: fuel.request_id, action: fuel.action, entity_id: randomUUID(), replayed: false };
  assert.deepEqual(projectMutation(receipt, fuel), receipt);
});

test('operation payloads reject malformed coordinates, hidden authority fields and invalid numbers without inventing missing fuel measurements', () => {
  const base = { mode: 'driver', request_id: randomUUID(), expected_fleet_id: FLEET, checkin_id: randomUUID() };
  const fuel = { ...base, action: 'add_fuel', truck_id: randomUUID(), notes: 'Added gas' };
  for (const action of [null, ['add_fuel'], { toString: null }]) assert.equal(parseOperation({ ...fuel, action }), null);
  assert.ok(parseOperation(fuel)); assert.equal(Object.hasOwn(parseOperation(fuel).data, 'quantity'), false);
  assert.equal(parseOperation({ ...fuel, quantity: null }).data.quantity, null);
  for (const change of [{ quantity: 0 }, { quantity: Infinity }, { total_cost: -1 }, { odometer: '3' }, { truck_id: 'bad' }, { notes: '\ud800' }, { notes: 'x'.repeat(501) }, { latitude: 1 }, { driver_id: DRIVER }]) assert.equal(parseOperation({ ...fuel, ...change }), null);
  const point = { ...base, action: 'update_location', location_revision: 0, latitude: 90, longitude: -180, accuracy_m: 0, observed_at: new Date().toISOString() };
  assert.ok(parseOperation(point));
  for (const change of [{ latitude: 91 }, { longitude: -181 }, { accuracy_m: -1 }, { latitude: '0' }, { location_revision: null }, { location_revision: -1 }, { location_revision: 0.5 }, { location_revision: 2147483648 }, { observed_at: 'Infinity' }, { observed_at: new Date(Date.now() - 901000).toISOString() }, { observed_at: new Date(Date.now() + 61000).toISOString() }]) assert.equal(parseOperation({ ...point, ...change }), null);
  assert.equal(parseOperation({ ...point, checkin_id: undefined }), null);
  assert.equal(parseOperation({ ...point, expected_fleet_id: undefined }), null);
  assert.equal(parseOperation({ ...point, location_revision: undefined }), null);
  assert.ok(parseOperation({ ...base, action: 'set_location_sharing', location_revision: 0, enabled: true }));
  assert.equal(parseOperation({ ...base, action: 'set_location_sharing', enabled: true }), null);
});

test('rate limiting never blocks location opt-out or checkout and request digests contain no location history', async t => {
  const f = await fixture(); t.after(() => f.db.close());
  const truck = (await f.run(OWNER, 'manager', 'register_truck', { unit_number: 'Quota-1' })).entity_id;
  const shift = (await f.run(USER, 'driver', 'check_in', { location_sharing: true })).entity_id;
  await f.run(USER, 'driver', 'update_location', { checkin_id: shift, location_revision: 0, latitude: 38, longitude: -121, accuracy_m: 5, observed_at: new Date().toISOString() });
  const trip = await f.run(USER, 'driver', 'start_trip', { checkin_id: shift, truck_id: truck, origin: 'Fixture A', destination: 'Fixture B' });
  await f.run(USER, 'driver', 'request_relief', { checkin_id: shift, trip_id: trip.entity_id, parked_confirmed: true, relief_revision: 0 });
  await f.db.query(`insert into fleet_operation_requests(actor_id,request_id,fleet_id,mode,action,request_hash)
    select $1,gen_random_uuid(),$2,'driver','fixture',repeat('a',64) from generate_series(1,300)`, [USER, FLEET]);
  await assert.rejects(f.run(USER, 'driver', 'add_fuel', { checkin_id: shift, truck_id: truck, notes: 'Blocked by quota' }), /operations_rate_limited/);
  await f.run(USER, 'driver', 'set_location_sharing', { checkin_id: shift, location_revision: 0, enabled: false });
  const paused = (await f.read(USER, 'driver')).checkins[0];
  assert.equal(paused.location, null);
  assert.equal(paused.relief.trip_id, trip.entity_id);
  const beforeNoop = (await f.db.query('select count(*)::integer as count from fleet_operation_requests where actor_id=$1', [USER])).rows[0].count;
  await assert.rejects(f.run(USER, 'driver', 'set_location_sharing', { checkin_id: shift, location_revision: 1, enabled: false }), /operations_rate_limited/);
  assert.equal((await f.db.query('select count(*)::integer as count from fleet_operation_requests where actor_id=$1', [USER])).rows[0].count, beforeNoop);
  await f.run(USER, 'driver', 'check_out', { checkin_id: shift });
  assert.equal((await f.read(USER, 'driver')).checkins.length, 0);
  assert.equal((await f.read()).active_trips.length, 0);
});

test('response projection drops undeclared private fields and rejects cross-driver location, duplicate rows and excessive lists', async t => {
  const f = await fixture(); t.after(() => f.db.close());
  await f.run(OWNER, 'manager', 'register_truck', { unit_number: 'Projection-1' });
  await f.run(USER, 'driver', 'check_in', { location_sharing: false });
  const snapshot = await f.read(USER, 'driver');
  const extra = structuredClone(snapshot);
  extra.internal_actor_id = OTHER_OWNER;
  extra.trucks[0].coordinates = { latitude: 1, longitude: 2 };
  extra.drivers[0].email = 'private@example.invalid';
  extra.checkins[0].raw_motion = [1, 2, 3];
  assert.deepEqual(projectSnapshot(extra, 'driver'), snapshot);
  const older = structuredClone(snapshot);
  delete older.checkins[0].pickup;
  assert.deepEqual(projectSnapshot(older, 'driver'), older);
  const shift = { ...snapshot.checkins[0], availability: 'break' };
  const pickup = { trip_id: randomUUID(), destination: 'Branch', requested_at: snapshot.as_of, acknowledged_at: null };
  const project = (value, availability = 'break') =>
    projectSnapshot({ ...snapshot, checkins: [{ ...shift, availability, pickup: value }] }, 'driver').checkins[0];
  assert.deepEqual(project({ ...pickup, latitude: 40, reason: 'private' }), { ...shift, pickup });
  assert.throws(() => project(pickup, 'available'), /invalid_operations_response/);
  for (const invalid of [{ trip_id: 'bad' }, { destination: ' ' }, { destination: 'x'.repeat(161) },
    { requested_at: 'bad' }, { requested_at: '1970-01-01T00:00:00Z' }, { acknowledged_at: '1970-01-01T00:00:00Z' }]) {
    assert.throws(() => project({ ...pickup, ...invalid }), /invalid_operations_response/);
  }
  const crossDriver = structuredClone(snapshot); crossDriver.checkins[0].driver_id = PEER_DRIVER;
  assert.throws(() => projectSnapshot(crossDriver, 'driver'), /invalid_operations_response/);
  const duplicate = structuredClone(snapshot); duplicate.trucks.push(duplicate.trucks[0]);
  assert.throws(() => projectSnapshot(duplicate, 'driver'), /invalid_operations_response/);
  const excessive = structuredClone(snapshot); excessive.trucks = Array.from({ length: 201 }, () => ({ ...snapshot.trucks[0], id: randomUUID() }));
  assert.throws(() => projectSnapshot(excessive, 'driver'), /invalid_operations_response/);
  const stale = structuredClone(snapshot); stale.checkins[0].location_sharing = true;
  stale.checkins[0].location = { latitude: 1, longitude: 2, accuracy_m: 5, observed_at: new Date(Date.parse(snapshot.as_of) - 901000).toISOString() };
  assert.equal(projectSnapshot(stale, 'driver').checkins[0].location, null);
});
