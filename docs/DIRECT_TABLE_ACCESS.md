# Direct table access

The web and native apps reach Supabase only for Auth. Every table read and
write goes through `/api`, which verifies the bearer token, applies the
route's checks and rate limits, and then calls PostgREST with the server-only
service-role key.

Until `supabase/migrations/20261022120000_revoke_direct_table_access.sql`,
Supabase's default grants also gave the browser roles (`anon`,
`authenticated`) privileges on the six original tables: `fleets`, `drivers`,
`fleet_invitations`, `sessions`, `events` and `pilot_leads`. Row-level
security limited which rows they saw, but a signed-in user holding the public
anon key from `/api/public-config` could still query the Data API directly:

- a fleet owner could read every assigned driver's name and email;
- a driver could read their own sessions and location events.

That bypassed the API's field selection, limits and audit points. Writes were
already closed because no insert, update or delete policy exists.

## What the migration does

- Revokes all privileges on the six tables from `public`, `anon` and
  `authenticated`.
- Grants `select, insert, update, delete` on them to `service_role`, so the API
  no longer depends on project-level default privileges. Supabase stops
  adding those defaults to new tables on October 30, 2026; explicit grants
  keep a fresh project working.
- Keeps row-level security and the select policies as a second layer.

Every other public table already revokes the browser roles in the migration
that creates it, and every public function is executable only by
`service_role`. `npm run test:tenant-rls` replays the full chain under
Supabase's legacy default grants and fails if any browser-role table or
function privilege remains.

## Applying it

Apply it with the same process as the other migrations in
[BACKEND_SETUP.md](../BACKEND_SETUP.md), any time after the baseline. It takes
a brief lock on each table (`lock_timeout` is 3 seconds) and changes no data.
No deploy is needed before or after; no client code reads these tables.

Verify in the SQL editor afterwards:

```sql
select table_name, grantee, string_agg(privilege_type, ', ' order by privilege_type) as privileges
from information_schema.role_table_grants
where table_schema = 'public' and grantee in ('anon', 'authenticated')
group by 1, 2
order by 1, 2;
```

Expected result: no rows. A direct Data API request such as
`GET /rest/v1/drivers?select=email` with the anon key and a user's access token
now returns `permission denied for table drivers` (`42501`).

## Rolling back

Nothing in the product needs the old access, so rollback should not be
necessary. If it is, this restores the previous exposure exactly:

```sql
grant all on table public.fleets, public.drivers, public.fleet_invitations,
  public.sessions, public.events, public.pilot_leads to anon, authenticated;
```

## Default privileges for later objects

The production project was created before Supabase's 2026-10-30
default-privilege change. A read-only catalog check on 2026-12-10 found its
`public` schema defaults still granted `anon` and `authenticated` every
privilege on new tables and sequences, and `EXECUTE` on new functions, created
by the `postgres` role. That role owns every object a migration or the
dashboard SQL editor creates.

No existing object was exposed: every migration revokes the browser roles.
The risk was the next object. A table created in the SQL editor starts without
row-level security, so with those defaults it was immediately readable and
writable through the Data API with the public anon key.

`supabase/migrations/20261211040000_revoke_browser_default_privileges.sql`
removes `anon` and `authenticated` from those defaults and keeps
`service_role`. It changes no existing object or data and needs no deploy.
`npm run test:tenant-rls` replays the chain under the legacy defaults and
checks that a later, unprotected table and its sequence stay closed.

PostgreSQL's own `EXECUTE` grant to `PUBLIC` on new functions is global and is
not changed, so a new function is still callable by every role until its
migration revokes it. Keep revoking each function from `public`, `anon` and
`authenticated` explicitly.

Verify in the SQL editor afterwards:

```sql
select pg_get_userbyid(defaclrole) as owner, defaclobjtype as type, defaclacl
from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace
where n.nspname = 'public' and pg_get_userbyid(defaclrole) = 'postgres';
```

Expected result: three rows that name `service_role` and neither browser role.

## Read policy consolidation

`supabase/migrations/20261213212500_tidy_read_policies.sql` replaces the six
baseline read policies with one per table for `authenticated`. It changes no
table privileges and adds no write access. The API continues using
`service_role`. Owners read sessions by the fleet recorded on the session,
while driver profiles use current membership. Only the driver can read their
own events through these policies. Each identity lookup uses a scalar
subquery so PostgreSQL can evaluate it once per statement.

Review the target's existing policies and migration history before applying
this migration by itself. It takes short table locks in one transaction and
fails if an expected policy is missing. Verify the browser grants above
remain empty, then run the following read-only check and refresh the advisors.

```sql
select tablename, cmd, roles, qual
from pg_policies
where schemaname = 'public'
  and tablename in ('fleets', 'drivers', 'sessions', 'events')
order by tablename;
```

Expect four SELECT rows, one per table, all scoped to `authenticated`.
Reverting application code does not revert these policies. If a rollback is
needed, replace the four policies with the six original policy definitions
in a reviewed transaction. Keep the direct table revokes in place.
