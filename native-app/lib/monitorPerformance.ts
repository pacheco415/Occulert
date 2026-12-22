import { createFrontCameraDiagnostics } from './frontCameraSwitch.ts';
import type { FrontCameraDiagnostics } from './frontCameraSwitch';
import type { FrontCameraIdentity } from './deviceCondition';
import { createCaptureLoadDiagnostics } from './captureLoadDiagnostics.ts';
import type { CaptureLoadSnapshot } from './captureLoadDiagnostics';
import type { CaptureLoadConfiguration } from './captureLoadPolicy';

export const MONITOR_UI_UPDATE_INTERVAL_MS = 250;

export function shouldRefreshMonitorMetrics({
  previousState,
  nextState,
  previousAlertLevel,
  nextAlertLevel,
  now,
  lastUpdatedAt,
}: {
  previousState: string;
  nextState: string;
  previousAlertLevel: string;
  nextAlertLevel: string;
  now: number;
  lastUpdatedAt: number;
}): boolean {
  return nextState !== previousState
    || nextAlertLevel !== previousAlertLevel
    || now - lastUpdatedAt >= MONITOR_UI_UPDATE_INTERVAL_MS;
}

export const MONITOR_PERFORMANCE_WINDOW_SIZE = 120;

export interface MonitorPerformanceSnapshot {
  samples: number;
  /** Local estimate derived from consecutive usable readings. Absent on older drives. */
  eyeTrackingMs?: number;
  endedWhenInactive?: true;
  uiUpdates: number;
  averageInferenceMs: number;
  p95InferenceMs: number;
  averageSampleIntervalMs: number;
  timeToFirstSampleMs: number | null;
  uiUpdatesPerSecond: number;
  cameraStalls: number;
  cameraRestarts: number;
  frontCamera?: FrontCameraDiagnostics;
  captureLoad?: CaptureLoadSnapshot;
  alertTiming: {
    alertsTriggered: number;
    phoneDispatches: number;
    averagePhoneDispatchMs: number;
    maxPhoneDispatchMs: number;
    watchResults: number;
    watchLiveAcknowledgements: number;
    averageWatchRoundTripMs: number;
    maxWatchRoundTripMs: number;
    watchQueuedFallbacks: number;
  };
}

export interface MonitorPerformanceTracker {
  recordSessionStart: (at: number) => void;
  recordSample: (at: number, inferenceMs: number) => void;
  recordEyeTracking: (at: number, usable: boolean) => void;
  recordUiUpdate: () => void;
  recordCameraStall: () => void;
  recordCameraRestart: () => void;
  recordFrontCamera: (identity: FrontCameraIdentity, at: number, baselineCleared?: boolean) => void;
  recordCaptureLoad: (configuration: CaptureLoadConfiguration | null, graceGranted?: boolean) => void;
  recordAlertDecision: (at: number) => void;
  recordPhoneDispatch: (decisionAt: number, dispatchedAt: number) => void;
  recordWatchDelivery: (
    decisionAt: number,
    outcome: { accepted: boolean; acknowledged: boolean; roundTripMs: number | null },
  ) => void;
  reset: () => void;
  snapshot: (at?: number) => MonitorPerformanceSnapshot;
}

function roundedAverage(values: number[]): number {
  if (values.length === 0) return 0;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10;
}

function percentile95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return Math.round(sorted[index] * 10) / 10;
}

function roundedRate(count: number, durationMs: number): number {
  if (durationMs <= 0) return 0;
  return Math.round((count / (durationMs / 1_000)) * 10) / 10;
}

export function elapsedSessionSeconds(startedAt: number | null, endedAt: number | null = null): number {
  if (startedAt === null) return 0;
  return Math.max(0, Math.floor(((endedAt ?? Date.now()) - startedAt) / 1_000));
}

export function formatSessionTime(seconds: number): string {
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export function createMonitorPerformanceTracker(
  windowSize = MONITOR_PERFORMANCE_WINDOW_SIZE,
): MonitorPerformanceTracker {
  const inferenceDurations: number[] = [];
  const frontCamera = createFrontCameraDiagnostics();
  const captureLoad = createCaptureLoadDiagnostics();
  const sampleIntervals: number[] = [];
  let samples = 0;
  let uiUpdates = 0;
  let cameraStalls = 0;
  let cameraRestarts = 0;
  let alertsTriggered = 0;
  let watchResults = 0;
  let watchLiveAcknowledgements = 0;
  let watchQueuedFallbacks = 0;
  const phoneDispatchDurations: number[] = [];
  const watchRoundTripDurations: number[] = [];
  let sessionStartedAt = 0;
  let firstSampleAt: number | null = null;
  let lastSampleAt = 0;
  let eyeTrackingMs: number | undefined;
  let priorEyeReadingAt: number | null = null;
  let priorEyeReadingUsable = false;

  const appendBounded = (values: number[], value: number) => {
    if (!Number.isFinite(value) || value < 0) return;
    values.push(value);
    if (values.length > windowSize) values.shift();
  };

  return {
    recordSessionStart(at) {
      if (!Number.isFinite(at) || at < 0) return;
      sessionStartedAt = at;
      eyeTrackingMs = 0;
      priorEyeReadingAt = null;
      priorEyeReadingUsable = false;
      firstSampleAt = null;
      frontCamera.reset(at);
      captureLoad.reset();
    },
    recordSample(at, inferenceMs) {
      samples += 1;
      if (firstSampleAt === null && Number.isFinite(at) && at >= sessionStartedAt) {
        firstSampleAt = at;
      }
      appendBounded(inferenceDurations, inferenceMs);
      if (lastSampleAt > 0) appendBounded(sampleIntervals, at - lastSampleAt);
      lastSampleAt = at;
    },
    recordEyeTracking(at, usable) {
      if (eyeTrackingMs === undefined) return;
      if (!Number.isSafeInteger(at) || at < (priorEyeReadingAt ?? sessionStartedAt)) {
        // A backwards clock could count overlapping intervals twice.
        eyeTrackingMs = undefined;
        return;
      }
      // Normal cadence is 100–200 ms. Never bridge a stall, tracking loss,
      // or a long gap between callbacks. Do not extrapolate to the stop time.
      if (usable && priorEyeReadingUsable && priorEyeReadingAt !== null) {
        const interval = at - priorEyeReadingAt;
        if (interval <= 500) eyeTrackingMs += interval;
      }
      priorEyeReadingAt = at;
      priorEyeReadingUsable = usable;
    },
    recordUiUpdate() {
      uiUpdates += 1;
    },
    recordCameraStall() {
      priorEyeReadingUsable = false;
      cameraStalls += 1;
    },
    recordCameraRestart() {
      priorEyeReadingUsable = false;
      cameraRestarts += 1;
    },
    recordFrontCamera(identity, at, baselineCleared = false) {
      frontCamera.record(identity, at, baselineCleared);
    },
    recordCaptureLoad(configuration, graceGranted = false) {
      captureLoad.record(configuration, graceGranted);
    },
    recordAlertDecision(at) {
      if (!Number.isFinite(at) || at < sessionStartedAt) return;
      alertsTriggered += 1;
    },
    recordPhoneDispatch(decisionAt, dispatchedAt) {
      if (
        !Number.isFinite(decisionAt)
        || !Number.isFinite(dispatchedAt)
        || decisionAt < sessionStartedAt
        || dispatchedAt < decisionAt
      ) return;
      appendBounded(phoneDispatchDurations, dispatchedAt - decisionAt);
    },
    recordWatchDelivery(decisionAt, outcome) {
      if (!Number.isFinite(decisionAt) || decisionAt < sessionStartedAt) return;
      watchResults += 1;
      if (outcome.acknowledged && outcome.roundTripMs !== null) {
        watchLiveAcknowledgements += 1;
        appendBounded(watchRoundTripDurations, outcome.roundTripMs);
      } else if (outcome.accepted) {
        watchQueuedFallbacks += 1;
      }
    },
    reset() {
      inferenceDurations.length = 0;
      sampleIntervals.length = 0;
      samples = 0;
      uiUpdates = 0;
      cameraStalls = 0;
      cameraRestarts = 0;
      alertsTriggered = 0;
      watchResults = 0;
      watchLiveAcknowledgements = 0;
      watchQueuedFallbacks = 0;
      phoneDispatchDurations.length = 0;
      watchRoundTripDurations.length = 0;
      sessionStartedAt = 0;
      firstSampleAt = null;
      lastSampleAt = 0;
      eyeTrackingMs = undefined;
      priorEyeReadingAt = null;
      priorEyeReadingUsable = false;
      frontCamera.reset();
      captureLoad.reset();
    },
    snapshot(at = lastSampleAt) {
      const durationMs = sessionStartedAt > 0 && at >= sessionStartedAt
        ? at - sessionStartedAt
        : 0;
      const frontCameraSnapshot = frontCamera.snapshot(at);
      const captureLoadSnapshot = captureLoad.snapshot();
      return {
        samples,
        ...(eyeTrackingMs !== undefined && at >= (priorEyeReadingAt ?? sessionStartedAt)
          ? { eyeTrackingMs } : {}),
        uiUpdates,
        averageInferenceMs: roundedAverage(inferenceDurations),
        p95InferenceMs: percentile95(inferenceDurations),
        averageSampleIntervalMs: roundedAverage(sampleIntervals),
        timeToFirstSampleMs: firstSampleAt === null || sessionStartedAt <= 0
          ? null
          : Math.round((firstSampleAt - sessionStartedAt) * 10) / 10,
        uiUpdatesPerSecond: roundedRate(uiUpdates, durationMs),
        cameraStalls,
        cameraRestarts,
        ...(frontCameraSnapshot ? { frontCamera: frontCameraSnapshot } : {}),
        ...(captureLoadSnapshot ? { captureLoad: captureLoadSnapshot } : {}),
        alertTiming: {
          alertsTriggered,
          phoneDispatches: phoneDispatchDurations.length,
          averagePhoneDispatchMs: roundedAverage(phoneDispatchDurations),
          maxPhoneDispatchMs: phoneDispatchDurations.length
            ? Math.max(...phoneDispatchDurations)
            : 0,
          watchResults,
          watchLiveAcknowledgements,
          averageWatchRoundTripMs: roundedAverage(watchRoundTripDurations),
          maxWatchRoundTripMs: watchRoundTripDurations.length
            ? Math.max(...watchRoundTripDurations)
            : 0,
          watchQueuedFallbacks,
        },
      };
    },
  };
}
