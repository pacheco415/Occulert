import React, { useCallback, useState } from 'react';
import { AppState, Platform, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { colors } from '../constants/theme';
import { READINESS_MAX_AGE_MS, READINESS_TIMEOUT_MS, readWithDeadline } from '../lib/deviceReadiness';
import { strings } from '../lib/strings.ts';

type AudioBridge = {
  getAudioOutput?(): Promise<unknown>;
  addListener?(event: 'audioRouteChanged', callback: () => void): { remove(): void };
};
const bridge = Platform.OS === 'ios' ? requireOptionalNativeModule<AudioBridge>('OcculertDeviceCondition') : null;
const copy = strings.settings.audioRoute;
const unconfirmed = strings.preDrive.devices.status.unconfirmed;

// A native value is never display text. Bluetooth doesn't identify the
// accessory and a route doesn't establish volume or successful delivery.
function label(value: unknown): string {
  switch (value) {
    case 'speaker': case 'receiver': case 'bluetooth': case 'car':
    case 'wired': case 'airPlay': case 'multiple': case 'other':
      return copy[value];
    default: return unconfirmed;
  }
}

export function ParkedAudioOutput({ refreshKey, testing }: { refreshKey: number | boolean; testing?: boolean }) {
  const [status, setStatus] = useState(unconfirmed);
  useFocusEffect(useCallback(() => {
    if (!bridge?.getAudioOutput) return;
    let focused = true;
    let revision = 0;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let observation: { remove(): void } | undefined;

    const refresh = async () => {
      if (!focused || AppState.currentState !== 'active') return;
      const owner = ++revision;
      const started = Date.now();
      clearTimeout(expiry);
      setStatus(strings.preDrive.readiness.refreshBusy);
      const result = await readWithDeadline(async () => bridge.getAudioOutput?.(), READINESS_TIMEOUT_MS);
      if (!focused || owner !== revision || AppState.currentState !== 'active') return;
      const age = Date.now() - started;
      if (age < 0 || age >= READINESS_TIMEOUT_MS) { setStatus(unconfirmed); return; }
      const next = label(result);
      setStatus(next);
      if (next !== unconfirmed) {
        expiry = setTimeout(() => {
          if (focused && owner === revision) setStatus(strings.preDrive.devices.stale.status);
        }, READINESS_MAX_AGE_MS - age);
      }
    };
    const stop = () => {
      revision += 1;
      clearTimeout(expiry);
      try { observation?.remove(); } catch { /* A detached bridge has no current route. */ }
      observation = undefined;
    };
    const observe = (state = AppState.currentState) => {
      if (!focused) return;
      if (state !== 'active') { stop(); setStatus(unconfirmed); return; }
      try { observation ??= bridge.addListener?.('audioRouteChanged', refresh); }
      catch { /* Still allow a time-limited, manually refreshable snapshot. */ }
      void refresh();
    };
    const appState = AppState.addEventListener('change', observe);
    observe();
    return () => {
      focused = false;
      stop();
      appState.remove();
    };
  }, [refreshKey, testing]));

  return (
    <View style={styles.row}>
      <View style={styles.heading} accessibilityLiveRegion="polite">
        <Text style={styles.title}>{copy.title}</Text>
        <Text style={styles.status}>{status}</Text>
      </View>
      <Text style={styles.detail}>{copy.detail}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { paddingVertical: 10 },
  heading: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', justifyContent: 'space-between', gap: 6 },
  title: { flexShrink: 1, color: colors.text, fontSize: 14, fontWeight: '700' },
  status: { flexShrink: 1, color: colors.cyan, fontSize: 13, fontWeight: '700' },
  detail: { color: colors.textSecondary, fontSize: 12, lineHeight: 18, marginTop: 4 },
});
