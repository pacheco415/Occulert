import * as SecureStore from 'expo-secure-store';
import { createAsyncMutationQueue } from './asyncMutationQueue';
import { compareAlertness, HISTORY_LIMIT, validResult, type AlertnessResult } from './alertnessCheck';

const KEY = 'occulert.alertness.v1';
const options: SecureStore.SecureStoreOptions = {
  keychainService: 'com.occulert.app.alertness',
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};
const mutations = createAsyncMutationQueue();
let revision = 0;

export function clearAlertnessResults() {
  revision++;
  return mutations.run(() => SecureStore.deleteItemAsync(KEY, options));
}

// Capture the revision when the driver starts, before the three-minute wait.
// Only a completed, still-current check can append, and only once.
export function beginAlertnessCheck() {
  const started = revision;
  let active = true;
  let submitted = false;
  const current = () => active && revision === started;
  return {
    cancel() { active = false; },
    async finish(result: AlertnessResult) {
      if (!current() || submitted || !validResult(result)) return null;
      submitted = true;
      return mutations.run(async () => {
        if (!current()) return null;
        const raw = await SecureStore.getItemAsync(KEY, options);
        if (!current()) return null;
        const previous: unknown = raw === null ? [] : JSON.parse(raw);
        if (!Array.isArray(previous) || previous.length > HISTORY_LIMIT || !previous.every(validResult)) {
          throw new Error('Invalid local check history');
        }
        const comparison = compareAlertness(result, previous);
        const next = [result, ...previous].slice(0, HISTORY_LIMIT);
        await SecureStore.setItemAsync(KEY, JSON.stringify(next), options);
        // Cancellation may race a native write. Roll it back inside the same queue,
        // unless a clear already owns the next mutation.
        if (!active && started === revision) {
          if (raw === null) await SecureStore.deleteItemAsync(KEY, options);
          else await SecureStore.setItemAsync(KEY, raw, options);
        }
        return current() ? comparison : null;
      });
    },
  };
}
