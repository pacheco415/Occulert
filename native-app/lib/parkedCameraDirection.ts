import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';
import { createDirectionObservation, normalizeDeviceSets, type CameraDirection, type CameraDescriptor, type DirectionBridge } from './cameraDirection';

const native = Platform.OS === 'ios' ? requireOptionalNativeModule<DirectionBridge>('OcculertDeviceCondition') : null;

export function observeParkedCameraDirection(notify: (map: CameraDirection | null) => void) {
  return Platform.OS === 'ios' ? createDirectionObservation(native, notify) : null;
}

export async function supportedCameraSets(): Promise<CameraDescriptor[][] | null> {
  try { return normalizeDeviceSets(await native?.getSupportedMultiCamDeviceSets?.()); }
  catch { return null; }
}
