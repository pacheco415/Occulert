import type { FleetOperationsSnapshot, FleetPickup } from './fleetOperationsModel';

interface PickupStop {
  destination: string;
  requests: { checkinId: string; name: string | null; pickup: FleetPickup; minutes: number | null }[];
  trips: { id: string; unit: string; driver: string | null; origin: string; destination: string; startedAt: string }[];
}

// Match the entire entered name. Preserve numbers, punctuation and accents
// so different branches and gates don't get grouped by a partial match.
export function stopKey(destination: string): string {
  return destination.trim().replace(/\s+/gu, ' ').normalize('NFC').toLowerCase();
}

// Fleet timestamps may carry six fractional digits. Keep the part Date.parse
// drops separate so we never need to represent an entire epoch in microseconds.
function microsWithinMillisecond(stamp: string): number {
  const digits = /\.\d{3}(\d{1,3})/.exec(stamp)?.[1];
  return digits ? Number(digits.padEnd(3, '0')) : 0;
}

/** Compare left against right plus an optional whole-millisecond interval. */
export function compareFleetTimes(left: string, right: string, intervalMs = 0): number {
  const delta = Date.parse(left) - Date.parse(right) - intervalMs;
  return delta === 0 ? microsWithinMillisecond(left) - microsWithinMillisecond(right) : delta;
}

export function pickupWaitMinutes(asOf: string, requestedAt: string): number | null {
  // Borrow a millisecond when the final fractional part is smaller.
  const borrow = microsWithinMillisecond(asOf) < microsWithinMillisecond(requestedAt) ? 1 : 0;
  const elapsed = Date.parse(asOf) - Date.parse(requestedAt) - borrow;
  return elapsed >= 0 ? Math.floor(elapsed / 60_000) : null;
}

/** Read-only dispatch view derived from one manager snapshot, never from GPS. */
export function managerPickupStops(data: FleetOperationsSnapshot): PickupStop[] {
  if (data.viewer.role !== 'manager') return [];
  const drivers = new Map(data.drivers.map(driver => [driver.id, driver]));
  const stops = new Map<string, PickupStop>();
  const waitingDrivers = new Set<string>();
  const deliveredTrips = new Set<string>();
  const waiting = data.checkins.filter(row => row.pickup).sort((a, b) =>
    compareFleetTimes(a.pickup!.requested_at, b.pickup!.requested_at));
  for (const row of waiting) {
    const pickup = row.pickup!;
    const key = stopKey(pickup.destination);
    let stop = stops.get(key);
    if (!stop) {
      stop = { destination: pickup.destination.trim(), requests: [], trips: [] };
      stops.set(key, stop);
    }
    stop.requests.push({ checkinId: row.id, name: drivers.get(row.driver_id)?.name ?? null,
      pickup, minutes: pickupWaitMinutes(data.as_of, pickup.requested_at) });
    waitingDrivers.add(row.driver_id);
    deliveredTrips.add(pickup.trip_id);
  }
  if (!stops.size) return [];

  const onTrip = new Set(data.checkins.filter(row => row.availability === 'on_trip').map(row => row.driver_id));
  const trucks = new Map(data.trucks.filter(truck => truck.active).map(truck => [truck.id, truck.unit_number]));
  for (const trip of data.active_trips) {
    const key = stopKey(trip.destination);
    const stop = stops.get(key);
    const unit = trucks.get(trip.truck_id);
    if (!key || !stop || !unit || trip.status !== 'active' || trip.ended_at !== null
      || !drivers.get(trip.driver_id)?.active || !onTrip.has(trip.driver_id)
      || waitingDrivers.has(trip.driver_id) || deliveredTrips.has(trip.id)) continue;
    stop.trips.push({ id: trip.id, unit, driver: trip.driver_name, origin: trip.origin,
      destination: trip.destination, startedAt: trip.started_at });
  }
  // Map insertion order puts the stop with the oldest request first. Each
  // active trip appears once, even when multiple people need the same pickup.
  return [...stops.values()];
}
