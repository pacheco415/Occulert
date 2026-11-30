import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { getFleetAccountVersion, subscribeFleetAccount, type FleetRead } from '../lib/cloudSync';

export function useFleetRead<T>(read: () => Promise<FleetRead<T>>, enabled = true, refreshOnForeground = true) {
  const account = useSyncExternalStore(subscribeFleetAccount, getFleetAccountVersion, getFleetAccountVersion);
  const [view, setView] = useState<{ account: number; result: FleetRead<T> } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const inFlight = useRef<Promise<void> | null>(null);
  const request = useRef<(() => void) | null>(null);
  const refresh = useCallback(() => request.current?.(), []);

  useFocusEffect(useCallback(() => {
    if (!enabled) return;
    let focused = true;
    let revision = 0;
    let queued = false;
    let started = false;
    const load = () => {
      if (!focused || AppState.currentState !== 'active' || account !== getFleetAccountVersion()) return;
      if (inFlight.current) {
        if (!queued) {
          queued = true;
          void inFlight.current.then(() => { queued = false; load(); });
        }
        return;
      }
      started = true;
      const attempt = ++revision;
      setRefreshing(true);
      const complete = (result: FleetRead<T>) => {
        if (focused && attempt === revision && account === getFleetAccountVersion()) setView({ account, result });
      };
      inFlight.current = read().then(complete, () => complete({ status: 'unavailable' })).finally(() => {
        inFlight.current = null;
        if (focused && attempt === revision) setRefreshing(false);
      });
    };
    request.current = () => { if (!inFlight.current) load(); };
    const invalidate = () => {
      revision++;
      setView(null);
      setRefreshing(false);
    };
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        if (refreshOnForeground || !started) load();
      } else if (refreshOnForeground) invalidate();
    });
    load();
    return () => {
      focused = false;
      request.current = null;
      subscription.remove();
      invalidate();
    };
  }, [account, enabled, read, refreshOnForeground]));

  return { result: enabled && view?.account === account ? view.result : null, refresh, refreshing };
}
