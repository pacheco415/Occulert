import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors, radii } from '../constants/theme';
import { formatString } from '../lib/strings/format.ts';
import { fatigueForecastStrings as copy } from '../lib/strings/fatigueForecast.ts';
import {
  FORECAST_SLEEP_CHOICES,
  FORECAST_TRIP_CHOICES,
  forecastFatigue,
  type FatigueForecast,
} from '../lib/fatigueForecast.ts';

type Props = {
  /** Sleep from the stored Apple Health summary, or null when unavailable. */
  healthSleepMinutes: number | null;
  /** Injected for tests. Defaults to the phone's current local time. */
  now?: () => Date;
};

export function forecastHeadline(forecast: FatigueForecast): string {
  if (forecast.level === 'low') return copy.lowHeadline;
  return formatString(copy.riskHeadline, {
    level: copy.level[forecast.level],
    reason: copy.reason[forecast.reasons[0]],
  });
}

export function FatigueForecastCard({ healthSleepMinutes, now = () => new Date() }: Props) {
  const [tripId, setTripId] = useState<string | null>(null);
  const [sleepId, setSleepId] = useState<string | null>(null);
  const healthSleep = typeof healthSleepMinutes === 'number' && Number.isFinite(healthSleepMinutes) ? healthSleepMinutes : null;
  const trip = FORECAST_TRIP_CHOICES.find(choice => choice.id === tripId) ?? null;
  const pickedSleep = FORECAST_SLEEP_CHOICES.find(choice => choice.id === sleepId) ?? null;
  const sleepMinutes = healthSleep ?? pickedSleep?.minutes ?? null;
  const forecast = useMemo(() => trip ? forecastFatigue({
    sleepMinutes24h: sleepMinutes,
    startAt: now(),
    plannedDriveMinutes: trip.minutes,
  }) : null, [trip, sleepMinutes, now]);

  const option = (group: string, label: string, selected: boolean, onPress: () => void) => (
    <TouchableOpacity
      key={label}
      accessibilityRole="radio"
      accessibilityLabel={formatString(copy.optionAccessibility, { option: label, group })}
      accessibilityState={{ selected }}
      activeOpacity={0.8}
      onPress={onPress}
      style={[styles.option, selected && styles.optionSelected]}
    >
      <Text style={[styles.optionText, selected && styles.optionTextSelected]}>{label}</Text>
    </TouchableOpacity>
  );

  return (
    <View style={styles.card} testID="fatigue-forecast-card">
      <View style={styles.heading}>
        <View style={styles.icon}>
          <Ionicons name="moon" size={18} color="#a78bfa" />
        </View>
        <View style={styles.headingCopy}>
          <Text style={styles.eyebrow}>{copy.eyebrow}</Text>
          <Text style={styles.title}>{copy.title}</Text>
        </View>
      </View>

      <Text style={styles.label}>{copy.tripLabel}</Text>
      <View style={styles.options} accessibilityRole="radiogroup">
        {FORECAST_TRIP_CHOICES.map(choice => option(copy.tripLabel, copy.trip[choice.id], tripId === choice.id,
          () => setTripId(current => current === choice.id ? null : choice.id)))}
      </View>

      {healthSleep === null && (
        <>
          <Text style={styles.label}>{copy.sleepLabel}</Text>
          <Text style={styles.detail}>{copy.sleepPrompt}</Text>
          <View style={styles.options} accessibilityRole="radiogroup">
            {FORECAST_SLEEP_CHOICES.map(choice => option(copy.sleepLabel, copy.sleep[choice.id], sleepId === choice.id,
              () => setSleepId(current => current === choice.id ? null : choice.id)))}
          </View>
        </>
      )}

      {forecast ? (
        <View accessibilityLiveRegion="polite" style={[styles.result, forecast.level !== 'low' && styles.resultRisk]}>
          <Text style={styles.headline}>{forecastHeadline(forecast)}</Text>
          {!forecast.sleepKnown && <Text style={styles.detail}>{copy.sleepUnknown}</Text>}
          {forecast.breakEveryMinutes !== null && (
            <Text style={styles.detail}>{formatString(copy.breakPlan, { hours: String(forecast.breakEveryMinutes / 60) })}</Text>
          )}
        </View>
      ) : (
        <Text style={styles.detail}>{copy.pickTrip}</Text>
      )}

      <Text style={styles.limits}>{copy.limits}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.material,
    borderWidth: 1,
    borderColor: colors.glassBorder,
    borderRadius: radii.large,
    padding: 18,
    marginBottom: 16,
  },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  icon: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    backgroundColor: 'rgba(167,139,250,0.12)',
  },
  headingCopy: { flex: 1 },
  eyebrow: { color: '#a78bfa', fontSize: 10, fontWeight: '900', letterSpacing: 0.8 },
  title: { color: colors.text, fontSize: 17, fontWeight: '800', marginTop: 2 },
  label: { color: colors.textMuted, fontSize: 9, fontWeight: '800', letterSpacing: 0.5, marginTop: 14 },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  option: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: radii.small,
    borderWidth: 1,
    borderColor: colors.glassBorder,
    backgroundColor: colors.backgroundRaised,
  },
  optionSelected: { borderColor: '#a78bfa', backgroundColor: 'rgba(167,139,250,0.18)' },
  optionText: { color: colors.textSecondary, fontSize: 12, fontWeight: '700' },
  optionTextSelected: { color: colors.text },
  result: {
    marginTop: 14,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.glassBorder,
    backgroundColor: colors.backgroundRaised,
  },
  resultRisk: { borderColor: '#fbbf24' },
  headline: { color: colors.text, fontSize: 14, fontWeight: '800', lineHeight: 20 },
  detail: { color: colors.textSecondary, fontSize: 11, lineHeight: 17, marginTop: 8 },
  limits: { color: colors.textMuted, fontSize: 10, lineHeight: 15, marginTop: 10 },
});
