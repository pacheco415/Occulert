import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { SIMULATOR_TRACE } from './simulatorTrace';

export type PushAuthorization = 'undetermined' | 'allowed' | 'denied' | 'unavailable';
export type DispatchEnvironment = 'production' | 'sandbox';
export interface DispatchDevice {
  environment: DispatchEnvironment;
  authorization(): Promise<PushAuthorization>;
  authorize(): Promise<PushAuthorization>;
  register(): Promise<string>;
  unregister(): Promise<void>;
}

function supportedDevice(): DispatchDevice | null {
  if (Platform.OS !== 'ios' || SIMULATOR_TRACE) return null;
  try {
    const bridge = requireOptionalNativeModule<DispatchDevice>('OcculertDispatchPush');
    return bridge?.environment === 'sandbox' || bridge?.environment === 'production' ? bridge : null;
  } catch { return null; }
}

export const dispatchDevice = supportedDevice();

// Across remounts an old request may finish after a newer enrollment.
// Only the attempt that still owns local registration may roll it back.
let registration: object | null = null;
export function beginLocalEnrollment() {
  const attempt = {};
  registration = attempt;
  return () => {
    if (registration === attempt) stopLocalDispatch();
  };
}

// Account changes must not depend on a connection to the old account.
// This never asks for permission or retrieves a notification token.
export function stopLocalDispatch() {
  registration = null;
  void dispatchDevice?.unregister().catch(() => {});
}
