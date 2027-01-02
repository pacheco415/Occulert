import { roadEligible, type CameraDirection } from './cameraDirection.ts';
import { normalizeFrontCameraIdentity } from './frontCameraIdentity.ts';
import { deriveRoadStreamLoadPolicy, type RoadStreamPressureLevel } from './captureLoadPolicy.ts';
import type { DeviceThermalState } from './cameraResilience.ts';
import type { CameraSetupSample } from './cameraSetup.ts';

export type LabReading = {
  owner: string;
  active: boolean;
  sequence: number;
  end: string;
  road: string;
  drivers: number;
  withFace: number;
  withBothEyes: number;
  overlapped: boolean;
  rearFrames: number;
  after: number;
  ageMs: number;
  inferenceMs: number;
  gapMs: number;
  elapsedMs: number;
  sample?: CameraSetupSample & { ageMs: number; inferenceMs: number };
  front?: string;
  rear?: string;
  identity?: unknown;
  thermalState?: DeviceThermalState;
  pressureLevel?: RoadStreamPressureLevel;
};

// Transport evidence only. A valid no-face result is still a completed
// inference. Show face and eye coverage separately from camera delivery.
export function completedLabRun(value: LabReading): boolean {
  return value.active === false && value.end === 'finished' && value.road === 'planned'
    && value.overlapped === true
    && [value.drivers, value.rearFrames, value.after, value.withFace, value.withBothEyes]
      .every(n => Number.isSafeInteger(n) && n >= 0)
    && value.withBothEyes <= value.withFace && value.withFace <= value.drivers
    && value.rearFrames >= 2 && value.after > 0 && value.drivers >= value.after + 2
    && Number.isFinite(value.ageMs) && value.ageMs >= 0 && value.ageMs <= 500
    && Number.isFinite(value.inferenceMs) && value.inferenceMs >= 0 && value.inferenceMs <= value.ageMs
    && Number.isFinite(value.gapMs) && value.gapMs > 0 && value.gapMs <= 500
    && Number.isFinite(value.elapsedMs) && value.elapsedMs >= 5000
    // N driver samples leave N+1 intervals including startup and shutdown.
    && (value.drivers + 1) * value.gapMs + 0.001 >= value.elapsedMs;
}

export interface LabBridge {
  startCameraLab(owner: string, sequence: number, reduced: boolean): Promise<boolean>;
  readCameraLab(owner: string): Promise<LabReading>;
  decideCameraLab(owner: string, permit: boolean): Promise<void>;
  stopCameraLab(owner: string): Promise<void>;
}

let serial = 0;
export function createLabRun(bridge: LabBridge, map: CameraDirection, current: () => CameraDirection | null) {
  const owner = 'lab-' + Date.now().toString(36) + '-' + ++serial + '-' + Math.random().toString(36).slice(2);
  let live = true;
  let decided = false;
  let latched = false;
  const changed = () => {
    const latest = current();
    return latest?.state !== 'available' || map.observationId !== latest.observationId
      || map.sequence !== latest.sequence || map.revision !== latest.revision;
  };
  const stop = () => {
    live = false;
    void bridge.stopCameraLab(owner).catch(() => {});
  };
  async function invalidateRoad() {
    if (!live || latched) return;
    latched = true;
    await bridge.decideCameraLab(owner, false);
  }
  return {
    stop, invalidateRoad,
    async start(reduced: boolean) {
      if (!live || changed() || map.state !== 'available') return false;
      const ok = await bridge.startCameraLab(owner, map.sequence, reduced);
      if (!live) { stop(); return false; }
      if (changed()) await invalidateRoad();
      return live && ok;
    },
    async read(): Promise<LabReading | null> {
      if (!live) return null;
      const result = await bridge.readCameraLab(owner);
      if (!live || result?.owner !== owner || result.sequence !== map.sequence) return null;
      if (!result.active) {
        live = false;
        return result.road === 'planned' && (latched || changed())
          ? { ...result, end: 'direction', road: 'direction' } : result;
      }
      if (changed()) await invalidateRoad();
      if (!latched && !decided && result.road === 'waiting' && result.drivers > 0) {
        decided = true;
        const policy = deriveRoadStreamLoadPolicy({
          evaluationRequested: true,
          thermalState: result.thermalState ?? 'unknown',
          pressureLevel: result.pressureLevel ?? 'unknown',
          fallbackLatched: latched,
        });
        const permit = policy.mode === 'evaluation' && !!result.front && !!result.rear
          && roadEligible(map, normalizeFrontCameraIdentity(result.identity, result.front), current(), result.rear);
        if (!permit) await invalidateRoad();
        else await bridge.decideCameraLab(owner, true);
      }
      return live ? result : null;
    },
  };
}
