import React from 'react';
import { ActivityIndicator, Alert, Linking, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View, type ScrollViewInstance } from 'react-native';
import { useRouter } from 'expo-router';
import { colors } from '../constants/theme';
import { getFleetSummary, type FleetDetectorPipeline, type FleetSummary } from '../lib/cloudSync';
import { formatString, strings } from '../lib/strings';
import { useFleetRead } from '../hooks/useFleetRead';
import { ManagerDispatchPush } from '../components/ManagerDispatchPush';
import { FleetInsightCard } from '../components/FleetInsightCard';
import { FleetInvitations } from '../components/FleetInvitations';
import { FleetOperationsPanel } from '../components/FleetOperationsPanel';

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
const PLAN_LABELS: Record<string, string> = { trial: copy.planTrial, starter: copy.planStarter, growth: copy.planGrowth };
function planLabel(plan: string) {
  return Object.hasOwn(PLAN_LABELS, plan) ? PLAN_LABELS[plan] : plan.replace(/[_-]+/g, ' ');
}
const SOURCE_LABELS: Record<FleetDetectorPipeline, string> = {
  web_mediapipe_ear: copy.sourceWeb, ios_mlkit_eye_probability: copy.sourceIos, android_mlkit_eye_probability: copy.sourceAndroid,
};
function durationLabel(start: number | null, end: number | null) {
  if (start === null || end === null || end < start) return null;
  const minutes = Math.round((end - start) / 60000);
  return minutes < 60 ? formatString(copy.minutes, { minutes })
    : formatString(copy.hoursMinutes, { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}
// Matches the website: flag scores that mix apps or omit their source.
function scoreSourceNote(sessions: FleetSummary['sessions']) {
  const scored = sessions.filter(row => row.safety_score !== null);
  const known = new Set(scored.flatMap(row => row.detector_pipeline ? [row.detector_pipeline] : []));
  const unknown = scored.some(row => !row.detector_pipeline);
  return [known.size > 1 ? copy.mixedSources : null, unknown ? copy.unknownSource : null].filter(Boolean).join(' ');
}
function Summary({ data, board }: { data: FleetSummary; board: React.ReactNode }) {
  const names = new Map(data.drivers.map(driver => [driver.id, driver.name]));
  const sessions = [...data.sessions].sort((a, b) => (timestamp(b.started_at) ?? -Infinity) - (timestamp(a.started_at) ?? -Infinity)).slice(0, 50);
  const alerts = sessions.reduce<number | null>((sum, row) =>
    sum === null || row.alert_count === null ? null : sum + row.alert_count, 0);
  const sourceNote = scoreSourceNote(sessions);
  return <>
    <Text accessibilityRole="header" style={styles.title}>{data.fleet.company_name}</Text>
    <Metric label={copy.plan} value={planLabel(data.fleet.plan)} />
    {board}
    <Text accessibilityRole="header" style={styles.heading}>{strings.operations.safety}</Text>
    <View style={styles.card}>
      <Metric label={copy.active} value={data.drivers.filter(driver => driver.active).length} />
      <Metric label={copy.sessions} value={sessions.length} />
      <Metric label={copy.alerts} value={alerts} />
      <Metric label={copy.monthly} value={data.monthly_activity?.active_drivers ?? copy.unavailableValue} />
    </View>
    <Text style={styles.detail}>{copy.limits}</Text>
    {!!sourceNote && <Text style={styles.detail}>{sourceNote}</Text>}
    <FleetInsightCard key={data.fleet.id} fleetId={data.fleet.id} />
    <Text accessibilityRole="header" style={styles.heading}>{copy.drivers}</Text>
    {!data.drivers.length && <Text style={styles.detail}>{copy.rosterEmpty}</Text>}
    {data.drivers.map(driver => <View key={driver.id} style={styles.card}>
      <Text accessibilityRole="header" style={styles.heading}>{driver.name || copy.unknown}</Text>
      <Text style={styles.detail}>{driver.active ? copy.rosterActive : copy.rosterInactive}</Text>
      <Metric label={copy.vehicle} value={driver.vehicle_id} />
    </View>)}
    <ManagerDispatchPush fleetId={data.fleet.id} />
    <FleetInvitations fleet={data.fleet} />
    <Action label={copy.web} hint={copy.browser} onPress={() => { void openPage(dashboard); }} />
    <Text style={styles.detail}>{copy.browser}</Text>
    <Text accessibilityRole="header" style={styles.heading}>{copy.recent}</Text>
    {!sessions.length && <><Text style={styles.detail}>{copy.empty}</Text>
      <Text style={styles.detail}>{copy.emptyGuidance}</Text></>}
    {sessions.map(row => {
      const start = timestamp(row.started_at);
      const duration = durationLabel(start, timestamp(row.ended_at));
      return <View key={row.id} style={styles.card}>
        <Text accessibilityRole="header" style={styles.heading}>{names.get(row.driver_id ?? '') || copy.unknown}</Text>
        <Metric label={copy.start} value={start === null ? null : new Date(start).toLocaleString()} />
        <Metric label={copy.duration} value={duration} />
        <Metric label={copy.sessionAlerts} value={row.alert_count} />
        <Metric label={copy.max} value={row.max_fatigue} />
        <Metric label={copy.score} value={row.safety_score} />
        <Metric label={copy.source} value={row.detector_pipeline ? SOURCE_LABELS[row.detector_pipeline] : null} />
      </View>;
    })}
  </>;
}
export default function FleetScreen() {
  const router = useRouter();
  const { result, refresh, refreshing } = useFleetRead(getFleetSummary);
  const scroll = React.useRef<ScrollViewInstance>(null);
  const boardTop = React.useRef(0);
  const dashboardContent = (board?: React.ReactNode) => <ScrollView ref={scroll} style={styles.screen} contentContainerStyle={styles.content}
    keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
    refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.cyan} />}>
    <Text accessibilityRole="header" style={styles.heading}>{copy.title}</Text>
    {!result && <ActivityIndicator accessibilityLabel={copy.loading} color={colors.cyan} />}
    {result?.status === 'owner' && <Summary data={result.data} board={board} />}
    {result?.status === 'signed_out' && <>
      <Text style={styles.detail}>{copy.signedOut}</Text>
      <Action label={strings.home.settingsLink.label} hint={copy.signInHint} onPress={() => router.push('/settings')} />
    </>}
    {result?.status === 'expired' && <>
      <Text style={styles.detail}>{copy.expired}</Text>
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
  if (result?.status !== 'owner') return dashboardContent();
  return <FleetOperationsPanel key={result.data.fleet.id} mode="manager" expectedFleetId={result.data.fleet.id}
    onReviewDispatch={offset => scroll.current?.scrollTo({ y: boardTop.current + offset, animated: true })}
    managerLayout={(board, notice) => <View style={styles.screen}>
      {notice}
      {dashboardContent(<View onLayout={event => { boardTop.current = event.nativeEvent.layout.y; }}>{board}</View>)}
    </View>} />;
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
