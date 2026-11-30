# Safety score provenance

Occulert's score is a client-reported prototype metric, not a determination of
fitness to drive. Browser and native scores must not be compared as if one
point carried the same meaning across devices.

| Source | Recorded score when the session has scored samples |
| --- | --- |
| Browser, MediaPipe EAR | `max(0, 100 - round(0.65 × maxFatigue) - 8 × alerts - 3 × headNods - 5 × microsleeps - round(totalDistractionMs / 20000))` |
| Native app completion | `max(0, 100 - round(0.65 × maxFatigue) - 8 × alerts)` |

The formulas are implemented in [web session metrics](../src/metrics.js) and
[native session completion](../native-app/lib/sessionCompletion.ts). Current
sessions with no scored samples have no score. A measured zero remains a
score, and historical records are not recalculated.

The dashboard's recent-driver, pilot-window and per-driver averages flag a
mixture of client-declared detector pipelines among their scored records
and flag unknown sources rather than inferring them. The complete-period
report knows the detector counts for all stored sessions, not which pipelines
produced the scores. It flags possible mixing or missing provenance, not an
exact breakdown of the scored subset. Combined averages are descriptive
only. The local browser history average covers browser-saved records, not
protected records or native history. Fleet Ask receives aggregate counts,
exposure and ratios, not the average score; it does not estimate one.
