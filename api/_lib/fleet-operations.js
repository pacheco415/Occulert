'use strict';
const { isUuid, isJsonObject } = require('./validation');

const MODES = new Set(['manager', 'driver']);
const ACTION_FIELDS = Object.freeze({
  register_truck: ['unit_number', 'description'],
  check_in: ['location_sharing'],
  check_out: ['checkin_id'],
  set_availability: ['checkin_id', 'availability'],
  set_location_sharing: ['checkin_id', 'location_revision', 'enabled'],
  update_location: ['checkin_id', 'location_revision', 'latitude', 'longitude', 'accuracy_m', 'observed_at'],
  start_trip: ['checkin_id', 'truck_id', 'origin', 'destination', 'odometer_start', 'notes'],
  end_trip: ['checkin_id', 'trip_id', 'odometer_end', 'notes', 'needs_pickup'],
  acknowledge_pickup: ['checkin_id', 'trip_id'],
  confirm_pickup: ['checkin_id', 'trip_id'],
  cancel_pickup: ['checkin_id', 'trip_id'],
  request_relief: ['checkin_id', 'trip_id', 'relief_revision', 'parked_confirmed'],
  acknowledge_relief: ['checkin_id', 'trip_id', 'relief_revision'],
  close_relief: ['checkin_id', 'trip_id', 'relief_revision'],
  add_fuel: ['checkin_id', 'truck_id', 'trip_id', 'quantity', 'unit', 'total_cost', 'odometer', 'notes'],
});
const ERROR_STATUS = Object.freeze({
  invalid_request: 400, invalid_mode: 400, invalid_query: 400, invalid_location: 400, invalid_odometer: 400,
  unauthorized: 401, email_not_verified: 403, fleet_not_found: 403, driver_not_in_active_fleet: 403,
  manager_required: 403, driver_required: 403, location_sharing_off: 403,
  truck_not_found: 404, trip_not_found: 404,
  already_checked_in: 409, not_checked_in: 409, checkin_changed: 409, fleet_changed: 409, location_changed: 409,
  driver_unavailable: 409, truck_unavailable: 409, trip_active: 409, trip_not_active: 409,
  pickup_changed: 409, pickup_pending: 409,
  relief_changed: 409, relief_pending: 409,
  request_conflict: 409, request_scope_changed: 409, membership_changed: 409,
  odometer_reversed: 409, truck_limit: 409, truck_exists: 409, stale_location: 409,
  operations_rate_limited: 429, fleet_too_large: 503,
});
const finiteNumber = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const stamp = v => typeof v === 'string' && v.length <= 40 &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(v) && Number.isFinite(Date.parse(v));
const text = (v, max, required = false) => typeof v === 'string' && v.length <= max &&
  !v.includes('\0') && v.isWellFormed() && (!required || v.trim().length > 0);
const nullable = (value, check) => value === null || check(value);

function parseOperation(body, now = Date.now()) {
  if (!isJsonObject(body) || !MODES.has(body.mode) || !Object.hasOwn(ACTION_FIELDS, body.action) ||
      !isUuid(body.request_id) || !isUuid(body.expected_fleet_id)) return null;
  const allowed = new Set(['mode', 'action', 'request_id', 'expected_fleet_id', ...ACTION_FIELDS[body.action]]);
  if (Object.keys(body).some(key => !allowed.has(key))) return null;
  const data = { expected_fleet_id: body.expected_fleet_id };
  const addText = (key, max, required = false) => {
    if (!Object.hasOwn(body, key)) return !required;
    if (!text(body[key], max, required)) return false;
    data[key] = body[key].trim(); return true;
  };
  const addNumber = (key, min, max, required = false) => {
    if (!Object.hasOwn(body, key) || body[key] === null) {
      if (required) return false;
      if (Object.hasOwn(body, key)) data[key] = null;
      return true;
    }
    if (!finiteNumber(body[key], min, max)) return false;
    data[key] = body[key]; return true;
  };
  const addId = (key, required = true) => {
    if (!Object.hasOwn(body, key) || body[key] === null) {
      if (required) return false;
      if (Object.hasOwn(body, key)) data[key] = null;
      return true;
    }
    if (!isUuid(body[key])) return false;
    data[key] = body[key]; return true;
  };
  if (!['check_in', 'register_truck'].includes(body.action) && !addId('checkin_id')) return null;
  if (['set_location_sharing', 'update_location'].includes(body.action) &&
    (!addNumber('location_revision', 0, 2147483647, true) || !Number.isSafeInteger(body.location_revision))) return null;
  switch (body.action) {
  case 'register_truck':
    if (!addText('unit_number', 40, true) || !addText('description', 160)) return null;
    break;
  case 'check_in':
    if (typeof body.location_sharing !== 'boolean') return null;
    data.location_sharing = body.location_sharing; break;
  case 'check_out': break;
  case 'set_availability':
    if (!['available', 'break'].includes(body.availability)) return null;
    data.availability = body.availability; break;
  case 'set_location_sharing':
    if (typeof body.enabled !== 'boolean') return null;
    data.enabled = body.enabled; break;
  case 'update_location':
    if (!addNumber('latitude', -90, 90, true) || !addNumber('longitude', -180, 180, true) ||
          !addNumber('accuracy_m', 0, 10000, true) || !stamp(body.observed_at) ||
          Date.parse(body.observed_at) < now - 900000 || Date.parse(body.observed_at) > now + 60000) return null;
    data.observed_at = body.observed_at; break;
  case 'start_trip':
    if (!addId('truck_id') || !addText('origin', 160, true) || !addText('destination', 160, true) ||
          !addNumber('odometer_start', 0, 10000000) || !addText('notes', 500)) return null;
    break;
  case 'end_trip':
    if (body.mode !== 'driver' || !addId('trip_id') || !addNumber('odometer_end', 0, 10000000) || !addText('notes', 500)) return null;
    if (Object.hasOwn(body, 'needs_pickup')) {
      if (typeof body.needs_pickup !== 'boolean') return null;
      data.needs_pickup = body.needs_pickup;
    }
    break;
  case 'acknowledge_pickup':
  case 'confirm_pickup':
  case 'cancel_pickup':
    if ((body.action === 'acknowledge_pickup') !== (body.mode === 'manager') || !addId('trip_id')) return null;
    break;
  case 'request_relief':
  case 'acknowledge_relief':
  case 'close_relief':
    if ((body.action === 'acknowledge_relief') !== (body.mode === 'manager') || !addId('trip_id')) return null;
    if (!addNumber('relief_revision', 0, 2147483647, true) || !Number.isSafeInteger(body.relief_revision)) return null;
    if (body.action === 'request_relief') {
      if (!Object.hasOwn(body, 'parked_confirmed') || body.parked_confirmed !== true) return null;
      data.parked_confirmed = true;
    }
    break;
  case 'add_fuel':
    if (!addId('truck_id') || !addId('trip_id', false) || !addNumber('quantity', Number.MIN_VALUE, 10000) ||
          !addNumber('total_cost', 0, 100000) || !addNumber('odometer', 0, 10000000) || !addText('notes', 500) ||
          Object.hasOwn(body, 'unit') && !['gallons', 'liters'].includes(body.unit)) return null;
    if (Object.hasOwn(body, 'unit')) data.unit = body.unit;
    break;
  default: return null;
  }
  return { mode: body.mode, action: body.action, request_id: body.request_id, data };
}

function requireValue(check) { if (!check) throw new Error('invalid_operations_response'); }
function list(value, max, select) {
  requireValue(Array.isArray(value) && value.length <= max);
  const ids = new Set();
  return value.map(row => {
    requireValue(isJsonObject(row) && isUuid(row.id) && !ids.has(row.id.toLowerCase()));
    ids.add(row.id.toLowerCase());
    return select(row);
  });
}
function projectPickup(shift) {
  const p = shift.pickup;
  if (p === null) return null;
  requireValue(shift.availability === 'break' && isJsonObject(p) && isUuid(p.trip_id) && text(p.destination, 160, true) &&
    stamp(p.requested_at) && Date.parse(p.requested_at) >= Date.parse(shift.checked_in_at) &&
    (p.acknowledged_at === null || stamp(p.acknowledged_at) && Date.parse(p.acknowledged_at) >= Date.parse(p.requested_at)));
  return { trip_id: p.trip_id, destination: p.destination.trim(), requested_at: p.requested_at, acknowledged_at: p.acknowledged_at };
}
function projectRelief(shift, asOf) {
  // Older deployments do not return either field. Never invent a revision for them.
  if (!Object.hasOwn(shift, 'relief_revision') && !Object.hasOwn(shift, 'relief')) return {};
  const { relief_revision, relief } = shift;
  requireValue(Number.isSafeInteger(relief_revision) && relief_revision >= 0 && relief_revision <= 2147483647);
  if (relief === null) return { relief_revision, relief: null };
  requireValue(shift.availability === 'break' && !shift.pickup && isJsonObject(relief) && isUuid(relief.trip_id) &&
    stamp(relief.requested_at) && Date.parse(relief.requested_at) >= Date.parse(shift.checked_in_at) &&
    Date.parse(relief.requested_at) <= Date.parse(asOf) &&
    (relief.acknowledged_at === null || stamp(relief.acknowledged_at) &&
      Date.parse(relief.acknowledged_at) >= Date.parse(relief.requested_at) && Date.parse(relief.acknowledged_at) <= Date.parse(asOf)));
  return { relief_revision, relief: { trip_id: relief.trip_id, requested_at: relief.requested_at, acknowledged_at: relief.acknowledged_at } };
}
function projectSnapshot(value, expectedMode) {
  requireValue(isJsonObject(value) && value.version === 1 && stamp(value.as_of) &&
    isJsonObject(value.fleet) && isUuid(value.fleet.id) && text(value.fleet.company_name, 500, true) &&
    isJsonObject(value.viewer) && value.viewer.role === expectedMode &&
    (expectedMode === 'manager' ? value.viewer.driver_id === null : isUuid(value.viewer.driver_id)) &&
    value.limits?.recent_trips === 100 && value.limits?.fuel_entries === 100);
  const actor = value.viewer.driver_id;
  const trucks = list(value.trucks, 200, r => {
    requireValue(text(r.unit_number, 40, true) && text(r.description, 160) && typeof r.active === 'boolean' && stamp(r.created_at));
    return { id: r.id, unit_number: r.unit_number, description: r.description, active: r.active, created_at: r.created_at };
  });
  const truckIds = new Set(trucks.map(r => r.id));
  const drivers = list(value.drivers, 200, r => {
    requireValue(text(r.name, 500) && typeof r.active === 'boolean' && (expectedMode === 'manager' || r.id === actor));
    return { id: r.id, name: r.name, active: r.active };
  });
  const checkins = list(value.checkins, 200, r => {
    requireValue(isUuid(r.driver_id) && stamp(r.checked_in_at) && ['available', 'break', 'on_trip'].includes(r.availability) &&
      typeof r.location_sharing === 'boolean' && Number.isSafeInteger(r.location_revision) && r.location_revision >= 0 &&
      r.location_revision <= 2147483647 && (expectedMode === 'manager' || r.driver_id === actor));
    let location = null;
    if (r.location !== null) {
      requireValue(isJsonObject(r.location) && r.location_sharing && finiteNumber(r.location.latitude, -90, 90) &&
        finiteNumber(r.location.longitude, -180, 180) && finiteNumber(r.location.accuracy_m, 0, 10000) && stamp(r.location.observed_at));
      const age = Date.parse(value.as_of) - Date.parse(r.location.observed_at);
      if (age >= -60000 && age <= 900000) location = { latitude: r.location.latitude, longitude: r.location.longitude,
        accuracy_m: r.location.accuracy_m, observed_at: r.location.observed_at };
    }
    return { id: r.id, driver_id: r.driver_id, checked_in_at: r.checked_in_at, availability: r.availability,
      ...(Object.hasOwn(r, 'pickup') ? { pickup: projectPickup(r) } : {}),
      ...projectRelief(r, value.as_of),
      location_sharing: r.location_sharing, location_revision: r.location_revision, location };
  });
  const trip = active => r => {
    requireValue(isUuid(r.truck_id) && truckIds.has(r.truck_id) && isUuid(r.driver_id) && text(r.driver_name, 500) &&
      text(r.origin, 160, true) && text(r.destination, 160, true) && stamp(r.started_at) &&
      (active ? r.status === 'active' && r.ended_at === null : ['completed', 'checked_out', 'membership_changed'].includes(r.status) && stamp(r.ended_at) && Date.parse(r.ended_at) >= Date.parse(r.started_at)) &&
      nullable(r.odometer_start, v => finiteNumber(v, 0, 10000000)) && nullable(r.odometer_end, v => finiteNumber(v, 0, 10000000)) &&
      (r.odometer_start === null || r.odometer_end === null || r.odometer_end >= r.odometer_start) && text(r.start_notes, 500) && text(r.end_notes, 500));
    return { id: r.id, truck_id: r.truck_id, driver_id: r.driver_id, driver_name: r.driver_name, origin: r.origin,
      destination: r.destination, started_at: r.started_at, ended_at: r.ended_at, status: r.status,
      odometer_start: r.odometer_start, odometer_end: r.odometer_end, start_notes: r.start_notes, end_notes: r.end_notes };
  };
  const active_trips = list(value.active_trips, 200, trip(true));
  for (const shift of checkins) {
    if (!shift.relief) continue;
    const active = active_trips.find(t => t.id === shift.relief.trip_id);
    requireValue(active && active.driver_id === shift.driver_id && Date.parse(active.started_at) >= Date.parse(shift.checked_in_at) &&
      Date.parse(active.started_at) <= Date.parse(shift.relief.requested_at));
  }
  const recent_trips = list(value.recent_trips, 100, trip(false));
  const fuel_entries = list(value.fuel_entries, 100, r => {
    requireValue(isUuid(r.truck_id) && truckIds.has(r.truck_id) && nullable(r.trip_id, isUuid) && isUuid(r.driver_id) &&
      (expectedMode === 'manager' || r.driver_id === actor) && stamp(r.recorded_at) &&
      nullable(r.quantity, v => finiteNumber(v, Number.MIN_VALUE, 10000)) && ['gallons', 'liters'].includes(r.unit) &&
      nullable(r.total_cost, v => finiteNumber(v, 0, 100000)) && r.currency === 'USD' &&
      nullable(r.odometer, v => finiteNumber(v, 0, 10000000)) && text(r.notes, 500));
    return { id: r.id, truck_id: r.truck_id, trip_id: r.trip_id, driver_id: r.driver_id, recorded_at: r.recorded_at,
      quantity: r.quantity, unit: r.unit, total_cost: r.total_cost, currency: r.currency, odometer: r.odometer, notes: r.notes };
  });
  return { version: 1, as_of: value.as_of, fleet: { id: value.fleet.id, company_name: value.fleet.company_name },
    viewer: { role: expectedMode, driver_id: actor }, trucks, drivers, checkins, active_trips, recent_trips, fuel_entries,
    limits: { recent_trips: 100, fuel_entries: 100 } };
}
function projectMutation(value, operation) {
  requireValue(isJsonObject(value) && value.request_id === operation.request_id && value.action === operation.action &&
    isUuid(value.entity_id) && typeof value.replayed === 'boolean');
  const tripBound = ['acknowledge_pickup', 'confirm_pickup', 'cancel_pickup', 'request_relief', 'acknowledge_relief', 'close_relief'];
  if (tripBound.includes(operation.action) || operation.data.needs_pickup) {
    requireValue(value.entity_id.toLowerCase() === operation.data.trip_id.toLowerCase());
  }
  return { request_id: value.request_id, action: value.action, entity_id: value.entity_id, replayed: value.replayed };
}
module.exports = { MODES, ACTION_FIELDS, ERROR_STATUS, parseOperation, projectSnapshot, projectMutation };
