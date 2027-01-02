import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { initializeTestSchema } from './lib/test-schema.mjs';

const { projectSnapshot } = createRequire(import.meta.url)('../api/_lib/fleet-operations');

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await initializeTestSchema(db, { supabaseDefaults: true });
  const value = async (sql, args = []) => (await db.query(sql, args)).rows[0].value;
  const manager = async name => {
    const user = randomUUID();
    await db.query('insert into auth.users(id) values ($1)', [user]);
    const fleet = await value('insert into fleets(owner_user_id,company_name) values ($1,$2) returning id as value', [user, name]);
    return { user, fleet, mode: 'manager' };
  };
  const owner = await manager('Alpha'), other = await manager('Beta');
  const run = (actor, action, data, requestId = randomUUID()) => value(
    'select fleet_operations_mutate($1,$2,$3,$4,$5) as value',
    [actor.user, actor.mode, requestId, action, { expected_fleet_id: actor.fleet, ...data }]);
  const read = async (actor = owner) => {
    const snapshot = await value('select fleet_operations_snapshot($1,$2) as value', [actor.user, actor.mode]);
    assert.deepEqual(projectSnapshot(snapshot, actor.mode), snapshot);
    return snapshot;
  };
  const driver = async (name, { fleet } = owner) => {
    const user = randomUUID();
    await db.query('insert into auth.users(id) values ($1)', [user]);
    const id = await value('insert into drivers(fleet_id,user_id,name) values ($1,$2,$3) returning id as value', [fleet, user, name]);
    return { user, id, fleet, mode: 'driver' };
  };
  const from = await driver('Alex'), to = await driver('Bailey'), peer = await driver('Casey'), outside = await driver('Drew', other);
  await db.exec('set role service_role');
  const checkIn = async actor => {
    actor.checkin_id = (await run(actor, 'check_in', { location_sharing: false })).entity_id;
  };
  const start = async actor => {
    const { entity_id: truck_id } = await run(owner, 'register_truck', { unit_number: randomUUID() });
    const { entity_id: trip_id } = await run(actor, 'start_trip', { truck_id, checkin_id: actor.checkin_id,
      origin: 'Depot', destination: 'Branch', odometer_start: 250, notes: 'Full tank' });
    return { trip_id, truck_id };
  };
  await checkIn(from);
  const { trip_id, truck_id } = await start(from);
  // The replacement may start their shift after the initial departure.
  for (const actor of [to, peer, outside]) await checkIn(actor);
  const shift = async actor => (await read(actor)).checkins[0];
  const target = async (actor = from, trip = trip_id) =>
    ({ trip_id: trip, checkin_id: actor.checkin_id, relief_revision: (await shift(actor)).relief_revision });
  const request = async (actor = from, trip = trip_id) => {
    await run(actor, 'request_relief', { ...await target(actor, trip), parked_confirmed: true });
    return target(actor, trip);
  };
  const open = async (actor, trip) => run(owner, 'acknowledge_relief', await request(actor, trip));
  const assign = async (a = from, b = to) => {
    const data = { ...await target(a), replacement_checkin_id: b.checkin_id };
    const receipt = await run(owner, 'assign_relief', data);
    assert.equal(receipt.entity_id, trip_id);
    const { id: handoff_id } = (await read(b)).handoffs.find(h => !h.completed_at);
    const withdraw = { trip_id, handoff_id, checkin_id: a.checkin_id };
    const decline = { trip_id, handoff_id, checkin_id: b.checkin_id };
    return { data, receipt, withdraw, decline, accept: { ...decline, parked_confirmed: true },
      complete: { ...withdraw, parked_confirmed: true } };
  };
  return { db, value, owner, other, from, to, peer, outside, run, read, shift, start, target, request, open, assign, trip_id, truck_id };
}

test('handoffs have service-only access, RLS and no direct client RPC grants', async t => {
  const { db, value, open, assign, read } = await fixture(t);
  await open(); await assign();
  assert.equal(await value("select relrowsecurity as value from pg_class where oid='fleet_operation_handoffs'::regclass"), true);
  const routines = (await db.query(`select oid,proname,prosecdef from pg_proc where pronamespace='public'::regnamespace
    and (proname like 'fleet_operations_%' or proname like '%handoff%')`)).rows;
  assert.ok(routines.some(row => row.proname === 'fleet_operations_mutate'));
  for (const role of ['anon', 'authenticated', 'service_role']) {
    for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      assert.equal(await value("select has_table_privilege($1,'fleet_operation_handoffs',$2) as value",
        [role, privilege]), role === 'service_role', role + ' ' + privilege);
    }
    for (const { oid, proname, prosecdef } of routines) {
      assert.equal(prosecdef, false, proname);
      assert.equal(await value("select has_function_privilege($1,$2::oid,'EXECUTE') as value", [role, oid]),
        role === 'service_role', role + ' ' + proname);
    }
  }
  await db.exec('reset role; grant select on fleet_operation_handoffs to authenticated; set role authenticated');
  assert.deepEqual((await db.query('select * from fleet_operation_handoffs')).rows, []);
  await assert.rejects(read(), /permission denied/);
});

test('only the fleet owner can assign an acknowledged trip to one available driver in the same fleet', async t => {
  const { owner, other, from, to, peer, outside, run, read, start, target, request, open, assign } = await fixture(t);
  const pending = await request();
  const data = { ...pending, replacement_checkin_id: to.checkin_id };
  const offer = (overrides = {}, actor = owner) => run(actor, 'assign_relief', { ...data, ...overrides });
  await assert.rejects(offer(), /handoff_changed/);
  await run(owner, 'acknowledge_relief', pending);
  await assert.rejects(offer({}, from), /manager_required/);
  await assert.rejects(offer({}, other), /handoff_changed/);
  await assert.rejects(offer({ expected_fleet_id: other.fleet }), /fleet_changed/);
  for (const extra of [{ latitude: 1 }, { driver_id: to.id }, { relief_revision: 1.5 }, { relief_revision: '1' }]) {
    await assert.rejects(offer(extra), /invalid_request/);
  }
  for (const replacement_checkin_id of [from.checkin_id, outside.checkin_id, randomUUID()]) {
    await assert.rejects(offer({ replacement_checkin_id }), /replacement_unavailable/);
  }
  await run(to, 'set_availability', { checkin_id: to.checkin_id, availability: 'break' });
  await assert.rejects(offer(), /replacement_unavailable/);
  await run(to, 'set_availability', { checkin_id: to.checkin_id, availability: 'available' });
  const second = await start(peer);
  await assert.rejects(offer({ replacement_checkin_id: peer.checkin_id }), /replacement_unavailable/);
  await open(peer, second.trip_id);
  const { receipt } = await assign();
  assert.deepEqual(await run(owner, 'assign_relief', data, receipt.request_id), { ...receipt, replayed: true });
  await assert.rejects(run(owner, 'assign_relief', { ...data, trip_id: second.trip_id }, receipt.request_id), /request_conflict/);
  await assert.rejects(offer(), /handoff_changed/);
  await assert.rejects(offer(await target(peer, second.trip_id)), /replacement_unavailable/);
  assert.equal((await read()).handoffs.length, 1);
});

test('two parked confirmations transfer the existing trip once while preserving fuel, route and private history', async t => {
  const { db, owner, other, from, to, peer, outside, run, read, shift, open, assign, trip_id, truck_id } = await fixture(t);
  const checkin_id = from.checkin_id;
  await run(from, 'add_fuel', { checkin_id, truck_id, trip_id, total_cost: 18, notes: 'Receipt retained' });
  await open();
  const before = await read();
  const { accept, complete } = await assign();
  const pending = (await read()).handoffs[0];
  assert.deepEqual(pending, { id: accept.handoff_id, trip_id, truck_id, from_driver_id: from.id, to_driver_id: to.id,
    from_name: 'Alex', to_name: 'Bailey', assigned_at: pending.assigned_at, accepted_at: null, completed_at: null });
  for (const actor of [from, to]) assert.deepEqual((await read(actor)).handoffs, [pending]);
  for (const actor of [other, peer, outside]) assert.deepEqual((await read(actor)).handoffs, []);
  assert.deepEqual((await read(to)).checkins.map(c => c.id), [to.checkin_id]);
  await assert.rejects(run(from, 'complete_handoff', complete), /handoff_changed/);
  for (const [actor, action, data] of [[to, 'accept_handoff', accept], [from, 'complete_handoff', complete]]) {
    await assert.rejects(run(owner, action, data), /driver_required/);
    for (const impostor of [peer, outside, actor === from ? to : from]) {
      await assert.rejects(run(impostor, action, data), /handoff_changed/);
    }
    for (const parked_confirmed of [null, false, undefined, 1, 'true']) {
      await assert.rejects(run(actor, action, { ...data, parked_confirmed }), /invalid_request/);
    }
    for (const field of ['trip_id', 'handoff_id', 'checkin_id']) {
      await assert.rejects(run(actor, action, { ...data, [field]: randomUUID() }), /handoff_changed/);
    }
    const receipt = await run(actor, action, data);
    assert.equal(receipt.entity_id, trip_id);
    assert.deepEqual(await run(actor, action, data, receipt.request_id), { ...receipt, replayed: true });
    if (actor === to) {
      const accepted = await read();
      assert.deepEqual(accepted.active_trips, before.active_trips);
      assert.equal((await shift(from)).availability, 'break');
      assert.equal((await shift(to)).availability, 'available');
      await run(to, action, data);
      assert.deepEqual((await read()).handoffs, accepted.handoffs);
    }
  }
  const after = await read(), [row] = after.handoffs;
  assert.equal(after.handoffs.length, 1);
  assert.deepEqual(row, { ...pending, accepted_at: row.accepted_at, completed_at: row.completed_at });
  assert.ok(Date.parse(row.assigned_at) <= Date.parse(row.accepted_at) && Date.parse(row.accepted_at) <= Date.parse(row.completed_at)
    && Date.parse(row.completed_at) <= Date.parse(after.as_of));
  assert.deepEqual(after.active_trips, [{ ...before.active_trips[0], driver_id: to.id, driver_name: 'Bailey' }]);
  assert.deepEqual(after.recent_trips, []);
  assert.deepEqual(after.fuel_entries, before.fuel_entries);
  assert.deepEqual((await read(to)).fuel_entries, []);
  assert.equal((await shift(from)).relief, null);
  assert.equal((await shift(from)).availability, 'break');
  assert.equal((await shift(to)).availability, 'on_trip');
  await assert.rejects(run(from, 'end_trip', { checkin_id, trip_id }), /trip_not_found/);
  await run(to, 'end_trip', { checkin_id: to.checkin_id, trip_id, odometer_end: 300 });
  assert.equal((await read()).recent_trips[0].id, trip_id);
  await db.query('update drivers set name=$1 where id=$2', ['Renamed', to.id]);
  assert.deepEqual((await read()).handoffs, [row]);
  assert.deepEqual((await read(peer)).handoffs, []);
  const newUser = randomUUID();
  await db.exec(`reset role; insert into auth.users(id) values ('${newUser}'); set role service_role`);
  await db.query('update drivers set user_id=$1 where id=$2', [newUser, from.id]);
  assert.deepEqual((await read({ ...from, user: newUser })).handoffs, []);
  assert.deepEqual((await read(to)).handoffs, [row]);
});

test('withdrawal, refusal and closing relief invalidate delayed commands even on a re-offer to the same driver', async t => {
  const { owner, from, to, peer, run, read, shift, open, target, assign } = await fixture(t);
  await open();
  const first = await assign();
  await assert.rejects(assign(from, peer), /handoff_changed/);
  await run(to, 'accept_handoff', first.accept);
  await assert.rejects(run(peer, 'decline_handoff', first.decline), /handoff_changed/);
  const withdrawn = await run(owner, 'withdraw_handoff', first.withdraw);
  assert.equal(withdrawn.entity_id, first.withdraw.trip_id);
  assert.deepEqual((await read()).handoffs, []);
  assert.ok((await shift(from)).relief.acknowledged_at);
  await assert.rejects(run(owner, 'assign_relief', first.data), /handoff_changed/);
  const second = await assign();
  assert.notEqual(second.withdraw.handoff_id, first.withdraw.handoff_id);
  assert.deepEqual(await run(owner, 'withdraw_handoff', first.withdraw, withdrawn.request_id), { ...withdrawn, replayed: true });
  await assert.rejects(run(to, 'accept_handoff', first.accept), /handoff_changed/);
  await run(to, 'accept_handoff', second.accept);
  await assert.rejects(run(owner, 'withdraw_handoff', first.withdraw), /handoff_changed/);
  await assert.rejects(run(from, 'complete_handoff', first.complete), /handoff_changed/);
  assert.equal((await run(to, 'decline_handoff', second.decline)).entity_id, second.decline.trip_id);
  assert.ok((await shift(from)).relief.acknowledged_at);
  const third = await assign();
  await run(to, 'accept_handoff', third.accept);
  await run(from, 'close_relief', await target());
  assert.equal((await shift(from)).availability, 'on_trip');
  assert.deepEqual((await read(to)).handoffs, []);
  await assert.rejects(run(from, 'complete_handoff', third.complete), /handoff_changed/);
});

test('an availability or membership change cancels the offer and never transfers a truck', async t => {
  const { db, from, to, run, read, open, assign, start } = await fixture(t);
  await open();
  const { accept, complete } = await assign();
  await run(to, 'accept_handoff', accept);
  // Reuse the same accepted assignment to isolate each dismissal path.
  for (const actor of [to, from]) {
    const exits = [
      () => run(actor, 'check_out', { checkin_id: actor.checkin_id }),
      () => db.query('update drivers set active=false where id=$1', [actor.id]),
    ];
    if (actor === to) exits.push(() => run(to, 'set_availability', { checkin_id: to.checkin_id, availability: 'break' }),
      () => start(to));
    for (const exit of exits) {
      await db.exec('begin');
      try {
        await exit();
        const board = await read();
        assert.deepEqual(board.handoffs, []);
        const trip = board.active_trips.find(row => row.id === complete.trip_id);
        assert.equal(trip?.driver_id, actor === to ? from.id : undefined);
        if (actor === to) await assert.rejects(run(from, 'complete_handoff', complete), /handoff_changed/);
      } finally { await db.exec('rollback'); }
    }
  }
});

test('write quotas cover handoff changes while leaving location opt-out and checkout available', async t => {
  const { db, owner, to, run, read, open, assign } = await fixture(t);
  await open();
  await run(to, 'set_location_sharing', { checkin_id: to.checkin_id, location_revision: 0, enabled: true });
  await run(to, 'update_location', { checkin_id: to.checkin_id, location_revision: 1,
    latitude: 12, longitude: 34, accuracy_m: 8, observed_at: new Date().toISOString() });
  const { accept, withdraw } = await assign();
  for (const actor of [owner, to]) {
    await db.query(`insert into fleet_operation_requests(actor_id,request_id,fleet_id,mode,action,request_hash)
      select $1,gen_random_uuid(),$2,$3,'fixture',repeat('a',64) from generate_series(1,300)`,
    [actor.user, actor.fleet, actor.mode]);
  }
  await assert.rejects(run(owner, 'withdraw_handoff', withdraw), /operations_rate_limited/);
  await assert.rejects(run(to, 'accept_handoff', accept), /operations_rate_limited/);
  await run(to, 'set_location_sharing', { checkin_id: to.checkin_id, location_revision: 1, enabled: false });
  const board = await read();
  assert.equal(board.checkins.find(c => c.id === to.checkin_id).location, null);
  assert.equal(board.handoffs[0].id, accept.handoff_id);
  await run(to, 'check_out', { checkin_id: to.checkin_id });
  assert.deepEqual((await read()).handoffs, []);
});

test('a truck returning to the original shift requires a fresh arrival, including for a pickup', async t => {
  const { db, from, to, run, read, shift, start, open, assign, trip_id } = await fixture(t);
  const arrival = { checkin_id: from.checkin_id, trip_id, needs_pickup: true };
  const stale = { ...arrival, relief_revision: (await shift(from)).relief_revision };
  for (const [original, replacement] of [[from, to], [to, from]]) {
    if (replacement === from) await run(from, 'set_availability', { checkin_id: from.checkin_id, availability: 'available' });
    await open(original);
    const { accept, complete } = await assign(original, replacement);
    await run(replacement, 'accept_handoff', accept);
    await run(original, 'complete_handoff', complete);
  }
  const current = { ...arrival, relief_revision: (await shift(from)).relief_revision };
  assert.ok(current.relief_revision > stale.relief_revision);
  for (const payload of [arrival, stale]) await assert.rejects(run(from, 'end_trip', payload), /handoff_changed/);
  for (const relief_revision of [null, '0', -1, 3.5, 2147483648]) {
    await assert.rejects(run(from, 'end_trip', { ...current, relief_revision }), /invalid_request/);
  }
  assert.equal((await read()).active_trips[0].id, trip_id);
  assert.equal((await shift(from)).pickup, null);
  // Account deletion removes linked history, but the original driver's
  // handover receipt still prevents an old arrival from closing the trip.
  await db.exec(`reset role; delete from auth.users where id='${to.user}'; set role service_role`);
  assert.deepEqual((await read()).handoffs, []);
  await assert.rejects(run(from, 'end_trip', arrival), /handoff_changed/);
  const receipt = await run(from, 'end_trip', current);
  assert.equal(receipt.entity_id, trip_id);
  assert.deepEqual(await run(from, 'end_trip', current, receipt.request_id), { ...receipt, replayed: true });
  for (const payload of [stale, arrival, { ...current, needs_pickup: false }]) {
    await assert.rejects(run(from, 'end_trip', payload, receipt.request_id), /request_conflict/);
  }
  assert.equal((await shift(from)).pickup.trip_id, trip_id);
  await run(from, 'cancel_pickup', { checkin_id: from.checkin_id, trip_id });
  await run(from, 'set_availability', { checkin_id: from.checkin_id, availability: 'available' });
  const next = await start(from);
  const legacy = { checkin_id: from.checkin_id, trip_id: next.trip_id };
  const saved = await run(from, 'end_trip', legacy);
  assert.deepEqual(await run(from, 'end_trip', legacy, saved.request_id), { ...saved, replayed: true });
});

test('a legacy arrival requires a new check-in strictly after the prior handoff receipt', async t => {
  const { db, from, to, run, read, open, assign, trip_id } = await fixture(t);
  await open();
  const first = await assign();
  await run(to, 'accept_handoff', first.accept);
  const receipt = await run(from, 'complete_handoff', first.complete);
  await run(from, 'check_out', { checkin_id: from.checkin_id });
  const { entity_id: checkin_id } = await run(from, 'check_in', { location_sharing: false });
  const returning = { ...from, checkin_id };
  await open(to);
  const second = await assign(to, returning);
  await run(returning, 'accept_handoff', second.accept);
  await run(to, 'complete_handoff', second.complete);
  await assert.rejects(run(from, 'end_trip', { trip_id, checkin_id: from.checkin_id }), /checkin_changed/);

  // PGlite can put the handoff, checkout and next check-in in the same
  // millisecond. Exercise both sides of the receipt guard without sleeping.
  const placeReceipt = async gapMs => {
    const result = await db.query(`update fleet_operation_requests r
      set created_at = c.checked_in_at - $1::integer * interval '1 millisecond'
      from fleet_operation_checkins c
      where c.id=$2 and r.actor_id=$3 and r.request_id=$4 and r.action='complete_handoff'
      returning r.request_id`, [gapMs, checkin_id, from.user, receipt.request_id]);
    assert.deepEqual(result.rows, [{ request_id: receipt.request_id }]);
  };
  await placeReceipt(0);
  await assert.rejects(run(returning, 'end_trip', { trip_id, checkin_id }), /handoff_changed/);
  assert.equal((await read()).active_trips[0].id, trip_id);
  await placeReceipt(1);
  await run(returning, 'end_trip', { trip_id, checkin_id });
  assert.equal((await read()).recent_trips[0].id, trip_id);
});

test('repeat handoffs retain all open work and limit completed history after filtering by participant', async t => {
  const { from, to, peer, run, read, open, assign } = await fixture(t);
  let original = from, replacement = to;
  const ids = [];
  for (let i = 0; i < 52; i++) {
    if (i > 0) await run(replacement, 'set_availability', { checkin_id: replacement.checkin_id, availability: 'available' });
    await open(original);
    const { accept, complete } = await assign(original, replacement);
    ids.push(accept.handoff_id);
    if (i === 51) break;
    await run(replacement, 'accept_handoff', accept);
    await run(original, 'complete_handoff', complete);
    original = replacement;
    replacement = original === to ? peer : to;
  }
  const { handoffs } = await read();
  assert.deepEqual(handoffs.filter(h => !h.completed_at).map(h => h.id), ids.slice(-1));
  assert.deepEqual(handoffs.filter(h => h.completed_at).map(h => h.id), ids.slice(1, -1).reverse());
  assert.deepEqual((await read(from)).handoffs.map(h => h.id), [ids[0]]);
});

async function rideFixture(t, { allow = true } = {}) {
  const f = await fixture(t);
  const { owner, from, to, trip_id, run, read: board, start } = f;
  const rider = { checkin_id: from.checkin_id, trip_id };
  await run(from, 'end_trip', { ...rider, needs_pickup: true });
  if (allow) await run(from, 'allow_pickup_offer', { ...rider, sharing_confirmed: true });
  const { trip_id: ride_trip_id, truck_id: rideTruck } = await start(to);
  const offer = { ...rider, ride_trip_id, ride_checkin_id: to.checkin_id, ride_relief_revision: 0 };
  const propose = async () => {
    const receipt = await run(owner, 'offer_pickup', offer);
    const [ride] = (await board()).rides;
    const decline = { checkin_id: to.checkin_id, trip_id, ride_id: ride.id };
    const accept = { ...decline, parked_confirmed: true, eta_minutes: 15, seats: 2 };
    return { receipt, ride, decline, accept, withdraw: { ...rider, ride_id: ride.id } };
  };
  return { ...f, rideTruck, ride_trip_id, rider, offer, board, propose };
}

test('only the waiting driver can opt in to offers for one open pickup, including on legacy requests', async t => {
  const { db, value, from, to, peer, outside, owner, board, run, offer, rider } = await rideFixture(t, { allow: false });
  const consent = { ...rider, sharing_confirmed: true };
  const action = 'allow_pickup_offer';
  const managerPickup = async () => (await board()).checkins.find(row => row.id === rider.checkin_id).pickup;
  assert.equal((await managerPickup()).offers_allowed, false);
  assert.equal((await board(from)).checkins[0].pickup.offers_allowed, false);
  await run(owner, 'acknowledge_pickup', rider);
  await assert.rejects(run(owner, 'offer_pickup', offer), /pickup_changed/);
  await assert.rejects(run(owner, action, consent), /driver_required/);
  for (const actor of [to, peer, outside]) await assert.rejects(run(actor, action, consent), /pickup_changed/);
  for (const sharing_confirmed of [false, 'true', 1, undefined, null]) {
    await assert.rejects(run(from, action, { ...rider, sharing_confirmed }), /invalid_request/);
  }
  for (const field of ['trip_id', 'checkin_id']) {
    await assert.rejects(run(from, action, { ...consent, [field]: randomUUID() }), /pickup_changed/);
  }
  assert.equal((await managerPickup()).offers_allowed, false);
  const receipt = await run(from, action, consent);
  assert.equal(receipt.entity_id, rider.trip_id);
  assert.equal((await managerPickup()).offers_allowed, true);
  assert.equal((await board(from)).checkins[0].pickup.offers_allowed, true);
  for (const actor of [to, peer, outside]) assert.ok(!JSON.stringify(await board(actor)).includes('offers_allowed'));
  await run(owner, 'offer_pickup', offer);
  assert.ok(!JSON.stringify(await board(to)).includes('offers_allowed'));
  for (const exit of ['cancel_pickup', 'confirm_pickup', 'check_out']) {
    await db.exec('begin');
    try {
      await run(from, exit, exit === 'check_out' ? { checkin_id: rider.checkin_id } : rider);
      assert.deepEqual(await run(from, action, consent, receipt.request_id), { ...receipt, replayed: true });
      assert.deepEqual((await board()).rides, []);
      assert.equal(await value('select pickup_offers_allowed as value from fleet_operation_trips where id=$1', [rider.trip_id]), false);
      await assert.rejects(run(from, action, consent), /pickup_changed/);
    } finally { await db.exec('rollback'); }
  }
});

test('pickup rides are service-only and visible only to both participants and their owner', async t => {
  const { db, value, from, to, peer, other, outside, owner, board, propose, run, offer, rider } = await rideFixture(t);
  const { receipt, ride } = await propose();
  assert.deepEqual(ride, { id: ride.id, trip_id: rider.trip_id, ride_trip_id: offer.ride_trip_id,
    rider_driver_id: from.id, driver_id: to.id, offered_at: ride.offered_at, accepted_at: null,
    eta_minutes: null, seats: null });
  assert.equal(receipt.entity_id, rider.trip_id);
  assert.deepEqual(await run(owner, 'offer_pickup', offer, receipt.request_id), { ...receipt, replayed: true });
  await assert.rejects(run(owner, 'offer_pickup', { ...offer, ride_trip_id: randomUUID() }, receipt.request_id), /request_conflict/);
  await run(owner, 'acknowledge_pickup', rider);
  assert.equal((await board(from)).checkins[0].pickup.acknowledged_at, ride.offered_at);
  for (const actor of [owner, from, to]) assert.deepEqual((await board(actor)).rides, [ride]);
  for (const actor of [peer, outside, other]) assert.deepEqual((await board(actor)).rides, []);
  assert.equal((await board(to)).checkins.length, 1);
  assert.equal((await board(to)).checkins[0].pickup, null);
  assert.equal(await value("select relrowsecurity as value from pg_class where oid='fleet_operation_pickup_rides'::regclass"), true);
  const routines = (await db.query(`select oid,proname,prosecdef from pg_proc where pronamespace='public'::regnamespace
    and (proname like 'fleet_operations_%' or proname like 'fleet_pickup_%')`)).rows;
  for (const role of ['anon', 'authenticated', 'service_role']) {
    for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      assert.equal(await value("select has_table_privilege($1,'fleet_operation_pickup_rides',$2) as value",
        [role, privilege]), role === 'service_role', role + ' ' + privilege);
    }
    for (const { oid, proname, prosecdef } of routines) {
      assert.equal(prosecdef, false, proname);
      assert.equal(await value("select has_function_privilege($1,$2::oid,'EXECUTE') as value", [role, oid]),
        role === 'service_role', role + ' ' + proname);
    }
  }
  await db.exec('reset role; grant select on fleet_operation_pickup_rides to authenticated; set role authenticated');
  assert.deepEqual((await db.query('select * from fleet_operation_pickup_rides')).rows, []);
  await assert.rejects(board(), /permission denied/);
});

test('only a verified manager can offer a matching active trip, once per rider and truck trip', async t => {
  const { db, owner, other, from, to, peer, board, run, start, offer, ride_trip_id, rider } = await rideFixture(t);
  const send = (overrides = {}, actor = owner) => run(actor, 'offer_pickup', { ...offer, ...overrides });
  await assert.rejects(send({}, to), /manager_required/);
  await assert.rejects(send({}, other), /pickup_changed/);
  await assert.rejects(send({ expected_fleet_id: other.fleet }), /fleet_changed/);
  for (const extra of [{ driver_id: to.id }, { latitude: 1 }, { ride_trip_id: undefined }, { checkin_id: 'bad' },
    { ride_checkin_id: undefined }, { ride_checkin_id: 'bad' }]) {
    await assert.rejects(send(extra), /invalid_request/);
  }
  for (const ride_relief_revision of [undefined, null, '0', -1, 1.5, 2147483648]) {
    await assert.rejects(send({ ride_relief_revision }), /invalid_request/);
  }
  for (const changed of [{ ride_relief_revision: 1 }, { ride_trip_id: rider.trip_id }, { trip_id: ride_trip_id }, { checkin_id: to.checkin_id },
    { ride_checkin_id: peer.checkin_id }]) {
    await assert.rejects(send(changed), /pickup_changed/);
  }
  await db.query("update fleet_operation_trips set destination='Café Yard 1' where id=$1", [rider.trip_id]);
  const setStop = (id, stop) => db.query('update fleet_operation_trips set destination=$1 where id=$2', [stop, id]);
  for (const stop of ['Cafe Yard 1', 'Café Yard 11', 'Café Yard', 'Café Yard-1']) {
    await setStop(ride_trip_id, stop);
    await assert.rejects(send(), /pickup_changed/);
  }
  assert.equal((await board(from)).checkins[0].pickup.acknowledged_at, null);
  await setStop(ride_trip_id, '  Cafe\u0301  YARD\t1 ');
  await send();
  const second = await start(peer);
  await setStop(second.trip_id, 'Café Yard 1');
  await assert.rejects(send({ ride_trip_id: second.trip_id, ride_checkin_id: peer.checkin_id }), /pickup_changed/);
  const anotherRider = { trip_id: second.trip_id, checkin_id: peer.checkin_id };
  await run(peer, 'end_trip', { ...anotherRider, needs_pickup: true });
  await run(peer, 'allow_pickup_offer', { ...anotherRider, sharing_confirmed: true });
  await assert.rejects(send(anotherRider), /pickup_changed/);
  assert.equal((await board(peer)).checkins[0].pickup.acknowledged_at, null);
  assert.equal((await board()).rides.length, 1);
});

test('a stale pickup offer cannot follow a trip to a new operator after a handoff', async t => {
  const { owner, from, to, peer, run, board, open, target, offer, ride_trip_id } = await rideFixture(t);
  await open(to, ride_trip_id);
  await run(owner, 'assign_relief', { ...await target(to, ride_trip_id), replacement_checkin_id: peer.checkin_id });
  const handoff = { trip_id: ride_trip_id, handoff_id: (await board(peer)).handoffs[0].id, parked_confirmed: true };
  await run(peer, 'accept_handoff', { ...handoff, checkin_id: peer.checkin_id });
  await run(to, 'complete_handoff', { ...handoff, checkin_id: to.checkin_id });
  await assert.rejects(run(owner, 'offer_pickup', offer), /pickup_changed/);
  assert.deepEqual((await board()).rides, []);
  assert.equal((await board(from)).checkins[0].pickup.acknowledged_at, null);
  await run(owner, 'offer_pickup', { ...offer, ride_checkin_id: peer.checkin_id });
  assert.equal((await board(peer)).rides[0].driver_id, peer.id);
  assert.deepEqual((await board(to)).rides, []);
});

test('a delayed pickup offer cannot follow a truck back to the original operator on the same shift', async t => {
  const { owner, from, to, peer, run, board, open, target, offer, ride_trip_id, shift } = await rideFixture(t);
  const transfer = async (sender, receiver) => {
    await open(sender, ride_trip_id);
    await run(owner, 'assign_relief', { ...await target(sender, ride_trip_id), replacement_checkin_id: receiver.checkin_id });
    const handoff = { trip_id: ride_trip_id, handoff_id: (await board(receiver)).handoffs.find(h => !h.completed_at).id,
      parked_confirmed: true };
    await run(receiver, 'accept_handoff', { ...handoff, checkin_id: receiver.checkin_id });
    await run(sender, 'complete_handoff', { ...handoff, checkin_id: sender.checkin_id });
  };
  await transfer(to, peer);
  await run(to, 'set_availability', { checkin_id: to.checkin_id, availability: 'available' });
  await transfer(peer, to);
  const shiftNow = await shift(to);
  assert.equal(shiftNow.id, offer.ride_checkin_id);
  assert.ok(shiftNow.relief_revision > 0);
  await assert.rejects(run(owner, 'offer_pickup', offer), /pickup_changed/);
  assert.deepEqual((await board()).rides, []);
  assert.equal((await board(from)).checkins[0].pickup.acknowledged_at, null);
  await run(owner, 'offer_pickup', { ...offer, ride_relief_revision: shiftNow.relief_revision });
  assert.equal((await board(to)).rides[0].driver_id, to.id);
});

test('a rider can stop sharing a live pickup at the write limit without checking out', async t => {
  const { db, from, to, peer, owner, rider, run, board, propose, shift, value } = await rideFixture(t);
  const { accept } = await propose();
  await run(to, 'accept_pickup_ride', accept);
  await db.query(`insert into fleet_operation_requests(actor_id,request_id,fleet_id,mode,action,request_hash)
    select $1,gen_random_uuid(),$2,'driver','fixture',repeat('a',64) from generate_series(1,300)`,
  [from.user, from.fleet]);
  await assert.rejects(run(from, 'confirm_pickup', rider), /operations_rate_limited/);
  await assert.rejects(run(owner, 'cancel_pickup', rider), /driver_required/);
  await assert.rejects(run(peer, 'cancel_pickup', rider), /pickup_changed/);
  await assert.rejects(run(from, 'cancel_pickup', { ...rider, trip_id: randomUUID() }), /pickup_changed/);
  assert.equal((await board()).rides.length, 1);
  const request = randomUUID();
  const receipt = await run(from, 'cancel_pickup', rider, request);
  assert.equal(receipt.entity_id, rider.trip_id);
  assert.equal((await shift(from)).availability, 'break');
  assert.equal((await shift(from)).pickup, null);
  assert.equal(await value('select pickup_offers_allowed as value from fleet_operation_trips where id=$1', [rider.trip_id]), false);
  for (const actor of [owner, to, from]) assert.deepEqual((await board(actor)).rides, []);
  assert.deepEqual(await run(from, 'cancel_pickup', rider, request), { ...receipt, replayed: true });
  await assert.rejects(run(from, 'cancel_pickup', rider), /pickup_changed/);
  await assert.rejects(run(from, 'allow_pickup_offer', { ...rider, sharing_confirmed: true }), /operations_rate_limited/);
  assert.equal(await value("select count(*)::int as value from fleet_operation_requests where actor_id=$1 and action='cancel_pickup'", [from.user]), 1);
});

test('only the proposed driver can accept while parked, and stale responses cannot affect a new offer', async t => {
  const { owner, from, to, peer, outside, propose, board, run, offer } = await rideFixture(t);
  const first = await propose();
  const answer = (changes = {}, actor = to, id) => run(actor, 'accept_pickup_ride', { ...first.accept, ...changes }, id);
  for (const actor of [from, peer, outside]) {
    await assert.rejects(answer({}, actor), /pickup_changed/);
    await assert.rejects(run(actor, 'decline_pickup_ride', first.decline), /pickup_changed/);
  }
  await assert.rejects(answer({}, owner), /driver_required/);
  await assert.rejects(run(to, 'withdraw_pickup', first.withdraw), /manager_required/);
  await assert.rejects(run(owner, 'withdraw_pickup', { ...first.withdraw, checkin_id: to.checkin_id }), /pickup_changed/);
  for (const field of ['checkin_id', 'ride_id', 'trip_id']) await assert.rejects(answer({ [field]: randomUUID() }), /pickup_changed/);
  for (const parked_confirmed of [false, undefined, 'true', 1, null]) await assert.rejects(answer({ parked_confirmed }), /invalid_request/);
  for (const [key, max] of [['eta_minutes', 180], ['seats', 12]]) {
    for (const input of [0, -1, 1.1, max + 1, '2', null, undefined]) await assert.rejects(answer({ [key]: input }), /invalid_request/);
  }
  const receipt = await answer();
  assert.equal(receipt.entity_id, offer.trip_id);
  assert.deepEqual(await answer({}, to, receipt.request_id), { ...receipt, replayed: true });
  await assert.rejects(answer({ seats: 1 }, to, receipt.request_id), /request_conflict/);
  await assert.rejects(answer({ eta_minutes: 1 }), /pickup_changed/);
  const [accepted] = (await board(from)).rides;
  assert.deepEqual(accepted, { ...first.ride, eta_minutes: 15, seats: 2, accepted_at: accepted.accepted_at });
  assert.ok(Date.parse(accepted.accepted_at) >= Date.parse(accepted.offered_at));
  assert.deepEqual((await board(to)).rides, [accepted]);
  assert.deepEqual((await board(peer)).rides, []);
  const declined = await run(to, 'decline_pickup_ride', first.decline);
  assert.deepEqual((await board(from)).rides, []);
  assert.equal((await board(from)).checkins[0].pickup.acknowledged_at, first.ride.offered_at);
  const second = await propose();
  assert.notEqual(first.ride.id, second.ride.id);
  assert.deepEqual(await run(to, 'decline_pickup_ride', first.decline, declined.request_id), { ...declined, replayed: true });
  await assert.rejects(answer(), /pickup_changed/);
  await assert.rejects(run(owner, 'withdraw_pickup', first.withdraw), /pickup_changed/);
  assert.deepEqual((await board()).rides, [second.ride]);
  await run(to, 'accept_pickup_ride', { ...second.accept, eta_minutes: 180, seats: 12 });
  await run(owner, 'withdraw_pickup', second.withdraw);
  assert.deepEqual((await board()).rides, []);
  assert.equal((await board(from)).checkins[0].pickup.trip_id, offer.trip_id);
});

test('legacy cancellation, boarding, arrival, relief, checkout or roster changes retire pending and accepted rides', async t => {
  const { db, owner, from, to, rider, ride_trip_id, rideTruck, propose, board, run } = await rideFixture(t);
  const { accept } = await propose();
  const active = { checkin_id: to.checkin_id, trip_id: ride_trip_id };
  const exits = [
    () => run(from, 'confirm_pickup', rider),
    () => run(from, 'cancel_pickup', rider),
    () => run(to, 'end_trip', active),
    () => run(to, 'request_relief', { ...active, relief_revision: 0, parked_confirmed: true }),
    () => db.query('update fleet_operation_trucks set active=false where id=$1', [rideTruck]),
    () => db.query("update fleet_operation_trips set destination='Different stop' where id=$1", [ride_trip_id]),
  ];
  for (const actor of [from, to]) {
    exits.push(() => run(actor, 'check_out', { checkin_id: actor.checkin_id }),
      () => db.query('update drivers set active=false where id=$1', [actor.id]));
  }
  for (const accepted of [false, true]) {
    if (accepted) await run(to, 'accept_pickup_ride', { ...accept, eta_minutes: 1, seats: 1 });
    for (const exit of exits) {
      await db.exec('begin');
      try {
        await exit();
        assert.deepEqual((await board(owner)).rides, []);
      } finally { await db.exec('rollback'); }
    }
  }
});

test('pickup offers and answers share the fleet write budget and leave checkout available', async t => {
  const { db, owner, to, run, board, propose } = await rideFixture(t);
  const { accept, withdraw } = await propose();
  for (const actor of [owner, to]) {
    await db.query(`insert into fleet_operation_requests(actor_id,request_id,fleet_id,mode,action,request_hash)
      select $1,gen_random_uuid(),$2,$3,'fixture',repeat('a',64) from generate_series(1,300)`,
    [actor.user, actor.fleet, actor.mode]);
  }
  await assert.rejects(run(owner, 'withdraw_pickup', withdraw), /operations_rate_limited/);
  await assert.rejects(run(to, 'accept_pickup_ride', accept), /operations_rate_limited/);
  await run(to, 'check_out', { checkin_id: to.checkin_id });
  assert.deepEqual((await board()).rides, []);
});
