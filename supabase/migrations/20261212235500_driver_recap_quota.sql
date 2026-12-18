-- One rolling seven-day reservation per account, independent of fleet changes.
set local lock_timeout = '3s';

create table public.driver_recap_quota (
  user_id uuid primary key references auth.users(id) on delete cascade,
  reserved_at timestamptz not null,
  reservation_id uuid not null
);
alter table public.driver_recap_quota enable row level security;
revoke all on table public.driver_recap_quota from public, anon, authenticated;
grant select, insert, update, delete on table public.driver_recap_quota to service_role;

create function public.reserve_driver_recap(p_user_id uuid, p_fleet_id uuid, p_owner_id uuid)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  ticket uuid := gen_random_uuid();
  bucket public.driver_recap_quota%rowtype;
  checked_at timestamptz;
begin
  -- Recheck the membership and billing identity seen by the API under lock.
  perform 1 from auth.users where id = p_user_id for key share;
  if not found then return jsonb_build_object('error', 'membership_changed'); end if;
  perform 1 from public.drivers d join public.fleets f on f.id = d.fleet_id
    where d.user_id = p_user_id and d.active and d.fleet_id = p_fleet_id
      and f.owner_user_id = p_owner_id for share of d, f;
  if not found then return jsonb_build_object('error', 'membership_changed'); end if;

  insert into public.driver_recap_quota(user_id, reserved_at, reservation_id)
    values(p_user_id, clock_timestamp(), ticket)
    on conflict (user_id) do nothing;
  select * into strict bucket from public.driver_recap_quota
    where user_id = p_user_id for update;
  checked_at := clock_timestamp();
  if bucket.reservation_id <> ticket and bucket.reserved_at + interval '168 hours' > checked_at then
    return jsonb_build_object('allowed', false, 'retry_after', greatest(1, ceil(extract(epoch from
      bucket.reserved_at + interval '168 hours' - checked_at))::integer));
  end if;
  update public.driver_recap_quota set reserved_at = checked_at, reservation_id = ticket
    where user_id = p_user_id;
  return jsonb_build_object('allowed', true, 'reservation_id', ticket);
end;
$$;

-- A late or duplicate release cannot undo a newer reservation.
create function public.release_driver_recap(p_user_id uuid, p_reservation_id uuid)
returns boolean language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  delete from public.driver_recap_quota
    where user_id = p_user_id and reservation_id = p_reservation_id;
  return found;
end;
$$;

revoke all on function public.reserve_driver_recap(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.release_driver_recap(uuid, uuid) from public, anon, authenticated;
grant execute on function public.reserve_driver_recap(uuid, uuid, uuid) to service_role;
grant execute on function public.release_driver_recap(uuid, uuid) to service_role;
