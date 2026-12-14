-- The API uses service_role. Keep the browser roles' table grants revoked.
-- If a grant is ever restored, restrict reads to authenticated users and
-- evaluate the current identity once per scalar subquery per statement.
begin;
set local lock_timeout = '3s';

drop policy "fleet owner can read own fleet" on public.fleets;
drop policy "driver can read own profile" on public.drivers;
drop policy "fleet owner can read fleet drivers" on public.drivers;
drop policy "driver can read own sessions" on public.sessions;
drop policy "fleet owner can read fleet sessions" on public.sessions;
drop policy "driver can read own events" on public.events;

create policy "fleet owner can read own fleet" on public.fleets
  for select to authenticated
  using (owner_user_id = (select auth.uid()));

create policy "driver or fleet owner can read profile" on public.drivers
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or fleet_id in (select f.id from public.fleets f where f.owner_user_id = (select auth.uid()))
  );

-- An owner sees sessions attributed to their fleet at the time of the drive,
-- even if the driver's current fleet has since changed.
create policy "driver or fleet owner can read sessions" on public.sessions
  for select to authenticated
  using (
    driver_id in (select d.id from public.drivers d where d.user_id = (select auth.uid()))
    or fleet_id in (select f.id from public.fleets f where f.owner_user_id = (select auth.uid()))
  );

-- Reading the fleet's session summary does not grant access to raw events.
create policy "driver can read own events" on public.events
  for select to authenticated
  using (session_id in (
    select s.id from public.sessions s
    join public.drivers d on d.id = s.driver_id
    where d.user_id = (select auth.uid())
  ));

commit;
