import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, AppState, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { colors } from '../constants/theme';
import { dispatchPreference, getFleetAccountVersion, subscribeFleetAccount, type DispatchPreference } from '../lib/cloudSync';
import { beginLocalEnrollment, dispatchDevice, stopLocalDispatch, type DispatchDevice, type PushAuthorization } from '../lib/dispatchPushDevice';
import { formatString, strings } from '../lib/strings';

const copy = strings.operations;
type Settings = { preference: DispatchPreference; permission: PushAuthorization };
type Action = 'status' | 'authorize' | 'enable' | 'disable';

function Control({ label, onPress, disabled }: { label: string; onPress: () => void; disabled: boolean }) {
  return <TouchableOpacity accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
    disabled={disabled} style={[styles.button, disabled && styles.busy]} onPress={onPress}>
    <Text style={styles.label}>{label}</Text>
  </TouchableOpacity>;
}

// An Apple permission sheet can interrupt the app. It never grants fleet
// consent. Returning to the dashboard only rechecks the two independent states.
function DispatchCard({ fleetId, account, device }: { fleetId: string; account: number; device: DispatchDevice }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const latest = useRef<Settings | null>(null);
  const focus = useRef<object | null>(null);
  const pending = useRef<object | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (action: Action, proof?: Settings) => {
    const session = focus.current;
    const active = () => session && session === focus.current && account === getFleetAccountVersion()
      && AppState.currentState === 'active';
    if (!active() || pending.current || action !== 'status' && (!proof || proof !== latest.current)) return;
    const preference = proof?.preference;
    if (action === 'enable' && (!preference?.available || preference.enabled || proof?.permission !== 'allowed')) return;
    if (action === 'disable' && !preference?.enabled) return;
    if (action === 'authorize' && (!preference?.available || preference.enabled || proof?.permission !== 'undetermined')) return;
    const operation = {};
    pending.current = operation;
    const current = () => !!active() && pending.current === operation;
    const update = (next: Settings | null, message: string | null = null) => {
      latest.current = next;
      setSettings(next); setError(message);
    };
    let rollback: (() => void) | undefined;
    setBusy(true);
    setError(null);
    try {
      if (action === 'authorize' && proof) {
        const permission = await device.authorize();
        if (current()) update({ ...proof, permission });
        return;
      }
      if (action === 'disable') stopLocalDispatch();
      if (action === 'enable') rollback = beginLocalEnrollment();
      const token = action === 'enable' ? await device.register() : null;
      if (!current()) return;
      const command = action === 'enable' ? { action, revision: preference!.revision, token: token! }
        : action === 'disable' ? { action, revision: preference!.revision } : { action: 'status' as const };
      const result = await dispatchPreference(fleetId, device.environment, command, account, current);
      if (!current()) return;
      if (result.status !== 'ready') {
        update(null, result.status === 'changed' ? copy.pushChanged : result.status === 'conflict' ? copy.pushConflict
          : action !== 'status' && result.status === 'uncertain' ? copy.pushUnconfirmed : copy.pushUnavailable);
        return;
      }
      rollback = undefined;
      const permission = await device.authorization().catch(() => 'unavailable' as const);
      if (current()) update({ preference: result.data, permission });
    } catch {
      if (current()) update(null, copy.pushUnavailable);
    } finally {
      rollback?.();
      if (operation === pending.current) { pending.current = null; setBusy(false); }
    }
  }, [account, device, fleetId]);

  useFocusEffect(useCallback(() => {
    const clear = () => {
      focus.current = null; pending.current = null; latest.current = null;
      setSettings(null); setError(null); setBusy(false);
    };
    const start = () => {
      if (AppState.currentState !== 'active' || focus.current) return;
      focus.current = {};
      void run('status');
    };
    const subscription = AppState.addEventListener('change', state => state === 'active' ? start() : clear());
    start();
    return () => { subscription.remove(); clear(); };
  }, [run]));

  const preference = settings?.preference;
  const expires = preference?.expires_at;
  useEffect(() => {
    if (!expires) return;
    const left = Date.parse(expires) - Date.now();
    if (left <= 0 || left > 24 * 3600_000) return;
    const timer = setTimeout(() => { void run('status'); }, left + 1000);
    return () => clearTimeout(timer);
  }, [expires, run]);

  if (!error && !preference?.available && !preference?.enabled) return null;
  const control = (label: string, action: Action) => <Control label={label} disabled={busy}
    onPress={() => { void run(action, settings ?? undefined); }} />;
  return <View style={styles.card}>
    <Text accessibilityRole="header" style={styles.title}>{copy.pushTitle}</Text>
    {busy && <ActivityIndicator accessibilityLabel={copy.pushEnabling} color={colors.cyan} />}
    {error && <Text accessibilityRole="alert" style={styles.notice}>{error}</Text>}
    {settings && <>
      <Text style={styles.detail}>{copy.pushIntro}</Text>
      <Text style={styles.detail}>{copy.pushPrivacy}</Text>
      {settings.preference.enabled && expires ? <>
        <Text style={styles.title}>{formatString(copy.pushUntil, { time: new Date(expires).toLocaleString() })}</Text>
        {!settings.preference.available && <Text style={styles.notice}>{copy.pushUnavailable}</Text>}
        <Text style={styles.detail}>{copy.pushOffDetail}</Text>
        {control(copy.pushDisable, 'disable')}
      </> : <>
        <Text style={styles.title}>{copy.pushOff}</Text>
        {settings.permission === 'undetermined' && <>
          <Text style={styles.detail}>{copy.pushPermissionDetail}</Text>
          {control(copy.pushPermission, 'authorize')}
        </>}
        {settings.permission === 'allowed' && control(copy.pushEnable, 'enable')}
      </>}
      {settings.permission === 'denied' && <Text style={styles.notice}>{copy.pushPermissionDenied}</Text>}
      {settings.permission === 'unavailable' && <Text style={styles.notice}>{copy.pushUnavailable}</Text>}
    </>}
    {control(copy.pushReload, 'status')}
  </View>;
}

export function ManagerDispatchPush({ fleetId }: { fleetId: string }) {
  const account = useSyncExternalStore(subscribeFleetAccount, getFleetAccountVersion, getFleetAccountVersion);
  return dispatchDevice ? <DispatchCard key={account + '/' + fleetId} account={account} device={dispatchDevice} fleetId={fleetId} /> : null;
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, padding: 16, gap: 10, backgroundColor: colors.material },
  title: { color: colors.text, fontSize: 17, fontWeight: '600' },
  detail: { color: colors.textSecondary, fontSize: 15, lineHeight: 22 },
  notice: { color: colors.amber, fontSize: 15, lineHeight: 22 },
  button: { backgroundColor: colors.materialStrong, minHeight: 48, justifyContent: 'center',
    paddingVertical: 12, paddingHorizontal: 14, borderRadius: 12, alignSelf: 'flex-start' },
  label: { color: colors.cyan, fontSize: 16, fontWeight: '600' },
  busy: { opacity: 0.5 },
});
