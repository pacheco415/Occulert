import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { initializeTestSchema } from './lib/test-schema.mjs';

// Isolated PostgreSQL roles and fixture identities, never a deployed database.
const db = new PGlite();
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ownerA = id(1), ownerB = id(2), driverA = id(3), driverB = id(4), unassigned = id(5), fleetA = id(11), fleetB = id(12), profileA = id(13), profileB = id(14), sessionA = id(23), sessionB = id(24);
const tables = ['fleets', 'drivers', 'sessions', 'events', 'fleet_invitations', 'pilot_leads'];
async function asUser(user, expected) {
  await db.exec('set role authenticated');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
  for (const table of tables) assert.equal(Number((await db.query(`select count(*) as n from ${table}`)).rows[0].n), expected[table] || 0, `${user} visible ${table} rows`);
  await db.exec('reset role');
}
try {
  // Replay under Supabase's legacy default grants so every revoke is exercised.
  const replayed = await initializeTestSchema(db, { supabaseDefaults: true });
  assert.ok(replayed.includes('20261022120000_revoke_direct_table_access.sql'));
  const unsecured = await db.query("select relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and not c.relrowsecurity");
  assert.deepEqual(unsecured.rows, [], 'every replayed public table must enable RLS');

  // Browser roles hold no table privilege at all; only the API's service role does.
  const publicTables = (await db.query("select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','v','m','p') order by 1")).rows.map(row => row.relname);
  assert.ok(tables.every(table => publicTables.includes(table)));
  const privileges = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
  for (const role of ['anon', 'authenticated']) for (const table of publicTables) for (const privilege of privileges)
    assert.equal((await db.query('select has_table_privilege($1,$2,$3) as ok', [role, 'public.' + table, privilege])).rows[0].ok, false, `${role} ${privilege} on ${table}`);
  for (const table of tables) for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE'])
    assert.equal((await db.query('select has_table_privilege($1,$2,$3) as ok', ['service_role', 'public.' + table, privilege])).rows[0].ok, true, `service_role ${privilege} on ${table}`);
  const executable = (await db.query("select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE')) order by 1")).rows;
  assert.deepEqual(executable, [], 'browser roles must not execute public functions');
  // Production still carries the legacy defaults. After the full chain, a table
  // or sequence created later (for example in the SQL editor) must not reach
  // the browser roles even when its author forgets RLS and every revoke.
  const defaults = (await db.query("select defaclobjtype::text as type, defaclacl::text as acl from pg_default_acl d join pg_namespace n on n.oid=d.defaclnamespace where n.nspname='public' and pg_get_userbyid(d.defaclrole)='postgres' order by 1")).rows;
  assert.ok(defaults.length > 0 && defaults.every(row => !/\b(?:anon|authenticated)=/.test(row.acl) && /\bservice_role=/.test(row.acl)), 'public default privileges name only service_role');
  await db.exec('create table public.later_unprotected (id bigserial primary key, note text)');
  try {
    for (const role of ['anon', 'authenticated']) {
      for (const privilege of privileges) assert.equal((await db.query('select has_table_privilege($1,$2,$3) as ok', [role, 'public.later_unprotected', privilege])).rows[0].ok, false, `${role} ${privilege} on a later table`);
      assert.equal((await db.query("select has_sequence_privilege($1,'public.later_unprotected_id_seq','USAGE') as ok", [role])).rows[0].ok, false, `${role} usage on a later sequence`);
    }
    assert.equal((await db.query("select has_table_privilege('service_role','public.later_unprotected','SELECT') as ok")).rows[0].ok, true, 'service_role keeps its default on a later table');
  } finally { await db.exec('drop table public.later_unprotected'); }
  // Without the default-privilege fallback, the six tables still grant the API explicitly.
  const explicit = new PGlite();
  try {
    await initializeTestSchema(explicit);
    for (const table of tables) for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE'])
      assert.equal((await explicit.query("select has_table_privilege('service_role',$1,$2) as ok", ['public.' + table, privilege])).rows[0].ok, true, `explicit service_role ${privilege} on ${table}`);
  } finally { await explicit.close(); }
  await db.exec(`insert into auth.users values ('${ownerA}'); insert into fleets(id,owner_user_id,company_name) values ('${fleetA}','${ownerA}','Fixture A');`);
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`); await db.query("select set_config('request.jwt.claim.sub',$1,false)", [role === 'anon' ? '' : ownerA]);
    for (const table of tables) await assert.rejects(db.query(`select * from ${table}`), /permission denied/, `${role} direct select on ${table}`);
    await assert.rejects(db.query('update fleets set company_name=$1', ['Changed']), /permission denied/);
    await db.exec('reset role');
  }
  await db.exec(`delete from fleets where id='${fleetA}'; delete from auth.users where id='${ownerA}';`);

  // Simulate an accidental re-grant: row-level security must still scope rows.
  await db.exec(`grant usage on schema public,auth to anon,authenticated,service_role;
    grant select,insert,update,delete on all tables in schema public to anon,authenticated,service_role;
    insert into auth.users values ('${ownerA}'),('${ownerB}'),('${driverA}'),('${driverB}'),('${unassigned}');
    insert into fleets(id,owner_user_id,company_name) values ('${fleetA}','${ownerA}','Fixture A'),('${fleetB}','${ownerB}','Fixture B');
    insert into drivers(id,user_id,fleet_id,name,email) values ('${profileA}','${driverA}','${fleetA}','A','a@example.com'),('${profileB}','${driverB}','${fleetB}','B','b@example.com'),('${id(15)}','${unassigned}',null,'Unassigned','unassigned@example.com');
    insert into sessions(id,driver_id,fleet_id) values ('${sessionA}','${profileA}','${fleetA}'),('${sessionB}','${profileB}','${fleetB}');
    insert into events(session_id,type) values ('${sessionA}','fixture'),('${sessionB}','fixture');
    insert into fleet_invitations(fleet_id,email,token_hash,invited_by,expires_at) values ('${fleetA}','unassigned@example.com','${'a'.repeat(64)}','${ownerA}',clock_timestamp()+interval '1 day');
    insert into pilot_leads(name,company,email) values ('Fixture','Fixture','contact@example.invalid');`);
  await asUser(ownerA, { fleets: 1, drivers: 1, sessions: 1 });
  await asUser(ownerB, { fleets: 1, drivers: 1, sessions: 1 });
  await asUser(driverA, { drivers: 1, sessions: 1, events: 1 });
  await asUser(driverB, { drivers: 1, sessions: 1, events: 1 });
  await asUser(unassigned, { drivers: 1 });
  await asUser(id(99), {});
  await db.exec("set role anon; select set_config('request.jwt.claim.sub','',false)");
  for (const table of tables) assert.equal((await db.query(`select * from ${table}`)).rows.length, 0);
  await db.exec('reset role');

  // The session's original fleet and the driver's current fleet can differ.
  // Check actual IDs so swapping two tenants with equal row counts fails.
  await db.exec('begin');
  try {
    await db.query('update drivers set fleet_id=$1 where id=$2', [fleetB, profileA]);
    await db.query('insert into drivers(id,user_id,fleet_id,name) values ($1,$2,$3,$4)', [id(16), ownerA, fleetB, 'Dual role']);
    await db.query('insert into sessions(id,driver_id,fleet_id) values ($1,$2,$3)', [id(25), id(16), fleetB]);
    await db.query("insert into events(session_id,type) values ($1,'fixture')", [id(25)]);
    for (const [role, user, profiles, drives, eventDrives] of [
      ['authenticated', ownerA, [id(16)], [sessionA, id(25)], [id(25)]],
      ['authenticated', ownerB, [profileA, profileB, id(16)], [sessionB, id(25)], []],
      ['authenticated', driverA, [profileA], [sessionA], [sessionA]],
      ['authenticated', unassigned, [id(15)], [], []],
      ['anon', ownerA, [], [], []],
    ]) {
      await db.exec(`set local role ${role}`);
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
      const ids = async sql => (await db.query(sql)).rows.map(row => row.id);
      assert.deepEqual(await ids('select id from drivers order by id'), profiles);
      assert.deepEqual(await ids('select id from sessions order by id'), drives);
      assert.deepEqual(await ids('select session_id as id from events order by session_id'), eventDrives);
      await db.exec('reset role');
    }
  } finally { await db.exec('rollback'); }

  // Even intentionally broad fixture grants do not permit direct writes.
  await db.exec('set role authenticated'); await db.query("select set_config('request.jwt.claim.sub',$1,false)", [driverA]);
  assert.equal((await db.query('update drivers set fleet_id=$1 where id=$2 returning id', [fleetB, profileA])).rows.length, 0);
  assert.equal((await db.query('delete from sessions where id=$1 returning id', [sessionA])).rows.length, 0);
  await assert.rejects(db.query('insert into sessions(driver_id,fleet_id) values($1,$2)', [profileA, fleetA]), /row-level security/);
  await assert.rejects(db.query('insert into events(session_id,type) values($1,$2)', [sessionA, 'fixture']), /row-level security/);
  await assert.rejects(db.query('insert into fleet_invitations(fleet_id,email,token_hash,invited_by,expires_at) values($1,$2,$3,$4,now())', [fleetA, 'fixture@example.com', 'b'.repeat(64), driverA]), /row-level security/);
  await assert.rejects(db.query('select public.accept_fleet_invitation($1,$2,$3)', ['a'.repeat(64), unassigned, 'unassigned@example.com']), /permission denied/);
  await db.exec('reset role');
  await db.exec('set role service_role');
  const accept = async (hash, actor, email) => (await db.query('select public.accept_fleet_invitation($1,$2::uuid,$3) as result', [hash, actor, email])).rows[0].result;
  await assert.rejects(accept('a'.repeat(64), unassigned, 'attacker@example.com'), /invitation_email_mismatch/);
  const accepted = await accept('a'.repeat(64), unassigned, ' UNASSIGNED@example.com '); assert.equal(accepted.fleet_id, fleetA);
  await assert.rejects(accept('a'.repeat(64), unassigned, 'unassigned@example.com'), /invitation_already_used/);
  await db.query('insert into fleet_invitations(fleet_id,email,token_hash,invited_by,expires_at) values($1,$2,$3,$4,clock_timestamp()+interval\'1 day\')', [fleetA, 'b@example.com', 'c'.repeat(64), ownerA]);
  await assert.rejects(accept('c'.repeat(64), driverB, 'b@example.com'), /driver_already_assigned/);
  assert.equal((await db.query('select fleet_id from drivers where id=$1', [profileB])).rows[0].fleet_id, fleetB);
  // Both requests read an absent profile before either inserts. The real
  // unique index rejects the second insert; the API recovers by user scope.
  const concurrentUser = id(6);
  await db.exec('reset role'); await db.query('insert into auth.users values($1)', [concurrentUser]); await db.exec('set role service_role');
  let reads = 0, releaseReads, recovered = 0;
  const bothRead = new Promise(resolve => { releaseReads = resolve; });
  const require = createRequire(import.meta.url);
  const context = { module: { exports: {} }, process: { env: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-role' } }, require(name) {
    if (name !== './_lib/supabase') return require(name.startsWith('./_lib/') ? '../api/' + name.slice(2) : name);
    return { verifyAccessToken: async () => ({ id: concurrentUser, email: 'concurrent@example.com' }), bearerToken: () => 'fixture-token', async pgFetch(table, options) {
      if (table === 'rpc/reserve_account_write') {
        assert.equal(options.method, 'POST');
        assert.deepEqual(JSON.parse(JSON.stringify(options.body)), { p_user_id: concurrentUser, p_operation: 'profile' });
        return (await db.query('select public.reserve_account_write($1::uuid,$2::text) as result',
          [options.body.p_user_id, options.body.p_operation])).rows[0].result;
      }
      assert.equal(table, 'drivers');
      if (!options.method) {
        assert.equal(options.params.user_id, 'eq.' + concurrentUser);
        const rows = (await db.query('select * from drivers where user_id=$1', [concurrentUser])).rows;
        assert.equal(rows.length, 0); if (++reads === 2) releaseReads(); await bothRead; return rows;
      }
      const b = options.body;
      if (options.method === 'POST') {
        assert.equal(b.user_id, concurrentUser); assert.equal(b.fleet_id, null);
        try { return (await db.query('insert into drivers(user_id,fleet_id,name,email,vehicle_id,active) values($1,$2,$3,$4,$5,$6) returning *', [b.user_id,b.fleet_id,b.name,b.email,b.vehicle_id,b.active])).rows; }
        catch (error) { error.details = { code: error.code }; throw error; }
      }
      assert.equal(options.method, 'PATCH'); assert.deepEqual(JSON.parse(JSON.stringify(options.params)), { user_id: 'eq.' + concurrentUser });
      assert.equal(Object.hasOwn(b, 'fleet_id'), false); assert.equal(Object.hasOwn(b, 'user_id'), false); recovered++;
      assert.equal(Object.hasOwn(b, 'active'), false);
      const fields = Object.keys(b); assert.ok(fields.every(field => ['name', 'email', 'vehicle_id'].includes(field)));
      return (await db.query(`update drivers set ${fields.map((field, index) => `${field}=$${index + 1}`).join(',')} where user_id=$${fields.length + 1} returning *`, [...fields.map(field => b[field]), concurrentUser])).rows;
    } };
  } };
  vm.runInNewContext(readFileSync(new URL('../api/profile.js', import.meta.url), 'utf8'), context);
  const onboard = async name => {
    const response = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
    await context.module.exports({ method: 'POST', headers: { 'content-type': 'application/json' }, body: { name, fleet_id: fleetB, user_id: driverB } }, response); return response;
  };
  const profiles = await Promise.all([onboard('One'), onboard('Two')]);
  assert.deepEqual(profiles.map(r => r.statusCode), [200, 200]); assert.equal(recovered, 1);
  assert.equal(profiles[0].body.driver.id, profiles[1].body.driver.id);
  const ownProfile = (await db.query('select * from drivers where user_id=$1', [concurrentUser])).rows;
  assert.equal(ownProfile.length, 1); assert.equal(ownProfile[0].fleet_id, null);
  assert.equal((await db.query("select write_count from public.account_write_rate_limits where user_id=$1 and operation='profile'", [concurrentUser])).rows[0].write_count, 2,
    'both admitted creation attempts are charged, including the recovered insert conflict');
  assert.equal((await db.query('select name,fleet_id from drivers where user_id=$1', [driverB])).rows[0].name, 'B');
  assert.equal((await db.query('select name,fleet_id from drivers where user_id=$1', [driverB])).rows[0].fleet_id, fleetB);

  const policies = (await db.query(`select tablename, cmd, roles::text, qual from pg_policies
    where schemaname='public' and tablename in ('fleets','drivers','sessions','events','fleet_invitations','pilot_leads')
    order by tablename`)).rows;
  assert.deepEqual(policies.map(p => p.tablename), ['drivers', 'events', 'fleets', 'sessions']);
  for (const { tablename, cmd, roles, qual } of policies) {
    assert.equal(cmd, 'SELECT');
    assert.equal(roles, '{authenticated}');
    const calls = qual.match(/auth\.uid\(\)/gi) || [];
    assert.ok(calls.length, tablename);
    assert.equal((qual.match(/SELECT\s+auth\.uid\(\)/gi) || []).length, calls.length, tablename);
  }
  console.log(`Replayed ${replayed.length} migrations before tenant boundaries.`);
  console.log('Tenant/RLS PostgreSQL fixtures passed: two owners, two members, unassigned/anonymous identities, closed writes and PII tables, invitation identity/one-time/assignment boundaries and concurrent profile recovery.');
} finally { await db.close(); }
