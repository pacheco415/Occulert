// Pre-drive fatigue forecast. Pure, on-device and switched off by default.
// Every threshold below is a proposed value from the Occulert AI safety
// roadmap and stays a named constant until the owner confirms it.

export const FATIGUE_FORECAST_ENABLED = process.env.EXPO_PUBLIC_FATIGUE_FORECAST === '1';

/** Proposed value from the Occulert AI safety roadmap: under this much sleep is High risk. */
export const FORECAST_SHORT_SLEEP_MINUTES = 5 * 60;
/** Proposed value from the Occulert AI safety roadmap: under this much sleep is at least Elevated risk. */
export const FORECAST_REDUCED_SLEEP_MINUTES = 7 * 60;
/** Proposed value from the Occulert AI safety roadmap: night starts from 00:00 through 05:59 local time. */
export const FORECAST_NIGHT_START_HOUR = 0;
export const FORECAST_NIGHT_END_HOUR = 6;
/** Proposed value from the Occulert AI safety roadmap: afternoon starts from 14:00 through 17:59 local time. */
export const FORECAST_AFTERNOON_START_HOUR = 14;
export const FORECAST_AFTERNOON_END_HOUR = 18;
/** Proposed value from the Occulert AI safety roadmap: trips this long or longer count as long. */
export const FORECAST_LONG_TRIP_MINUTES = 120;
/** Proposed value from the Occulert AI safety roadmap: suggested longest stretch between breaks on long trips. */
export const FORECAST_BREAK_EVERY_MINUTES = 120;

export type FatigueForecastLevel = 'low' | 'elevated' | 'high';
export type FatigueForecastReason = 'short_sleep' | 'night_start' | 'reduced_sleep' | 'long_trip' | 'afternoon_start';

export type FatigueForecastInput = {
  /** Minutes asleep in the past 24 hours, or null when unknown. Unknown never counts as enough sleep. */
  sleepMinutes24h: number | null;
  /** When the drive starts. Read in the phone's local time. */
  startAt: Date;
  /** Planned drive length in minutes, or null when the driver has not chosen one. */
  plannedDriveMinutes: number | null;
};

export type FatigueForecast = {
  level: FatigueForecastLevel;
  /** Strongest reason first. Empty only when the level is low. */
  reasons: FatigueForecastReason[];
  breakEveryMinutes: number | null;
  sleepKnown: boolean;
};

// Order decides which single reason the card shows first.
const REASON_ORDER: readonly FatigueForecastReason[] = ['short_sleep', 'night_start', 'reduced_sleep', 'long_trip', 'afternoon_start'];

function knownMinutes(value: number | null): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function forecastFatigue({ sleepMinutes24h, startAt, plannedDriveMinutes }: FatigueForecastInput): FatigueForecast {
  const sleep = knownMinutes(sleepMinutes24h);
  const trip = knownMinutes(plannedDriveMinutes);
  const hour = startAt instanceof Date && Number.isFinite(startAt.getTime()) ? startAt.getHours() : null;
  const night = hour !== null && hour >= FORECAST_NIGHT_START_HOUR && hour < FORECAST_NIGHT_END_HOUR;
  const afternoon = hour !== null && hour >= FORECAST_AFTERNOON_START_HOUR && hour < FORECAST_AFTERNOON_END_HOUR;
  const shortSleep = sleep !== null && sleep < FORECAST_SHORT_SLEEP_MINUTES;
  const reducedSleep = sleep !== null && !shortSleep && sleep < FORECAST_REDUCED_SLEEP_MINUTES;
  const longTrip = trip !== null && trip >= FORECAST_LONG_TRIP_MINUTES;

  const present = new Set<FatigueForecastReason>();
  if (shortSleep) present.add('short_sleep');
  if (night) present.add('night_start');
  if (reducedSleep) present.add('reduced_sleep');
  if (longTrip) present.add('long_trip');
  if (afternoon) present.add('afternoon_start');

  const high = shortSleep || (night && (reducedSleep || longTrip));
  const level: FatigueForecastLevel = high ? 'high' : present.size > 0 ? 'elevated' : 'low';
  return {
    level,
    reasons: REASON_ORDER.filter(reason => present.has(reason)),
    breakEveryMinutes: longTrip ? FORECAST_BREAK_EVERY_MINUTES : null,
    sleepKnown: sleep !== null,
  };
}

/** Trip lengths the driver picks from, mapped to a representative length in minutes. */
export const FORECAST_TRIP_CHOICES = [
  { id: 'under1h', minutes: 45 },
  { id: '1to2h', minutes: 90 },
  { id: '2to4h', minutes: 180 },
  { id: 'over4h', minutes: 300 },
] as const;

/** Hours-slept choices when Apple Health has no sleep data. Kept in memory for one drive only. */
export const FORECAST_SLEEP_CHOICES = [
  { id: 'under5h', minutes: 4 * 60 },
  { id: '5to7h', minutes: 6 * 60 },
  { id: '7plus', minutes: 8 * 60 },
] as const;
