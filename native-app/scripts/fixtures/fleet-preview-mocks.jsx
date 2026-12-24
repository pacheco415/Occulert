import { useEffect, useRef, useState } from 'react';

// Every record in this file is synthetic. Changes exist only in this component's memory.
const id = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const timestamp = minutesAgo => new Date(Date.now() - minutesAgo * 60_000).toISOString();
let driverId = id(11);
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
      { id: id(31), driver_id: driverId, checked_in_at: timestamp(150), availability: 'break', location_sharing: false, location_revision: 0, location: null,
        pickup: { trip_id: id(43), destination: 'Riverside warehouse', requested_at: timestamp(16), acknowledged_at: null } },
      { id: id(32), driver_id: id(12), checked_in_at: timestamp(130), availability: 'on_trip', location_sharing: true, location_revision: 1,
        location: { latitude: 41.88, longitude: -87.63, accuracy_m: 25, observed_at: timestamp(2) } },
      { id: id(33), driver_id: id(13), checked_in_at: timestamp(80), availability: 'break', location_sharing: false, location_revision: 0, location: null,
        pickup: { trip_id: id(44), destination: 'Riverside Warehouse', requested_at: timestamp(8), acknowledged_at: null } },
    ],
    active_trips: [trip],
    recent_trips: [
      { ...trip, id: id(44), truck_id: id(23), driver_id: id(13), driver_name: 'Casey Brooks', origin: 'East depot', destination: 'Riverside Warehouse',
        started_at: timestamp(51), ended_at: timestamp(8), status: 'completed', odometer_start: null, odometer_end: null, start_notes: '' },
      { ...trip, id: id(43), truck_id: id(22), driver_id: driverId, driver_name: 'Alex Morgan',
        started_at: timestamp(60), ended_at: timestamp(16), status: 'completed', odometer_start: 82738, odometer_end: 82759, start_notes: '' },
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
export function resetBoard() { driverId = id(11); board = sampleData(); }
export function resetReliefBoard() {
  resetBoard();
  const shift = board.checkins.find(row => row.driver_id === driverId);
  Object.assign(shift, { availability: 'on_trip', pickup: null, relief_revision: 0, relief: null });
  board.active_trips.push({ id: id(80), truck_id: id(22), driver_id: driverId, driver_name: 'Alex Morgan',
    origin: 'North depot', destination: 'Oakland yard', started_at: timestamp(32), ended_at: null, status: 'active',
    odometer_start: 82738, odometer_end: null, start_notes: '', end_notes: '' });
}
// The three-role walkthrough starts with an acknowledged request. Keep the
// viewer separate from the driver's identity on the shared fictional board.
export function resetHandoffBoard() {
  resetReliefBoard();
  board.handoffs = [];
  const active = board.active_trips.find(row => row.id === id(80));
  board.recent_trips = board.recent_trips.filter(row =>
    row.truck_id !== active.truck_id || Date.parse(row.ended_at) <= Date.parse(active.started_at));
  Object.assign(board.checkins.find(row => row.driver_id === id(11)), {
    availability: 'break', relief_revision: 1,
    relief: { trip_id: id(80), requested_at: timestamp(8), acknowledged_at: timestamp(6) },
  });
  Object.assign(board.checkins.find(row => row.driver_id === id(13)), {
    availability: 'available', pickup: null, relief_revision: 0, relief: null,
  });
}
export function chooseViewer(role) { driverId = role === 'replacement' ? id(13) : id(11); }
export function handoffOperator() {
  return board.active_trips.find(row => row.truck_id === id(22))?.driver_name ?? 'Trip closed';
}
export function reliefProgress() {
  if (board.handoffs?.some(row => row.completed_at)) return 'complete';
  const offer = board.handoffs?.[0];
  if (offer) return offer.accepted_at ? 'together' : 'assigned';
  const shift = board.checkins.find(row => row.driver_id === id(11));
  if (!shift) return 'off';
  if (board.handoffs && shift.relief?.acknowledged_at) {
    return board.checkins.some(row => row.driver_id === id(13) && row.availability === 'available') ? 'choose' : 'unavailable';
  }
  if (shift.relief) return shift.relief.acknowledged_at ? 'seen' : 'waiting';
  if (!board.active_trips.some(row => row.driver_id === id(11))) return 'idle';
  return shift.relief_revision ? 'closed' : 'ready';
}
function forViewer(mode) {
  const data = structuredClone(board);
  data.viewer = { role: mode, driver_id: mode === 'driver' ? driverId : null };
  if (mode === 'driver') {
    data.drivers = data.drivers.filter(row => row.id === driverId);
    data.checkins = data.checkins.filter(row => row.driver_id === driverId);
    data.fuel_entries = data.fuel_entries.filter(row => row.driver_id === driverId);
    if (data.handoffs) data.handoffs = data.handoffs.filter(row =>
      row.from_driver_id === driverId || row.to_driver_id === driverId);
  }
  return data;
}

function simulateHandoff(next, command, newId) {
  if (command.action === 'assign_relief') {
    const original = next.checkins.find(row => row.id === command.checkin_id);
    const replacement = next.checkins.find(row => row.id === command.replacement_checkin_id);
    const trip = next.active_trips.find(row => row.id === command.trip_id);
    if (!original?.relief?.acknowledged_at || !trip || replacement?.availability !== 'available') return;
    original.relief_revision++;
    next.handoffs.unshift({ id: newId(), trip_id: trip.id, truck_id: trip.truck_id,
      from_driver_id: original.driver_id, to_driver_id: replacement.driver_id, from_name: trip.driver_name,
      to_name: next.drivers.find(row => row.id === replacement.driver_id).name,
      assigned_at: next.as_of, accepted_at: null, completed_at: null });
  }
  for (const offer of next.handoffs) {
    if (offer.completed_at || offer.id !== command.handoff_id) continue;
    if (command.action === 'accept_handoff' && command.parked_confirmed) offer.accepted_at ??= next.as_of;
    if (command.action === 'complete_handoff' && offer.accepted_at && command.parked_confirmed) {
      const original = next.checkins.find(row => row.driver_id === offer.from_driver_id);
      original.relief = null;
      original.relief_revision++;
      next.checkins.find(row => row.driver_id === offer.to_driver_id).availability = 'on_trip';
      Object.assign(next.active_trips.find(row => row.id === offer.trip_id),
        { driver_id: offer.to_driver_id, driver_name: offer.to_name });
      offer.completed_at = next.as_of;
    }
  }
  next.handoffs = next.handoffs.filter(row => row.completed_at || (
    !(row.id === command.handoff_id && ['withdraw_handoff', 'decline_handoff'].includes(command.action))
    && next.checkins.some(c => c.driver_id === row.from_driver_id && c.relief?.trip_id === row.trip_id)
    && next.checkins.some(c => c.driver_id === row.to_driver_id && c.availability === 'available')));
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
    next.active_trips.push({ id: newId(), truck_id: command.truck_id, driver_id: driverId,
      driver_name: next.drivers.find(row => row.id === driverId).name,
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
  if (next.handoffs) simulateHandoff(next, command, newId);
  return next;
}

export function useFleetOperations(mode, _fleetId, editing) {
  const [snapshot, setSnapshot] = useState(() => forViewer(mode));
  const [message, setMessage] = useState(null);
  const [dispatchOn, setDispatchOn] = useState(false);
  const current = useRef(snapshot); current.current = snapshot;
  const refreshSample = () => setSnapshot({ ...forViewer(mode), as_of: timestamp(0) });
  useEffect(() => {
    if (!dispatchOn || mode !== 'manager') return;
    const stop = () => { if (document.hidden) setDispatchOn(false); };
    document.addEventListener('visibilitychange', stop);
    const timer = editing ? null : setTimeout(refreshSample, 30_000);
    return () => {
      document.removeEventListener('visibilitychange', stop);
      clearTimeout(timer);
    };
  }, [dispatchOn, mode, editing, snapshot]);
  return {
    dispatchOn, checking: false,
    startDispatch() { if (mode === 'manager' && !editing) { setDispatchOn(true); refreshSample(); } },
    stopDispatch() { setDispatchOn(false); },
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
