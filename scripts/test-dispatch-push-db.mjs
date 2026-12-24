import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { initializeTestSchema } from './lib/test-schema.mjs';

const owner = randomUUID(), other = randomUUID(), user = randomUUID(), peer = randomUUID(), replacement = randomUUID();
const fleet = randomUUID(), otherFleet = randomUUID();
const box = Buffer.alloc(92, 42).toString('base64'), hash = 'a'.repeat(64);
const off = revision => ({ enabled: false, revision, expires_at: null });
const secret = revision => ({ fleet_id: fleet, revision, token_box: box });

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await initializeTestSchema(db, { supabaseDefaults: true });
  await db.exec(`insert into auth.users(id) values ('${owner}'),('${other}'),('${user}'),('${peer}'),('${replacement}');
    insert into fleets(id,owner_user_id,company_name) values ('${fleet}','${owner}','Alpha'),('${otherFleet}','${other}','Beta');
    insert into drivers(user_id,fleet_id,name) values ('${user}','${fleet}','One'),('${peer}','${fleet}','Two');
    set role service_role;`);
  const value = async (sql, args = []) => (await db.query(sql, args)).rows[0].value;
  const preference = (action, revision = null, token = null, digest = null, actor = owner, expected = fleet) =>
    value('select fleet_dispatch_preference($1,$2,$3,$4,$5,$6) as value', [actor, expected, action, revision, token, digest]);
  const enable = (revision = 0) => preference('enable', revision, box, hash);
  const claim = (id, actor = user) => value('select fleet_dispatch_claim($1,$2) as value', [actor, id]);
  const invalidate = revision => value('select fleet_dispatch_invalidate($1,$2) as value', [fleet, revision]);
  const run = (actor, action, data, id = randomUUID()) => value(
    'select fleet_operations_mutate($1,$2,$3,$4,$5) as value',
    [actor, actor === owner ? 'manager' : 'driver', id, action, { expected_fleet_id: fleet, ...data }]);
  const trip = async (actor = user) => {
    const { entity_id: truck_id } = await run(owner, 'register_truck', { unit_number: randomUUID() });
    const { entity_id: checkin_id } = await run(actor, 'check_in', { location_sharing: false });
    const { entity_id: trip_id } = await run(actor, 'start_trip', { checkin_id, truck_id, origin: 'A', destination: 'B' });
    return { trip_id, checkin_id };
  };
  const pickup = async (actor = user, needs_pickup = true) => {
    const ids = await trip(actor);
    const { request_id } = await run(actor, 'end_trip', { ...ids, needs_pickup });
    return { ids, request_id };
  };
  const expire = () => db.exec(`update fleet_dispatch_devices set enabled_at=enabled_at-interval '9 hours',
    expires_at=expires_at-interval '9 hours' where fleet_id='${fleet}'`);
  const agePickup = ({ ids, request_id }) => db.exec(`
    update fleet_operation_requests set created_at=created_at-interval '40 seconds' where request_id='${request_id}';
    update fleet_operation_trips set started_at=started_at-interval '40 seconds',ended_at=ended_at-interval '40 seconds'
      where id='${ids.trip_id}'`);
  return { db, value, preference, enable, invalidate, claim, run, trip, pickup, expire, agePickup };
}

test('push data and functions require service access, manager settings require the verified owner', async t => {
  const { db, value, preference, enable } = await fixture(t);
  assert.equal(await value("select relrowsecurity as value from pg_class where oid='fleet_dispatch_devices'::regclass"), true);
  const routines = (await db.query("select oid,prosecdef from pg_proc where proname like 'fleet_dispatch_%'")).rows;
  assert.equal(routines.length, 4);
  for (const role of ['anon', 'authenticated', 'service_role']) {
    for (const grant of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      assert.equal(await value("select has_table_privilege($1,'fleet_dispatch_devices',$2) as value", [role, grant]), role === 'service_role');
    }
    for (const { oid, prosecdef } of routines) {
      assert.equal(prosecdef, false);
      assert.equal(await value("select has_function_privilege($1,$2::oid,'EXECUTE') as value", [role, oid]), role === 'service_role');
    }
  }
  assert.deepEqual(await preference('status'), off(0));
  await assert.rejects(preference('status', null, null, null, user), /fleet_not_found/);
  await assert.rejects(preference('enable', 0, box, hash, other), /fleet_changed/);
  await assert.rejects(preference('disable', 0, null, null, owner, null), /fleet_changed/);
  for (const args of [[null], ['unknown'], ['disable'], ['status', 1], ['enable', -1, box, hash],
    ['enable', 0, box, hash.toUpperCase()], ['enable', 0, 'x'.repeat(77), hash], ['enable', 0, box + '!!!!', hash],
    ['enable', 0, null, hash], ['enable', 0, box, null], ['disable', 0, box, hash]]) {
    await assert.rejects(preference(...args), /invalid_request/);
  }
  const enabled = await enable();
  assert.deepEqual(enabled, { enabled: true, revision: 1, expires_at: enabled.expires_at });
  assert.ok(Number.isFinite(Date.parse(enabled.expires_at)));
  assert.deepEqual(await preference('status'), enabled);
  assert.equal(await value("select expires_at-enabled_at=interval '8 hours' as value from fleet_dispatch_devices"), true);
  assert.equal(await value("select position($1 in fleet_operations_snapshot($2,'manager')::text) as value", [box, owner]), 0);
});

test('revocation and invalidation fence stale requests, another fleet cannot take over an active phone', async t => {
  const { db, preference, value, enable, invalidate, expire } = await fixture(t);
  const otherEnable = () => preference('enable', 0, box, hash, other, otherFleet);
  assert.deepEqual(await preference('disable', 0), off(1));
  await assert.rejects(enable(), /push_changed/);
  await enable(1);
  await assert.rejects(otherEnable(), /push_conflict/);
  await assert.rejects(preference('enable', 2, box, 'b'.repeat(64)), /push_conflict/);
  await assert.rejects(preference('disable', 1), /push_changed/);
  assert.deepEqual(await preference('disable', 2), off(3));
  const scrubbed = () => value(`select token_box is null and token_hash is null and owner_user_id is null
    and enabled_at is null and expires_at is null as value from fleet_dispatch_devices where fleet_id=$1`, [fleet]);
  assert.equal(await scrubbed(), true);
  const renewed = await enable(3);
  assert.equal(await invalidate(2), false);
  assert.deepEqual(await preference('status'), renewed);
  assert.equal(await invalidate(4), true);
  assert.equal(await invalidate(4), false);
  assert.equal(await scrubbed(), true);
  await enable(5);
  await expire();
  assert.deepEqual(await preference('status'), off(7));
  assert.equal(await scrubbed(), true);
  await enable(7);
  await expire();
  assert.equal((await otherEnable()).enabled, true);
  assert.deepEqual(await preference('status'), off(9));
  assert.equal(await scrubbed(), true);
  await db.exec(`reset role; delete from auth.users where id='${other}';`);
  assert.equal(await value('select count(*)::int as value from fleet_dispatch_devices where fleet_id=$1', [otherFleet]), 0);
});

test('only a pending driver receipt can claim once and the fleet cooldown also covers a second driver', async t => {
  const { db, run, claim, enable, pickup, agePickup } = await fixture(t);
  await enable();
  const { ids, request_id } = await pickup();
  assert.equal(await claim(randomUUID()), null);
  assert.equal(await claim(request_id, peer), null);
  assert.equal(await claim(request_id, other), null);
  assert.deepEqual(await claim(request_id), secret(1));
  assert.equal((await run(user, 'end_trip', { ...ids, needs_pickup: true }, request_id)).replayed, true);
  assert.equal(await claim(request_id), null);
  const second = await pickup(peer);
  assert.equal(await claim(second.request_id, peer), null);
  // Move the entire first event and its attempt back together, beyond the cooldown.
  await db.exec(`update fleet_dispatch_devices set enabled_at=enabled_at-interval '40 seconds',
    expires_at=expires_at-interval '40 seconds',last_attempt_at=last_attempt_at-interval '40 seconds'`);
  await agePickup({ ids, request_id });
  assert.equal(await claim(request_id), null);
  assert.deepEqual(await claim(second.request_id, peer), secret(1));
});

test('no notification for normal arrivals, acknowledged pickups, removed drivers or late opt-in', async t => {
  const { db, run, enable, pickup, claim, preference, agePickup } = await fixture(t);
  const first = await pickup();
  await agePickup(first);
  await enable();
  assert.equal(await claim(first.request_id), null);
  const ordinary = await pickup(peer, false);
  assert.equal(await claim(ordinary.request_id, peer), null);
  await run(user, 'check_out', { checkin_id: first.ids.checkin_id });
  const second = await pickup();
  const ack = await run(owner, 'acknowledge_pickup', second.ids);
  assert.equal(await claim(ack.request_id, owner), null);
  assert.equal(await claim(second.request_id), null);
  await run(user, 'check_out', { checkin_id: second.ids.checkin_id });
  const third = await pickup();
  await db.exec(`update public.drivers set active=false where user_id='${user}'`);
  assert.equal(await claim(third.request_id), null);
  assert.equal((await preference('status')).revision, 1);
});

test('a lease expires on claim and a change of ownership requires new consent even after a transfer back', async t => {
  const { db, enable, expire, pickup, claim, preference } = await fixture(t);
  await enable();
  const first = await pickup();
  await expire();
  assert.equal(await claim(first.request_id), null);
  assert.deepEqual(await preference('status'), off(2));
  await enable(2);
  const second = await pickup(peer);
  await db.exec(`update fleets set owner_user_id='${replacement}' where id='${fleet}';
    update fleets set owner_user_id='${owner}' where id='${fleet}'`);
  assert.equal(await claim(second.request_id, peer), null);
  assert.deepEqual(await preference('status'), off(5));
});

test('optional relief matches only the live, unacknowledged request, including reopen on the same trip', async t => {
  const { db, claim, enable, trip } = await fixture(t);
  const { trip_id, checkin_id } = await trip();
  // Model the optional relief fields without requiring that separate migration.
  await db.exec(`reset role;
    alter table fleet_operation_trips add column if not exists relief_requested_at timestamptz,
      add column if not exists relief_acknowledged_at timestamptz;
    set role service_role;
    update fleet_operation_checkins set availability='break' where id='${checkin_id}'`);
  await enable();
  await db.exec(`update fleet_dispatch_devices set enabled_at=enabled_at-interval '5 minutes', expires_at=expires_at-interval '5 minutes';
    update fleet_operation_trips set started_at=started_at-interval '5 minutes' where id='${trip_id}'`);
  const request = async secondsAgo => {
    const id = randomUUID();
    await db.query(`with opened as (
        update fleet_operation_trips set relief_requested_at=clock_timestamp()-$1*interval '1 second', relief_acknowledged_at=null
        where id=$2 returning id,relief_requested_at)
      insert into fleet_operation_requests(actor_id,request_id,fleet_id,mode,action,request_hash,entity_id,created_at)
      select $3,$4,$5,'driver','request_relief',repeat('f',64),id,relief_requested_at from opened`, [secondsAgo, trip_id, user, id, fleet]);
    return id;
  };
  assert.equal(await claim(await request(61)), null);
  const old = await request(20);
  await db.query('update fleet_operation_trips set relief_acknowledged_at=clock_timestamp() where id=$1', [trip_id]);
  assert.equal(await claim(old), null);
  const current = await request(1);
  assert.equal(await claim(old), null);
  assert.deepEqual(await claim(current), secret(1));
  assert.equal(await claim(current), null);
});
