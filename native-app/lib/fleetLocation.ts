import { AppState } from 'react-native';
import * as Location from 'expo-location';
import { SIMULATOR_TRACE } from './simulatorTrace';

export type FleetLocationResult = {
  status: 'ready'; location: { latitude: number; longitude: number; accuracy_m: number; observed_at: string };
} | { status: 'denied' | 'unavailable' | 'cancelled' };

const DEADLINE_MS = 30_000;
const MAX_READING_AGE_MS = 60_000;
let requesting = false;

/** Called only by the driver's explicit, consented Update shared location action. */
export async function requestFleetLocation(isCurrent: () => boolean): Promise<FleetLocationResult> {
  if (SIMULATOR_TRACE) return { status: 'unavailable' };
  const authorized = () => { try { return isCurrent() && AppState.currentState === 'active'; } catch { return false; } };
  if (!authorized()) return { status: 'cancelled' };
  if (requesting) return { status: 'unavailable' };
  requesting = true;
  let finished = false, locating = false;
  let complete!: (value: FleetLocationResult) => void;
  const result = new Promise<FleetLocationResult>(resolve => { complete = resolve; });
  const finish = (value: FleetLocationResult) => {
    if (finished) return;
    finished = true; complete(value);
  };
  const timer = setTimeout(() => finish({ status: authorized() ? 'unavailable' : 'cancelled' }), DEADLINE_MS);
  const subscription = AppState.addEventListener('change', state => {
    // The OS permission sheet may temporarily make the app inactive. Actual
    // backgrounding cancels immediately; after permission, every loss of focus cancels.
    if (state === 'background' || (locating && state !== 'active')) finish({ status: 'cancelled' });
  });
  const current = () => !finished && authorized();
  void (async () => {
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!current()) { finish({ status: 'cancelled' }); return; }
      if (!permission.granted || permission.status !== 'granted') { finish({ status: 'denied' }); return; }
      locating = true;
      const point = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced, mayShowUserSettingsDialog: false });
      if (!current()) { finish({ status: 'cancelled' }); return; }
      const { latitude, longitude, accuracy } = point.coords;
      const age = Date.now() - point.timestamp;
      if (point.mocked === true || !Number.isFinite(latitude) || latitude < -90 || latitude > 90
        || !Number.isFinite(longitude) || longitude < -180 || longitude > 180
        || typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 10_000
        || !Number.isFinite(point.timestamp) || age < -60_000 || age > MAX_READING_AGE_MS) {
        finish({ status: 'unavailable' }); return;
      }
      finish({ status: 'ready', location: { latitude, longitude, accuracy_m: accuracy, observed_at: new Date(point.timestamp).toISOString() } });
    } catch { finish({ status: authorized() ? 'unavailable' : 'cancelled' }); }
  })();
  try { return await result; }
  finally { clearTimeout(timer); subscription.remove(); requesting = false; }
}
