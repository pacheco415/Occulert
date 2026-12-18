import { useRef, useState } from 'react';

// Every record in this file is synthetic. Changes exist only in this component's memory.
const id = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const timestamp = minutesAgo => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const driverId = id(11);
const notice = text => window.dispatchEvent(new CustomEvent('fleet-preview-notice', { detail: text }));

function sampleData() {
  const trip = { id: id(40), truck_id: id(21), driver_id: id(12), driver_name: 'Jordan Lee',
    origin: 'North depot', destination: 'Riverside warehouse', started_at: timestamp(35), ended_at: null,
    status: 'active', odometer_start: 43820, odometer_end: null, start_notes: 'Pallets secured. Dock 4 delivery.', end_notes: '' };
  const data = {
    version: 1, as_of: timestamp(0), fleet: { id: id(1), company_name: 'Demo fleet' },
    trucks: [
      { id: id(21), unit_number: 'Truck 101', description: 'Box truck · lift gate', active: true, created_at: timestamp(15000) },
      { id: id(22), unit_number: 'Truck 102', description: 'Day cab · local deliveries', active: true, created_at: timestamp(15000) },
      { id: id(23), unit_number: 'Truck 103', description: 'Cargo van', active: true, created_at: timestamp(15000) },
    ],
    drivers: [
      { id: driverId, name: 'Alex Morgan', active: true }, { id: id(12), name: 'Jordan Lee', active: true },
      { id: id(13), name: 'Casey Brooks', active: true }, { id: id(14), name: 'Riley Chen', active: false },
    ],
    checkins: [
      { id: id(31), driver_id: driverId, checked_in_at: timestamp(150), availability: 'available', location_sharing: false, location_revision: 0, location: null },
      { id: id(32), driver_id: id(12), checked_in_at: timestamp(130), availability: 'on_trip', location_sharing: true, location_revision: 1,
        location: { latitude: 41.88, longitude: -87.63, accuracy_m: 25, observed_at: timestamp(2) } },
      { id: id(33), driver_id: id(13), checked_in_at: timestamp(80), availability: 'break', location_sharing: false, location_revision: 0, location: null },
    ],
    active_trips: [trip],
    recent_trips: [
      { ...trip, id: id(41), truck_id: id(22), driver_id: driverId, driver_name: 'Alex Morgan', origin: 'Central yard', destination: 'North depot',
        started_at: timestamp(210), ended_at: timestamp(170), status: 'completed', odometer_start: 82700, odometer_end: 82738,
        start_notes: 'Checked straps before departure.', end_notes: 'Keys returned to dispatch. Ready for next route.' },
      { ...trip, id: id(42), truck_id: id(23), driver_id: id(13), driver_name: 'Casey Brooks', origin: 'East depot', destination: 'Service yard',
        started_at: timestamp(1400), ended_at: timestamp(1360), status: 'checked_out', odometer_start: null, odometer_end: null, start_notes: '', end_notes: '' },
    ],
    fuel_entries: [
      { id: id(51), truck_id: id(22), trip_id: id(41), driver_id: driverId, recorded_at: timestamp(180), quantity: 22.4, unit: 'gallons',
        total_cost: 87.36, currency: 'USD', odometer: 82730, notes: 'Filled before the handoff.' },
      { id: id(52), truck_id: id(23), trip_id: null, driver_id: id(13), recorded_at: timestamp(90), quantity: null, unit: 'gallons',
        total_cost: null, currency: 'USD', odometer: null, notes: 'Fuel added. Receipt left with dispatch.' },
    ],
    limits: { recent_trips: 100, fuel_entries: 100 },
  };
  return data;
}

// Keep one fictional shift when switching roles. The driver still receives
// only their own check-in, roster and fuel data.
let board = sampleData();
export function resetBoard() { board = sampleData(); }
export function resetReliefBoard() {
  resetBoard();
  const shift = board.checkins.find(row => row.driver_id === driverId);
  Object.assign(shift, { availability: 'on_trip', pickup: null, relief_revision: 0, relief: null });
  board.active_trips.push({ id: id(80), truck_id: id(22), driver_id: driverId, driver_name: 'Alex Morgan',
    origin: 'North depot', destination: 'Oakland yard', started_at: timestamp(32), ended_at: null, status: 'active',
    odometer_start: 82738, odometer_end: null, start_notes: '', end_notes: '' });
}
export function reliefProgress() {
  const shift = board.checkins.find(row => row.driver_id === driverId);
  if (!shift) return 'off';
  if (shift.relief) return shift.relief.acknowledged_at ? 'seen' : 'waiting';
  if (!board.active_trips.some(row => row.driver_id === driverId)) return 'idle';
  return shift.relief_revision ? 'closed' : 'ready';
}
function forViewer(mode) {
  const data = structuredClone(board);
  data.viewer = { role: mode, driver_id: mode === 'driver' ? driverId : null };
  if (mode === 'driver') {
    data.drivers = data.drivers.filter(row => row.id === driverId);
    data.checkins = data.checkins.filter(row => row.driver_id === driverId);
    data.fuel_entries = data.fuel_entries.filter(row => row.driver_id === driverId);
  }
  return data;
}

function simulate(data, command) {
  const next = structuredClone(data), shift = next.checkins.find(row => row.driver_id === driverId);
  const newId = () => id(100 + Math.floor(Math.random() * 1000000));
  next.as_of = timestamp(0);
  if (command.action === 'register_truck') next.trucks.push({ id: newId(), unit_number: command.unit_number,
    description: command.description || '', active: true, created_at: next.as_of });
  if (command.action === 'check_in' && !shift) next.checkins.push({ id: newId(), driver_id: driverId, checked_in_at: next.as_of,
    availability: 'available', location_sharing: false, location_revision: 0, location: null, relief_revision: 0, relief: null });
  if (shift && shift.id === command.checkin_id && shift.relief_revision === command.relief_revision
      && next.active_trips.some(row => row.id === command.trip_id && row.driver_id === driverId)) {
    if (command.action === 'request_relief' && command.parked_confirmed && !shift.relief) {
      shift.availability = 'break';
      shift.relief_revision++;
      shift.relief = { trip_id: command.trip_id, requested_at: next.as_of, acknowledged_at: null };
    } else if (shift.relief && command.action === 'acknowledge_relief') {
      shift.relief.acknowledged_at ??= next.as_of;
    } else if (shift.relief && command.action === 'close_relief') {
      shift.availability = 'on_trip';
      shift.relief_revision++;
      shift.relief = null;
    }
  }
  if (command.action === 'set_availability' && shift) shift.availability = command.availability;
  if (command.action === 'set_location_sharing' && shift) {
    shift.location_sharing = command.enabled; shift.location_revision++; shift.location = null;
  }
  if (command.action === 'start_trip' && shift) {
    shift.availability = 'on_trip';
    next.active_trips.push({ id: newId(), truck_id: command.truck_id, driver_id: driverId, driver_name: 'Alex Morgan',
      origin: command.origin, destination: command.destination, started_at: next.as_of, ended_at: null, status: 'active',
      odometer_start: command.odometer_start ?? null, odometer_end: null, start_notes: command.notes || '', end_notes: '' });
  }
  if (command.action === 'end_trip' || command.action === 'check_out') {
    const ending = next.active_trips.filter(row => row.driver_id === driverId && (command.action === 'check_out' || row.id === command.trip_id));
    next.active_trips = next.active_trips.filter(row => !ending.includes(row));
    next.recent_trips.unshift(...ending.map(row => ({ ...row, ended_at: next.as_of,
      status: command.action === 'check_out' ? 'checked_out' : 'completed', odometer_end: command.odometer_end ?? null, end_notes: command.notes || '' })));
    if (shift && ending.length) {
      shift.availability = command.needs_pickup ? 'break' : 'available';
      shift.pickup = command.needs_pickup ? { trip_id: ending[0].id, destination: ending[0].destination,
        requested_at: next.as_of, acknowledged_at: null } : null;
    }
    if (command.action === 'check_out') next.checkins = next.checkins.filter(row => row.driver_id !== driverId);
  }
  const waiting = next.checkins.find(row => row.id === command.checkin_id && row.pickup?.trip_id === command.trip_id);
  if (waiting?.pickup && command.action === 'acknowledge_pickup') waiting.pickup.acknowledged_at ??= next.as_of;
  if (waiting && ['confirm_pickup', 'cancel_pickup'].includes(command.action)) waiting.pickup = null;
  if (command.action === 'add_fuel') next.fuel_entries.unshift({ id: newId(), driver_id: driverId, recorded_at: next.as_of,
    truck_id: command.truck_id, trip_id: command.trip_id ?? null, quantity: command.quantity ?? null, unit: command.unit || 'gallons',
    total_cost: command.total_cost ?? null, currency: 'USD', odometer: command.odometer ?? null, notes: command.notes || '' });
  return next;
}

export function useFleetOperations(mode) {
  const [snapshot, setSnapshot] = useState(() => forViewer(mode));
  const [message, setMessage] = useState(null);
  const current = useRef(snapshot); current.current = snapshot;
  return {
    snapshot, result: { status: 'ready', data: snapshot }, busy: false, blocked: false, message,
    pendingRetries: [], privacyExitBlocked: false, retryUncertain: async () => {},
    isCurrent: proof => current.current === proof,
    revalidate: async proof => current.current === proof ? proof : null,
    refresh() { setSnapshot(data => ({ ...data, as_of: timestamp(0) })); setMessage('Preview refreshed · sample data only.'); },
    async perform(proof, prepare) {
      if (proof !== current.current) return false;
      const prepared = await prepare(() => proof === current.current);
      if (proof !== current.current || !prepared) return false;
      if (prepared.notice) { setMessage(prepared.notice); return false; }
      board = simulate(board, prepared.command);
      window.dispatchEvent(new Event('fleet-preview-update'));
      setSnapshot(forViewer(mode));
      setMessage('Preview updated · no records saved.'); return true;
    },
  };
}
export const fleetOperationMessage = () => 'Preview only · no live account or service is connected.';
export const requestFleetLocation = async () => {
  notice('Preview only: no permission was requested and no device position was read.');
  return { status: 'unavailable' };
};
export const useRouter = () => ({ push() { notice('Preview only: app navigation is disabled.'); } });
