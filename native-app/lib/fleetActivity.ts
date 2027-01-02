import type { FleetFuelEntry, FleetOperationsSnapshot } from './fleetOperationsModel';
import { compareFleetTimes, stopKey } from './fleetPickupStops.ts';

const days = { rangeAll: 0, rangeDay: 1, rangeWeek: 7, rangeMonth: 30 } as const;
export type ActivityPeriod = keyof typeof days;

/** Keep the overview, People and the replacement picker on the same board. */
export function managerRoster(data: FleetOperationsSnapshot) {
  if (data.viewer.role !== 'manager') return [];
  const shifts = new Map(data.checkins.map(row => [row.driver_id, row]));
  const trips = new Map(data.active_trips.map(row => [row.driver_id, row]));
  const units = new Map(data.trucks.map(row => [row.id, row.unit_number]));
  const assigned = new Set((data.handoffs ?? []).filter(row => !row.completed_at).map(row => row.to_driver_id));
  return data.drivers.map(driver => {
    const checkin = shifts.get(driver.id);
    const trip = trips.get(driver.id);
    const unit = trip && units.get(trip.truck_id);
    const available = driver.active && checkin?.availability === 'available'
      && !checkin.pickup && !checkin.relief && !trip && !assigned.has(driver.id);
    return { driver, checkin, trip, unit, available };
  });
}

/** Match only the roster name and current unit. Never search locations or trip history. */
export function rosterGroups(rows: ReturnType<typeof managerRoster>, search: string) {
  const query = stopKey(search);
  const allDrivers = query ? rows.filter(({ driver, unit }) =>
    stopKey(driver.name ?? '').includes(query) || stopKey(unit ?? '').includes(query)) : rows;
  return {
    allDrivers,
    checkedIn: allDrivers.filter(row => row.checkin),
    available: allDrivers.filter(row => row.available),
  };
}

function fuelTotals(rows: FleetFuelEntry[]) {
  const totals = { gallons: 0, liters: 0, withAmount: 0, cost: 0, withCost: 0 };
  for (const row of rows) {
    if (row.quantity !== null) {
      totals[row.unit] += row.quantity;
      totals.withAmount++;
    }
    if (row.total_cost !== null) {
      // Match the cents shown on each individual entry, including a recorded zero.
      totals.cost += Number(row.total_cost.toFixed(2));
      totals.withCost++;
    }
  }
  return totals;
}

/** Rolling windows end at the board timestamp, independent of phone clock changes. */
export function fleetActivity(data: FleetOperationsSnapshot, search: string, period: ActivityPeriod) {
  const query = search.trim().toLowerCase();
  const units = new Map(data.trucks.map(row => [row.id, row.unit_number]));
  const matches = (row: { truck_id: string }) => !query || units.get(row.truck_id)?.toLowerCase().includes(query);
  const windowMs = days[period] * 86_400_000;
  const inRange = (stamp: string) => {
    if (period === 'rangeAll') return true;
    return compareFleetTimes(data.as_of, stamp) >= 0 && compareFleetTimes(data.as_of, stamp, windowMs) <= 0;
  };
  const history = (data.handoffs ?? []).filter(row => row.completed_at && matches(row) && inRange(row.completed_at));
  const trips = [...data.active_trips, ...data.recent_trips].filter(row => matches(row) && (!row.ended_at || inRange(row.ended_at)));
  const fuel = data.fuel_entries.filter(row => matches(row) && inRange(row.recorded_at));
  const totals = data.viewer.role === 'manager' && (trips.length || fuel.length) ? {
    arrivals: trips.filter(row => row.status === 'completed').length, ...fuelTotals(fuel),
  } : null;
  return { query, units, history, trips, fuel, totals };
}

/** Use only completed routes already visible on this board. No saved location history. */
export function recentFleetStops(data: FleetOperationsSnapshot): string[] {
  const stops = new Map<string, string>();
  for (const trip of data.recent_trips) {
    if (trip.status !== 'completed') continue;
    for (const name of [trip.destination, trip.origin]) {
      const key = stopKey(name);
      if (!stops.has(key)) stops.set(key, name.trim());
      if (stops.size === 4) return [...stops.values()];
    }
  }
  return [...stops.values()];
}
