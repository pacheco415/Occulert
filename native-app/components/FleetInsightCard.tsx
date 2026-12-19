import React, { useLayoutEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { colors } from '../constants/theme';
import { formatString, strings } from '../lib/strings';
import { getFleetAccountVersion, requestFleetInsight, type FleetInsight, type InsightDays } from '../lib/cloudSync';

const copy = strings.fleet.insights;
const localTime = (iso: string) => new Date(iso).toLocaleString();

function Result({ value }: { value: FleetInsight }) {
  if (value.status !== 'ready') {
    const message = value.status === 'unavailable' && value.retryAt
      ? formatString(copy.retryAt, { time: localTime(value.retryAt) }) : copy[value.status];
    return <Text accessibilityLiveRegion="polite" style={styles.note}>{message}</Text>;
  }
  return <View style={styles.result}>
    <Text style={styles.caption}>{formatString(copy.window, { start: localTime(value.start), end: localTime(value.end) })}</Text>
    <Text accessibilityLiveRegion="polite" style={styles.summary}>{value.summary}</Text>
    <Text style={styles.caption}>{formatString(copy.generated, { model: value.model, time: localTime(value.generated) })}</Text>
    <Text style={styles.caption}>{copy.caution}</Text>
  </View>;
}

// The owner screen unmounts this card on blur, background, sign-out or fleet change.
export function FleetInsightCard({ fleetId }: { fleetId: string }) {
  const [days, setDays] = useState<InsightDays>(7);
  const [result, setResult] = useState<FleetInsight | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const mounted = useRef(false);
  const account = getFleetAccountVersion();
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const visible = () => mounted.current && account === getFleetAccountVersion() && AppState.currentState === 'active';
  async function request() {
    if (running.current || !visible()) return;
    running.current = true;
    setBusy(true);
    setResult(null);
    try {
      const next = await requestFleetInsight(fleetId, days, account, visible);
      if (visible()) setResult(next);
    } catch {
      if (visible()) setResult({ status: 'unavailable' });
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const ready = result?.status === 'ready';
  const action = ready ? copy.dismiss : busy ? copy.loading : copy.request;
  return <View style={styles.card}>
    <Text accessibilityRole="header" style={styles.heading}>{copy.title}</Text>
    <View style={styles.periods}>
      {([7, 30] as const).map(period => {
        const selected = period === days;
        const label = period === 7 ? copy.week : copy.month;
        return <TouchableOpacity key={period} accessibilityRole="button" accessibilityLabel={label}
          accessibilityState={{ selected, disabled: busy }} disabled={busy}
          style={[styles.period, selected && styles.selected]} onPress={() => {
            if (running.current || selected) return;
            setDays(period);
            setResult(null);
          }}>
          <Text style={[styles.label, selected && styles.selectedLabel]}>{label}</Text>
        </TouchableOpacity>;
      })}
    </View>
    {!ready && <Text style={styles.note}>{copy.notice}</Text>}
    {result && <Result value={result} />}
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={action} accessibilityState={{ disabled: busy, busy }}
      disabled={busy} style={[styles.action, (ready || busy) && styles.secondary]}
      onPress={() => { if (ready) setResult(null); else void request(); }}>
      <Text style={[styles.actionText, (ready || busy) && styles.label]}>{action}</Text>
    </TouchableOpacity>
  </View>;
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.material, borderRadius: 16, padding: 16, gap: 14 },
  heading: { color: colors.text, fontSize: 20, fontWeight: '600' },
  periods: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, backgroundColor: colors.background, padding: 4, borderRadius: 13 },
  period: { flexGrow: 1, flexBasis: 100, minHeight: 44, justifyContent: 'center', padding: 8, borderRadius: 10 },
  selected: { backgroundColor: colors.materialStrong },
  selectedLabel: { color: colors.cyan },
  label: { color: colors.textSecondary, fontSize: 16, fontWeight: '600', textAlign: 'center' },
  note: { color: colors.textSecondary, fontSize: 16, lineHeight: 22 },
  result: { gap: 10 },
  summary: { color: colors.text, fontSize: 17, lineHeight: 25 },
  caption: { color: colors.textSecondary, fontSize: 14, lineHeight: 20 },
  action: { backgroundColor: colors.cyan, borderRadius: 12, minHeight: 48, justifyContent: 'center', padding: 10 },
  secondary: { backgroundColor: colors.materialStrong },
  actionText: { color: colors.background, textAlign: 'center', fontWeight: '700', fontSize: 16 },
});
