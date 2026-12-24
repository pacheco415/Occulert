import type { ActiveSessionCheckpoint } from './sessionRecoveryModel';
import type { AppBuildInfo } from './appBuildInfo';
import { elapsedSessionSeconds } from './monitorPerformance.ts';
import { copyUnansweredAlertSnapshot } from './unansweredAlertPolicy.ts';

type Input = Omit<ActiveSessionCheckpoint, 'durationSec' | 'avgFatigue' | 'fatigueUnscored' | 'cameraHeadNodObservations' | 'appVersion' | 'appBuildNumber'> & {
  fatigueSum: number;
  fatigueSamples: number;
  buildInfo: AppBuildInfo;
};

/** Snapshot the existing local checkpoint fields without storage or policy. */
export function buildMonitorCheckpoint(input: Input): ActiveSessionCheckpoint {
  // Keep the v1 numeric fields readable by older builds. A camera sample
  // alone says nothing about whether the detector could score a face.
  const hasScore = Number.isSafeInteger(input.fatigueSamples) && input.fatigueSamples > 0
    && Number.isFinite(input.fatigueSum) && input.fatigueSum >= 0
    && input.fatigueSum <= input.fatigueSamples * 100
    && Number.isFinite(input.maxFatigue) && input.maxFatigue >= 0 && input.maxFatigue <= 100;
  return {
    sessionId: input.sessionId,
    startedAt: input.startedAt,
    checkpointedAt: input.checkpointedAt,
    durationSec: elapsedSessionSeconds(input.startedAt, input.checkpointedAt),
    alertCount: input.alertCount,
    avgFatigue: hasScore ? Math.round(input.fatigueSum / input.fatigueSamples) : 0,
    maxFatigue: hasScore ? input.maxFatigue : 0,
    ...(hasScore ? {} : { fatigueUnscored: true as const }),
    headNodObservations: input.headNodObservations,
    cameraHeadNodObservations: input.headNodObservations,
    headphoneHeadNodObservations: input.headphoneHeadNodObservations,
    headphoneMotionSamples: input.headphoneMotionSamples,
    headphoneMotionStatus: input.headphoneMotionStatus,
    monitorPerformance: input.monitorPerformance,
    sensorFusion: input.sensorFusion,
    ...(input.unansweredAlerts === undefined ? {} : { unansweredAlerts: copyUnansweredAlertSnapshot(input.unansweredAlerts) }),
    sensitivity: input.sensitivity,
    ...input.buildInfo,
  };
}
