-- A pending assignment holds no truck claim. Only the current operator can
-- complete the transfer, after the replacement has confirmed their presence.
-- Keep the original trip and its fuel records intact across multiple transfers.
create table public.fleet_operation_handoffs (
  id uuid primary key default gen_random_uuid(),
  fleet_id uuid not null references public.fleets(id) on delete cascade,
  trip_id uuid not null references public.fleet_operation_trips(id) on delete cascade,
  truck_id uuid not null,
  from_checkin_id uuid not null references public.fleet_operation_checkins(id) on delete cascade,
  to_checkin_id uuid not null references public.fleet_operation_checkins(id) on delete cascade,
  from_driver_id uuid not null,
  to_driver_id uuid not null,
  -- A recycled roster entry must never give a different account access to
  -- the previous operator's private handoff history.
  from_user_id uuid references auth.users(id) on delete set null,
  to_user_id uuid references auth.users(id) on delete set null,
  from_name text not null check (char_length(from_name) <= 500),
  to_name text not null check (char_length(to_name) <= 500),
  assigned_at timestamptz not null,
  accepted_at timestamptz,
  completed_at timestamptz,
  check (from_checkin_id <> to_checkin_id and from_driver_id <> to_driver_id and from_user_id <> to_user_id),
  check (accepted_at is null or accepted_at >= assigned_at),
  check (completed_at is null or (accepted_at is not null and completed_at >= accepted_at))
);
create unique index fleet_handoff_pending_trip on public.fleet_operation_handoffs(trip_id) where completed_at is null;
create unique index fleet_handoff_pending_driver on public.fleet_operation_handoffs(to_driver_id) where completed_at is null;
create index fleet_handoff_history on public.fleet_operation_handoffs(fleet_id,completed_at desc,id);
create index fleet_handoff_from_user on public.fleet_operation_handoffs(from_user_id,fleet_id,completed_at desc);
create index fleet_handoff_to_user on public.fleet_operation_handoffs(to_user_id,fleet_id,completed_at desc);
create index fleet_handoff_from_shift on public.fleet_operation_handoffs(from_checkin_id);
create index fleet_handoff_to_shift on public.fleet_operation_handoffs(to_checkin_id);
create index fleet_handoff_trip on public.fleet_operation_handoffs(trip_id);
alter table public.fleet_operation_handoffs enable row level security;
revoke all on public.fleet_operation_handoffs from public,anon,authenticated;
grant select,insert,update,delete on public.fleet_operation_handoffs to service_role;

-- Older clients use the same shift updates. Checkout, membership changes,
-- closing relief and the replacement taking a break or another trip must
-- all release the offer, even if the client has never seen it.
create function public.fleet_handoff_shift_changed() returns trigger
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  delete from public.fleet_operation_handoffs where completed_at is null
    and (from_checkin_id=new.id or to_checkin_id=new.id);
  return new;
end $$;
create trigger fleet_handoff_shift_changed after update of checked_out_at,availability on public.fleet_operation_checkins
  for each row when (new.checked_out_at is distinct from old.checked_out_at or new.availability is distinct from old.availability)
  execute function public.fleet_handoff_shift_changed();

-- Keep the relief migration's implementation for every existing action.
-- Both paths share its fleet lock, request ledger and per-actor write budget.
alter function public.fleet_operations_mutate(uuid,text,uuid,text,jsonb) rename to fleet_operations_mutate_base;
create function public.fleet_operations_mutate(p_actor_id uuid, p_mode text, p_request_id uuid, p_action text, p_data jsonb)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_fields text[]; v_scope jsonb; v_fleet uuid; v_driver uuid; v_now timestamptz;
  v_hash text; v_previous public.fleet_operation_requests%rowtype;
  v_trip_id uuid; v_checkin uuid; v_revision numeric; v_offer public.fleet_operation_handoffs%rowtype;
  v_sender public.drivers%rowtype; v_receiver public.drivers%rowtype;
  v_trip public.fleet_operation_trips%rowtype; v_receipt jsonb;
begin
  if p_action is null or p_action not in ('assign_relief','withdraw_handoff','accept_handoff','decline_handoff','complete_handoff','end_trip') then
    return public.fleet_operations_mutate_base(p_actor_id,p_mode,p_request_id,p_action,p_data);
  end if;

  v_fields := array['expected_fleet_id','checkin_id','trip_id'] || case
    when p_action='end_trip' then array[]::text[]
    when p_action='assign_relief' then array['relief_revision','replacement_checkin_id']
    when p_action in ('accept_handoff','complete_handoff') then array['handoff_id','parked_confirmed']
    else array['handoff_id'] end;
  if p_request_id is null or jsonb_typeof(p_data) is distinct from 'object'
      or not (p_data ?& v_fields) or (p_action<>'end_trip' and (p_data - v_fields) <> '{}'::jsonb)
      or (p_action in ('accept_handoff','complete_handoff') and p_data->'parked_confirmed' is distinct from 'true'::jsonb) then
    raise exception using errcode='P0001', message='invalid_request';
  end if;
  if p_action in ('assign_relief','withdraw_handoff') then
    if p_mode is distinct from 'manager' then raise exception using errcode='P0001', message='manager_required'; end if;
  elsif p_mode is distinct from 'driver' then raise exception using errcode='P0001', message='driver_required';
  end if;

  v_scope := public.fleet_operations_scope(p_actor_id,p_mode);
  v_fleet := (v_scope->>'fleet_id')::uuid;
  v_driver := (v_scope->>'driver_id')::uuid;
  if public.fleet_operations_uuid(p_data,'expected_fleet_id') <> v_fleet then
    raise exception using errcode='P0001', message='fleet_changed';
  end if;
  v_hash := encode(sha256(convert_to(jsonb_build_object('mode',p_mode,'action',p_action,'data',p_data)::text,'UTF8')),'hex');
  select * into v_previous from public.fleet_operation_requests where actor_id=p_actor_id and request_id=p_request_id;
  if found then
    if v_previous.fleet_id <> v_fleet then raise exception using errcode='P0001', message='request_scope_changed'; end if;
    if v_previous.request_hash <> v_hash then raise exception using errcode='P0001', message='request_conflict'; end if;
    return jsonb_build_object('request_id',p_request_id,'action',p_action,'entity_id',v_previous.entity_id,'replayed',true);
  end if;
  v_trip_id := public.fleet_operations_uuid(p_data,'trip_id');
  v_checkin := public.fleet_operations_uuid(p_data,'checkin_id');
  if p_data ? 'relief_revision' then
    v_revision := public.fleet_operations_number(p_data,'relief_revision',0,2147483647,true);
    if v_revision <> trunc(v_revision) then raise exception using errcode='P0001', message='invalid_request'; end if;
  end if;
  if p_action='end_trip' then
    -- The same operator can regain the same trip on the same shift. A
    -- delayed arrival from their earlier stint must not end the new one.
    if v_revision is not null then
      perform 1 from public.fleet_operation_checkins where id=v_checkin and driver_id=v_driver
        and fleet_id=v_fleet and checked_out_at is null and relief_revision=v_revision for update;
      if not found then raise exception using errcode='P0001', message='handoff_changed'; end if;
    elsif exists (
      select 1 from public.fleet_operation_trips t join public.fleet_operation_checkins c on c.id=t.checkin_id
      where t.id=v_trip_id and t.fleet_id=v_fleet and t.driver_id=v_driver and t.checkin_id=v_checkin
        and (exists(select 1 from public.fleet_operation_handoffs where trip_id=t.id
               and from_checkin_id=c.id and completed_at is not null)
          -- Deleting a past replacement can cascade their history row.
          -- The returning operator's own receipt survives that deletion.
          or exists(select 1 from public.fleet_operation_requests where actor_id=p_actor_id and fleet_id=v_fleet
               and action='complete_handoff' and entity_id=t.id and created_at>=c.checked_in_at))
    ) then
      raise exception using errcode='P0001', message='handoff_changed';
    end if;
    -- Delegate arrival validation, rate limiting and pickup creation to the
    -- original function. Bind its receipt to the full submitted payload in
    -- this same transaction, before another writer can acquire the fleet.
    v_receipt := public.fleet_operations_mutate_base(p_actor_id,p_mode,p_request_id,p_action,p_data-'relief_revision');
    if v_revision is not null then
      update public.fleet_operation_requests set request_hash=v_hash where actor_id=p_actor_id and request_id=p_request_id;
    end if;
    return v_receipt;
  end if;

  v_now := clock_timestamp();
  if (select count(*) from public.fleet_operation_requests where actor_id=p_actor_id and created_at>v_now-interval '1 hour') >= 300 then
    raise exception using errcode='P0001', message='operations_rate_limited';
  end if;
  if p_action='assign_relief' then
    v_offer.from_checkin_id := v_checkin;
    v_offer.to_checkin_id := public.fleet_operations_uuid(p_data,'replacement_checkin_id');
  else
    -- Resolve the displayed handoff under the fleet lock. Acquire membership
    -- locks before locking the offer, in the same order as offboarding.
    select * into v_offer from public.fleet_operation_handoffs
      where id=public.fleet_operations_uuid(p_data,'handoff_id') and fleet_id=v_fleet
        and trip_id=v_trip_id and completed_at is null;
    if not found
        or (p_action in ('accept_handoff','decline_handoff') and
          (v_checkin<>v_offer.to_checkin_id or v_driver<>v_offer.to_driver_id))
        or (p_action='complete_handoff' and (v_checkin<>v_offer.from_checkin_id or v_driver<>v_offer.from_driver_id))
        or (p_action='withdraw_handoff' and v_checkin<>v_offer.from_checkin_id) then
      raise exception using errcode='P0001', message='handoff_changed';
    end if;
  end if;

  select d.* into v_sender from public.drivers d join public.fleet_operation_checkins c
    on c.driver_id=d.id and c.fleet_id=d.fleet_id
    where c.id=v_offer.from_checkin_id and c.fleet_id=v_fleet and d.active and d.user_id is not null
    for update of d;
  if not found then raise exception using errcode='P0001', message='handoff_changed'; end if;
  select d.* into v_receiver from public.drivers d join public.fleet_operation_checkins c
    on c.driver_id=d.id and c.fleet_id=d.fleet_id
    where c.id=v_offer.to_checkin_id and c.fleet_id=v_fleet and d.active and d.user_id is not null
      and d.id<>v_sender.id
    for update of d;
  if not found then raise exception using errcode='P0001', message='replacement_unavailable'; end if;

  -- A concurrent roster edit can close a shift while we wait for its driver
  -- lock. Recheck both shifts after the memberships are locked.
  perform 1 from public.fleet_operation_checkins
    where id=v_offer.from_checkin_id and fleet_id=v_fleet and driver_id=v_sender.id
      and checked_out_at is null and availability='break' and (v_revision is null or relief_revision=v_revision)
    for update;
  if not found then raise exception using errcode='P0001', message='handoff_changed'; end if;
  perform 1 from public.fleet_operation_checkins
    where id=v_offer.to_checkin_id and fleet_id=v_fleet and driver_id=v_receiver.id
      and checked_out_at is null and availability='available'
      and not exists(select 1 from public.fleet_operation_trips where driver_id=v_receiver.id and (ended_at is null or pickup_pending))
    for update;
  if not found then raise exception using errcode='P0001', message='replacement_unavailable'; end if;
  select * into v_trip from public.fleet_operation_trips
    where id=v_trip_id and fleet_id=v_fleet and driver_id=v_sender.id and checkin_id=v_offer.from_checkin_id
      and status='active' and ended_at is null and relief_requested_at is not null and relief_acknowledged_at is not null
    for update;
  if not found then raise exception using errcode='P0001', message='handoff_changed'; end if;
  if p_action<>'assign_relief' then
    perform 1 from public.fleet_operation_handoffs where id=v_offer.id and completed_at is null
      and from_driver_id=v_sender.id and to_driver_id=v_receiver.id and truck_id=v_trip.truck_id
      and from_user_id=v_sender.user_id and to_user_id=v_receiver.user_id for update;
    if not found then raise exception using errcode='P0001', message='handoff_changed'; end if;
  end if;

  v_now := clock_timestamp();
  update public.fleet_operation_checkins set latitude=null,longitude=null,accuracy_m=null,location_observed_at=null
    where fleet_id=v_fleet and location_observed_at<v_now-interval '15 minutes';
  if p_action='assign_relief' then
    if exists(select 1 from public.fleet_operation_handoffs where trip_id=v_trip.id and completed_at is null) then
      raise exception using errcode='P0001', message='handoff_changed';
    end if;
    if exists(select 1 from public.fleet_operation_handoffs where to_driver_id=v_receiver.id and completed_at is null) then
      raise exception using errcode='P0001', message='replacement_unavailable';
    end if;
    insert into public.fleet_operation_handoffs(fleet_id,trip_id,truck_id,from_checkin_id,to_checkin_id,
      from_driver_id,to_driver_id,from_user_id,to_user_id,from_name,to_name,assigned_at)
    values(v_fleet,v_trip.id,v_trip.truck_id,v_offer.from_checkin_id,v_offer.to_checkin_id,
      v_sender.id,v_receiver.id,v_sender.user_id,v_receiver.user_id,v_trip.driver_name,
      public.fleet_operations_text(to_jsonb(v_receiver),'name',500),v_now);
    -- A delayed assignment must not recreate an offer after a decline.
    update public.fleet_operation_checkins set relief_revision=relief_revision+1 where id=v_offer.from_checkin_id;
  elsif p_action in ('withdraw_handoff','decline_handoff') then
    delete from public.fleet_operation_handoffs where id=v_offer.id;
  elsif p_action='accept_handoff' then
    update public.fleet_operation_handoffs set accepted_at=coalesce(accepted_at,v_now) where id=v_offer.id;
  else
    if v_offer.accepted_at is null then raise exception using errcode='P0001', message='handoff_changed'; end if;
    -- Mark the history row complete before either shift changes. The truck
    -- stays claimed throughout and an arrival is never manufactured.
    update public.fleet_operation_handoffs set completed_at=v_now,
      to_name=public.fleet_operations_text(to_jsonb(v_receiver),'name',500)
      where id=v_offer.id returning to_name into v_offer.to_name;
    update public.fleet_operation_trips set driver_id=v_receiver.id,driver_name=v_offer.to_name,
      checkin_id=v_offer.to_checkin_id,relief_requested_at=null,relief_acknowledged_at=null where id=v_trip.id;
    update public.fleet_operation_checkins set relief_revision=relief_revision+1 where id=v_offer.from_checkin_id;
    update public.fleet_operation_checkins set availability='on_trip' where id=v_offer.to_checkin_id;
  end if;

  insert into public.fleet_operation_requests(actor_id,request_id,fleet_id,mode,action,request_hash,entity_id,created_at)
    values(p_actor_id,p_request_id,v_fleet,p_mode,p_action,v_hash,v_trip.id,v_now);
  return jsonb_build_object('request_id',p_request_id,'action',p_action,'entity_id',v_trip.id,'replayed',false);
exception when numeric_value_out_of_range then
  raise exception using errcode='P0001', message='invalid_request';
end $$;

alter function public.fleet_operations_snapshot(uuid,text) rename to fleet_operations_snapshot_base;
create function public.fleet_operations_snapshot(p_actor_id uuid,p_mode text)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_board jsonb; v_fleet uuid; v_driver uuid; v_handoffs jsonb;
begin
  v_board := public.fleet_operations_snapshot_base(p_actor_id,p_mode);
  v_fleet := (v_board->'fleet'->>'id')::uuid;
  v_driver := (v_board->'viewer'->>'driver_id')::uuid;
  -- Filter before limiting history. Open offers are bounded by the base
  -- board's 200 active trips and never compete with history for a slot.
  with visible as not materialized (
    select * from public.fleet_operation_handoffs where fleet_id=v_fleet
      and (p_mode='manager' or (from_driver_id=v_driver and from_user_id=p_actor_id)
        or (to_driver_id=v_driver and to_user_id=p_actor_id))
  ), selected as (
    select * from visible where completed_at is null
    union all
    (select * from visible where completed_at is not null order by completed_at desc,id limit 50)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',id,'trip_id',trip_id,'truck_id',truck_id,'from_driver_id',from_driver_id,'to_driver_id',to_driver_id,
    'from_name',from_name,'to_name',to_name,'assigned_at',assigned_at,'accepted_at',accepted_at,'completed_at',completed_at)
    order by completed_at desc nulls first,assigned_at desc,id),'[]'::jsonb)
    into v_handoffs from selected;
  return v_board || jsonb_build_object('handoffs',v_handoffs);
end $$;

revoke all on function public.fleet_handoff_shift_changed(),
  public.fleet_operations_mutate(uuid,text,uuid,text,jsonb),public.fleet_operations_mutate_base(uuid,text,uuid,text,jsonb),
  public.fleet_operations_snapshot(uuid,text),public.fleet_operations_snapshot_base(uuid,text) from public,anon,authenticated;
grant execute on function public.fleet_handoff_shift_changed(),
  public.fleet_operations_mutate(uuid,text,uuid,text,jsonb),public.fleet_operations_mutate_base(uuid,text,uuid,text,jsonb),
  public.fleet_operations_snapshot(uuid,text),public.fleet_operations_snapshot_base(uuid,text) to service_role;
