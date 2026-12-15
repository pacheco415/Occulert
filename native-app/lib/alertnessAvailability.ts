import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { ALERTNESS_CHECK_ENABLED } from './alertnessCheck';

// An older binary or a device without the frame clock must not offer a JS substitute.
export const alertnessAvailable = ALERTNESS_CHECK_ENABLED && Platform.OS === 'ios'
  && !!requireOptionalNativeModule('OcculertAlertness');
