import { Platform } from 'react-native';
import type { AlertLevel } from './alertPolicy';
import {
  createWatchMonitoringMessage,
  type WatchMonitoringPayload,
} from './watchMessages';

export type { WatchMonitoringPayload, WatchMonitoringState } from './watchMessages';

/**
 * Payload sent to the Apple Watch companion on each alert.
 */
export interface WatchAlertPayload {
  level: AlertLevel;
  perclos: number;
  at: number;
}

// react-native-watch-connectivity is an optional native dependency. It only
// exists in a development / TestFlight build that includes a watchOS target.
// We load it defensively so the JS bundle still runs in Expo Go and on Android.
type WatchModule = {
  sendMessage: (message: Record<string, unknown>, reply?: (r: unknown) => void, err?: (e: unknown) => void) => void;
  updateApplicationContext: (context: Record<string, unknown>) => void;
  getIsPaired?: () => Promise<boolean>;
  getIsWatchAppInstalled?: () => Promise<boolean>;
  getReachability?: () => Promise<boolean>;
};

export interface WatchStatus {
  moduleAvailable: boolean;
  paired: boolean;
  appInstalled: boolean;
  reachable: boolean;
}

export interface WatchDeliveryResult {
  accepted: boolean;
  reachable: boolean;
  acknowledged: boolean;
  roundTripMs: number | null;
}

let watch: WatchModule | null = null;
let triedLoad = false;
let watchModuleLoadedAt = 0;
const WATCH_STATUS_CACHE_MS = 5_000;
let cachedWatchStatus: { value: WatchStatus; checkedAt: number } | null = null;
let watchStatusRevision = 0;
// Reading connection flags (e.g. in Settings) must not supersede a send.
let monitoringSendRevision = 0;
let alertContextRevision = 0;
const WATCH_STATUS_TIMEOUT_MS = 1_500;
const WATCH_LIVE_ACK_TIMEOUT_MS = 1_500;
const WATCH_ACTIVATION_SETTLE_MS = 500;

function loadWatchModule(): WatchModule | null {
  if (triedLoad) return watch;
  triedLoad = true;
  if (Platform.OS !== 'ios') return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    watch = require('react-native-watch-connectivity') as WatchModule;
    watchModuleLoadedAt = Date.now();
  } catch {
    // Module not linked (Expo Go or no watchOS companion yet) - no-op.
    watch = null;
  }
  return watch;
}

/**
 * Mirror an alert to a paired Apple Watch.
 *
 * Uses updateApplicationContext (delivered even if the watch app is not in the
 * foreground) plus a live sendMessage best-effort. Silently no-ops when no
 * Watch connectivity module or companion app is available.
 */
export async function sendAlertToWatch(payload: WatchAlertPayload): Promise<WatchDeliveryResult> {
  const mod = loadWatchModule();
  if (!mod) {
    return { accepted: false, reachable: false, acknowledged: false, roundTripMs: null };
  }
  const message = {
    type: 'occulert-alert',
    level: payload.level,
    perclos: Math.round(payload.perclos * 100) / 100,
    at: payload.at,
  };
  let accepted = false;
  // Save only the latest fallback before any asynchronous reachability query.
  // transferUserInfo is intentionally avoided: its native error callback can
  // receive a missing payload and terminate the iPhone app.
  try {
    // Latest-state channel: survives app being backgrounded on the watch.
    mod.updateApplicationContext(message);
    alertContextRevision += 1;
    accepted = true;
  } catch {
    // ignore
  }

  // Attempt the live channel immediately. Waiting for three native status
  // queries before sendMessage added avoidable latency to the wrist path.
  const liveStartedAt = Date.now();
  const liveAcknowledgement = new Promise<{ acknowledged: boolean; roundTripMs: number | null }>((resolve) => {
    let settled = false;
    const settle = (acknowledged: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve({
        acknowledged,
        roundTripMs: acknowledged ? Math.max(0, Date.now() - liveStartedAt) : null,
      });
    };
    const timeout = setTimeout(() => settle(false), WATCH_LIVE_ACK_TIMEOUT_MS);
    try {
      mod.sendMessage(
        message,
        // AlertReceiver confirms receipt explicitly. A callback alone doesn't
        // establish delivery, and even a receipt can't confirm a wrist tap.
        reply => settle(
          typeof reply === 'object' && reply !== null &&
          'received' in reply && reply.received === true,
        ),
        () => settle(false),
      );
    } catch {
      settle(false);
    }
  });

  const [status, live] = await Promise.all([
    getWatchStatus(),
    liveAcknowledgement,
  ]);
  const available = status.paired && status.appInstalled;
  return {
    // A live reply confirms the companion received this message even when
    // separately queried activation flags are still false or unavailable.
    accepted: live.acknowledged || (available && accepted),
    reachable: live.acknowledged || status.reachable,
    acknowledged: live.acknowledged,
    roundTripMs: live.roundTripMs,
  };
}

/**
 * Mirror the latest monitoring state to the Watch companion.
 *
 * Status is intentionally latest-state only: it uses application context plus
 * a live message when reachable and never queues every one-second update.
 */
export async function sendMonitoringStatusToWatch(
  payload: WatchMonitoringPayload,
): Promise<WatchDeliveryResult> {
  const mod = loadWatchModule();
  if (!mod) {
    return { accepted: false, reachable: false, acknowledged: false, roundTripMs: null };
  }
  // Live metrics are informational and frequent, so briefly reuse the paired /
  // installed / reachable snapshot. Reserve the send before awaiting it so a
  // slow heartbeat cannot follow a stop, even when the stop's lookup fails.
  const sendRevision = ++monitoringSendRevision;
  const alertRevision = alertContextRevision;
  const status = await getWatchStatus(WATCH_STATUS_CACHE_MS);
  if (sendRevision !== monitoringSendRevision || !status.paired || !status.appInstalled) {
    return { accepted: false, reachable: false, acknowledged: false, roundTripMs: null };
  }

  const message: Record<string, unknown> = {
    ...createWatchMonitoringMessage(payload),
  };
  let accepted = false;
  // Alerts and status share one fallback slot. Preserve an alert saved
  // during the lookup without withholding live status from a reachable Watch.
  if (alertRevision === alertContextRevision) {
    try {
      mod.updateApplicationContext(message);
      accepted = true;
    } catch {
      // The live channel below can still succeed.
    }
  }
  if (status.reachable) {
    try {
      mod.sendMessage(message);
      accepted = true;
    } catch {
      // ignore
    }
  }
  return {
    accepted,
    reachable: status.reachable,
    acknowledged: false,
    roundTripMs: null,
  };
}

/**
 * Whether a paired Apple Watch with the Occulert companion installed is
 * available. Pairing alone is not enough to promise wrist alerts.
 */
export async function getWatchStatus(maxAgeMs = 0): Promise<WatchStatus> {
  const mod = loadWatchModule();
  if (!mod) {
    return { moduleAvailable: false, paired: false, appInstalled: false, reachable: false };
  }
  const now = Date.now();
  if (
    maxAgeMs > 0 &&
    cachedWatchStatus &&
    now >= cachedWatchStatus.checkedAt &&
    now - cachedWatchStatus.checkedAt < maxAgeMs
  ) {
    return cachedWatchStatus.value;
  }
  const revision = ++watchStatusRevision;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let value: WatchStatus;
  try {
    // WCSession activates when the native module loads. Immediate reads can
    // briefly report false for an already working companion, so allow one
    // bounded settle before publishing the parked-device snapshot.
    const settleRemaining = Math.min(
      WATCH_ACTIVATION_SETTLE_MS,
      WATCH_ACTIVATION_SETTLE_MS - (now - watchModuleLoadedAt),
    );
    if (settleRemaining > 0) {
      await new Promise<void>(resolve => setTimeout(resolve, settleRemaining));
    }
    const [paired, appInstalled, reachable] = await Promise.race([
      Promise.all([
        mod.getIsPaired?.() ?? Promise.resolve(false),
        mod.getIsWatchAppInstalled?.() ?? Promise.resolve(false),
        mod.getReachability?.() ?? Promise.resolve(false),
      ]),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('Watch connection check timed out.')), WATCH_STATUS_TIMEOUT_MS);
      }),
    ]);
    // Reachability is stronger live evidence: a reachable companion is both
    // paired and installed even if those activation flags arrive a beat later.
    value = {
      moduleAvailable: true,
      paired: paired || reachable,
      appInstalled: appInstalled || reachable,
      reachable,
    };
  } catch {
    value = { moduleAvailable: true, paired: false, appInstalled: false, reachable: false };
  } finally {
    clearTimeout(timeout);
  }
  // Cache only the newest check. A delayed bridge reply cannot replace a
  // recovered connection; Promise.race also consumes results after timeout.
  if (revision === watchStatusRevision) {
    cachedWatchStatus = { value, checkedAt: Date.now() };
  }
  return value;
}

export async function isWatchAvailable(): Promise<boolean> {
  const status = await getWatchStatus();
  return status.paired && status.appInstalled;
}
