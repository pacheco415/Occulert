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
  rearFrames: number;
  after: number;
  ageMs: number;
  inferenceMs: number;
  gapMs: number;
  sample?: CameraSetupSample & { ageMs: number; inferenceMs: number };
  front?: string;
  rear?: string;
  identity?: unknown;
  thermalState?: DeviceThermalState;
  pressureLevel?: RoadStreamPressureLevel;
};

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
      if (!result.active) { live = false; return result; }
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
