import React, { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { getDriverRecapScope, getFleetAccountVersion, requestDriverRecap, subscribeFleetAccount } from '../../lib/cloudSync';
import { weeklyCounts, type RecapCounts } from '../../lib/driverRecap';
import type { SessionRecord } from '../../lib/historyRecord';
import { driverRecapStrings as copy } from '../../lib/strings';
import { historyStyles as s } from './historyStyles';

type Snapshot = {
  sessions: SessionRecord[]; version: number; scope: string; counts: RecapCounts;
  phase: 'ready' | 'busy' | 'limited' | 'failed' | 'changed' | 'done'; recap?: string;
};

export function DriverRecapCard({ sessions }: { sessions: SessionRecord[] }) {
  const version = useSyncExternalStore(subscribeFleetAccount, getFleetAccountVersion);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const active = useRef<Snapshot | null>(null);
  const unavailable = useRef(false);
  const update = useCallback((next: Snapshot | null) => {
    active.current = next;
    setSnapshot(next);
  }, []);
  useFocusEffect(useCallback(() => () => { unavailable.current = false; }, []));
  useFocusEffect(useCallback(() => {
    let current = true;
    update(null);
    async function check() {
      if (unavailable.current) return;
      const scope = await getDriverRecapScope(version);
      if (!current || !scope) return;
      const counts = weeklyCounts(sessions, scope);
      if (!counts) return;
      const response = await requestDriverRecap(version);
      if (!current || version !== getFleetAccountVersion()) return;
      if (response.status === 501) unavailable.current = true;
      if (response.ok && response.body.eligible === true) update({ version, sessions, scope, counts, phase: 'ready' });
    }
    void check().catch(() => { /* No proof of eligibility. */ });
    return () => { current = false; update(null); };
  }, [sessions, version, update]));

  if (!snapshot || snapshot.version !== version || snapshot.sessions !== sessions) return null;
  const { counts, phase } = snapshot;
  async function write(visible: Snapshot) {
    if (active.current !== visible || version !== getFleetAccountVersion()) return;
    const fresh = weeklyCounts(sessions, visible.scope);
    if (!fresh) return update(null);
    if (JSON.stringify(fresh) !== JSON.stringify(visible.counts)) {
      return update({ ...visible, counts: fresh, phase: 'changed' });
    }
    const busy: Snapshot = { ...visible, phase: 'busy' };
    update(busy);
    const response = await requestDriverRecap(version, fresh).catch(() => null);
    if (active.current !== busy || version !== getFleetAccountVersion()) return;
    if (response?.status === 501) unavailable.current = true;
    if (response && [401, 403, 409, 501].includes(response.status)) return update(null);
    if (response?.status === 429) return update({ ...visible, phase: 'limited' });
    const recap = response?.body?.recap;
    if (response?.ok && typeof recap === 'string' && recap.trim() && recap.length <= 600) {
      return update({ ...visible, phase: 'done', recap });
    }
    update({ ...visible, phase: 'failed' });
  }
  const stats = [
    [copy.drives, counts.drives], [copy.minutes, counts.monitoredMinutes], [copy.longest, counts.longestMinutes],
    [copy.alerts, counts.alerts], [copy.rate, counts.alertsPerHour],
  ] as const;
  return (
    <View style={s.checkpoint}>
      <Text style={s.checkpointTitle}>{copy.title}</Text>
      <Text style={styles.note}>{copy.scope}</Text>
      <View style={styles.row}>
        {stats.map(([label, value]) => <View key={label} accessible style={styles.stat}>
          <Text style={s.historySummaryValue}>{value}</Text><Text style={styles.label}>{label}</Text>
        </View>)}
      </View>
      <Text style={s.checkpointTitle}>{copy.blocks}</Text>
      <View style={styles.row}>
        {counts.alertsByBlock.map((value, i) => <View key={i} accessible style={styles.block}>
          <Text style={styles.label}>{copy.intervals[i]}</Text><Text style={styles.value}>{value}</Text>
        </View>)}
      </View>
      <View accessibilityLiveRegion="polite">
        {phase === 'done' ? <>
          <Text style={s.checkpointTitle}>{copy.result}</Text>
          <Text style={styles.result}>{snapshot.recap}</Text>
          <Text style={styles.note}>{copy.caution}</Text>
        </> : phase === 'limited' ? <Text style={styles.note}>{copy.limited}</Text> : <>
          <Text style={styles.note}>{copy.disclosure}</Text>
          {(phase === 'failed' || phase === 'changed') && <Text style={styles.note}>{copy[phase]}</Text>}
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={phase === 'busy' ? copy.busy : copy.action}
            disabled={phase === 'busy'} style={styles.button} onPress={() => void write(snapshot)}>
            <Text style={styles.buttonText}>{phase === 'busy' ? copy.busy : copy.action}</Text>
          </TouchableOpacity>
        </>}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginVertical: 12 },
  stat: { minWidth: 80, flexGrow: 1 },
  block: { flexBasis: '28%', flexGrow: 1, padding: 8, borderRadius: 10, backgroundColor: '#102735' },
  label: { color: '#a9c8da', fontSize: 12, fontWeight: '600' },
  value: { color: '#bae6fd', fontSize: 17, fontWeight: '800', marginTop: 4 },
  note: { color: '#bfdaeb', fontSize: 13, lineHeight: 19, marginTop: 6 },
  result: { color: '#e0f2fe', fontSize: 16, lineHeight: 23, marginTop: 8 },
  button: { minHeight: 48, padding: 12, marginTop: 14, borderRadius: 12, backgroundColor: '#bae6fd', justifyContent: 'center' },
  buttonText: { color: '#082337', fontSize: 15, fontWeight: '800', textAlign: 'center' },
});
