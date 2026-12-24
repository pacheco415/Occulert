-- Parked drivers can ask their fleet owner for relief while retaining the
-- active trip and truck. The check-in revision survives a request closing
-- and reopening. Only an active trip can hold either request timestamp.
alter table public.fleet_operation_checkins
  add column relief_revision integer not null default 0 check (relief_revision >= 0);

alter table public.fleet_operation_trips
  add column relief_requested_at timestamptz,
  add column relief_acknowledged_at timestamptz,
  add constraint fleet_operation_trips_relief_active check (
    relief_requested_at is null or (status='active' and relief_requested_at >= started_at)
  ),
  add constraint fleet_operation_trips_relief_acknowledged check (
    relief_acknowledged_at is null or (relief_requested_at is not null and relief_acknowledged_at >= relief_requested_at)
  );

-- Replace the existing RPCs in place. Preserve the scope checks, request
-- receipts, rate limits and independent location consent rules.
create or replace function public.fleet_operations_mutate(p_actor_id uuid, p_mode text, p_request_id uuid, p_action text, p_data jsonb)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_scope jsonb; v_fleet uuid; v_driver uuid; v_entity uuid; v_now timestamptz;
  v_hash text; v_previous public.fleet_operation_requests%rowtype;
  v_shift public.fleet_operation_checkins%rowtype; v_trip public.fleet_operation_trips%rowtype;
  v_truck public.fleet_operation_trucks%rowtype; v_fields text[]; v_key text;
  v_text text; v_odometer numeric; v_observed timestamptz; v_enabled boolean; v_trip_id uuid;
  v_needs_pickup boolean; v_pickup_checkin uuid;
  v_relief_checkin uuid; v_relief_revision numeric;
begin
  if p_request_id is null or jsonb_typeof(p_data) is distinct from 'object' then
    raise exception using errcode='P0001', message='invalid_request';
  end if;
  v_fields := case p_action
    when 'register_truck' then array['unit_number','description']
    when 'check_in' then array['location_sharing']
    when 'check_out' then array['checkin_id']
    when 'set_availability' then array['checkin_id','availability']
    when 'set_location_sharing' then array['checkin_id','location_revision','enabled']
    when 'update_location' then array['checkin_id','location_revision','latitude','longitude','accuracy_m','observed_at']
    when 'start_trip' then array['checkin_id','truck_id','origin','destination','odometer_start','notes']
    when 'end_trip' then array['checkin_id','trip_id','odometer_end','notes','needs_pickup']
    when 'request_relief' then array['checkin_id','trip_id','relief_revision','parked_confirmed']
    when 'acknowledge_relief' then array['checkin_id','trip_id','relief_revision']
    when 'close_relief' then array['checkin_id','trip_id','relief_revision']
    when 'acknowledge_pickup' then array['checkin_id','trip_id']
    when 'confirm_pickup' then array['checkin_id','trip_id']
    when 'cancel_pickup' then array['checkin_id','trip_id']
    when 'add_fuel' then array['checkin_id','truck_id','trip_id','quantity','unit','total_cost','odometer','notes']
    else null end;
  if v_fields is null then raise exception using errcode='P0001', message='invalid_request'; end if;
  v_fields := v_fields || array['expected_fleet_id'];
  for v_key in select jsonb_object_keys(p_data) loop
    if not (v_key = any(v_fields)) then raise exception using errcode='P0001', message='invalid_request'; end if;
  end loop;
  if p_action in ('register_truck','acknowledge_pickup','acknowledge_relief') then
    if p_mode <> 'manager' then raise exception using errcode='P0001', message='manager_required'; end if;
  elsif p_mode <> 'driver' then raise exception using errcode='P0001', message='driver_required';
  end if;
  v_scope := public.fleet_operations_scope(p_actor_id,p_mode);
  v_fleet := (v_scope->>'fleet_id')::uuid; v_driver := (v_scope->>'driver_id')::uuid;
  -- This ID is a displayed-context precondition, never an authority selector.
  if public.fleet_operations_uuid(p_data,'expected_fleet_id') <> v_fleet then raise exception using errcode='P0001', message='fleet_changed'; end if;
  v_now := clock_timestamp();
  v_hash := encode(sha256(convert_to(jsonb_build_object('mode',p_mode,'action',p_action,'data',p_data)::text,'UTF8')),'hex');
  select * into v_previous from public.fleet_operation_requests where actor_id=p_actor_id and request_id=p_request_id;
  if found then
    if v_previous.fleet_id <> v_fleet then raise exception using errcode='P0001', message='request_scope_changed'; end if;
    if v_previous.request_hash <> v_hash then raise exception using errcode='P0001', message='request_conflict'; end if;
    return jsonb_build_object('request_id',p_request_id,'action',p_action,'entity_id',v_previous.entity_id,'replayed',true);
  end if;
  -- Always permit explicit privacy exits, even when the normal write budget is
  -- exhausted. A request ID cannot turn a different action into a retry.
  if p_action <> 'check_out' and not (p_action='set_location_sharing' and p_data->'enabled'='false'::jsonb
      and exists(select 1 from public.fleet_operation_checkins where id=public.fleet_operations_uuid(p_data,'checkin_id')
        and driver_id=v_driver and fleet_id=v_fleet and checked_out_at is null and location_sharing))
    and (select count(*) from public.fleet_operation_requests where actor_id=p_actor_id and created_at>v_now-interval '1 hour') >= 300 then
    raise exception using errcode='P0001', message='operations_rate_limited';
  end if;
  if p_action in ('request_relief','acknowledge_relief','close_relief') then
    v_trip_id := public.fleet_operations_uuid(p_data,'trip_id');
    v_relief_checkin := public.fleet_operations_uuid(p_data,'checkin_id');
    v_relief_revision := public.fleet_operations_number(p_data,'relief_revision',0,2147483647,true);
    if v_relief_revision <> trunc(v_relief_revision)
        or (p_action='request_relief' and p_data->'parked_confirmed' is distinct from 'true'::jsonb) then
      raise exception using errcode='P0001', message='invalid_request';
    end if;
    -- Driver mode already holds the membership lock. For the owner, resolve
    -- the target from the open check-in in the verified fleet and lock the
    -- same driver row before touching shifts or trips.
    if p_action='acknowledge_relief' then
      select d.id into v_driver
      from public.drivers d join public.fleet_operation_checkins c on c.driver_id=d.id and c.fleet_id=d.fleet_id
      where c.id=v_relief_checkin and c.fleet_id=v_fleet and c.checked_out_at is null and d.active
      for update of d;
      if not found then raise exception using errcode='P0001', message='relief_changed'; end if;
    end if;
  end if;
  update public.fleet_operation_checkins set latitude=null,longitude=null,accuracy_m=null,location_observed_at=null
    where fleet_id=v_fleet and location_observed_at<v_now-interval '15 minutes';

  if p_action='register_truck' then
    v_text := public.fleet_operations_text(p_data,'unit_number',40,true);
    if exists(select 1 from public.fleet_operation_trucks where fleet_id=v_fleet and lower(unit_number)=lower(v_text)) then
      raise exception using errcode='P0001', message='truck_exists';
    end if;
    if (select count(*) from public.fleet_operation_trucks where fleet_id=v_fleet) >= 200 then raise exception using errcode='P0001', message='truck_limit'; end if;
    insert into public.fleet_operation_trucks(fleet_id,unit_number,description)
      values(v_fleet,v_text,public.fleet_operations_text(p_data,'description',160)) returning id into v_entity;
  elsif p_action in ('request_relief','acknowledge_relief','close_relief') then
    -- A driver may ask again during the same trip. Both the displayed trip
    -- and revision must match before an action can affect the open request.
    select * into v_shift from public.fleet_operation_checkins
      where id=v_relief_checkin and fleet_id=v_fleet and driver_id=v_driver
        and checked_out_at is null and relief_revision=v_relief_revision for update;
    if not found then raise exception using errcode='P0001', message='relief_changed'; end if;
    select * into v_trip from public.fleet_operation_trips
      where id=v_trip_id and fleet_id=v_fleet and driver_id=v_driver
        and checkin_id=v_shift.id and status='active' and ended_at is null for update;
    if not found then raise exception using errcode='P0001', message='relief_changed'; end if;

    if p_action='request_relief' then
      if v_trip.relief_requested_at is not null then raise exception using errcode='P0001', message='relief_pending'; end if;
      if v_shift.availability<>'on_trip' then raise exception using errcode='P0001', message='relief_changed'; end if;
      update public.fleet_operation_trips set relief_requested_at=v_now where id=v_trip.id;
      update public.fleet_operation_checkins set availability='break', relief_revision=relief_revision+1
        where id=v_shift.id;
    elsif v_trip.relief_requested_at is null or v_shift.availability<>'break' then
      raise exception using errcode='P0001', message='relief_changed';
    elsif p_action='acknowledge_relief' then
      -- Acknowledging a request neither assigns a replacement nor changes
      -- the revision a driver uses to close this same request.
      update public.fleet_operation_trips set relief_acknowledged_at=coalesce(relief_acknowledged_at,v_now)
        where id=v_trip.id;
    else
      update public.fleet_operation_trips set relief_requested_at=null, relief_acknowledged_at=null
        where id=v_trip.id;
      update public.fleet_operation_checkins set availability='on_trip', relief_revision=relief_revision+1
        where id=v_shift.id;
    end if;
    v_entity := v_trip.id;
  elsif p_action in ('acknowledge_pickup','confirm_pickup','cancel_pickup') then
    -- The exact trip prevents a delayed command from resolving a later
    -- request on the same shift. Acknowledgment never confirms boarding.
    v_trip_id := public.fleet_operations_uuid(p_data,'trip_id');
    v_pickup_checkin := public.fleet_operations_uuid(p_data,'checkin_id');
    update public.fleet_operation_trips t set
      pickup_pending=(p_action='acknowledge_pickup'),
      pickup_acknowledged_at=case when p_action='acknowledge_pickup'
        then coalesce(t.pickup_acknowledged_at,v_now) else null end
      from public.fleet_operation_checkins c
      where t.id=v_trip_id and t.fleet_id=v_fleet and t.status='completed' and t.pickup_pending
        and c.id=t.checkin_id and c.fleet_id=v_fleet and c.driver_id=t.driver_id
        and c.id=v_pickup_checkin and c.checked_out_at is null
        and c.availability='break' and (p_mode='manager' or c.driver_id=v_driver)
      returning t.id into v_entity;
    if not found then raise exception using errcode='P0001', message='pickup_changed'; end if;
    -- Closing the request leaves the driver on break until an explicit update.
  else
    select * into v_shift from public.fleet_operation_checkins where driver_id=v_driver and fleet_id=v_fleet and checked_out_at is null for update;
    if p_action='check_in' then
      if found then raise exception using errcode='P0001', message='already_checked_in'; end if;
      if jsonb_typeof(p_data->'location_sharing') is distinct from 'boolean' then raise exception using errcode='P0001', message='invalid_request'; end if;
      insert into public.fleet_operation_checkins(fleet_id,driver_id,location_sharing)
        values(v_fleet,v_driver,(p_data->>'location_sharing')::boolean) returning id into v_entity;
    else
      if not found then raise exception using errcode='P0001', message='not_checked_in'; end if;
      if public.fleet_operations_uuid(p_data,'checkin_id') <> v_shift.id then raise exception using errcode='P0001', message='checkin_changed'; end if;
      if p_action in ('set_location_sharing','update_location') then
        v_odometer := public.fleet_operations_number(p_data,'location_revision',0,2147483647,true);
        if v_odometer <> trunc(v_odometer) then raise exception using errcode='P0001', message='invalid_request'; end if;
        if v_odometer <> v_shift.location_revision then raise exception using errcode='P0001', message='location_changed'; end if;
      end if;
      v_entity := v_shift.id;
      if p_action='check_out' then
        update public.fleet_operation_trips set ended_at=v_now,status='checked_out',
          relief_requested_at=null,relief_acknowledged_at=null where checkin_id=v_shift.id and ended_at is null;
        update public.fleet_operation_trips set pickup_pending=false,pickup_acknowledged_at=null
          where checkin_id=v_shift.id and pickup_pending;
        update public.fleet_operation_checkins set checked_out_at=v_now,availability='available',location_sharing=false,location_revision=location_revision+1,
          latitude=null,longitude=null,accuracy_m=null,location_observed_at=null where id=v_shift.id;
      elsif p_action='set_availability' then
        v_text := public.fleet_operations_text(p_data,'availability',20,true);
        if v_text not in ('available','break') then raise exception using errcode='P0001', message='invalid_request'; end if;
        if exists(select 1 from public.fleet_operation_trips where checkin_id=v_shift.id and ended_at is null) then raise exception using errcode='P0001', message='trip_active'; end if;
        if exists(select 1 from public.fleet_operation_trips where checkin_id=v_shift.id and pickup_pending) then raise exception using errcode='P0001', message='pickup_pending'; end if;
        update public.fleet_operation_checkins set availability=v_text where id=v_shift.id;
      elsif p_action='set_location_sharing' then
        if jsonb_typeof(p_data->'enabled') is distinct from 'boolean' then raise exception using errcode='P0001', message='invalid_request'; end if;
        v_enabled := (p_data->>'enabled')::boolean;
        update public.fleet_operation_checkins set location_sharing=v_enabled,location_revision=location_revision+1,
          latitude=case when v_enabled then latitude else null end,
          longitude=case when v_enabled then longitude else null end,
          accuracy_m=case when v_enabled then accuracy_m else null end,
          location_observed_at=case when v_enabled then location_observed_at else null end where id=v_shift.id;
      elsif p_action='update_location' then
        if not v_shift.location_sharing then raise exception using errcode='P0001', message='location_sharing_off'; end if;
        v_observed := public.fleet_operations_text(p_data,'observed_at',40,true)::timestamptz;
        if not isfinite(v_observed) or v_observed<v_now-interval '15 minutes' or v_observed>v_now+interval '60 seconds' then
          raise exception using errcode='P0001', message='invalid_location';
        end if;
        if v_shift.location_observed_at is not null and v_observed<=v_shift.location_observed_at then raise exception using errcode='P0001', message='stale_location'; end if;
        update public.fleet_operation_checkins set
          latitude=public.fleet_operations_number(p_data,'latitude',-90,90,true),
          longitude=public.fleet_operations_number(p_data,'longitude',-180,180,true),
          accuracy_m=public.fleet_operations_number(p_data,'accuracy_m',0,10000,true),location_observed_at=v_observed where id=v_shift.id;
      elsif p_action='start_trip' then
        if v_shift.availability<>'available' then raise exception using errcode='P0001', message='driver_unavailable'; end if;
        select * into v_truck from public.fleet_operation_trucks where id=public.fleet_operations_uuid(p_data,'truck_id') and fleet_id=v_fleet and active for update;
        if not found then raise exception using errcode='P0001', message='truck_not_found'; end if;
        if exists(select 1 from public.fleet_operation_trips where truck_id=v_truck.id and ended_at is null) then raise exception using errcode='P0001', message='truck_unavailable'; end if;
        if exists(select 1 from public.fleet_operation_trips where driver_id=v_driver and ended_at is null) then raise exception using errcode='P0001', message='trip_active'; end if;
        insert into public.fleet_operation_trips(fleet_id,truck_id,driver_id,driver_name,checkin_id,origin,destination,odometer_start,start_notes)
          values(v_fleet,v_truck.id,v_driver,public.fleet_operations_text(v_scope,'driver_name',500),v_shift.id,public.fleet_operations_text(p_data,'origin',160,true),
            public.fleet_operations_text(p_data,'destination',160,true),public.fleet_operations_number(p_data,'odometer_start',0,10000000),
            public.fleet_operations_text(p_data,'notes',500)) returning id into v_entity;
        update public.fleet_operation_checkins set availability='on_trip' where id=v_shift.id;
      elsif p_action='end_trip' then
        if p_data ? 'needs_pickup' and jsonb_typeof(p_data->'needs_pickup') is distinct from 'boolean' then
          raise exception using errcode='P0001', message='invalid_request';
        end if;
        v_needs_pickup := coalesce((p_data->>'needs_pickup')::boolean,false);
        select * into v_trip from public.fleet_operation_trips where id=public.fleet_operations_uuid(p_data,'trip_id')
          and fleet_id=v_fleet and driver_id=v_driver and checkin_id=v_shift.id for update;
        if not found then raise exception using errcode='P0001', message='trip_not_found'; end if;
        if v_trip.ended_at is not null then raise exception using errcode='P0001', message='trip_not_active'; end if;
        if v_trip.relief_requested_at is not null then raise exception using errcode='P0001', message='relief_pending'; end if;
        v_odometer := public.fleet_operations_number(p_data,'odometer_end',0,10000000);
        if v_odometer is not null and v_trip.odometer_start is not null and v_odometer<v_trip.odometer_start then raise exception using errcode='P0001', message='odometer_reversed'; end if;
        update public.fleet_operation_trips set ended_at=v_now,status='completed',odometer_end=v_odometer,
          end_notes=public.fleet_operations_text(p_data,'notes',500),pickup_pending=v_needs_pickup where id=v_trip.id;
        update public.fleet_operation_checkins set availability=case when v_needs_pickup then 'break' else 'available' end
          where id=v_shift.id;
        v_entity := v_trip.id;
      elsif p_action='add_fuel' then
        select * into v_truck from public.fleet_operation_trucks where id=public.fleet_operations_uuid(p_data,'truck_id') and fleet_id=v_fleet and active;
        if not found then raise exception using errcode='P0001', message='truck_not_found'; end if;
        v_trip_id := public.fleet_operations_uuid(p_data,'trip_id',false);
        if v_trip_id is not null and not exists(select 1 from public.fleet_operation_trips where id=v_trip_id
          and truck_id=v_truck.id and driver_id=v_driver and checkin_id=v_shift.id and fleet_id=v_fleet) then
          raise exception using errcode='P0001', message='trip_not_found';
        end if;
        v_text := case when p_data ? 'unit' then public.fleet_operations_text(p_data,'unit',10,true) else 'gallons' end;
        if v_text not in ('gallons','liters') or public.fleet_operations_number(p_data,'quantity',0,10000)<=0 then
          raise exception using errcode='P0001', message='invalid_request';
        end if;
        insert into public.fleet_operation_fuel(fleet_id,truck_id,driver_id,checkin_id,trip_id,quantity,unit,total_cost,odometer,notes)
          values(v_fleet,v_truck.id,v_driver,v_shift.id,v_trip_id,public.fleet_operations_number(p_data,'quantity',0,10000),v_text,
            public.fleet_operations_number(p_data,'total_cost',0,100000),public.fleet_operations_number(p_data,'odometer',0,10000000),
            public.fleet_operations_text(p_data,'notes',500)) returning id into v_entity;
      end if;
    end if;
  end if;
  insert into public.fleet_operation_requests(actor_id,request_id,fleet_id,mode,action,request_hash,entity_id,created_at)
    values(p_actor_id,p_request_id,v_fleet,p_mode,p_action,v_hash,v_entity,v_now);
  return jsonb_build_object('request_id',p_request_id,'action',p_action,'entity_id',v_entity,'replayed',false);
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format or numeric_value_out_of_range then
  raise exception using errcode='P0001', message='invalid_request';
end $$;

-- Membership removal/change immediately ends operation visibility and erases
-- its shared point, even if the app never gets a chance to check out.
create or replace function public.fleet_operations_membership_changed() returns trigger
language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_now timestamptz := clock_timestamp();
begin
  if old.fleet_id is distinct from new.fleet_id or old.user_id is distinct from new.user_id or old.active is distinct from new.active then
    update public.fleet_operation_trips set ended_at=v_now,status='membership_changed',
      relief_requested_at=null,relief_acknowledged_at=null where driver_id=new.id and ended_at is null;
    update public.fleet_operation_trips set pickup_pending=false,pickup_acknowledged_at=null
      where driver_id=new.id and pickup_pending;
    update public.fleet_operation_checkins set checked_out_at=v_now,availability='available',location_sharing=false,location_revision=location_revision+1,
      latitude=null,longitude=null,accuracy_m=null,location_observed_at=null where driver_id=new.id and checked_out_at is null;
  end if;
  return new;
end $$;

create or replace function public.fleet_operations_snapshot(p_actor_id uuid,p_mode text)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_scope jsonb;v_fleet uuid;v_driver uuid;v_now timestamptz;v_trucks jsonb;v_drivers jsonb;v_checkins jsonb;v_active jsonb;v_recent jsonb;v_fuel jsonb;
begin
  v_scope:=public.fleet_operations_scope(p_actor_id,p_mode);v_fleet:=(v_scope->>'fleet_id')::uuid;v_driver:=(v_scope->>'driver_id')::uuid;v_now:=clock_timestamp();
  update public.fleet_operation_checkins set latitude=null,longitude=null,accuracy_m=null,location_observed_at=null
    where fleet_id=v_fleet and location_observed_at<v_now-interval '15 minutes';
  if (select count(*) from public.fleet_operation_trucks where fleet_id=v_fleet)>200
    or (p_mode='manager' and (select count(*) from public.drivers where fleet_id=v_fleet)>200)
    or (select count(*) from public.fleet_operation_checkins where fleet_id=v_fleet and checked_out_at is null)>200
    or (select count(*) from public.fleet_operation_trips where fleet_id=v_fleet and ended_at is null)>200 then
    raise exception using errcode='P0001', message='fleet_too_large';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'unit_number',t.unit_number,'description',t.description,'active',t.active,'created_at',t.created_at) order by t.unit_number,t.id),'[]'::jsonb)
    into v_trucks from public.fleet_operation_trucks t where t.fleet_id=v_fleet;
  select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'name',d.name,'active',d.active) order by d.name,d.id),'[]'::jsonb)
    into v_drivers from public.drivers d where d.fleet_id=v_fleet and (p_mode='manager' or d.id=v_driver);
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'driver_id',c.driver_id,'checked_in_at',c.checked_in_at,
    'availability',c.availability,'location_sharing',c.location_sharing,'location_revision',c.location_revision,
    'relief_revision',c.relief_revision,
    'relief',case when r.id is not null then jsonb_build_object('trip_id',r.id,
      'requested_at',r.relief_requested_at,'acknowledged_at',r.relief_acknowledged_at) else null end,
    'pickup',case when p.id is not null then jsonb_build_object('trip_id',p.id,'destination',p.destination,
      'requested_at',p.ended_at,'acknowledged_at',p.pickup_acknowledged_at) else null end,
    'location',case when c.location_sharing and c.latitude is not null and c.location_observed_at>=v_now-interval '15 minutes'
      and c.location_observed_at<=v_now+interval '60 seconds' then jsonb_build_object('latitude',c.latitude,'longitude',c.longitude,'accuracy_m',c.accuracy_m,'observed_at',c.location_observed_at) else null end)
    order by c.checked_in_at desc),'[]'::jsonb) into v_checkins
    from public.fleet_operation_checkins c join public.drivers d on d.id=c.driver_id and d.fleet_id=c.fleet_id and d.active
    left join public.fleet_operation_trips r on r.checkin_id=c.id and r.fleet_id=c.fleet_id
      and r.driver_id=c.driver_id and r.ended_at is null and r.relief_requested_at is not null
    left join public.fleet_operation_trips p on p.checkin_id=c.id and p.fleet_id=c.fleet_id
      and p.driver_id=c.driver_id and p.status='completed' and p.pickup_pending
    where c.fleet_id=v_fleet and c.checked_out_at is null and (p_mode='manager' or c.driver_id=v_driver);
  select coalesce(jsonb_agg(x.item order by x.started_at desc,x.id),'[]'::jsonb) into v_active from (
    select t.id,t.started_at,jsonb_build_object('id',t.id,'truck_id',t.truck_id,'driver_id',t.driver_id,'driver_name',t.driver_name,
      'origin',t.origin,'destination',t.destination,'started_at',t.started_at,'ended_at',t.ended_at,'status',t.status,
      'odometer_start',t.odometer_start,'odometer_end',t.odometer_end,'start_notes',t.start_notes,'end_notes',t.end_notes) item
    from public.fleet_operation_trips t where t.fleet_id=v_fleet and t.ended_at is null) x;
  select coalesce(jsonb_agg(x.item order by x.started_at desc,x.id),'[]'::jsonb) into v_recent from (
    select t.id,t.started_at,jsonb_build_object('id',t.id,'truck_id',t.truck_id,'driver_id',t.driver_id,'driver_name',t.driver_name,
      'origin',t.origin,'destination',t.destination,'started_at',t.started_at,'ended_at',t.ended_at,'status',t.status,
      'odometer_start',t.odometer_start,'odometer_end',t.odometer_end,'start_notes',t.start_notes,'end_notes',t.end_notes) item
    from public.fleet_operation_trips t where t.fleet_id=v_fleet and t.ended_at is not null
    order by t.started_at desc,t.id limit 100) x;
  select coalesce(jsonb_agg(x.item order by x.recorded_at desc,x.id),'[]'::jsonb) into v_fuel from (
    select f.id,f.recorded_at,jsonb_build_object('id',f.id,'truck_id',f.truck_id,'trip_id',f.trip_id,'driver_id',f.driver_id,'recorded_at',f.recorded_at,
      'quantity',f.quantity,'unit',f.unit,'total_cost',f.total_cost,'currency',f.currency,'odometer',f.odometer,'notes',f.notes) item
    from public.fleet_operation_fuel f where f.fleet_id=v_fleet and (p_mode='manager' or f.driver_id=v_driver)
    order by f.recorded_at desc,f.id limit 100) x;
  return jsonb_build_object('version',1,'as_of',v_now,'fleet',jsonb_build_object('id',v_fleet,'company_name',v_scope->>'company_name'),
    'viewer',jsonb_build_object('role',p_mode,'driver_id',v_driver),'trucks',v_trucks,'drivers',v_drivers,'checkins',v_checkins,
    'active_trips',v_active,'recent_trips',v_recent,'fuel_entries',v_fuel,'limits',jsonb_build_object('recent_trips',100,'fuel_entries',100));
end $$;

revoke all on function public.fleet_operations_mutate(uuid,text,uuid,text,jsonb),
  public.fleet_operations_snapshot(uuid,text),public.fleet_operations_membership_changed() from public,anon,authenticated;
grant execute on function public.fleet_operations_mutate(uuid,text,uuid,text,jsonb),
  public.fleet_operations_snapshot(uuid,text),public.fleet_operations_membership_changed() to service_role;
