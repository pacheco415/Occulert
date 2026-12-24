-- Existing pickups stay private to their rider and manager. The choice
-- applies to one open request, never to the rest of the driver's shift.
alter table public.fleet_operation_trips add column pickup_offers_allowed boolean not null default false,
  add constraint fleet_pickup_offers_open check (not pickup_offers_allowed or pickup_pending);
create function public.fleet_pickup_reset_offers() returns trigger
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  new.pickup_offers_allowed := false;
  return new;
end $$;
create trigger fleet_pickup_reset_offers before update of pickup_pending on public.fleet_operation_trips
  for each row when (old.pickup_pending is distinct from new.pickup_pending)
  execute function public.fleet_pickup_reset_offers();

-- One waiting driver and one matching active trip per offer. Offers are
-- temporary coordination data, separate from trips, locations and receipts.
create table public.fleet_operation_pickup_rides (
  id uuid primary key default gen_random_uuid(),
  fleet_id uuid not null references public.fleets(id) on delete cascade,
  trip_id uuid not null unique references public.fleet_operation_trips(id) on delete cascade,
  ride_trip_id uuid not null unique references public.fleet_operation_trips(id) on delete cascade,
  ride_truck_id uuid not null references public.fleet_operation_trucks(id) on delete cascade,
  rider_checkin_id uuid not null unique references public.fleet_operation_checkins(id) on delete cascade,
  driver_checkin_id uuid not null unique references public.fleet_operation_checkins(id) on delete cascade,
  rider_driver_id uuid not null,
  driver_id uuid not null,
  rider_user_id uuid not null references auth.users(id) on delete cascade,
  driver_user_id uuid not null references auth.users(id) on delete cascade,
  offered_at timestamptz not null,
  accepted_at timestamptz,
  eta_minutes integer check (eta_minutes between 1 and 180),
  seats integer check (seats between 1 and 12),
  check (trip_id <> ride_trip_id and rider_checkin_id <> driver_checkin_id
    and rider_driver_id <> driver_id and rider_user_id <> driver_user_id),
  check ((accepted_at is null and eta_minutes is null and seats is null)
    or (accepted_at is not null and accepted_at >= offered_at and eta_minutes is not null and seats is not null))
);
create index fleet_pickup_rides_fleet on public.fleet_operation_pickup_rides(fleet_id,offered_at,id);
create index fleet_pickup_rides_truck on public.fleet_operation_pickup_rides(ride_truck_id);
create index fleet_pickup_rides_rider on public.fleet_operation_pickup_rides(rider_user_id);
create index fleet_pickup_rides_driver on public.fleet_operation_pickup_rides(driver_user_id);
alter table public.fleet_operation_pickup_rides enable row level security;
revoke all on public.fleet_operation_pickup_rides from public,anon,authenticated;
grant select,insert,update,delete on public.fleet_operation_pickup_rides to service_role;

-- Old clients and membership changes use the same trip and shift updates.
-- Never keep an old ETA around if either party leaves or the truck changes.
create function public.fleet_pickup_ride_changed() returns trigger
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  if tg_table_name='fleet_operation_trips' then
    delete from public.fleet_operation_pickup_rides where trip_id=old.id or ride_trip_id=old.id;
  elsif tg_table_name='fleet_operation_checkins' then
    delete from public.fleet_operation_pickup_rides where rider_checkin_id=old.id or driver_checkin_id=old.id;
  else
    delete from public.fleet_operation_pickup_rides where ride_truck_id=old.id;
  end if;
  return new;
end $$;
create trigger fleet_pickup_ride_trip after update of fleet_id,checkin_id,driver_id,truck_id,destination,
  pickup_pending,pickup_offers_allowed,ended_at,relief_requested_at on public.fleet_operation_trips
  for each row when ((old.fleet_id,old.checkin_id,old.driver_id,old.truck_id,old.destination,
    old.pickup_pending,old.pickup_offers_allowed,old.ended_at,old.relief_requested_at) is distinct from
    (new.fleet_id,new.checkin_id,new.driver_id,new.truck_id,new.destination,
    new.pickup_pending,new.pickup_offers_allowed,new.ended_at,new.relief_requested_at))
  execute function public.fleet_pickup_ride_changed();
create trigger fleet_pickup_ride_shift after update of fleet_id,driver_id,checked_out_at,availability on public.fleet_operation_checkins
  for each row when ((old.fleet_id,old.driver_id,old.checked_out_at,old.availability) is distinct from
    (new.fleet_id,new.driver_id,new.checked_out_at,new.availability))
  execute function public.fleet_pickup_ride_changed();
create trigger fleet_pickup_ride_truck after update of fleet_id,active on public.fleet_operation_trucks
  for each row when (old.active is distinct from new.active or old.fleet_id is distinct from new.fleet_id)
  execute function public.fleet_pickup_ride_changed();

-- Match complete stop names only. Preserve accents, punctuation and branch numbers.
create function public.fleet_pickup_stop_key(p_stop text) returns text
language sql immutable strict security invoker set search_path = public, pg_temp as $$
  select lower(btrim(regexp_replace(normalize(p_stop,NFC),'[[:space:]]+',' ','g')))
$$;

alter function public.fleet_operations_mutate(uuid,text,uuid,text,jsonb) rename to fleet_operations_mutate_before_rides;
create function public.fleet_operations_mutate(p_actor_id uuid,p_mode text,p_request_id uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_fields text[]; v_scope jsonb; v_fleet uuid; v_actor_driver uuid;
  v_hash text; v_previous public.fleet_operation_requests%rowtype; v_now timestamptz;
  v_trip uuid; v_ride_trip uuid; v_shift uuid; v_ride_shift uuid; v_offer public.fleet_operation_pickup_rides%rowtype;
  v_rider public.drivers%rowtype; v_driver public.drivers%rowtype;
  v_waiting public.fleet_operation_trips%rowtype; v_active public.fleet_operation_trips%rowtype;
  v_eta numeric; v_seats numeric; v_revision numeric;
begin
  if p_action is null or p_action not in ('cancel_pickup','allow_pickup_offer','offer_pickup','withdraw_pickup','accept_pickup_ride','decline_pickup_ride') then
    return public.fleet_operations_mutate_before_rides(p_actor_id,p_mode,p_request_id,p_action,p_data);
  end if;
  v_fields := array['expected_fleet_id','checkin_id','trip_id'] || case
    when p_action='cancel_pickup' then array[]::text[]
    when p_action='allow_pickup_offer' then array['sharing_confirmed']
    when p_action='offer_pickup' then array['ride_trip_id','ride_checkin_id','ride_relief_revision']
    when p_action='accept_pickup_ride' then array['ride_id','parked_confirmed','eta_minutes','seats']
    else array['ride_id'] end;
  if p_request_id is null or jsonb_typeof(p_data) is distinct from 'object'
      or not (p_data ?& v_fields) or (p_data-v_fields)<>'{}'::jsonb then
    raise exception using errcode='P0001', message='invalid_request';
  end if;
  if p_action in ('offer_pickup','withdraw_pickup') then
    if p_mode is distinct from 'manager' then raise exception using errcode='P0001', message='manager_required'; end if;
  elsif p_mode is distinct from 'driver' then raise exception using errcode='P0001', message='driver_required';
  end if;
  if p_action='allow_pickup_offer' and p_data->'sharing_confirmed' is distinct from 'true'::jsonb then
    raise exception using errcode='P0001', message='invalid_request';
  end if;
  if p_action='accept_pickup_ride' then
    v_eta := public.fleet_operations_number(p_data,'eta_minutes',1,180,true);
    v_seats := public.fleet_operations_number(p_data,'seats',1,12,true);
    if p_data->'parked_confirmed' is distinct from 'true'::jsonb or v_eta<>trunc(v_eta) or v_seats<>trunc(v_seats) then
      raise exception using errcode='P0001', message='invalid_request';
    end if;
  end if;

  -- A manager can be a driver in another fleet. Serialize ride requests for
  -- that actor, then use the same verified fleet lock and ledger as other work.
  perform pg_advisory_xact_lock(hashtextextended('fleet-pickup:' || p_actor_id::text,0));
  v_scope := public.fleet_operations_scope(p_actor_id,p_mode);
  v_fleet := (v_scope->>'fleet_id')::uuid;
  v_actor_driver := (v_scope->>'driver_id')::uuid;
  if public.fleet_operations_uuid(p_data,'expected_fleet_id')<>v_fleet then
    raise exception using errcode='P0001', message='fleet_changed';
  end if;
  v_hash := encode(sha256(convert_to(jsonb_build_object('mode',p_mode,'action',p_action,'data',p_data)::text,'UTF8')),'hex');
  select * into v_previous from public.fleet_operation_requests where actor_id=p_actor_id and request_id=p_request_id;
  if found then
    if v_previous.fleet_id<>v_fleet then raise exception using errcode='P0001', message='request_scope_changed'; end if;
    if v_previous.request_hash<>v_hash then raise exception using errcode='P0001', message='request_conflict'; end if;
    return jsonb_build_object('request_id',p_request_id,'action',p_action,'entity_id',v_previous.entity_id,'replayed',true);
  end if;
  v_now := clock_timestamp();
  -- Cancellation can only close one existing request. Riders must be able
  -- to stop sharing even at the normal hourly limit, without ending a shift.
  if p_action<>'cancel_pickup' and (select count(*) from public.fleet_operation_requests where actor_id=p_actor_id
      and created_at>v_now-interval '1 hour') >= 300 then
    raise exception using errcode='P0001', message='operations_rate_limited';
  end if;

  v_trip := public.fleet_operations_uuid(p_data,'trip_id');
  v_shift := public.fleet_operations_uuid(p_data,'checkin_id');
  if p_action in ('allow_pickup_offer','cancel_pickup') then
    -- Only the current rider may change this open pickup. Closing it also
    -- clears permission and deletes any ride via the existing triggers.
    update public.fleet_operation_trips t set pickup_offers_allowed=(p_action='allow_pickup_offer'),
      pickup_pending=(p_action='allow_pickup_offer'),
      pickup_acknowledged_at=case when p_action='allow_pickup_offer' then t.pickup_acknowledged_at else null end
      from public.fleet_operation_checkins c
      where t.id=v_trip and t.fleet_id=v_fleet and t.status='completed' and t.pickup_pending
        and t.driver_id=v_actor_driver and t.checkin_id=v_shift
        and c.id=v_shift and c.fleet_id=v_fleet and c.driver_id=v_actor_driver
        and c.checked_out_at is null and c.availability='break';
    if not found then raise exception using errcode='P0001', message='pickup_changed'; end if;
  else
    if p_action='offer_pickup' then
      v_ride_trip := public.fleet_operations_uuid(p_data,'ride_trip_id');
      -- The trip and shift can both be identical after two exchanges.
      -- The revision must still match the operator the manager reviewed.
      v_ride_shift := public.fleet_operations_uuid(p_data,'ride_checkin_id');
      v_revision := public.fleet_operations_number(p_data,'ride_relief_revision',0,2147483647,true);
      if v_revision<>trunc(v_revision) then
        raise exception using errcode='P0001', message='invalid_request';
      end if;
    else
      select * into v_offer from public.fleet_operation_pickup_rides
        where id=public.fleet_operations_uuid(p_data,'ride_id') and fleet_id=v_fleet and trip_id=v_trip;
      if not found or (p_mode='manager' and v_offer.rider_checkin_id<>v_shift)
          or (p_mode='driver' and (v_offer.driver_id<>v_actor_driver or v_offer.driver_user_id<>p_actor_id
            or v_offer.driver_checkin_id<>v_shift)) then
        raise exception using errcode='P0001', message='pickup_changed';
      end if;
      v_ride_trip := v_offer.ride_trip_id;
      v_ride_shift := v_offer.driver_checkin_id;
    end if;

    -- Roster changes lock memberships before closing trips or shifts. Acquire
    -- both memberships first, then recheck the live claims under row locks.
    select d.* into v_rider from public.drivers d join public.fleet_operation_trips t
      on d.id=t.driver_id and d.fleet_id=t.fleet_id
      where t.fleet_id=v_fleet and t.id=v_trip and d.active and d.user_id is not null for update of d;
    if not found then raise exception using errcode='P0001', message='pickup_changed'; end if;
    select d.* into v_driver from public.drivers d join public.fleet_operation_trips t
      on d.id=t.driver_id and d.fleet_id=t.fleet_id
      where t.fleet_id=v_fleet and t.id=v_ride_trip and d.active and d.id<>v_rider.id and d.user_id<>v_rider.user_id
      for update of d;
    if not found then raise exception using errcode='P0001', message='pickup_changed'; end if;
    select t.* into v_waiting from public.fleet_operation_checkins c join public.fleet_operation_trips t
      on c.id=t.checkin_id and c.driver_id=t.driver_id and c.fleet_id=t.fleet_id
      where t.id=v_trip and t.fleet_id=v_fleet and t.driver_id=v_rider.id and t.status='completed' and t.pickup_pending
        and t.pickup_offers_allowed
        and c.checked_out_at is null and c.availability='break' and (p_mode='driver' or c.id=v_shift)
      for update of c,t;
    if not found then raise exception using errcode='P0001', message='pickup_changed'; end if;
    select t.* into v_active from public.fleet_operation_checkins c join public.fleet_operation_trips t
      on c.id=t.checkin_id and c.driver_id=t.driver_id and c.fleet_id=t.fleet_id
      join public.fleet_operation_trucks k on t.truck_id=k.id and t.fleet_id=k.fleet_id and k.active
      where t.id=v_ride_trip and t.fleet_id=v_fleet and t.driver_id=v_driver.id and t.status='active'
        and t.ended_at is null and t.relief_requested_at is null and c.checked_out_at is null and c.availability='on_trip'
        and c.id=v_ride_shift and (p_action<>'offer_pickup' or c.relief_revision=v_revision)
        and (p_mode='manager' or (c.id=v_shift and t.driver_id=v_actor_driver))
      for update of c,k,t;
    if not found or public.fleet_pickup_stop_key(v_waiting.destination)=''
        or public.fleet_pickup_stop_key(v_waiting.destination)<>public.fleet_pickup_stop_key(v_active.destination) then
      raise exception using errcode='P0001', message='pickup_changed';
    end if;
    if p_action<>'offer_pickup' then
      perform 1 from public.fleet_operation_pickup_rides where id=v_offer.id
        and rider_checkin_id=v_waiting.checkin_id and driver_checkin_id=v_active.checkin_id
        and rider_driver_id=v_rider.id and driver_id=v_driver.id and ride_truck_id=v_active.truck_id
        and rider_user_id=v_rider.user_id and driver_user_id=v_driver.user_id for update;
      if not found then raise exception using errcode='P0001', message='pickup_changed'; end if;
    end if;
    v_now := clock_timestamp();
    if p_action='offer_pickup' then
      insert into public.fleet_operation_pickup_rides(fleet_id,trip_id,ride_trip_id,ride_truck_id,
        rider_checkin_id,driver_checkin_id,rider_driver_id,driver_id,rider_user_id,driver_user_id,offered_at)
      values(v_fleet,v_trip,v_ride_trip,v_active.truck_id,v_waiting.checkin_id,v_active.checkin_id,
        v_rider.id,v_driver.id,v_rider.user_id,v_driver.user_id,v_now) on conflict do nothing;
      if not found then raise exception using errcode='P0001', message='pickup_changed'; end if;
      update public.fleet_operation_trips set pickup_acknowledged_at=coalesce(pickup_acknowledged_at,v_now) where id=v_trip;
    elsif p_action='accept_pickup_ride' then
      update public.fleet_operation_pickup_rides set accepted_at=v_now,eta_minutes=v_eta,seats=v_seats
        where id=v_offer.id and accepted_at is null;
      if not found then raise exception using errcode='P0001', message='pickup_changed'; end if;
    else
      delete from public.fleet_operation_pickup_rides where id=v_offer.id;
    end if;
  end if;
  update public.fleet_operation_checkins set latitude=null,longitude=null,accuracy_m=null,location_observed_at=null
    where fleet_id=v_fleet and location_observed_at<v_now-interval '15 minutes';
  insert into public.fleet_operation_requests(actor_id,request_id,fleet_id,mode,action,request_hash,entity_id,created_at)
    values(p_actor_id,p_request_id,v_fleet,p_mode,p_action,v_hash,v_trip,v_now);
  return jsonb_build_object('request_id',p_request_id,'action',p_action,'entity_id',v_trip,'replayed',false);
end $$;

alter function public.fleet_operations_snapshot(uuid,text) rename to fleet_operations_snapshot_before_rides;
create function public.fleet_operations_snapshot(p_actor_id uuid,p_mode text)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_board jsonb; v_fleet uuid; v_viewer uuid; v_rides jsonb; v_checkins jsonb;
begin
  v_board := public.fleet_operations_snapshot_before_rides(p_actor_id,p_mode);
  v_fleet := (v_board->'fleet'->>'id')::uuid;
  v_viewer := (v_board->'viewer'->>'driver_id')::uuid;
  -- Extend only requests already visible to this viewer on the base board.
  -- Never tag the shared trip history or expose consent to a proposed driver.
  select coalesce(jsonb_agg(case when t.id is not null then
    jsonb_set(c.item,'{pickup,offers_allowed}',to_jsonb(t.pickup_offers_allowed))
    else c.item end order by c.position),'[]'::jsonb)
    into v_checkins from jsonb_array_elements(v_board->'checkins') with ordinality c(item,position)
    left join public.fleet_operation_trips t on t.id=(c.item->'pickup'->>'trip_id')::uuid
      and t.fleet_id=v_fleet and t.checkin_id=(c.item->>'id')::uuid and t.pickup_pending
      and (p_mode='manager' or t.driver_id=v_viewer);
  -- The base board caps active trips at 200. Each can have only one offer.
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'trip_id',trip_id,'ride_trip_id',ride_trip_id,
    'rider_driver_id',rider_driver_id,'driver_id',driver_id,'offered_at',offered_at,'accepted_at',accepted_at,
    'eta_minutes',eta_minutes,'seats',seats) order by offered_at,id),'[]'::jsonb)
    into v_rides from public.fleet_operation_pickup_rides where fleet_id=v_fleet and
      (p_mode='manager' or (driver_id=v_viewer and driver_user_id=p_actor_id)
        or (rider_driver_id=v_viewer and rider_user_id=p_actor_id));
  return v_board || jsonb_build_object('rides',v_rides,'checkins',v_checkins);
end $$;

revoke all on function public.fleet_pickup_reset_offers(),public.fleet_pickup_ride_changed(),public.fleet_pickup_stop_key(text),
  public.fleet_operations_mutate(uuid,text,uuid,text,jsonb),public.fleet_operations_mutate_before_rides(uuid,text,uuid,text,jsonb),
  public.fleet_operations_snapshot(uuid,text),public.fleet_operations_snapshot_before_rides(uuid,text) from public,anon,authenticated;
grant execute on function public.fleet_pickup_reset_offers(),public.fleet_pickup_ride_changed(),public.fleet_pickup_stop_key(text),
  public.fleet_operations_mutate(uuid,text,uuid,text,jsonb),public.fleet_operations_mutate_before_rides(uuid,text,uuid,text,jsonb),
  public.fleet_operations_snapshot(uuid,text),public.fleet_operations_snapshot_before_rides(uuid,text) to service_role;
