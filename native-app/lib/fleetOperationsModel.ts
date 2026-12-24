export type FleetOperationsMode = 'manager' | 'driver';
export type FleetAvailability = 'available' | 'break' | 'on_trip';
export type FleetTripStatus = 'active' | 'completed' | 'checked_out' | 'membership_changed';
type CommandBase<M extends FleetOperationsMode, A extends string> = { mode: M; action: A; request_id: string; expected_fleet_id: string };
type ShiftCommand<A extends string> = CommandBase<'driver', A> & { checkin_id: string };
export type FleetOperationCommand =
  | (CommandBase<'manager', 'offer_pickup'> & { checkin_id: string; trip_id: string; ride_trip_id: string; ride_checkin_id: string; ride_relief_revision: number })
  | (CommandBase<'manager', 'withdraw_pickup'> & { checkin_id: string; trip_id: string; ride_id: string })
  | (ShiftCommand<'accept_pickup_ride'> & { trip_id: string; ride_id: string; parked_confirmed: true; eta_minutes: number; seats: number })
  | (ShiftCommand<'decline_pickup_ride'> & { trip_id: string; ride_id: string })
  | (CommandBase<'manager', 'register_truck'> & { unit_number: string; description?: string })
  | (CommandBase<'manager', 'acknowledge_pickup'> & { checkin_id: string; trip_id: string })
  | (CommandBase<'manager', 'acknowledge_relief'> & { checkin_id: string; trip_id: string; relief_revision: number })
  | (CommandBase<'manager', 'assign_relief'> & { checkin_id: string; trip_id: string; relief_revision: number; replacement_checkin_id: string })
  | (CommandBase<'manager', 'withdraw_handoff'> & { checkin_id: string; trip_id: string; handoff_id: string })
  | (CommandBase<'driver', 'check_in'> & { location_sharing: boolean })
  | ShiftCommand<'check_out'>
  | (ShiftCommand<'set_availability'> & { availability: 'available' | 'break' })
  | (ShiftCommand<'set_location_sharing'> & { enabled: boolean; location_revision: number })
  | (ShiftCommand<'update_location'> & { location_revision: number; latitude: number; longitude: number; accuracy_m: number; observed_at: string })
  | (ShiftCommand<'start_trip'> & { truck_id: string; origin: string; destination: string; odometer_start?: number | null; notes?: string })
  | (ShiftCommand<'end_trip'> & { trip_id: string; relief_revision?: number; odometer_end?: number | null; notes?: string; needs_pickup?: boolean })
  | (ShiftCommand<'allow_pickup_offer'> & { trip_id: string; sharing_confirmed: true })
  | (ShiftCommand<'confirm_pickup'> & { trip_id: string })
  | (ShiftCommand<'cancel_pickup'> & { trip_id: string })
  | (ShiftCommand<'request_relief'> & { trip_id: string; relief_revision: number; parked_confirmed: true })
  | (ShiftCommand<'close_relief'> & { trip_id: string; relief_revision: number })
  | (ShiftCommand<'accept_handoff'> & { trip_id: string; handoff_id: string; parked_confirmed: true })
  | (ShiftCommand<'decline_handoff'> & { trip_id: string; handoff_id: string })
  | (ShiftCommand<'complete_handoff'> & { trip_id: string; handoff_id: string; parked_confirmed: true })
  | (ShiftCommand<'add_fuel'> & { truck_id: string; trip_id?: string | null; quantity?: number | null;
      unit?: 'gallons' | 'liters'; total_cost?: number | null; odometer?: number | null; notes?: string });

export interface FleetOperationsTruck { id: string; unit_number: string; description: string; active: boolean; created_at: string }
export interface FleetOperationsDriver { id: string; name: string | null; active: boolean }
export interface FleetSharedLocation { latitude: number; longitude: number; accuracy_m: number; observed_at: string }
export interface FleetPickupRide {
  id: string; trip_id: string; ride_trip_id: string; rider_driver_id: string; driver_id: string;
  offered_at: string; accepted_at: string | null; eta_minutes: number | null; seats: number | null;
}
export interface FleetPickup { offers_allowed?: boolean; trip_id: string; destination: string; requested_at: string; acknowledged_at: string | null }
export interface FleetRelief { trip_id: string; requested_at: string; acknowledged_at: string | null }
export interface FleetHandoff {
  id: string; trip_id: string; truck_id: string;
  from_driver_id: string; to_driver_id: string; from_name: string | null; to_name: string | null;
  assigned_at: string; accepted_at: string | null; completed_at: string | null;
}
export interface FleetCheckIn { id: string; driver_id: string; checked_in_at: string; availability: FleetAvailability;
  relief_revision?: number; relief?: FleetRelief | null;
  pickup?: FleetPickup | null; location_sharing: boolean; location_revision: number; location: FleetSharedLocation | null }
export interface FleetOperationTrip { id: string; truck_id: string; driver_id: string; driver_name: string | null;
  origin: string; destination: string; started_at: string; ended_at: string | null; status: FleetTripStatus;
  odometer_start: number | null; odometer_end: number | null; start_notes: string; end_notes: string }
export interface FleetFuelEntry { id: string; truck_id: string; trip_id: string | null; driver_id: string; recorded_at: string;
  quantity: number | null; unit: 'gallons' | 'liters'; total_cost: number | null; currency: 'USD'; odometer: number | null; notes: string }
export interface FleetOperationsSnapshot {
  version: 1;
  as_of: string;
  fleet: { id: string; company_name: string };
  viewer: { role: FleetOperationsMode; driver_id: string | null };
  trucks: FleetOperationsTruck[];
  drivers: FleetOperationsDriver[];
  checkins: FleetCheckIn[];
  active_trips: FleetOperationTrip[];
  recent_trips: FleetOperationTrip[];
  handoffs?: FleetHandoff[];
  rides?: FleetPickupRide[];
  fuel_entries: FleetFuelEntry[];
  limits: { recent_trips: 100; fuel_entries: 100 };
}
export interface FleetOperationReceipt { request_id: string; action: FleetOperationCommand['action']; entity_id: string; replayed: boolean }
export const FLEET_OPERATION_REJECTIONS = [
  'invalid_request', 'invalid_mode', 'invalid_query', 'invalid_location', 'invalid_odometer',
  'manager_required', 'driver_required', 'location_sharing_off', 'truck_not_found', 'trip_not_found',
  'already_checked_in', 'not_checked_in', 'driver_unavailable', 'truck_unavailable', 'trip_active', 'trip_not_active',
  'pickup_changed', 'pickup_pending',
  'relief_changed', 'relief_pending',
  'handoff_changed', 'replacement_unavailable',
  'request_conflict', 'request_scope_changed', 'membership_changed', 'fleet_changed', 'checkin_changed', 'location_changed', 'odometer_reversed', 'truck_limit', 'truck_exists', 'stale_location',
  'operations_rate_limited', 'operations_not_ready', 'fleet_too_large',
] as const;
export type FleetOperationRejection = typeof FLEET_OPERATION_REJECTIONS[number];
export type FleetOperationsResult<T> = { status: 'ready'; data: T }
  | { status: 'disabled' | 'signed_out' | 'expired' | 'email_unverified' | 'not_owner' | 'not_in_fleet'
      | 'unavailable' | 'uncertain' | 'account_changed' }
  | { status: 'rejected'; reason: FleetOperationRejection };

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid_operations');
  return value as Record<string, unknown>;
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !uuidPattern.test(value)) throw Error('invalid_operations_id');
  return value.toLowerCase();
}
function nullableId(value: unknown): string | null { return value === null ? null : id(value); }
function text(value: unknown, maximum: number, empty = true): string {
  if (typeof value !== 'string' || value.length > maximum || value.includes('\0') || (!empty && !value.trim())) throw Error('invalid_operations_text');
  try { encodeURIComponent(value); } catch { throw Error('invalid_operations_text'); }
  return value;
}
function date(value: unknown): string {
  const result = text(value, 40, false);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(result)
    || !Number.isFinite(Date.parse(result))) throw Error('invalid_operations_date');
  return result;
}
function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') throw Error('invalid_operations_boolean');
  return value;
}
function number(value: unknown, minimum: number, maximum: number, exclusiveMinimum = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value > maximum || (exclusiveMinimum ? value <= minimum : value < minimum)) throw Error('invalid_operations_number');
  return value;
}
function nullableNumber(value: unknown, maximum: number): number | null { return value === null ? null : number(value, 0, maximum); }
function revision(value: unknown): number {
  const result = number(value, 0, 2_147_483_647);
  if (!Number.isSafeInteger(result)) throw Error('invalid_operations_revision');
  return result;
}
function option<T extends string>(value: unknown, choices: readonly T[]): T {
  if (typeof value !== 'string' || !choices.includes(value as T)) throw Error('invalid_operations_option');
  return value as T;
}
function rows<T extends { id: string }>(value: unknown, maximum: number, select: (row: Record<string, unknown>) => T): T[] {
  if (!Array.isArray(value) || value.length > maximum) throw Error('invalid_operations_rows');
  const selected = value.map(row => select(object(row)));
  if (new Set(selected.map(row => row.id.toLowerCase())).size !== selected.length) throw Error('invalid_operations_rows');
  return selected;
}
function sharedLocation(value: unknown): FleetSharedLocation {
  const row = object(value);
  return { latitude: number(row.latitude, -90, 90), longitude: number(row.longitude, -180, 180),
    accuracy_m: number(row.accuracy_m, 0, 10_000), observed_at: date(row.observed_at) };
}
function pickupFrom(checkin: Record<string, unknown>): FleetPickup | null {
  if (checkin.pickup === null) return null;
  const pickup = object(checkin.pickup);
  const requested_at = date(pickup.requested_at);
  const acknowledged_at = pickup.acknowledged_at === null ? null : date(pickup.acknowledged_at);
  if (checkin.availability !== 'break' || Date.parse(requested_at) < Date.parse(date(checkin.checked_in_at))
    || acknowledged_at !== null && Date.parse(acknowledged_at) < Date.parse(requested_at)) throw Error('invalid_operations_pickup');
  return { ...(Object.hasOwn(pickup, 'offers_allowed') ? { offers_allowed: bool(pickup.offers_allowed) } : {}),
    trip_id: id(pickup.trip_id), destination: text(pickup.destination, 160, false).trim(), requested_at, acknowledged_at };
}
function reliefFrom(checkin: Record<string, unknown>, asOf: number): Pick<FleetCheckIn, 'relief_revision' | 'relief'> {
  // An older server has neither field; a partial response is not an empty request.
  if (!Object.hasOwn(checkin, 'relief_revision') && !Object.hasOwn(checkin, 'relief')) return {};
  const relief_revision = revision(checkin.relief_revision);
  if (checkin.relief === null) return { relief_revision, relief: null };
  const relief = object(checkin.relief);
  const requested_at = date(relief.requested_at);
  const acknowledged_at = relief.acknowledged_at === null ? null : date(relief.acknowledged_at);
  if (checkin.availability !== 'break' || checkin.pickup || Date.parse(requested_at) < Date.parse(date(checkin.checked_in_at))
    || Date.parse(requested_at) > asOf || acknowledged_at !== null &&
    (Date.parse(acknowledged_at) < Date.parse(requested_at) || Date.parse(acknowledged_at) > asOf)) throw Error('invalid_operations_relief');
  return { relief_revision, relief: { trip_id: id(relief.trip_id), requested_at, acknowledged_at } };
}
function tripFrom(row: Record<string, unknown>): FleetOperationTrip {
  return { id: id(row.id), truck_id: id(row.truck_id), driver_id: id(row.driver_id),
    driver_name: row.driver_name === null ? null : text(row.driver_name, 500),
    origin: text(row.origin, 160, false), destination: text(row.destination, 160, false),
    started_at: date(row.started_at), ended_at: row.ended_at === null ? null : date(row.ended_at),
    status: option(row.status, ['active', 'completed', 'checked_out', 'membership_changed']),
    odometer_start: nullableNumber(row.odometer_start, 10_000_000), odometer_end: nullableNumber(row.odometer_end, 10_000_000),
    start_notes: text(row.start_notes, 500), end_notes: text(row.end_notes, 500) };
}

function handoffsFrom(value: unknown, board: FleetOperationsSnapshot, truckIds: Set<string>): FleetHandoff[] {
  const viewer = board.viewer.driver_id;
  const openTrips = new Set<string>(), replacements = new Set<string>();
  const shifts = new Map(board.checkins.map(shift => [shift.driver_id, shift]));
  if (shifts.size !== board.checkins.length) throw Error('invalid_operations_handoff');
  const activeDrivers = new Set(board.drivers.filter(driver => driver.active).map(driver => driver.id));
  const trips = new Map(board.active_trips.map(trip => [trip.id, trip]));
  const driving = new Set(board.active_trips.map(trip => trip.driver_id));
  const asOf = Date.parse(board.as_of);
  let previousCompletion = asOf, completedCount = 0;
  return rows(value, 250, row => {
    const handoff: FleetHandoff = {
      id: id(row.id), trip_id: id(row.trip_id), truck_id: id(row.truck_id),
      from_driver_id: id(row.from_driver_id), to_driver_id: id(row.to_driver_id),
      from_name: row.from_name === null ? null : text(row.from_name, 500),
      to_name: row.to_name === null ? null : text(row.to_name, 500),
      assigned_at: date(row.assigned_at),
      accepted_at: row.accepted_at === null ? null : date(row.accepted_at),
      completed_at: row.completed_at === null ? null : date(row.completed_at),
    };
    const { trip_id, truck_id, from_driver_id, to_driver_id } = handoff;
    const assigned = Date.parse(handoff.assigned_at);
    const accepted = handoff.accepted_at === null ? null : Date.parse(handoff.accepted_at);
    if (!truckIds.has(truck_id) || from_driver_id === to_driver_id
      || viewer !== null && viewer !== from_driver_id && viewer !== to_driver_id
      || assigned > asOf || accepted !== null && (accepted < assigned || accepted > asOf)) throw Error('invalid_operations_handoff');

    // History can outlive the shift, roster entry and recent trip window.
    if (handoff.completed_at !== null) {
      const completed = Date.parse(handoff.completed_at);
      if (accepted === null || completed < accepted || completed > previousCompletion || ++completedCount > 50) {
        throw Error('invalid_operations_handoff');
      }
      previousCompletion = completed;
      return handoff;
    }
    const trip = trips.get(trip_id);
    if (!trip || trip.truck_id !== truck_id || trip.driver_id !== from_driver_id || Date.parse(trip.started_at) > assigned
      || driving.has(to_driver_id) || openTrips.has(trip_id) || replacements.has(to_driver_id)) throw Error('invalid_operations_handoff');
    openTrips.add(trip_id);
    replacements.add(to_driver_id);
    // Drivers see only their own check-in. Managers must have both current shifts.
    if (viewer === null || viewer === from_driver_id) {
      const relief = shifts.get(from_driver_id)?.relief;
      if (!activeDrivers.has(from_driver_id) || relief?.trip_id !== trip_id || !relief.acknowledged_at
        || Date.parse(relief.acknowledged_at) > assigned) throw Error('invalid_operations_handoff');
    }
    if (viewer === null || viewer === to_driver_id) {
      const replacement = shifts.get(to_driver_id);
      if (!activeDrivers.has(to_driver_id) || replacement?.availability !== 'available'
        || Date.parse(replacement.checked_in_at) > assigned) throw Error('invalid_operations_handoff');
    }
    return handoff;
  });
}

function rideInteger(value: unknown, max: number): number {
  const n = number(value, 1, max);
  if (!Number.isSafeInteger(n)) throw Error('invalid_operations_ride');
  return n;
}

function ridesFrom(value: unknown, board: FleetOperationsSnapshot): FleetPickupRide[] {
  const asOf = Date.parse(board.as_of), viewer = board.viewer.driver_id;
  const riders = new Set<string>(), drivers = new Set<string>();
  return rows(value, 200, row => {
    const trip_id = id(row.trip_id), ride_trip_id = id(row.ride_trip_id);
    const driver_id = id(row.driver_id), rider_driver_id = id(row.rider_driver_id);
    const offered_at = date(row.offered_at), offered = Date.parse(offered_at);
    const accepted_at = row.accepted_at === null ? null : date(row.accepted_at);
    const active = board.active_trips.find(t => t.id === ride_trip_id);
    if (viewer && viewer !== driver_id && viewer !== rider_driver_id
      || !active || active.driver_id !== driver_id || Date.parse(active.started_at) > offered
      || driver_id === rider_driver_id || trip_id === ride_trip_id || riders.has(rider_driver_id)
      || drivers.has(driver_id) || offered > asOf) throw Error('invalid_operations_ride');
    riders.add(rider_driver_id);
    drivers.add(driver_id);
    // A driver only receives their own check-in. A manager must see both.
    if (!viewer || viewer === rider_driver_id) {
      const request = board.checkins.find(c => c.driver_id === rider_driver_id)?.pickup;
      if (!request?.acknowledged_at || request.offers_allowed !== true || request.trip_id !== trip_id
        || Date.parse(request.acknowledged_at) > offered) throw Error('invalid_operations_ride');
    }
    if (!viewer || viewer === driver_id) {
      const shift = board.checkins.find(c => c.driver_id === driver_id);
      if (shift?.availability !== 'on_trip' || Date.parse(shift.checked_in_at) > offered) throw Error('invalid_operations_ride');
    }
    if (accepted_at === null ? row.eta_minutes !== null || row.seats !== null
      : Date.parse(accepted_at) < offered || Date.parse(accepted_at) > asOf) throw Error('invalid_operations_ride');
    return { id: id(row.id), trip_id, ride_trip_id, rider_driver_id, driver_id, offered_at, accepted_at,
      eta_minutes: accepted_at ? rideInteger(row.eta_minutes, 180) : null,
      seats: accepted_at ? rideInteger(row.seats, 12) : null };
  });
}

/** A fresh view receives only the operation fields it renders; no driver media or raw telemetry is retained. */
export function fleetOperationsFrom(value: unknown, expectedMode: FleetOperationsMode): FleetOperationsSnapshot {
  const row = object(value), fleet = object(row.fleet), viewer = object(row.viewer), limits = object(row.limits);
  if (row.version !== 1 || viewer.role !== expectedMode || limits.recent_trips !== 100 || limits.fuel_entries !== 100) throw Error('invalid_operations_scope');
  const driverId = nullableId(viewer.driver_id);
  if (expectedMode === 'driver' ? driverId === null : driverId !== null) throw Error('invalid_operations_scope');
  const as_of = date(row.as_of);
  const asOf = Date.parse(as_of);
  const result: FleetOperationsSnapshot = {
    version: 1, as_of, fleet: { id: id(fleet.id), company_name: text(fleet.company_name, 500, false) },
    viewer: { role: expectedMode, driver_id: driverId },
    trucks: rows(row.trucks, 200, truck => ({ id: id(truck.id), unit_number: text(truck.unit_number, 40, false),
      description: text(truck.description, 160), active: bool(truck.active), created_at: date(truck.created_at) })),
    drivers: rows(row.drivers, 200, driver => ({ id: id(driver.id), name: driver.name === null ? null : text(driver.name, 500), active: bool(driver.active) })),
    checkins: rows(row.checkins, 200, checkin => {
      const sharing = bool(checkin.location_sharing);
      let location = sharing && checkin.location !== null ? sharedLocation(checkin.location) : null;
      if (location) {
        const age = asOf - Date.parse(location.observed_at);
        if (age < -60_000 || age > 900_000) location = null;
      }
      return { id: id(checkin.id), driver_id: id(checkin.driver_id), checked_in_at: date(checkin.checked_in_at),
        ...(Object.hasOwn(checkin, 'pickup') ? { pickup: pickupFrom(checkin) } : {}),
        ...reliefFrom(checkin, asOf),
        availability: option(checkin.availability, ['available', 'break', 'on_trip']), location_sharing: sharing,
        location_revision: revision(checkin.location_revision),
        location };
    }),
    active_trips: rows(row.active_trips, 200, tripFrom),
    recent_trips: rows(row.recent_trips, 100, tripFrom),
    fuel_entries: rows(row.fuel_entries, 100, entry => ({ id: id(entry.id), truck_id: id(entry.truck_id),
      trip_id: nullableId(entry.trip_id), driver_id: id(entry.driver_id), recorded_at: date(entry.recorded_at),
      quantity: entry.quantity === null ? null : number(entry.quantity, 0, 10_000, true), unit: option(entry.unit, ['gallons', 'liters']),
      total_cost: nullableNumber(entry.total_cost, 100_000), currency: option(entry.currency, ['USD']),
      odometer: nullableNumber(entry.odometer, 10_000_000), notes: text(entry.notes, 500) })),
    limits: { recent_trips: 100, fuel_entries: 100 },
  };
  if (expectedMode === 'driver' && (result.drivers.some(driver => driver.id !== driverId)
    || result.checkins.some(checkin => checkin.driver_id !== driverId)
    || result.fuel_entries.some(entry => entry.driver_id !== driverId))) throw Error('invalid_operations_scope');
  const truckIds = new Set(result.trucks.map(truck => truck.id));
  if (result.active_trips.some(trip => trip.status !== 'active' || trip.ended_at !== null)
    || result.recent_trips.some(trip => trip.status === 'active' || trip.ended_at === null || Date.parse(trip.ended_at) < Date.parse(trip.started_at))
    || [...result.active_trips, ...result.recent_trips].some(trip => !truckIds.has(trip.truck_id)
      || trip.odometer_start !== null && trip.odometer_end !== null && trip.odometer_end < trip.odometer_start)
    || result.fuel_entries.some(entry => !truckIds.has(entry.truck_id))) throw Error('invalid_operations_snapshot');
  const supportsHandoffs = Object.hasOwn(row, 'handoffs');
  for (const { driver_id, checked_in_at, relief } of result.checkins) {
    if (!relief) continue;
    const active = result.active_trips.find(trip => trip.id === relief.trip_id);
    // A replacement can check in after departure. The request must still follow both.
    if (!active || active.driver_id !== driver_id || !supportsHandoffs && Date.parse(active.started_at) < Date.parse(checked_in_at) ||
      Date.parse(active.started_at) > Date.parse(relief.requested_at)) throw Error('invalid_operations_relief');
  }
  if (Object.hasOwn(row, 'rides')) result.rides = ridesFrom(row.rides, result);
  if (supportsHandoffs) result.handoffs = handoffsFrom(row.handoffs, result, truckIds);
  return result;
}

const commandFields: Record<FleetOperationCommand['action'], readonly string[]> = {
  register_truck: ['unit_number', 'description'], check_in: ['location_sharing'], check_out: [],
  set_availability: ['availability'], set_location_sharing: ['enabled', 'location_revision'],
  update_location: ['location_revision', 'latitude', 'longitude', 'accuracy_m', 'observed_at'],
  start_trip: ['truck_id', 'origin', 'destination', 'odometer_start', 'notes'],
  end_trip: ['trip_id', 'relief_revision', 'odometer_end', 'notes', 'needs_pickup'],
  allow_pickup_offer: ['trip_id', 'sharing_confirmed'],
  offer_pickup: ['trip_id', 'ride_trip_id', 'ride_checkin_id', 'ride_relief_revision'], withdraw_pickup: ['trip_id', 'ride_id'],
  accept_pickup_ride: ['trip_id', 'ride_id', 'parked_confirmed', 'eta_minutes', 'seats'],
  decline_pickup_ride: ['trip_id', 'ride_id'],
  acknowledge_pickup: ['trip_id'], confirm_pickup: ['trip_id'], cancel_pickup: ['trip_id'],
  request_relief: ['trip_id', 'relief_revision', 'parked_confirmed'],
  acknowledge_relief: ['trip_id', 'relief_revision'], close_relief: ['trip_id', 'relief_revision'],
  assign_relief: ['trip_id', 'relief_revision', 'replacement_checkin_id'],
  withdraw_handoff: ['trip_id', 'handoff_id'], decline_handoff: ['trip_id', 'handoff_id'],
  accept_handoff: ['trip_id', 'handoff_id', 'parked_confirmed'],
  complete_handoff: ['trip_id', 'handoff_id', 'parked_confirmed'],
  add_fuel: ['truck_id', 'trip_id', 'quantity', 'unit', 'total_cost', 'odometer', 'notes'],
};
/** Reject unexpected fields rather than silently transmitting authority claims or location with another action. */
export function fleetOperationCommandFrom(value: unknown): FleetOperationCommand {
  const row = object(value), mode = option(row.mode, ['manager', 'driver']);
  if (typeof row.action !== 'string' || !Object.hasOwn(commandFields, row.action)) throw Error('invalid_operations_action');
  const action = row.action as FleetOperationCommand['action'];
  const managerAction = ['offer_pickup', 'withdraw_pickup', 'register_truck', 'acknowledge_pickup', 'acknowledge_relief', 'assign_relief', 'withdraw_handoff'].includes(action);
  if (managerAction !== (mode === 'manager')) throw Error('invalid_operations_mode');
  const needsCheckIn = action !== 'register_truck' && action !== 'check_in';
  const allowed = ['mode', 'action', 'request_id', 'expected_fleet_id', ...(needsCheckIn ? ['checkin_id'] : []), ...commandFields[action]];
  if (Object.keys(row).some(key => !allowed.includes(key))) throw Error('invalid_operations_field');
  const result: Record<string, unknown> = { mode, action, request_id: id(row.request_id), expected_fleet_id: id(row.expected_fleet_id) };
  if (needsCheckIn) result.checkin_id = id(row.checkin_id);
  const optionalText = (key: string, maximum: number) => { if (row[key] !== undefined) result[key] = text(row[key], maximum); };
  const optionalNumber = (key: string, maximum: number) => { if (row[key] !== undefined) result[key] = nullableNumber(row[key], maximum); };
  switch (action) {
    case 'register_truck':
      result.unit_number = text(row.unit_number, 40, false); optionalText('description', 160); break;
    case 'check_in': result.location_sharing = bool(row.location_sharing); break;
    case 'check_out': break;
    case 'set_availability': result.availability = option(row.availability, ['available', 'break']); break;
    case 'set_location_sharing': result.enabled = bool(row.enabled); result.location_revision = revision(row.location_revision); break;
    case 'update_location': Object.assign(result, sharedLocation(row)); result.location_revision = revision(row.location_revision); break;
    case 'start_trip':
      result.truck_id = id(row.truck_id); result.origin = text(row.origin, 160, false);
      result.destination = text(row.destination, 160, false); optionalNumber('odometer_start', 10_000_000); optionalText('notes', 500); break;
    case 'end_trip':
      if (Object.hasOwn(row, 'relief_revision')) result.relief_revision = revision(row.relief_revision);
      if (Object.hasOwn(row, 'needs_pickup')) result.needs_pickup = bool(row.needs_pickup);
      result.trip_id = id(row.trip_id); optionalNumber('odometer_end', 10_000_000); optionalText('notes', 500); break;
    case 'allow_pickup_offer':
      result.trip_id = id(row.trip_id);
      if (row.sharing_confirmed !== true) throw Error('invalid_operations_ride');
      result.sharing_confirmed = true;
      break;
    case 'offer_pickup':
      result.trip_id = id(row.trip_id);
      result.ride_trip_id = id(row.ride_trip_id);
      result.ride_checkin_id = id(row.ride_checkin_id);
      result.ride_relief_revision = revision(row.ride_relief_revision);
      if (result.ride_trip_id === result.trip_id || result.ride_checkin_id === result.checkin_id) throw Error('invalid_operations_ride');
      break;
    case 'withdraw_pickup':
    case 'accept_pickup_ride':
    case 'decline_pickup_ride':
      result.trip_id = id(row.trip_id);
      result.ride_id = id(row.ride_id);
      if (action === 'accept_pickup_ride') {
        if (row.parked_confirmed !== true) throw Error('invalid_operations_ride');
        result.parked_confirmed = true;
        result.eta_minutes = rideInteger(row.eta_minutes, 180);
        result.seats = rideInteger(row.seats, 12);
      }
      break;
    case 'acknowledge_pickup':
    case 'confirm_pickup':
    case 'cancel_pickup':
      result.trip_id = id(row.trip_id); break;
    case 'request_relief':
    case 'acknowledge_relief':
    case 'assign_relief':
    case 'close_relief':
      result.trip_id = id(row.trip_id);
      result.relief_revision = revision(row.relief_revision);
      if (action === 'assign_relief') {
        result.replacement_checkin_id = id(row.replacement_checkin_id);
        if (result.replacement_checkin_id === result.checkin_id) throw Error('invalid_operations_handoff');
      }
      if (action === 'request_relief') {
        if (!Object.hasOwn(row, 'parked_confirmed') || row.parked_confirmed !== true) throw Error('invalid_operations_relief');
        result.parked_confirmed = true;
      }
      break;
    case 'withdraw_handoff':
    case 'decline_handoff':
    case 'accept_handoff':
    case 'complete_handoff':
      result.trip_id = id(row.trip_id);
      result.handoff_id = id(row.handoff_id);
      if (action === 'accept_handoff' || action === 'complete_handoff') {
        if (!Object.hasOwn(row, 'parked_confirmed') || row.parked_confirmed !== true) throw Error('invalid_operations_handoff');
        result.parked_confirmed = true;
      }
      break;
    case 'add_fuel':
      result.truck_id = id(row.truck_id);
      if (row.trip_id !== undefined) result.trip_id = nullableId(row.trip_id);
      if (row.quantity !== undefined) result.quantity = row.quantity === null ? null : number(row.quantity, 0, 10_000, true);
      if (row.unit !== undefined) result.unit = option(row.unit, ['gallons', 'liters']);
      optionalNumber('total_cost', 100_000); optionalNumber('odometer', 10_000_000); optionalText('notes', 500); break;
  }
  return result as FleetOperationCommand;
}
export function fleetOperationReceiptFrom(value: unknown, command: FleetOperationCommand): FleetOperationReceipt {
  const row = object(value);
  if (row.request_id !== command.request_id || row.action !== command.action) throw Error('invalid_operations_receipt');
  const entity_id = id(row.entity_id);
  // Fuel has its own receipt ID even when linked to an existing trip.
  if (command.action !== 'add_fuel' && 'trip_id' in command && entity_id !== command.trip_id.toLowerCase()) {
    throw Error('invalid_operations_receipt');
  }
  if ((command.action === 'check_out' || command.action === 'set_availability'
    || command.action === 'set_location_sharing' || command.action === 'update_location')
    && entity_id !== command.checkin_id.toLowerCase()) {
    throw Error('invalid_operations_receipt');
  }
  return { request_id: command.request_id, action: command.action, entity_id, replayed: bool(row.replayed) };
}
