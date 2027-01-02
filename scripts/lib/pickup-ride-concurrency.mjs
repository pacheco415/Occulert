import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Called only by the temporary PostgreSQL harness. Use the existing service
// connections for writes and a separate observer to verify real lock waits.
export async function runPickupRideConcurrency({ admin, worker, waitFor, pass, read }) {
  const [holder, waiter] = worker;
  assert.notEqual(holder.processID, waiter.processID);
  for (const file of [
    '20261211050208_fleet_operations.sql',
    '20261218050500_fleet_driver_relief.sql',
    '20261218062000_fleet_relief_handoffs.sql',
    '20261222010000_fleet_pickup_rides.sql',
  ]) await admin.query(read('../supabase/migrations/' + file));

  const owner = randomUUID(), fleet = randomUUID();
  await admin.query('insert into auth.users(id) values ($1)', [owner]);
  await admin.query("insert into fleets(id,owner_user_id,company_name) values ($1,$2,'Pickup fixture')", [fleet, owner]);
  const write = async (client, actor, action, data, requestId = randomUUID()) => (await client.query(
    'select fleet_operations_mutate($1,$2,$3,$4,$5) as result',
    [actor, actor === owner ? 'manager' : 'driver', requestId, action, { expected_fleet_id: fleet, ...data }],
  )).rows[0].result;
  const board = async () => (await holder.query("select fleet_operations_snapshot($1,'manager') as result", [owner])).rows[0].result;
  async function start(unit, waiting) {
    const user = randomUUID();
    await admin.query('insert into auth.users(id) values ($1)', [user]);
    await admin.query("insert into drivers(user_id,fleet_id,name) values ($1,$2,'Fixture driver')", [user, fleet]);
    const { entity_id: truck_id } = await write(holder, owner, 'register_truck', { unit_number: unit });
    const { entity_id: checkin_id } = await write(holder, user, 'check_in', { location_sharing: false });
    const { entity_id: trip_id } = await write(holder, user, 'start_trip',
      { checkin_id, truck_id, origin: 'Depot', destination: 'Fixture branch' });
    const target = { checkin_id, trip_id };
    if (waiting) {
      await write(holder, user, 'end_trip', { ...target, needs_pickup: true });
      await write(holder, user, 'allow_pickup_offer', { ...target, sharing_confirmed: true });
    }
    return { user, target };
  }

  // Commit the first change only after an independent backend is waiting
  // on it. The waiting RPC must then evaluate the newly committed state.
  async function contend(first, second, rejected) {
    await holder.query('begin');
    let pending;
    try {
      await first(holder);
      pending = second(waiter);
      pending.catch(() => {});
      await waitFor('pickup mutation waiting for the first writer', async () => (await admin.query(
        'select $1::int=any(pg_blocking_pids($2::int)) as blocked',
        [holder.processID, waiter.processID],
      )).rows[0].blocked);
      await holder.query('commit');
    } catch (error) {
      await holder.query('rollback');
      throw error;
    }
    if (rejected) await assert.rejects(pending, { code: 'P0001', message: 'pickup_changed' });
    else assert.equal((await pending).replayed, false);
  }

  const a = await start('Pickup A', true), b = await start('Pickup B', true), driver = await start('Carrier', false);
  const offer = rider => client => write(client, owner, 'offer_pickup', {
    ...rider.target, ride_trip_id: driver.target.trip_id, ride_checkin_id: driver.target.checkin_id, ride_relief_revision: 0,
  });
  const cancel = rider => client => write(client, rider.user, 'cancel_pickup', rider.target);
  const accept = (rider, ride, key) => client => write(client, driver.user, 'accept_pickup_ride', {
    checkin_id: driver.target.checkin_id, trip_id: rider.target.trip_id, ride_id: ride.id,
    parked_confirmed: true, eta_minutes: 12, seats: 2,
  }, key);
  const count = async action => (await admin.query(
    'select count(*)::int as n from fleet_operation_requests where fleet_id=$1 and action=$2', [fleet, action],
  )).rows[0].n;

  await contend(offer(a), offer(b), true);
  const offered = await board();
  assert.deepEqual(offered.rides.map(row => row.trip_id), [a.target.trip_id]);
  assert.equal(offered.checkins.find(row => row.id === b.target.checkin_id).pickup.acknowledged_at, null);
  assert.equal(await count('offer_pickup'), 1);
  pass('Competing pickup offers commit one assignment and leave the other rider unacknowledged.');

  await contend(cancel(a), accept(a, offered.rides[0]), true);
  assert.deepEqual((await board()).rides, []);
  assert.equal(await count('accept_pickup_ride'), 0);
  pass('A pickup cancellation prevents a competing acceptance from creating an ETA or receipt.');

  await offer(b)(holder);
  const answer = accept(b, (await board()).rides[0], randomUUID());
  await contend(answer, cancel(b), false);
  assert.equal((await answer(waiter)).replayed, true);
  const closed = await board();
  assert.deepEqual(closed.rides, []);
  assert.ok(closed.checkins.every(row => row.pickup === null));
  assert.equal(await count('accept_pickup_ride'), 1);
  assert.equal(await count('cancel_pickup'), 2);
  pass('Cancellation behind an acceptance removes the ride and a receipt replay cannot restore it.');
}
