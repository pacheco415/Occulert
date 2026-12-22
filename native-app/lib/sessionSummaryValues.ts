import { strings, formatString } from './strings.ts';
/** Format saved measurements without changing records or inventing missing values. */
export function formatSessionDuration(
  value: unknown,
  format: 'clock' | 'summary' | 'seconds' = 'clock',
): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
    return strings.history.common.notRecorded;
  }

  const seconds = Math.floor(value);
  if (format === 'seconds') return String(seconds);
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return format === 'summary'
    ? formatString(strings.history.presentation.durationSummary, { minutes, seconds: remainder })
    : `${minutes}:${String(remainder).padStart(2, '0')}`;
}

/** Both estimates use whole seconds, matching the displayed drive duration. */
export function formatTrackingCoverage(durationSec: unknown, trackingMs: unknown): string | null {
  if (typeof durationSec !== 'number' || !Number.isSafeInteger(durationSec) || durationSec <= 0
    || typeof trackingMs !== 'number' || !Number.isSafeInteger(trackingMs) || trackingMs < 0) return null;
  const tracked = Math.floor(trackingMs / 1_000);
  if (tracked > durationSec) return null;
  return formatString(strings.history.card.eyeTracking, {
    tracked: formatSessionDuration(tracked),
    gaps: formatSessionDuration(durationSec - tracked),
  });
}

export function formatSessionFatigue(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
    ? String(Math.round(value))
    : strings.history.common.notRecorded;
}


/** Choose the first usable saved/recovery date; never stringify invalid data. */
export function sessionSavedAt(savedAt: unknown, updatedAt?: unknown): string | null {
  for (const value of [savedAt, updatedAt]) {
    if (typeof value !== 'string' || !value.trim()) continue;
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
  return null;
}
