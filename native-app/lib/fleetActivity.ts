import type { FleetFuelEntry, FleetOperationsSnapshot } from './fleetOperationsModel';
import { compareFleetTimes, stopKey } from './fleetPickupStops.ts';

const days = { rangeAll: 0, rangeDay: 1, rangeWeek: 7, rangeMonth: 30 } as const;
export type ActivityPeriod = keyof typeof days;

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
