import React, { useCallback, useRef, useState } from 'react';
import { Alert, AppState, ScrollView, StyleSheet, Text, TouchableOpacity, View, type ViewProps } from 'react-native';
import { useFocusEffect, useNavigation, useRouter } from 'expo-router';
import { useKeepAwake } from 'expo-keep-awake';
import { requireNativeViewManager } from 'expo-modules-core';
import { AmbientBackground, GlassSurface } from '../components/GlassSurface';
import { colors, radii } from '../constants/theme';
import { alertnessStrings as copy, formatString } from '../lib/strings.ts';
import { alertnessAvailable } from '../lib/alertnessAvailability';
import { isParkedStack, scoreAlertnessCheck, type AlertnessResult, type Comparison } from '../lib/alertnessCheck';
import { beginAlertnessCheck, clearAlertnessResults } from '../lib/alertnessStore';

type Run = ReturnType<typeof beginAlertnessCheck>;
type Result = { score: AlertnessResult; comparison: Comparison };
type TrialData = { taps: number[]; unansweredMs: number };
type TrialProps = ViewProps & {
  onComplete: (event: { nativeEvent: TrialData }) => void;
  onCancel: () => void;
};
const NativeTrial = alertnessAvailable ? requireNativeViewManager<TrialProps>('OcculertAlertness') : null;

function Trial(props: TrialProps) {
  useKeepAwake();
  return NativeTrial && <NativeTrial {...props} />;
}

function ResultSummary({ score, comparison }: Result) {
  const message = comparison.kind === 'learning'
    ? comparison.remaining === 1 ? copy.learningOne : formatString(copy.learning, { count: comparison.remaining })
    : copy[comparison.kind];
  return (
    <GlassSurface style={styles.card}>
      <Text accessibilityLiveRegion="polite" style={[styles.message, comparison.kind === 'slower' && styles.warning]}>
        {message}
      </Text>
      <View style={styles.metrics}>
        {[
          [copy.median, formatString(copy.time, { ms: Math.round(score.medianMs) })],
          [copy.lapses, String(score.lapses)],
          [copy.falseStarts, String(score.falseStarts)],
        ].map(([label, value]) => (
          <View key={label} style={styles.metric}>
            <Text style={styles.detail}>{label}</Text>
            <Text style={styles.number}>{value}</Text>
          </View>
        ))}
      </View>
    </GlassSurface>
  );
}

export default function AlertnessCheckScreen() {
  const router = useRouter();
  const navigation = useNavigation();
  const current = useRef<Run | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [notice, setNotice] = useState('');
  const [clearing, setClearing] = useState(false);
  const [allowed, setAllowed] = useState(false);

  const parked = useCallback(() => {
    const stack = navigation.getState();
    return alertnessAvailable && navigation.isFocused() && !!stack && isParkedStack(stack.routes, stack.index);
  }, [navigation]);

  const interrupt = useCallback(() => {
    if (!current.current) return;
    current.current.cancel();
    current.current = null;
    setRun(null);
    setNotice(copy.cancelled);
  }, []);

  useFocusEffect(useCallback(() => {
    if (!parked()) {
      if (router.canGoBack()) router.back();
      else router.replace('/');
      return;
    }
    setAllowed(true);
    const listener = AppState.addEventListener('change', state => {
      if (state !== 'active') interrupt();
    });
    return () => {
      listener.remove();
      interrupt();
      setAllowed(false);
    };
  }, [parked, interrupt, router]));

  const start = () => {
    if (current.current || clearing || !parked() || AppState.currentState !== 'active') return;
    current.current = beginAlertnessCheck();
    setNotice('');
    setResult(null);
    setRun(current.current);
  };

  const complete = async (owner: Run, { taps, unansweredMs }: TrialData) => {
    if (current.current !== owner) return;
    if (!parked() || AppState.currentState !== 'active') { interrupt(); return; }
    const score = scoreAlertnessCheck(taps, Date.now(), unansweredMs);
    try {
      const comparison = score && await owner.finish(score);
      if (current.current !== owner) return;
      if (score && comparison) setResult({ score, comparison });
      else setNotice(score ? copy.cancelled : copy.empty);
    } catch {
      if (current.current === owner) setNotice(copy.error);
    } finally {
      if (current.current === owner) {
        current.current = null;
        setRun(null);
      }
    }
  };

  const clear = () => Alert.alert(copy.confirm, copy.confirmDetail, [
    { text: copy.cancel, style: 'cancel' },
    { text: copy.remove, style: 'destructive', onPress: async () => {
      if (!parked() || current.current) return;
      setClearing(true);
      setResult(null);
      try { await clearAlertnessResults(); setNotice(copy.cleared); }
      catch { setNotice(copy.clearError); }
      finally { setClearing(false); }
    } },
  ]);

  if (!allowed) return null;
  if (run) {
    return (
      <Trial
        style={styles.fill}
        accessibilityLabel={copy.progress}
        onComplete={event => { void complete(run, event.nativeEvent); }}
        onCancel={() => { if (current.current === run) interrupt(); }}
      />
    );
  }
  return (
    <View style={styles.fill}>
      <AmbientBackground />
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text style={styles.eyebrow}>{copy.detail}</Text>
        <Text accessibilityRole="header" style={styles.heading}>{result ? copy.result : copy.heading}</Text>
        {result ? <ResultSummary {...result} /> : (
          <GlassSurface style={styles.card}>
            <View style={styles.example} />
            <Text style={styles.message}>{copy.instructions}</Text>
            <Text style={styles.detail}>{copy.interruption}</Text>
          </GlassSurface>
        )}
        {notice ? <Text accessibilityLiveRegion="polite" style={styles.message}>{notice}</Text> : null}
        <Text style={styles.warning}>{copy.limits}</Text>
        <TouchableOpacity accessibilityRole="button" disabled={clearing} style={styles.primary}
          onPress={result ? () => router.back() : start}>
          <Text style={styles.action}>{result ? copy.back : copy.start}</Text>
        </TouchableOpacity>
        <Text style={styles.detail}>{copy.privacy}</Text>
        <TouchableOpacity accessibilityRole="button" disabled={clearing} style={styles.clear} onPress={clear}>
          <Text style={styles.clearLabel}>{copy.clear}</Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.background },
  scroll: { padding: 22, gap: 18, paddingBottom: 48 },
  eyebrow: { color: colors.cyan, fontWeight: '700', fontSize: 14 },
  heading: { color: colors.text, fontSize: 28, fontWeight: '800', letterSpacing: -0.5 },
  card: { borderRadius: radii.large, padding: 20, gap: 16, overflow: 'hidden' },
  example: { width: 52, height: 52, backgroundColor: '#54baff', borderRadius: 26, alignSelf: 'center' },
  message: { color: colors.text, fontSize: 17, fontWeight: '600', lineHeight: 25 },
  warning: { color: '#fde68a', fontSize: 16, lineHeight: 24, fontWeight: '600' },
  detail: { color: colors.textSecondary, fontSize: 14, lineHeight: 21 },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  metric: { flexGrow: 1, gap: 4 },
  number: { color: colors.text, fontSize: 20, fontWeight: '700', fontVariant: ['tabular-nums'] },
  primary: { backgroundColor: colors.blueStrong, borderRadius: radii.medium, padding: 18 },
  action: { color: colors.text, fontSize: 17, fontWeight: '700', textAlign: 'center' },
  clear: { minHeight: 48, justifyContent: 'center' },
  clearLabel: { color: colors.cyan, fontSize: 15, textAlign: 'center', fontWeight: '600' },
});
