import React, { useEffect, useRef, useState } from 'react';
import { AppState, Platform, SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';
import Constants from 'expo-constants';
import * as Battery from 'expo-battery';
import { Camera } from 'react-native-vision-camera';
import { colors } from '../constants/theme';
import { observeParkedCameraDirection } from '../lib/parkedCameraDirection';
import type { CameraDirection } from '../lib/cameraDirection';
import { assessCameraSetup } from '../lib/cameraSetup';
import { deriveCameraLoadPolicy } from '../lib/cameraResilience';
import { completedLabRun, createLabRun, type LabBridge, type LabReading } from '../lib/roadPrototype';
import { labCopy as copy } from '../lib/strings/cameraLab';
import { formatString } from '../lib/strings';

const bridge = Platform.OS === 'ios' && __DEV__
  ? requireOptionalNativeModule<LabBridge>('OcculertDeviceCondition') : null;
export const cameraLabBuild = !!bridge?.startCameraLab
  || Constants.expoConfig?.ios?.bundleIdentifier === 'com.occulert.app.cameralab';

function describe(value: LabReading) {
  const reason = Object.hasOwn(copy.status, value.road)
    ? copy.status[value.road as keyof typeof copy.status] : copy.status.unavailable;
  return [
    formatString(copy.reason, { reason }),
    formatString(copy.counts, { drivers: value.drivers, rear: value.rearFrames }),
    Number.isSafeInteger(value.withFace) && Number.isSafeInteger(value.withBothEyes)
      && formatString(copy.coverage, { face: value.withFace, eyes: value.withBothEyes }),
    value.overlapped === true ? copy.overlap : copy.noOverlap,
    formatString(copy.continuity, { after: value.rearFrames > 0 ? value.after : 0 }),
    formatString(copy.peak, { age: Math.round(value.ageMs), time: Math.round(value.inferenceMs) }),
    formatString(copy.gap, { gap: Math.round(value.gapMs) }),
    value.sample && assessCameraSetup(value.sample).title,
  ].filter(Boolean).join('\n');
}

export function CameraLab() {
  const run = useRef<ReturnType<typeof createLabRun> | null>(null);
  const direction = useRef<CameraDirection | null>(null);
  const [allowed, setAllowed] = useState(Camera.getCameraPermissionStatus() === 'granted');
  const [eligible, setEligible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>('');
  const [details, setDetails] = useState('');
  const stop = () => {
    run.current?.stop();
    run.current = null;
    setBusy(false);
    setMessage(copy.cancelled);
    setDetails('');
  };

  useEffect(() => {
    const observation = observeParkedCameraDirection(map => {
      direction.current = map;
      setEligible(map?.state === 'available');
      const active = run.current;
      if (active) void active.invalidateRoad().catch(() => { if (run.current === active) stop(); });
    });
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') setAllowed(Camera.getCameraPermissionStatus() === 'granted');
      else {
        direction.current = null;
        setEligible(false);
        stop();
      }
    });
    return () => {
      subscription.remove();
      observation?.remove();
      run.current?.stop();
      run.current = null;
    };
  }, []);

  async function start() {
    if (run.current || AppState.currentState !== 'active') return;
    if (!allowed) {
      const granted = await Camera.requestCameraPermission().catch(() => 'denied') === 'granted';
      setAllowed(granted);
      setMessage(granted ? '' : copy.denied);
      return; // permission alone must never start capture
    }
    if (!bridge?.startCameraLab || !direction.current) { setMessage(copy.unavailable); return; }
    const test = createLabRun(bridge, direction.current, () => direction.current);
    run.current = test;
    setBusy(true);
    setMessage(copy.running);
    setDetails('');
    try {
      const power = await Battery.getPowerStateAsync();
      const policy = deriveCameraLoadPolicy({
        thermalState: 'unknown', // The native delegate checks live heat before every inference.
        lowPowerMode: power.lowPowerMode, batteryLevel: power.batteryLevel,
        isCharging: [Battery.BatteryState.CHARGING, Battery.BatteryState.FULL].includes(power.batteryState),
      });
      if (!await test.start(policy.mode === 'reduced')) throw Error();
      for (let count = 0; count < 65 && run.current === test; count++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        const value = await test.read();
        if (run.current !== test) return;
        if (!value) throw Error();
        setDetails(describe(value));
        if (!value.active) {
          const complete = completedLabRun(value);
          setMessage(value.end !== 'finished' ? copy.unavailable : complete ? copy.complete : copy.incomplete);
          return;
        }
      }
      throw Error();
    } catch {
      if (run.current === test) setMessage(copy.unavailable);
    } finally {
      test.stop();
      if (run.current === test) { run.current = null; setBusy(false); }
    }
  }

  const disabled = !busy && allowed && !eligible;
  return <SafeAreaView style={styles.screen}>
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.banner}>{copy.banner}</Text>
      <Text style={styles.title}>{copy.title}</Text>
      <Text style={styles.body}>{copy.instructions}</Text>
      <Text style={styles.body}>{copy.privacy}</Text>
      <Text accessibilityLiveRegion="polite" style={styles.status}>
        {message || (eligible ? copy.ready : copy.waiting)}
      </Text>
      <TouchableOpacity accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled }}
        style={[styles.button, disabled && styles.disabled]} onPress={busy ? stop : () => { void start(); }}>
        <Text style={styles.action}>{busy ? copy.stop : allowed ? copy.start : copy.access}</Text>
      </TouchableOpacity>
      {!!details && <Text style={styles.body}>{details}</Text>}
    </ScrollView>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: 24, gap: 20 },
  title: { fontSize: 30, color: '#fff', fontWeight: '700' },
  banner: { color: '#78e6ce', fontWeight: '700', letterSpacing: 1 },
  body: { fontSize: 16, lineHeight: 25, color: '#cbd5e1' },
  status: { color: '#fff', fontSize: 17, lineHeight: 24 },
  button: { backgroundColor: '#78e6ce', borderRadius: 16, padding: 17 },
  disabled: { opacity: 0.5 },
  action: { color: colors.background, fontSize: 17, fontWeight: '700', textAlign: 'center' },
});
