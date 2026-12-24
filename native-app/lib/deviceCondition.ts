import { requireOptionalNativeModule } from 'expo-modules-core';
import type { DeviceThermalState } from './cameraResilience';
import {
  createFrontCameraObservation, normalizeFrontCameraIdentity, normalizeFrontPhysicalCameras,
  unknownFrontCameraIdentity,
} from './frontCameraIdentity';
import type { FrontCameraIdentity, FrontCameraNativeModule, FrontPhysicalCamera } from './frontCameraIdentity';
import { createCameraInterruptionObservation, readCameraInterruption } from './cameraInterruptions';
import type { CameraInterruptionNativeModule, CameraInterruptionState } from './cameraInterruptions';
export { MULTITASKING_CAMERA_MESSAGE } from './cameraInterruptions';
export type { CameraInterruptionState, CameraInterruptionReason, CameraInterruptionObservation } from './cameraInterruptions';
export type { FrontCameraIdentity, FrontCameraKind, FrontPhysicalCamera, FrontCameraObservation } from './frontCameraIdentity';

export interface DeviceCondition {
  thermalState: DeviceThermalState;
  lowPowerMode: boolean;
  multiCamSupported: boolean | null;
  frontBackMultiCamSupported: boolean | null;
}

export type MultiCamProbeState =
  | 'notAvailable'
  | 'permissionRequired'
  | 'unsupported'
  | 'configurationFailed'
  | 'withinBudget'
  | 'overBudget';

export interface MultiCamConfigurationProbe {
  state: MultiCamProbeState;
  hardwareCost: number | null;
  systemPressureCost: number | null;
  frontDeviceType: string | null;
  backDeviceType: string | null;
}

export type MultiCamStabilityState =
  | 'notAvailable'
  | 'permissionRequired'
  | 'unsupported'
  | 'configurationFailed'
  | 'overBudget'
  | 'sessionFailed'
  | 'driverStreamFailed'
  | 'driverOnlyFallback'
  | 'passed';

export interface MultiCamStabilityResult {
  state: MultiCamStabilityState;
  elapsedMs: number;
  frontFrames: number;
  roadFrames: number;
  frontMaxSilenceMs: number | null;
  frontEndSilenceMs: number | null;
  hardwareCost: number | null;
  configuredPressureCost: number | null;
  maxPressureLevel: string;
  thermalState: DeviceThermalState;
  roadStreamStayedEnabled: boolean;
}

interface DeviceConditionNativeModule extends FrontCameraNativeModule, CameraInterruptionNativeModule {
  addListener?(event: 'frontCameraChanged' | 'cameraInterrupted', listener: (value: unknown) => void): { remove(): void };
  getCondition(): Promise<DeviceCondition>;
  probeMultiCamConfiguration(): Promise<MultiCamConfigurationProbe>;
  runMultiCamStabilityTest(durationMs: number): Promise<MultiCamStabilityResult>;
}

const UNKNOWN_MULTI_CAM_PROBE: MultiCamConfigurationProbe = {
  state: 'notAvailable',
  hardwareCost: null,
  systemPressureCost: null,
  frontDeviceType: null,
  backDeviceType: null,
};

const UNKNOWN_STABILITY_RESULT: MultiCamStabilityResult = {
  state: 'notAvailable',
  elapsedMs: 0,
  frontFrames: 0,
  roadFrames: 0,
  frontMaxSilenceMs: null,
  frontEndSilenceMs: null,
  hardwareCost: null,
  configuredPressureCost: null,
  maxPressureLevel: 'unknown',
  thermalState: 'unknown',
  roadStreamStayedEnabled: false,
};

const nativeModule = requireOptionalNativeModule<DeviceConditionNativeModule>(
  'OcculertDeviceCondition',
);

export function getCameraInterruptionState(deviceId: string): Promise<CameraInterruptionState> {
  return readCameraInterruption(nativeModule, deviceId);
}

export function observeCameraInterruptions(deviceId: string, listener: (state: CameraInterruptionState) => void) {
  return createCameraInterruptionObservation(nativeModule, deviceId, listener);
}

/** A fresh, unconfigured session reports device/entitlement support without starting a camera. */
export async function isMultitaskingCameraAccessSupported(): Promise<boolean | null> {
  try {
    const result = await nativeModule?.isMultitaskingCameraAccessSupported?.();
    return typeof result === 'boolean' ? result : null;
  } catch { return null; }
}

const UNKNOWN_CONDITION: DeviceCondition = {
  thermalState: 'unknown',
  lowPowerMode: false,
  multiCamSupported: null,
  frontBackMultiCamSupported: null,
};

export async function getFrontCameraIdentity(deviceId: string): Promise<FrontCameraIdentity> {
  if (!nativeModule?.getFrontCameraIdentity) return unknownFrontCameraIdentity();
  try { return normalizeFrontCameraIdentity(await nativeModule.getFrontCameraIdentity(deviceId), deviceId); }
  catch { return unknownFrontCameraIdentity(); }
}

export async function getFrontPhysicalCameras(): Promise<FrontPhysicalCamera[]> {
  if (!nativeModule?.getFrontPhysicalCameras) return [];
  try { return normalizeFrontPhysicalCameras(await nativeModule.getFrontPhysicalCameras()); }
  catch { return []; }
}

export function observeFrontCameraIdentity(deviceId: string, listener: (identity: FrontCameraIdentity) => void) {
  return createFrontCameraObservation(nativeModule, deviceId, listener);
}

export async function getDeviceCondition(): Promise<DeviceCondition> {
  if (!nativeModule) return UNKNOWN_CONDITION;
  try {
    const condition = await nativeModule.getCondition();
    return {
      ...condition,
      multiCamSupported: typeof condition.multiCamSupported === 'boolean'
        ? condition.multiCamSupported
        : null,
      frontBackMultiCamSupported: typeof condition.frontBackMultiCamSupported === 'boolean'
        ? condition.frontBackMultiCamSupported
        : null,
    };
  } catch {
    return UNKNOWN_CONDITION;
  }
}

export async function probeMultiCamConfiguration(): Promise<MultiCamConfigurationProbe> {
  if (!nativeModule) return UNKNOWN_MULTI_CAM_PROBE;
  try {
    const probe = await nativeModule.probeMultiCamConfiguration();
    const validStates: MultiCamProbeState[] = [
      'permissionRequired', 'unsupported', 'configurationFailed', 'withinBudget', 'overBudget',
    ];
    return {
      state: validStates.includes(probe.state) ? probe.state : 'configurationFailed',
      hardwareCost: typeof probe.hardwareCost === 'number' && Number.isFinite(probe.hardwareCost)
        ? probe.hardwareCost
        : null,
      systemPressureCost: typeof probe.systemPressureCost === 'number' && Number.isFinite(probe.systemPressureCost)
        ? probe.systemPressureCost
        : null,
      frontDeviceType: typeof probe.frontDeviceType === 'string' ? probe.frontDeviceType : null,
      backDeviceType: typeof probe.backDeviceType === 'string' ? probe.backDeviceType : null,
    };
  } catch {
    return { ...UNKNOWN_MULTI_CAM_PROBE, state: 'configurationFailed' };
  }
}

export async function runMultiCamStabilityTest(
  durationMs = 5_000,
): Promise<MultiCamStabilityResult> {
  if (!nativeModule) return UNKNOWN_STABILITY_RESULT;
  try {
    const result = await nativeModule.runMultiCamStabilityTest(durationMs);
    const validStates: MultiCamStabilityState[] = [
      'permissionRequired', 'unsupported', 'configurationFailed', 'overBudget',
      'sessionFailed', 'driverStreamFailed', 'driverOnlyFallback', 'passed',
    ];
    const validThermalStates: DeviceThermalState[] = [
      'nominal', 'fair', 'serious', 'critical', 'unknown',
    ];
    const finiteNumber = (value: unknown, fallback: number) => (
      typeof value === 'number' && Number.isFinite(value) ? value : fallback
    );
    const nullableNumber = (value: unknown) => (
      typeof value === 'number' && Number.isFinite(value) ? value : null
    );
    // Older binaries have no timing evidence. Reject inconsistent pairs together.
    const validGaps = Number.isSafeInteger(result.frontFrames) && result.frontFrames > 0
      && Number.isSafeInteger(result.elapsedMs)
      && typeof result.frontMaxSilenceMs === 'number' && Number.isSafeInteger(result.frontMaxSilenceMs)
      && typeof result.frontEndSilenceMs === 'number' && Number.isSafeInteger(result.frontEndSilenceMs)
      && result.frontEndSilenceMs >= 0 && result.frontEndSilenceMs <= result.frontMaxSilenceMs
      && result.frontMaxSilenceMs <= result.elapsedMs;
    return {
      frontMaxSilenceMs: validGaps ? result.frontMaxSilenceMs : null,
      frontEndSilenceMs: validGaps ? result.frontEndSilenceMs : null,
      state: validStates.includes(result.state) ? result.state : 'configurationFailed',
      elapsedMs: Math.max(0, finiteNumber(result.elapsedMs, 0)),
      frontFrames: Math.max(0, finiteNumber(result.frontFrames, 0)),
      roadFrames: Math.max(0, finiteNumber(result.roadFrames, 0)),
      hardwareCost: nullableNumber(result.hardwareCost),
      configuredPressureCost: nullableNumber(result.configuredPressureCost),
      maxPressureLevel: typeof result.maxPressureLevel === 'string'
        ? result.maxPressureLevel
        : 'unknown',
      thermalState: validThermalStates.includes(result.thermalState)
        ? result.thermalState
        : 'unknown',
      roadStreamStayedEnabled: result.roadStreamStayedEnabled === true,
    };
  } catch {
    return { ...UNKNOWN_STABILITY_RESULT, state: 'sessionFailed' };
  }
}
