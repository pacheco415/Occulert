// English copy for the switched-off pre-drive fatigue forecast. It stays out of
// the reviewed catalog until translators review it, because a reviewed language
// with a missing key falls back to English as a whole.
export const fatigueForecastStrings = {
  eyebrow: 'FATIGUE FORECAST · OPTIONAL',
  title: 'Drowsiness risk for this drive',
  tripLabel: 'PLANNED DRIVE',
  trip: {
    under1h: 'Under 1 hour',
    '1to2h': '1–2 hours',
    '2to4h': '2–4 hours',
    over4h: 'Over 4 hours',
  },
  sleepLabel: 'HOURS SLEPT',
  sleepPrompt: 'Apple Health has no recent sleep. Pick roughly how long you slept, or skip it.',
  sleep: {
    under5h: 'Under 5 hours',
    '5to7h': '5–7 hours',
    '7plus': '7 or more',
  },
  pickTrip: 'Pick how long you plan to drive to see the estimate.',
  level: {
    high: 'High drowsiness risk',
    elevated: 'Elevated drowsiness risk',
  },
  reason: {
    short_sleep: 'under 5 hours of sleep',
    night_start: 'starting between midnight and 6 AM',
    reduced_sleep: '5 to 7 hours of sleep',
    long_trip: 'a planned drive of 2 hours or more',
    afternoon_start: 'starting in the mid-afternoon dip',
  },
  riskHeadline: '{level}: {reason}. Consider resting before you drive.',
  lowHeadline: 'Lower risk based on what Occulert knows. Pull over if you feel tired.',
  sleepUnknown: 'Sleep is unknown, so this estimate uses only the time and drive length.',
  breakPlan: 'Plan a break at least every {hours} hours.',
  optionAccessibility: '{option}, {group}',
  limits: 'A risk estimate from published sleep, time-of-day and trip-length risk factors. It is not a check of whether you can drive, and it never blocks Continue.',
} as const;
