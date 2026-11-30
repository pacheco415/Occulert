import React from 'react';
import { ActivityIndicator, Alert, Linking, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { colors } from '../constants/theme';
import { getFleetSummary, type FleetSummary } from '../lib/cloudSync';
import { formatString, strings } from '../lib/strings';
import { useFleetRead } from '../hooks/useFleetRead';

const copy = strings.fleet;
const dashboard = 'https://www.occulert.com/fleet-dashboard.html';
const onboarding = 'https://www.occulert.com/fleet-onboarding.html';

async function openPage(url: string) {
  try {
    if (await Linking.canOpenURL(url)) {
      await Linking.openURL(url);
      return;
    }
  } catch { /* Show the address if the browser is unavailable. */ }
  Alert.alert(strings.settings.cloud.accountPageUnavailableTitle,
    formatString(strings.settings.cloud.accountPageUnavailableDetail, { address: url.replace('https://www.', '') }));
}

function Action({ label, hint, onPress }: { label: string; hint: string; onPress: () => void }) {
  return <TouchableOpacity accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint}
    onPress={onPress} style={styles.button}><Text style={styles.buttonText}>{label}</Text></TouchableOpacity>;
}
function Metric({ label, value }: { label: string; value: string | number | null }) {
  return <View accessible style={styles.row}><Text style={styles.label}>{label}</Text>
    <Text style={styles.value}>{value ?? copy.missing}</Text></View>;
}
function timestamp(value: string | null) {
  const result = value ? Date.parse(value) : NaN;
  return Number.isFinite(result) ? result : null;
}
function Summary({ data }: { data: FleetSummary }) {
  const names = new Map(data.drivers.map(driver => [driver.id, driver.name]));
  const sessions = [...data.sessions].sort((a, b) => (timestamp(b.started_at) ?? -Infinity) - (timestamp(a.started_at) ?? -Infinity)).slice(0, 50);
  const alerts = sessions.reduce<number | null>((sum, row) =>
    sum === null || row.alert_count === null ? null : sum + row.alert_count, 0);
  return <>
    <Text accessibilityRole="header" style={styles.title}>{data.fleet.company_name}</Text>
    <Metric label={copy.plan} value={data.fleet.plan} />
    <View style={styles.card}>
      <Metric label={copy.active} value={data.drivers.filter(driver => driver.active).length} />
      <Metric label={copy.sessions} value={sessions.length} />
      <Metric label={copy.alerts} value={alerts} />
      <Metric label={copy.monthly} value={data.monthly_activity?.active_drivers ?? copy.unavailableValue} />
    </View>
    <Text style={styles.detail}>{copy.limits}</Text>
    <Action label={copy.web} hint={copy.browser} onPress={() => { void openPage(dashboard); }} />
    <Text style={styles.detail}>{copy.browser}</Text>
    <Text accessibilityRole="header" style={styles.heading}>{copy.recent}</Text>
    {!sessions.length && <Text style={styles.detail}>{copy.empty}</Text>}
    {sessions.map(row => {
      const start = timestamp(row.started_at), end = timestamp(row.ended_at);
      const duration = start !== null && end !== null && end >= start
        ? formatString(copy.minutes, { minutes: Math.round((end - start) / 60000) }) : null;
      return <View key={row.id} style={styles.card}>
        <Text accessibilityRole="header" style={styles.heading}>{names.get(row.driver_id ?? '') || copy.unknown}</Text>
        <Metric label={copy.start} value={start === null ? null : new Date(start).toLocaleString()} />
        <Metric label={copy.duration} value={duration} />
        <Metric label={copy.sessionAlerts} value={row.alert_count} />
        <Metric label={copy.max} value={row.max_fatigue} />
        <Metric label={copy.score} value={row.safety_score} />
      </View>;
    })}
  </>;
}
export default function FleetScreen() {
  const router = useRouter();
  const { result, refresh, refreshing } = useFleetRead(getFleetSummary);
  return <ScrollView style={styles.screen} contentContainerStyle={styles.content}
    refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.cyan} />}>
    <Text accessibilityRole="header" style={styles.heading}>{copy.title}</Text>
    {!result && <ActivityIndicator accessibilityLabel={copy.loading} color={colors.cyan} />}
    {result?.status === 'owner' && <Summary data={result.data} />}
    {result?.status === 'signed_out' && <>
      <Text style={styles.detail}>{copy.signedOut}</Text>
      <Action label={strings.home.settingsLink.label} hint={copy.signInHint} onPress={() => router.push('/settings')} />
    </>}
    {result?.status === 'not_owner' && <>
      <Text style={styles.detail}>{copy.noFleet}</Text>
      <Action label={copy.create} hint={copy.browser} onPress={() => { void openPage(onboarding); }} />
    </>}
    {result?.status === 'unavailable' && <>
      <Text accessibilityRole="alert" style={styles.detail}>{copy.error}</Text>
      <Action label={strings.home.recoveryError.retry} hint={copy.retryHint} onPress={refresh} />
    </>}
  </ScrollView>;
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: 20, gap: 14, paddingBottom: 52 },
  title: { color: colors.text, fontSize: 30, fontWeight: '700' },
  heading: { color: colors.text, fontSize: 21, fontWeight: '600' },
  detail: { color: colors.textSecondary, fontSize: 16 },
  card: { backgroundColor: colors.material, borderRadius: 16, padding: 16, gap: 10 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 6 },
  label: { color: colors.textSecondary, fontSize: 16, flexShrink: 1 },
  value: { color: colors.text, fontSize: 17, fontWeight: '600', flexShrink: 1 },
  button: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 10, backgroundColor: colors.materialStrong, borderRadius: 10 },
  buttonText: { color: colors.cyan, fontSize: 16, fontWeight: '600' },
});
