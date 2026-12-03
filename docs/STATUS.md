# Occulert status

These are dated snapshots. Source, deployment, build availability and device tests are separate.

- Inspected source (origin/main): `372142f73e2e2e4aed728daa47b269344cef7811`.
- Source commit date: 2026-12-02T19:10:16-08:00.

- Production website: Deployment receipts are kept private; no current receipt is published here.

- Internal TestFlight dashboard: 1.0.0 (62) showed Testing in the assigned group on 2026-11-14 (Pacific).
- TestFlight source: `bf7abe0bce2db34947b2f59f4989c3f1457266e8`.
- Upload marked Complete on 2026-11-14 (Pacific). [Delivery handoff](RELEASE_2026-11-23.md)
- The November 29 private build and submission succeeded for `2959df4`. Build 62 above is the last dated Apple dashboard observation in this repository. [Submission workflow](https://github.com/pacheco415/Occulert/actions/runs/46336185477)
- PR #575 updated Expo and Router after the December 2 build stopped before EAS queued a binary. Its merged source passed Site Audit, Browser Smoke Tests and Native App Typecheck. The next candidate requires a fresh exact-main preflight. [December 2 candidate and parked checks](RELEASE_2026-12-02.md)
- Current Apple availability, replacement upload and remote build counter: Not checked.
- Physical acceptance for build 62: Not recorded.
- Native source comparison against build 62: 63 files differ from the TestFlight source.
  - native-app/app/\_layout.tsx
  - native-app/app/fleet.tsx
  - native-app/app/index.tsx
  - native-app/app/settings.tsx
  - native-app/components/CloudSyncCard.tsx
  - 58 more; inspect the source comparison before preparing a binary.

- Open PRs (2026-12-03T03:44:56.589Z): 11 total; 11 Codex, 0 Dependabot, 0 other; 1 draft.
- Production migrations: Operational receipts are kept private; no ledger or access-control details are published here.

Next steps:

1. Verify candidate changes against current main before release.
2. Review the native release intent and exact-build device checklist for the inspected source; a build remains a separate action.
3. Record parked iPhone Silent-mode Safari/PWA alerts, Watch delivery and exact-build device checks.
4. Keep production receipts private; verify deployment prerequisites before enabling dependent features.
5. Review remaining security and consent changes, then benchmark parked detector flags before changing released alerts.

Refresh the Git facts with `npm run status -- --write` in a current full-history checkout.
Supply only approved public snapshots in `docs/status-observations.json` and a complete PR snapshot in
`docs/status-pull-requests.json`; optional `--observations FILE`, `--pull-requests FILE` and `--ref REF` override them.
The tool performs no network requests, deployments, builds, database changes or external writes.
See [product scope and evidence rules](APP_ROADMAP.md) and [earlier records](archive/APP_ROADMAP_2026-09-28.md).
