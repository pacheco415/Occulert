-- One time-limited iPhone registration per fleet. Keep the revision after
-- revocation so a delayed enable cannot silently restore an old preference.
create table public.fleet_dispatch_devices (
  fleet_id uuid primary key references public.fleets(id) on delete cascade,
  revision integer not null default 0 check (revision >= 0),
  owner_user_id uuid references auth.users(id) on delete cascade,
  token_box text,
  token_hash text unique,
  enabled_at timestamptz,
  expires_at timestamptz,
  last_attempt_at timestamptz,
  check (
    (owner_user_id is null and token_box is null and token_hash is null and enabled_at is null and expires_at is null)
    or
    (owner_user_id is not null and token_box is not null and token_hash is not null
      and enabled_at is not null and expires_at is not null and expires_at = enabled_at + interval '8 hours'
      and length(token_box) between 80 and 1500 and length(token_box) % 4 = 0
      and token_box ~ '^[A-Za-z0-9+/]+={0,2}$'
      and token_hash ~ '^[0-9a-f]{64}$')
  )
);
create index fleet_dispatch_devices_owner on public.fleet_dispatch_devices(owner_user_id);
alter table public.fleet_dispatch_devices enable row level security;
revoke all on public.fleet_dispatch_devices from public, anon, authenticated;
grant select, insert, update, delete on public.fleet_dispatch_devices to service_role;

-- A late provider failure must not revoke a newer enrollment.
create function public.fleet_dispatch_invalidate(p_fleet_id uuid, p_revision integer)
returns boolean language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  update public.fleet_dispatch_devices
    set revision=revision+1, owner_user_id=null, token_box=null, token_hash=null, enabled_at=null, expires_at=null
    where fleet_id=p_fleet_id and revision=p_revision and token_box is not null;
  return found;
end $$;

-- Even a transfer back to the former owner requires fresh consent.
create function public.fleet_dispatch_owner_changed()
returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  insert into public.fleet_dispatch_devices(fleet_id,revision) values (new.id,1)
    on conflict (fleet_id) do update
    set revision=fleet_dispatch_devices.revision+1, owner_user_id=null, token_box=null, token_hash=null,
        enabled_at=null, expires_at=null;
  return new;
end $$;
create trigger fleet_dispatch_owner_changed after update of owner_user_id on public.fleets
  for each row when (old.owner_user_id is distinct from new.owner_user_id)
  execute function public.fleet_dispatch_owner_changed();

create function public.fleet_dispatch_preference(
  p_actor_id uuid, p_expected_fleet_id uuid, p_action text, p_revision integer default null,
  p_token_box text default null, p_token_hash text default null
) returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_fleet uuid;
  v_device public.fleet_dispatch_devices%rowtype;
  v_now timestamptz;
begin
  if p_action is null or p_action not in ('status','enable','disable')
      or (p_action='status' and p_revision is not null)
      or (p_action<>'status' and (p_revision is null or p_revision<0))
      or (p_action<>'enable' and (p_token_box is not null or p_token_hash is not null))
      or (p_action='enable' and (p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
        or p_token_box is null or length(p_token_box) not between 80 and 1500
        or length(p_token_box) % 4 <> 0 or p_token_box !~ '^[A-Za-z0-9+/]+={0,2}$')) then
    raise exception using errcode='P0001', message='invalid_request';
  end if;
  -- The existing scope RPC locks the actual owner's fleet for this transaction.
  v_fleet := (public.fleet_operations_scope(p_actor_id,'manager')->>'fleet_id')::uuid;
  if v_fleet is distinct from p_expected_fleet_id then
    raise exception using errcode='P0001', message='fleet_changed';
  end if;
  select * into v_device from public.fleet_dispatch_devices where fleet_id=v_fleet for update;
  v_now := clock_timestamp();
  if not found then
    v_device.revision := 0;
  elsif v_device.expires_at <= v_now or (v_device.owner_user_id is not null and v_device.owner_user_id<>p_actor_id) then
    perform public.fleet_dispatch_invalidate(v_fleet, v_device.revision);
    select * into v_device from public.fleet_dispatch_devices where fleet_id=v_fleet;
  end if;
  if p_action <> 'status' then
    if p_revision <> v_device.revision then raise exception using errcode='P0001', message='push_changed'; end if;
    if p_action='enable' then
      if v_device.token_hash is not null and v_device.token_hash<>p_token_hash then
        raise exception using errcode='P0001', message='push_conflict';
      end if;
      -- Reuse a phone after its previous lease expired without waiting for
      -- the previous owner to reopen their settings. An active lease stays put.
      update public.fleet_dispatch_devices
        set revision=revision+1, owner_user_id=null, token_box=null, token_hash=null, enabled_at=null, expires_at=null
        where token_hash=p_token_hash and expires_at <= v_now;
    end if;
    insert into public.fleet_dispatch_devices(fleet_id,revision,owner_user_id,token_box,token_hash,enabled_at,expires_at)
      values(v_fleet, p_revision+1, case when p_action='enable' then p_actor_id end, p_token_box, p_token_hash,
        case when p_action='enable' then v_now end, case when p_action='enable' then v_now + interval '8 hours' end)
      on conflict (fleet_id) do update set
        revision=excluded.revision, owner_user_id=excluded.owner_user_id, token_box=excluded.token_box,
        token_hash=excluded.token_hash, enabled_at=excluded.enabled_at, expires_at=excluded.expires_at
      returning * into v_device;
  end if;
  return jsonb_build_object('enabled',v_device.token_box is not null,
    'revision',v_device.revision,'expires_at',v_device.expires_at);
exception when unique_violation then
  raise exception using errcode='P0001', message='push_conflict';
end $$;

-- Called only after the driver write commits. The receipt identifies the
-- actual fleet and trip. Never accept a recipient or a device from the driver.
create function public.fleet_dispatch_claim(p_actor_id uuid, p_request_id uuid)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_event public.fleet_operation_requests%rowtype;
  v_owner uuid;
  v_driver uuid;
  v_device public.fleet_dispatch_devices%rowtype;
  v_now timestamptz;
begin
  select * into v_event from public.fleet_operation_requests
    where actor_id=p_actor_id and request_id=p_request_id and mode='driver' and action in ('end_trip','request_relief');
  if not found then return null; end if;
  select owner_user_id into v_owner from public.fleets where id=v_event.fleet_id for update;
  if not found then return null; end if;
  select id into v_driver from public.drivers where user_id=p_actor_id and fleet_id=v_event.fleet_id and active for share;
  if not found then return null; end if;
  select * into v_device from public.fleet_dispatch_devices where fleet_id=v_event.fleet_id for update;
  if not found or v_device.token_box is null then return null; end if;
  if v_device.owner_user_id is distinct from v_owner or v_device.expires_at <= clock_timestamp() then
    perform public.fleet_dispatch_invalidate(v_event.fleet_id,v_device.revision);
    return null;
  end if;
  -- Both actions use the same clock value for the trip change and receipt.
  -- JSON projection keeps pickup-only installs compatible before relief ships.
  perform 1 from public.fleet_operation_checkins c
    join public.fleet_operation_trips t on t.checkin_id=c.id and t.driver_id=c.driver_id and t.fleet_id=c.fleet_id
    where c.driver_id=v_driver and c.fleet_id=v_event.fleet_id
      and c.checked_out_at is null and c.availability='break' and t.id=v_event.entity_id
      and ((v_event.action='end_trip' and t.status='completed' and t.ended_at=v_event.created_at
              and t.pickup_pending and t.pickup_acknowledged_at is null)
        or (v_event.action='request_relief' and t.status='active' and t.ended_at is null
              and (to_jsonb(t)->>'relief_requested_at')::timestamptz=v_event.created_at
              and to_jsonb(t)->>'relief_acknowledged_at' is null))
    for share of c,t;
  if not found then return null; end if;
  v_now := clock_timestamp();
  -- Record the attempt before returning the encrypted destination. A retry
  -- or older receipt cannot cross this watermark, even after the cooldown.
  if v_event.created_at < v_device.enabled_at or v_device.expires_at <= v_now
      or v_event.created_at not between v_now - interval '60 seconds' and v_now
      or v_event.created_at <= v_device.last_attempt_at
      or v_device.last_attempt_at > v_now - interval '30 seconds' then return null; end if;
  update public.fleet_dispatch_devices set last_attempt_at=v_now where fleet_id=v_event.fleet_id;
  return jsonb_build_object('fleet_id',v_event.fleet_id, 'revision',v_device.revision, 'token_box',v_device.token_box);
end $$;

revoke all on function public.fleet_dispatch_preference(uuid,uuid,text,integer,text,text),
  public.fleet_dispatch_claim(uuid,uuid), public.fleet_dispatch_invalidate(uuid,integer),
  public.fleet_dispatch_owner_changed() from public, anon, authenticated;
grant execute on function public.fleet_dispatch_preference(uuid,uuid,text,integer,text,text),
  public.fleet_dispatch_claim(uuid,uuid), public.fleet_dispatch_invalidate(uuid,integer),
  public.fleet_dispatch_owner_changed() to service_role;
