import type { SessionRecord } from './historyRecord';

export type RecapCounts = {
  drives: number;
  monitoredMinutes: number;
  longestMinutes: number;
  alerts: number;
  alertsPerHour: number;
  alertsByBlock: number[];
};

const WEEK_SECONDS = 7 * 24 * 60 * 60;
const rounded = (n: number) => Number(n.toFixed(2));

// Aggregate only sessions with known ownership and real local four-hour bins.
// A drive saved before rollout cannot supply those bins from its end time.
export function weeklyCounts(sessions: SessionRecord[], scope: string | null, now = Date.now()): RecapCounts | null {
  if (!scope || !Number.isFinite(now)) return null;
  const ids = new Set<string>();
  const alertsByBlock = [0, 0, 0, 0, 0, 0];
  let seconds = 0, longest = 0, alerts = 0;
  for (const session of sessions) {
    const { sessionId, durationSec, savedAt, alertCount, driverRecap } = session;
    if (!sessionId || ids.has(sessionId) || session.recoveredFromInterruption || driverRecap?.scope !== scope) continue;
    const ended = typeof savedAt === 'string' ? Date.parse(savedAt) : NaN;
    if (!Number.isFinite(ended) || ended > now || ended <= now - WEEK_SECONDS * 1000
      || typeof durationSec !== 'number' || !Number.isSafeInteger(durationSec) || durationSec <= 0 || durationSec > WEEK_SECONDS
      || typeof alertCount !== 'number' || !Number.isSafeInteger(alertCount) || alertCount < 0 || alertCount > durationSec) continue;
    const { blocks } = driverRecap;
    if (!Array.isArray(blocks) || blocks.length !== 6
      || !Array.from(blocks).every(value => Number.isSafeInteger(value) && value >= 0)
      || blocks.reduce((sum, n) => sum + n, 0) !== alertCount) continue;
    ids.add(sessionId);
    seconds += durationSec;
    longest = Math.max(longest, durationSec);
    alerts += alertCount;
    blocks.forEach((n, index) => { alertsByBlock[index] += n; });
  }
  if (ids.size < 2 || ids.size > 50 || seconds > WEEK_SECONDS) return null;
  const monitoredMinutes = rounded(seconds / 60);
  return { drives: ids.size, monitoredMinutes, longestMinutes: rounded(longest / 60),
    alerts, alertsPerHour: rounded(alerts * 60 / monitoredMinutes), alertsByBlock };
}
