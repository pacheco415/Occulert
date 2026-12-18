import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import type { Href } from 'expo-router';
import { AmbientBackground, GlassSurface } from '../components/GlassSurface';
import { colors, radii, navigationIconStyle } from '../constants/theme';
import { updateSessionHistory } from '../lib/sessionHistory';
import { clearActiveSessionCheckpoint, loadActiveSessionCheckpoint } from '../lib/sessionRecovery';
import { ActiveSessionCheckpointUnreadableError } from '../lib/sessionRecoveryModel';
import {
  prependRecoveredSession,
  recoveredSessionFromCheckpoint,
} from '../lib/sessionRecoveryModel';
import { getManagedFleet } from '../lib/cloudSync';
import { useFleetRead } from '../hooks/useFleetRead';
import { strings } from '../lib/strings';

const copy = strings.home;

interface QuickLinkProps {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  label: string;
  detail: string;
  href: Href;
  hint?: string;
}

function QuickLink({ icon, label, detail, href, hint }: QuickLinkProps) {
  const router = useRouter();

  return (
    <GlassSurface interactive style={styles.linkCard}>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={`${label}. ${detail}`}
        accessibilityHint={hint}
        activeOpacity={0.78}
        onPress={() => router.push(href)}
        style={styles.linkButton}
      >
        <View style={styles.linkIcon}>
          <Ionicons name={icon} size={20} color={colors.cyan} />
        </View>
        <View style={styles.linkCopy}>
          <Text style={styles.linkLabel}>{label}</Text>
          <Text style={styles.linkDetail}>{detail}</Text>
        </View>
        <Ionicons name="chevron-forward" style={navigationIconStyle} size={16} color={colors.textMuted} />
      </TouchableOpacity>
    </GlassSurface>
  );
}

export default function HomeScreen() {
  const router = useRouter();
  const [recoveryState, setRecoveryState] = useState<'checking' | 'idle' | 'recovered' | 'error'>('checking');
  const [recoveryUnreadable, setRecoveryUnreadable] = useState(false);
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  const { result: fleet } = useFleetRead(getManagedFleet, recoveryState !== 'checking', false);
  const recoveryBlocksStart = recoveryState === 'checking' || recoveryState === 'error';

  useEffect(() => {
    let active = true;
    const recoverInterruptedDrive = async () => {
      if (active) setRecoveryState('checking');
      if (active) setRecoveryUnreadable(false);
      const checkpoint = await loadActiveSessionCheckpoint();
      if (!checkpoint) {
        if (active) setRecoveryState('idle');
        return;
      }
      const recovered = recoveredSessionFromCheckpoint(checkpoint);
      if (!recovered) {
        await clearActiveSessionCheckpoint(checkpoint.sessionId);
        if (active) setRecoveryState('idle');
        return;
      }
      let insertedRecovery = false;
      await updateSessionHistory<Record<string, unknown>>(sessions => {
        // A force-quit between the final history write and checkpoint cleanup
        // must never replace the complete record with an older partial copy.
        const result = prependRecoveredSession(sessions, recovered);
        insertedRecovery = result.inserted;
        return result.sessions;
      });
      await clearActiveSessionCheckpoint(recovered.sessionId);
      if (active) setRecoveryState(insertedRecovery ? 'recovered' : 'idle');
    };
    void recoverInterruptedDrive().catch(error => {
      if (active) {
        setRecoveryUnreadable(error instanceof ActiveSessionCheckpointUnreadableError);
        setRecoveryState('error');
      }
    });
    return () => { active = false; };
  }, [recoveryAttempt]);

  return (
    <SafeAreaView style={styles.container}>
      <AmbientBackground />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.topRow}>
          <GlassSurface style={styles.brandMark} tintColor="rgba(58, 124, 255, 0.38)">
            <Ionicons name="eye-outline" size={28} color={colors.text} />
          </GlassSurface>
          <View style={styles.privacyPill}>
            <View style={styles.privacyDot} />
            <Text style={styles.privacyPillText}>{copy.privacyPill}</Text>
          </View>
        </View>

        <View style={styles.hero}>
          <Text style={styles.eyebrow}>{copy.eyebrow}</Text>
          <Text style={styles.title}>{copy.title}</Text>
          <Text style={styles.subtitle}>{copy.subtitle}</Text>
        </View>

        <View style={styles.safetyBox} accessibilityRole="alert">
          <View style={styles.safetyIcon}>
            <Ionicons name="warning" size={18} color={colors.amber} />
          </View>
          <Text style={styles.safetyText}>{copy.parkedSetup}</Text>
        </View>

        {recoveryState === 'checking' && (
          <View
            accessibilityLabel={copy.recoveryChecking.accessibilityLabel}
            accessibilityLiveRegion="polite"
            style={styles.recoveryCheckingBox}
          >
            <ActivityIndicator size="small" color={colors.cyan} />
            <View style={styles.recoveryCopy}>
              <Text style={styles.recoveryCheckingTitle}>{copy.recoveryChecking.title}</Text>
              <Text style={styles.recoveryDetail}>{copy.recoveryChecking.detail}</Text>
            </View>
          </View>
        )}

        {recoveryState === 'recovered' && (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={copy.recoveryRecovered.accessibilityLabel}
            activeOpacity={0.8}
            onPress={() => router.push('/history')}
            style={styles.recoveryBox}
          >
            <View style={styles.recoveryIcon}>
              <Ionicons name="refresh-circle" size={20} color={colors.green} />
            </View>
            <View style={styles.recoveryCopy}>
              <Text style={styles.recoveryTitle}>{copy.recoveryRecovered.title}</Text>
              <Text style={styles.recoveryDetail}>{copy.recoveryRecovered.detail}</Text>
            </View>
            <Ionicons name="chevron-forward" style={navigationIconStyle} size={16} color={colors.textMuted} />
          </TouchableOpacity>
        )}

        {recoveryState === 'error' && (
          <View accessibilityRole="alert" style={styles.recoveryErrorBox}>
            <View style={styles.recoveryErrorIcon}>
              <Ionicons name="warning" size={19} color={colors.amber} />
            </View>
            <View style={styles.recoveryCopy}>
              <Text style={styles.recoveryErrorTitle}>{copy.recoveryError.title}</Text>
              <Text style={styles.recoveryDetail}>{recoveryUnreadable
                ? copy.recoveryError.unreadableDetail
                : copy.recoveryError.retryableDetail}</Text>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={copy.recoveryError.retryAccessibilityLabel}
                onPress={() => setRecoveryAttempt(attempt => attempt + 1)}
                style={styles.recoveryRetry}
              >
                <Text style={styles.recoveryRetryText}>{copy.recoveryError.retry}</Text>
              </TouchableOpacity>
              {recoveryUnreadable && (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={copy.recoveryError.reviewAccessibilityLabel}
                  onPress={() => router.push('/settings')}
                  style={styles.recoveryRetry}
                >
                  <Text style={styles.recoveryRetryText}>{copy.recoveryError.review}</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        )}

        <GlassSurface
          interactive={!recoveryBlocksStart}
          style={[styles.startSurface, recoveryBlocksStart && styles.startSurfaceDisabled]}
          tintColor="rgba(42, 105, 244, 0.58)"
        >
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={recoveryBlocksStart
              ? copy.start.blockedAccessibilityLabel
              : copy.start.readyAccessibilityLabel}
            accessibilityHint={recoveryState === 'checking'
              ? copy.start.checkingHint
              : recoveryState === 'error'
                ? copy.start.errorHint
                : copy.start.readyHint}
            accessibilityState={{ disabled: recoveryBlocksStart, busy: recoveryState === 'checking' }}
            disabled={recoveryBlocksStart}
            onPress={() => router.push('/pre-drive')}
            activeOpacity={0.82}
            style={styles.startButton}
          >
            <View style={styles.startIcon}>
              <Ionicons name="shield-checkmark" size={22} color={colors.text} />
            </View>
            <View style={styles.startCopy}>
              <Text style={styles.startLabel}>{recoveryState === 'checking' ? copy.start.checkingLabel : recoveryState === 'error' ? copy.start.errorLabel : copy.start.readyLabel}</Text>
              <Text style={styles.startDetail}>{recoveryBlocksStart ? copy.start.blockedDetail : copy.start.readyDetail}</Text>
            </View>
            <Ionicons name="arrow-forward" style={navigationIconStyle} size={20} color={colors.text} />
          </TouchableOpacity>
        </GlassSurface>

        <Text style={styles.sectionLabel}>{copy.sectionLabel}</Text>
        <View style={styles.quickLinks}>
          <QuickLink icon="time-outline" label={copy.historyLink.label} detail={copy.historyLink.detail} href="/history" />
          <QuickLink icon="options-outline" label={copy.settingsLink.label} detail={copy.settingsLink.detail} href="/settings" />
          <QuickLink icon="briefcase-outline" label={strings.operations.driverTitle}
            detail={strings.operations.homeDetail} hint={strings.operations.openHint} href="/fleet-work" />
          {fleet?.status === 'owner' && <QuickLink icon="people-outline" label={strings.fleet.title}
            detail={fleet.data.company_name} hint={strings.fleet.openHint} href="/fleet" />}
        </View>

        <Text style={styles.footer}>{copy.footer}</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  scroll: { paddingHorizontal: 22, paddingTop: 14, paddingBottom: 42 },
  topRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  brandMark: {
    width: 58,
    height: 58,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  privacyPill: {
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radii.pill,
    backgroundColor: 'rgba(53, 227, 154, 0.09)',
    borderWidth: 1,
    borderColor: 'rgba(53, 227, 154, 0.22)',
  },
  privacyDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.green },
  privacyPillText: { flexShrink: 1, color: '#8ff0c5', fontSize: 9, fontWeight: '800', letterSpacing: 0.8 },
  hero: { paddingTop: 40, paddingBottom: 28 },
  eyebrow: { color: colors.cyan, fontSize: 11, fontWeight: '800', letterSpacing: 1.6 },
  title: {
    color: colors.text,
    fontSize: 44,
    lineHeight: 47,
    fontWeight: '800',
    letterSpacing: -1.7,
    marginTop: 10,
  },
  subtitle: { color: colors.textSecondary, fontSize: 16, lineHeight: 24, marginTop: 16, maxWidth: 350 },
  safetyBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    backgroundColor: 'rgba(251, 191, 36, 0.08)',
    borderWidth: 1,
    borderColor: 'rgba(251, 191, 36, 0.24)',
    borderRadius: radii.medium,
    padding: 15,
    marginBottom: 16,
  },
  safetyIcon: {
    width: 32,
    height: 32,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(251, 191, 36, 0.1)',
  },
  safetyText: { flex: 1, color: '#f8d98b', fontSize: 13, lineHeight: 19, paddingTop: 1 },
  recoveryBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    backgroundColor: 'rgba(48, 209, 88, 0.08)',
    borderWidth: 1,
    borderColor: 'rgba(48, 209, 88, 0.28)',
    borderRadius: radii.medium,
    padding: 14,
    marginBottom: 16,
  },
  recoveryIcon: {
    width: 34,
    height: 34,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(48, 209, 88, 0.1)',
  },
  recoveryCopy: { flex: 1 },
  recoveryTitle: { color: '#b7f7cb', fontSize: 13, fontWeight: '800' },
  recoveryDetail: { color: colors.textSecondary, fontSize: 11, lineHeight: 16, marginTop: 3 },
  recoveryCheckingBox: { minHeight: 68, flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: 'rgba(100,210,255,0.07)', borderWidth: 1, borderColor: 'rgba(100,210,255,0.2)', borderRadius: radii.medium, padding: 14, marginBottom: 16 },
  recoveryCheckingTitle: { color: '#bae6fd', fontSize: 13, fontWeight: '800' },
  recoveryErrorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 11,
    backgroundColor: 'rgba(255, 214, 10, 0.07)',
    borderWidth: 1,
    borderColor: 'rgba(255, 214, 10, 0.24)',
    borderRadius: radii.medium,
    padding: 14,
    marginBottom: 16,
  },
  recoveryErrorIcon: {
    width: 34,
    height: 34,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 214, 10, 0.1)',
  },
  recoveryErrorTitle: { color: '#ffe895', fontSize: 13, fontWeight: '800' },
  recoveryRetry: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', marginTop: 5, paddingEnd: 16 },
  recoveryRetryText: { color: colors.cyan, fontSize: 12, fontWeight: '800' },
  startSurface: {
    borderRadius: radii.large,
    overflow: 'hidden',
    marginBottom: 30,
    shadowColor: '#3175f5',
    shadowOpacity: 0.25,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
  },
  startSurfaceDisabled: { opacity: 0.5, shadowOpacity: 0 },
  startButton: {
    minHeight: 86,
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: 18,
    gap: 13,
  },
  startIcon: {
    width: 46,
    height: 46,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.16)',
  },
  startCopy: { flex: 1 },
  startLabel: { color: colors.text, fontSize: 18, fontWeight: '800' },
  startDetail: { color: 'rgba(237, 246, 255, 0.72)', fontSize: 12, marginTop: 3 },
  sectionLabel: { color: colors.textMuted, fontSize: 10, fontWeight: '800', letterSpacing: 1.4, marginBottom: 10 },
  quickLinks: { gap: 10, marginBottom: 30 },
  linkCard: { borderRadius: radii.medium, overflow: 'hidden' },
  linkButton: { minHeight: 70, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  linkIcon: {
    width: 38,
    height: 38,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(76, 215, 246, 0.1)',
  },
  linkCopy: { flex: 1 },
  linkLabel: { color: colors.text, fontSize: 14, fontWeight: '700' },
  linkDetail: { color: colors.textMuted, fontSize: 11, marginTop: 2 },
  footer: { textAlign: 'center', color: colors.textMuted, fontSize: 11, lineHeight: 17, paddingHorizontal: 18 },
});
