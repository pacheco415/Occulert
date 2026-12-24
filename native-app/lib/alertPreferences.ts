import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AUDIO_ALERT_PREFERENCE_KEY,
  VOICE_ALERT_PREFERENCE_KEY,
  ALERT_SOUND_PREFERENCE_KEY,
  HAPTIC_ALERT_PREFERENCE_KEY,
  IN_EAR_ALERT_PREFERENCE_KEY,
  createAlertPreferenceStore,
} from './alertPreferenceStore';

export const SPOKEN_ALERT_ENABLED = process.env.EXPO_PUBLIC_SPOKEN_ALERT === '1';
const alertPreferences = createAlertPreferenceStore(AsyncStorage, SPOKEN_ALERT_ENABLED);

export {
  AUDIO_ALERT_PREFERENCE_KEY,
  VOICE_ALERT_PREFERENCE_KEY,
  ALERT_SOUND_PREFERENCE_KEY,
  HAPTIC_ALERT_PREFERENCE_KEY,
  IN_EAR_ALERT_PREFERENCE_KEY,
};
export type { AlertPreferenceSnapshot } from './alertPreferenceStore';
export type { AlertSound } from './alertSound.ts';

export const alertPreferenceStorage = alertPreferences.storage;

export function loadAlertPreferences(forceRefresh = false) {
  return alertPreferences.get(forceRefresh);
}

export function currentAlertPreferences() {
  return alertPreferences.current();
}
