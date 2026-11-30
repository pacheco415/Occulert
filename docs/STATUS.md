# Occulert status

These are dated snapshots. Source, deployment, build availability and device tests are separate.

- Inspected source (origin/main): `e9483810edf0d4c6d4d055b8aa438741b666a6c8`.
- Source commit date: 2026-11-29T19:42:51-08:00.

- Production website: Deployment receipts are kept private; no current receipt is published here.

- Internal TestFlight dashboard: 1.0.0 (62) showed Testing in the assigned group on 2026-11-14 (Pacific).
- TestFlight source: `bf7abe0bce2db34947b2f59f4989c3f1457266e8`.
- Upload marked Complete on 2026-11-14 (Pacific). [Delivery handoff](RELEASE_2026-11-23.md)
- The [November 27 TestFlight candidate](RELEASE_2026-11-27.md) at `82e97af` and the inspected main have the identical complete `native-app` Git tree `ae9d3e612bee95091678c6db01a0dc5ce5a0d649`. This comparison describes source. The latest recorded internal delivery remains build 62.
- Current Apple availability, replacement upload and remote build counter: Not checked.
- Physical acceptance for build 62: Not recorded.
- Native changes waiting for a build: 54 files differ from the TestFlight source.
  - native-app/app/\_layout.tsx
  - native-app/app/index.tsx
  - native-app/app/settings.tsx
  - native-app/components/history/HistoryFilters.tsx
  - native-app/components/history/HistorySessionCard.tsx
  - 49 more; inspect the source comparison before preparing a binary.

- Open PRs (2026-11-30T03:43:52.961Z): 9 total; 9 Codex, 0 Dependabot, 0 other; 1 draft.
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
