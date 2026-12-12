import {
  DEFAULT_ALERT_SOUND,
  parseAlertSound,
  type AlertSound,
} from './alertSound.ts';

export const HAPTIC_ALERT_PREFERENCE_KEY = 'occulert-haptic';
export const VOICE_ALERT_PREFERENCE_KEY = 'occulert-voice';
export const AUDIO_ALERT_PREFERENCE_KEY = 'occulert-audio';
export const IN_EAR_ALERT_PREFERENCE_KEY = 'occulert-in-ear-alert-pattern';
export const ALERT_SOUND_PREFERENCE_KEY = 'occulert-alert-sound';

export type AlertInEarPattern = 'balanced' | 'alternating';

export type AlertPreferenceKey =
  | typeof HAPTIC_ALERT_PREFERENCE_KEY
  | typeof VOICE_ALERT_PREFERENCE_KEY
  | typeof AUDIO_ALERT_PREFERENCE_KEY
  | typeof IN_EAR_ALERT_PREFERENCE_KEY
  | typeof ALERT_SOUND_PREFERENCE_KEY;

export interface AlertPreferenceSnapshot {
  hapticEnabled: boolean;
  audioEnabled: boolean;
  voiceEnabled?: boolean;
  inEarPattern: AlertInEarPattern;
  alertSound: AlertSound;
}

export interface AlertPreferenceStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export interface AlertPreferenceStore {
  get(forceRefresh?: boolean): Promise<AlertPreferenceSnapshot>;
  current(): AlertPreferenceSnapshot;
  storage: AlertPreferenceStorage;
}

const DEFAULT_PREFERENCES: AlertPreferenceSnapshot = {
  hapticEnabled: true,
  audioEnabled: true,
  inEarPattern: 'balanced',
  alertSound: DEFAULT_ALERT_SOUND,
};

function parseInEarAlertPattern(value: string | null | undefined): AlertInEarPattern {
  return value === 'alternating' ? 'alternating' : 'balanced';
}

function isPreferenceKey(key: string): key is AlertPreferenceKey {
  return key === VOICE_ALERT_PREFERENCE_KEY
    || key === HAPTIC_ALERT_PREFERENCE_KEY
    || key === AUDIO_ALERT_PREFERENCE_KEY
    || key === IN_EAR_ALERT_PREFERENCE_KEY
    || key === ALERT_SOUND_PREFERENCE_KEY;
}

function parseSnapshot(
  haptic: string | null,
  audio: string | null,
  inEarPattern: string | null,
  alertSound: string | null,
): AlertPreferenceSnapshot {
  return {
    hapticEnabled: haptic == null ? DEFAULT_PREFERENCES.hapticEnabled : haptic === 'true',
    audioEnabled: audio == null ? DEFAULT_PREFERENCES.audioEnabled : audio === 'true',
    inEarPattern: parseInEarAlertPattern(inEarPattern),
    alertSound: parseAlertSound(alertSound),
  };
}

function serializedPreference(
  snapshot: AlertPreferenceSnapshot,
  key: AlertPreferenceKey,
): string {
  if (key === VOICE_ALERT_PREFERENCE_KEY) return String(snapshot.voiceEnabled === true);
  if (key === HAPTIC_ALERT_PREFERENCE_KEY) return String(snapshot.hapticEnabled);
  if (key === AUDIO_ALERT_PREFERENCE_KEY) return String(snapshot.audioEnabled);
  if (key === IN_EAR_ALERT_PREFERENCE_KEY) return snapshot.inEarPattern;
  return snapshot.alertSound;
}

function withPreference(
  snapshot: AlertPreferenceSnapshot,
  key: AlertPreferenceKey,
  value: string,
): AlertPreferenceSnapshot {
  if (key === VOICE_ALERT_PREFERENCE_KEY) {
    return { ...snapshot, voiceEnabled: value === 'true' };
  }
  if (key === HAPTIC_ALERT_PREFERENCE_KEY) {
    return { ...snapshot, hapticEnabled: value === 'true' };
  }
  if (key === AUDIO_ALERT_PREFERENCE_KEY) {
    return { ...snapshot, audioEnabled: value === 'true' };
  }
  if (key === IN_EAR_ALERT_PREFERENCE_KEY) {
    return { ...snapshot, inEarPattern: parseInEarAlertPattern(value) };
  }
  return { ...snapshot, alertSound: parseAlertSound(value) };
}

/**
 * Keep alert-output preferences ready in memory before monitoring begins.
 * Persistence remains ordered by the Settings persister; alert delivery only
 * reads the synchronous snapshot and never waits for the native storage bridge.
 */
export function createAlertPreferenceStore(
  backingStorage: AlertPreferenceStorage,
  voiceAvailable = false,
): AlertPreferenceStore {
  let cached: AlertPreferenceSnapshot | undefined;
  let pendingRead: Promise<AlertPreferenceSnapshot> | null = null;
  let mutationVersion = 0;

  const current = (): AlertPreferenceSnapshot => cached ?? DEFAULT_PREFERENCES;

  const get = (forceRefresh = false): Promise<AlertPreferenceSnapshot> => {
    if (!forceRefresh && cached) return Promise.resolve(cached);
    if (!forceRefresh && pendingRead) return pendingRead;

    const readVersion = mutationVersion;
    const read = Promise.all([
      backingStorage.getItem(HAPTIC_ALERT_PREFERENCE_KEY),
      backingStorage.getItem(AUDIO_ALERT_PREFERENCE_KEY),
      backingStorage.getItem(IN_EAR_ALERT_PREFERENCE_KEY),
      backingStorage.getItem(ALERT_SOUND_PREFERENCE_KEY),
      voiceAvailable ? backingStorage.getItem(VOICE_ALERT_PREFERENCE_KEY).catch(() => null) : null,
    ])
      .then(([haptic, audio, inEarPattern, alertSound, voice]) => {
        if (readVersion !== mutationVersion) return current();
        cached = parseSnapshot(haptic, audio, inEarPattern, alertSound);
        if (voiceAvailable) cached.voiceEnabled = voice === 'true';
        return cached;
      })
      .catch(() => current())
      .finally(() => {
        if (pendingRead === read) pendingRead = null;
      });
    pendingRead = read;
    return read;
  };

  const storage: AlertPreferenceStorage = {
    async getItem(key) {
      if (!isPreferenceKey(key)) return backingStorage.getItem(key);
      const snapshot = await get(true);
      return serializedPreference(snapshot, key);
    },
    async setItem(key, value) {
      if (!isPreferenceKey(key)) {
        await backingStorage.setItem(key, value);
        return;
      }
      const baseline = await get();
      mutationVersion += 1;
      await backingStorage.setItem(key, value);
      cached = withPreference(cached ?? baseline, key, value);
    },
  };

  return { get, current, storage };
}
