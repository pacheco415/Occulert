import { strings, formatString } from '../lib/strings.ts';
import React, { useCallback, useRef, useState } from 'react';
import { AppState, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { colors, radii } from '../constants/theme';
import {
  collectDeviceReadiness,
  describeDeviceReadiness,
  isReadinessStale,
} from '../lib/deviceReadiness';
import { CameraDirectionDiagnostics } from './CameraDirectionDiagnostics';
import { ParkedAudioOutput } from './ParkedAudioOutput';
import { observeParkedCameraDirection } from '../lib/parkedCameraDirection';
import type { CameraDirection } from '../lib/cameraDirection';
import { deviceReadinessSources } from '../lib/deviceReadinessSources';
import { createReadinessSession, type ReadinessViewState } from '../lib/deviceReadinessSession';
import {
  runMultiCamStabilityTest,
  type MultiCamStabilityResult,
} from '../lib/deviceCondition';

function describeStabilityResult(result: MultiCamStabilityResult) {
  const seconds = (result.elapsedMs / 1_000).toFixed(1);
  const counts = formatString(strings.preDrive.readiness.stability.measurements, {
    driverFrames: String(result.frontFrames), roadFrames: String(result.roadFrames),
    seconds, pressure: String(result.maxPressureLevel), thermalState: String(result.thermalState),
  });
  const measurements = result.frontMaxSilenceMs != null && result.frontEndSilenceMs != null
    ? counts + ' ' + formatString(strings.preDrive.readiness.stability.gaps, {
        longest: result.frontMaxSilenceMs, tail: result.frontEndSilenceMs,
      })
    : counts;
  switch (result.state) {
  case 'passed':
    return { status: strings.preDrive.readiness.stability.passedStatus, detail: measurements, attention: false };
  case 'driverOnlyFallback':
    return { status: strings.preDrive.readiness.stability.driverProtectedStatus, detail: formatString(strings.preDrive.readiness.stability.driverProtectedDetail, { measurements }), attention: true };
  case 'driverStreamFailed':
    return { status: strings.preDrive.readiness.stability.driverFailedStatus, detail: formatString(strings.preDrive.readiness.stability.driverFailedDetail, { measurements }), attention: true };
  case 'overBudget':
    return { status: strings.preDrive.readiness.stability.blockedStatus, detail: strings.preDrive.readiness.stability.blockedDetail, attention: true };
  case 'permissionRequired':
    return { status: strings.preDrive.readiness.stability.accessNeededStatus, detail: strings.preDrive.readiness.stability.accessNeededDetail, attention: true };
  case 'unsupported':
    return { status: strings.preDrive.readiness.stability.unsupportedStatus, detail: strings.preDrive.readiness.stability.unsupportedDetail, attention: true };
  default:
    return { status: strings.preDrive.readiness.stability.errorStatus, detail: strings.preDrive.readiness.stability.errorDetail, attention: true };
  }
}

export function ParkedReadinessCard() {
  const router = useRouter();
  const [{ snapshot, busy, now }, setState] = useState<ReadinessViewState>(() => ({ snapshot: null, busy: false, now: Date.now() }));
  const [expanded, setExpanded] = useState(false);
  const [stabilityBusy, setStabilityBusy] = useState(false);
  const [stabilityResult, setStabilityResult] = useState<MultiCamStabilityResult | null>(null);
  const [direction, setDirection] = useState<CameraDirection | null>(null);
  const directionGeneration = useRef(0);
  const refreshRef = useRef<() => void>(() => {});
  const mountedRef = useRef(true);
  const stabilityRequestRef = useRef(0);
  const stabilityPendingRef = useRef(false);

  useFocusEffect(useCallback(() => {
    mountedRef.current = true;
    stabilityRequestRef.current += 1;
    stabilityPendingRef.current = false;
    setStabilityBusy(false);
    setStabilityResult(null);
    const session = createReadinessSession(() => collectDeviceReadiness(deviceReadinessSources), setState);
    const refresh = () => {
      if (AppState.currentState === 'active') void session.refresh();
    };
    let observation: ReturnType<typeof observeParkedCameraDirection> = null;
    const observe = () => {
      if (!observation && AppState.currentState === 'active') {
        observation = observeParkedCameraDirection(map => {
          directionGeneration.current += 1;
          setDirection(map);
          setStabilityResult(null);
          session.invalidate();
          // Never build a second graph alongside a running stability test.
          if (!stabilityPendingRef.current) refresh();
        });
      }
      refresh();
    };
    refreshRef.current = refresh;
    observe();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') observe();
      else {
        observation?.remove();
        observation = null;
        setDirection(null);
        stabilityRequestRef.current += 1;
        stabilityPendingRef.current = false;
        setStabilityBusy(false);
        setStabilityResult(null);
        session.invalidate();
      }
    });
    return () => {
      observation?.remove();
      mountedRef.current = false;
      setDirection(null);
      stabilityRequestRef.current += 1;
      stabilityPendingRef.current = false;
      session.dispose();
      subscription.remove();
      refreshRef.current = () => {};
    };
  }, []));

  const stale = snapshot !== null && isReadinessStale(snapshot, now);
  const rows = snapshot && !stale ? describeDeviceReadiness(snapshot, now) : [];
  // Keep device warnings visible even with optional diagnostics closed.
  const visibleRows = expanded ? rows : rows.filter(row => row.attention || row.id !== 'roadCamera');
  const stabilityEligible = !stale && snapshot?.camera?.multiCamProbe.state === 'withinBudget';
  const stabilityDescription = stabilityResult ? describeStabilityResult(stabilityResult) : null;
  const controlsBusy = busy || stabilityBusy;
  const detailsAction = expanded ? strings.preDrive.readiness.hideDetails : strings.preDrive.readiness.showDetails;
  const runStabilityTest = async () => {
    if (!mountedRef.current || !stabilityEligible || stabilityPendingRef.current || AppState.currentState !== 'active') return;
    // A queued tap may arrive before the expiry timer repaints this screen.
    if (!snapshot || isReadinessStale(snapshot, Date.now())) {
      refreshRef.current();
      return;
    }
    const request = ++stabilityRequestRef.current;
    const generation = directionGeneration.current;
    stabilityPendingRef.current = true;
    setStabilityResult(null);
    setStabilityBusy(true);
    try {
      const result = await runMultiCamStabilityTest();
      if (!mountedRef.current || request !== stabilityRequestRef.current) return;
      if (directionGeneration.current === generation) setStabilityResult(result);
      refreshRef.current();
    } finally {
      if (mountedRef.current && request === stabilityRequestRef.current) {
        stabilityPendingRef.current = false;
        setStabilityBusy(false);
      }
    }
  };
  return (
    <View style={styles.card}>
      <Text style={styles.title}>{strings.preDrive.readiness.title}</Text>
      <Text style={styles.description}>{strings.preDrive.readiness.detail}</Text>
      {Platform.OS === 'ios' && <Text style={styles.description}>{strings.preDrive.readiness.navigation}</Text>}
      <View accessibilityLiveRegion="polite">
        {busy ? <Text style={styles.description}>{strings.preDrive.readiness.checking}</Text> : null}
        {!busy && !snapshot ? <Text style={styles.description}>{strings.preDrive.readiness.empty}</Text> : null}
        {stale && (
          <View style={styles.summaryRow}>
            <Text style={[styles.summaryStatus, styles.attention]}>{strings.preDrive.devices.stale.status}</Text>
            <Text style={styles.detail}>{strings.preDrive.devices.stale.detail}</Text>
          </View>
        )}
        {visibleRows.map(row => (
          <View key={row.id} style={styles.summaryRow}>
            <View style={styles.summaryHeading}>
              <Text style={styles.rowTitle}>{row.title}</Text>
              <Text style={[styles.summaryStatus, row.attention && styles.attention]}>{row.status}</Text>
            </View>
            {(expanded || row.attention) && <Text style={styles.detail}>{row.detail}</Text>}
          </View>
        ))}
        {Platform.OS === 'ios' && snapshot && !stale && (
          <View style={styles.summaryRow}>
            <ParkedAudioOutput refreshKey={snapshot.checkedAt} />
          </View>
        )}
        {snapshot && !stale ? <Text style={styles.note}>{strings.preDrive.readiness.snapshotLimit}</Text> : null}
      </View>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={detailsAction}
        accessibilityState={{ expanded, disabled: stabilityBusy }}
        disabled={stabilityBusy}
        onPress={() => setExpanded(value => !value)}
        style={[styles.secondaryButton, stabilityBusy && styles.disabled]}
      >
        <Text style={styles.secondaryText}>{detailsAction}</Text>
      </TouchableOpacity>
      {expanded && (
        <>
          {Platform.OS === 'ios' && snapshot && !stale && (
            <View style={styles.summaryRow}>
              <Text style={styles.rowTitle}>{strings.preDrive.readiness.multitaskingTitle}</Text>
              <Text style={styles.status}>
                {snapshot.multitasking === true ? strings.preDrive.readiness.multitaskingReported
                  : snapshot.multitasking === false ? strings.preDrive.devices.status.unavailable
                    : strings.preDrive.devices.status.unconfirmed}
              </Text>
              <Text style={styles.detail}>{strings.preDrive.readiness.multitaskingDetail}</Text>
            </View>
          )}
          {Platform.OS === 'ios' && <CameraDirectionDiagnostics map={direction} probe={stale ? undefined : snapshot?.camera?.multiCamProbe} />}
          {stabilityEligible || stabilityBusy ? (
            <View style={styles.row} accessibilityLiveRegion="polite">
              <Text style={styles.rowTitle}>{strings.preDrive.readiness.stability.title}</Text>
              <Text style={styles.detail}>{strings.preDrive.readiness.stability.detail}</Text>
              {stabilityBusy ? <Text style={styles.status}>{strings.preDrive.readiness.stability.testing}</Text> : null}
              {stabilityDescription ? (
                <>
                  <Text style={[styles.status, stabilityDescription.attention && styles.attention]}>{stabilityDescription.status}</Text>
                  <Text style={styles.detail}>{stabilityDescription.detail}</Text>
                </>
              ) : null}
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={stabilityBusy ? strings.preDrive.readiness.stability.busyAccessibility : strings.preDrive.readiness.stability.accessibility}
                accessibilityHint={strings.preDrive.readiness.stability.hint}
                accessibilityState={{ disabled: controlsBusy, busy: stabilityBusy }}
                disabled={controlsBusy}
                onPress={() => { void runStabilityTest(); }}
                style={[styles.testButton, controlsBusy && styles.disabled]}
              >
                <Text style={styles.buttonText}>{stabilityBusy ? strings.preDrive.readiness.stability.busyAction : strings.preDrive.readiness.stability.action}</Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </>
      )}
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={busy ? strings.preDrive.readiness.refreshBusyAccessibility : strings.preDrive.readiness.refreshAccessibility}
        accessibilityHint={strings.preDrive.readiness.refreshHint}
        accessibilityState={{ disabled: controlsBusy, busy }}
        disabled={controlsBusy}
        onPress={() => refreshRef.current()}
        style={[styles.button, controlsBusy && styles.disabled]}
      >
        <Text style={styles.buttonText}>{busy ? strings.preDrive.readiness.refreshBusy : strings.preDrive.readiness.refreshAction}</Text>
      </TouchableOpacity>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={strings.preDrive.readiness.alertCheckAccessibility}
        accessibilityHint={strings.preDrive.readiness.alertCheckHint}
        onPress={() => router.push('/settings')}
        style={styles.secondaryButton}
      >
        <Text style={styles.secondaryText}>{strings.preDrive.readiness.alertCheckAction}</Text>
      </TouchableOpacity>
      <Text style={styles.note}>{strings.preDrive.readiness.alertCheckLimits}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.material, borderColor: colors.glassBorder, borderWidth: 1, borderRadius: radii.large, padding: 18, marginBottom: 16 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  description: { color: colors.textSecondary, fontSize: 13, lineHeight: 20, marginTop: 8 },
  row: { borderTopWidth: 1, borderTopColor: colors.glassBorder, marginTop: 14, paddingTop: 12 },
  summaryRow: { borderTopWidth: 1, borderTopColor: colors.glassBorder, marginTop: 8, paddingTop: 8 },
  summaryHeading: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 8, rowGap: 2 },
  summaryStatus: { color: colors.cyan, fontSize: 13, fontWeight: '700', flexShrink: 1 },
  rowTitle: { flexShrink: 1, color: colors.text, fontSize: 14, fontWeight: '700' },
  status: { color: colors.cyan, fontSize: 13, fontWeight: '700', marginTop: 5 },
  attention: { color: colors.amber },
  detail: { color: colors.textSecondary, fontSize: 12, lineHeight: 18, marginTop: 4 },
  note: { color: colors.textSecondary, fontSize: 11, lineHeight: 17, marginTop: 12 },
  button: { backgroundColor: colors.blueStrong, borderRadius: radii.small, minHeight: 48, justifyContent: 'center', alignItems: 'center', padding: 12 },
  disabled: { opacity: 0.6 },
  buttonText: { color: colors.text, fontSize: 14, fontWeight: '700', textAlign: 'center' },
  testButton: { backgroundColor: colors.blueStrong, borderRadius: radii.small, minHeight: 48, justifyContent: 'center', alignItems: 'center', padding: 12, marginTop: 12 },
  secondaryButton: { minHeight: 48, padding: 12, justifyContent: 'center', alignItems: 'center', marginTop: 4 },
  secondaryText: { color: colors.cyan, fontSize: 13, fontWeight: '700', textAlign: 'center' },
});
