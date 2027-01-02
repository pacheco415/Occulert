# Occulert documentation

New here, or just want to ship a change? Read [Start here](START_HERE.md) first.

For details, start with [Status](STATUS.md) for dated source, deployment, TestFlight and
migration facts, then the [development roadmap](APP_ROADMAP.md) for product
scope and evidence requirements. Specialist documents below explain contracts
and procedures; [archived roadmap records](archive/APP_ROADMAP_2026-09-28.md)
and dated release notes preserve historical evidence.

- [Future capability proposals; select each task separately](VISION_ROADMAP.md)
- [Backend implementation and next steps](BACKEND_ROADMAP.md)
- [Detection evidence and future upgrades](FACIAL_RECOGNITION_ROADMAP.md)
- [Verified 2026–2028 phone, Watch, headphone and glasses roadmap](DEVICE_ROADMAP_2026_2028.md)
- [Performance targets and validation](PERFORMANCE_ROADMAP.md)
- [Beta test and pilot evidence plan](BETA_TEST_PLAN.md)
- [Accuracy benchmark](ACCURACY_BENCHMARK.md)
- [Event-level alert observation benchmark](EVENT_BENCHMARK.md)
- [Road model benchmark and authorized device exports](ROAD_MODEL_BENCHMARK.md)
- [Corroboration replay: fixture runner, no results](CORROBORATION_REPLAY.md)
- [One-page pilot overview](PILOT_OVERVIEW.md)
- [Pilot recruitment package: qualification and unsent emails](PILOT_OUTREACH.md)
- [30-day pilot scorecard and voluntary feedback](PILOT_SCORECARD.md)
- [Physical device acceptance protocol, blank pending real tests](DEVICE_ACCEPTANCE.md)
- [Fleet pricing and self-sufficiency worksheet](UNIT_ECONOMICS.md)
- [Stripe test-mode billing preparation](BILLING_INTEGRATION.md)
- [Support intake and triage runbook](SUPPORT_RUNBOOK.md)
- [Parked device readiness](PARKED_DEVICE_READINESS.md)
- [Safe stop handoff](SAFE_STOP_HANDOFF.md)
- [Protected fleet follow-ups](FLEET_FOLLOWUPS.md)
- [Fleet query indexes](FLEET_QUERY_PERFORMANCE.md)
- [Self-hosted MediaPipe runtime](MEDIAPIPE_RUNTIME.md)
- [Passwordless profile onboarding](PASSKEY_ONBOARDING.md)
- [Dated technical audit](AUDIT.md)
- [November 8 native release intent for the next TestFlight build](RELEASE_2026-11-08.md)
- [September 21 release evidence](RELEASE_2026-09-21.md)
- [September 21 source stabilization record](SOURCE_STABILIZATION_2026-09-21.md)

## Asset versions

`asset-versions.json` maps source names to immutable filenames. When editing an
immutable asset, use a new version suffix, update every reference (imports,
service-worker lists, Vercel headers, tests), and update `asset-integrity.json`.
Never publish different bytes at an existing immutable URL. Keep superseded
assets for at least 14 days after their runtime references are removed so clients
holding older documents can still load them. `npm run audit:site`
verifies integrity, references, font preconnects, and extracted-page boundaries.
HTML, manifest.json, and sw.js always revalidate.
