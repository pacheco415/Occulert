export const ALERTNESS_CHECK_ENABLED = process.env.EXPO_PUBLIC_ALERTNESS_CHECK === '1';

// Proposed value from the Occulert AI safety roadmap, pending owner review.
const MINIMUM_HISTORY = 5;
// Proposed value from the Occulert AI safety roadmap, pending owner review.
const BASELINE_WINDOW = 10;
// Proposed value from the Occulert AI safety roadmap, pending owner review.
const SLOWER_PERCENT = 15;
// Proposed value from the Occulert AI safety roadmap, pending owner review.
const EXTRA_LAPSES = 3;

const MIN_RESPONSE_MS = 100;
const LAPSE_MS = 355;
export const HISTORY_LIMIT = 20;

export type AlertnessResult = {
  date: number;
  medianMs: number;
  lapses: number;
  falseStarts: number;
};

export type Comparison = { kind: 'learning'; remaining: number } | { kind: 'slower' | 'usual' };

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

export function validResult(value: unknown): value is AlertnessResult {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 4) return false;
  const { date, medianMs, lapses, falseStarts } = value as AlertnessResult;
  return Number.isSafeInteger(date) && date > 0
    && Number.isFinite(medianMs) && medianMs >= MIN_RESPONSE_MS && medianMs <= 180_000
    && Number.isSafeInteger(lapses) && lapses >= 0
    && Number.isSafeInteger(falseStarts) && falseStarts >= 0;
}

// Native event deltas are in milliseconds. A tap before a target is -1.
// Never infer a reaction time from a timeout or a check with no valid responses.
export function scoreAlertnessCheck(taps: readonly number[], date: number, unansweredMs = 0): AlertnessResult | null {
  // A driver who stopped responding must not get a usual result based on earlier taps.
  if (!Number.isFinite(unansweredMs) || unansweredMs < 0 || unansweredMs >= LAPSE_MS) return null;
  if (!Array.isArray(taps) || taps.some(ms => !Number.isFinite(ms) || ms < -1 || ms > 180_000)) return null;
  const responses = taps.filter(ms => ms >= MIN_RESPONSE_MS);
  if (!responses.length) return null;
  const result = {
    date, medianMs: median(responses),
    lapses: responses.filter(ms => ms >= LAPSE_MS).length,
    falseStarts: taps.length - responses.length,
  };
  return validResult(result) ? result : null;
}

// Newest first. The current check must never contribute to its own baseline.
export function compareAlertness(result: AlertnessResult, previous: readonly AlertnessResult[]): Comparison {
  const window = previous.slice(0, BASELINE_WINDOW);
  if (window.length < MINIMUM_HISTORY) {
    return { kind: 'learning', remaining: MINIMUM_HISTORY - window.length };
  }
  const usualTime = median(window.map(item => item.medianMs));
  const usualLapses = median(window.map(item => item.lapses));
  const slower = result.medianMs * 100 >= usualTime * (100 + SLOWER_PERCENT)
    || result.lapses >= usualLapses + EXTRA_LAPSES;
  return { kind: slower ? 'slower' : 'usual' };
}

type Route = { name: string };
export function isParkedStack(routes: readonly Route[], index: number): boolean {
  return index === routes.length - 1 && routes[index]?.name === 'alertness-check'
    && routes[index - 1]?.name === 'pre-drive' && !routes.some(route => route.name === 'monitor');
}
