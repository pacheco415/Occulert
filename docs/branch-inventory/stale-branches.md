# Remote branch inventory

Observed: 2026-11-30T03:43:56.654Z. Base: `e9483810edf0d4c6d4d055b8aa438741b666a6c8` (fetched origin/main).

Remote branches other than main: **157**. Commented merged-branch review proposals: **10**. Abandoned review flags: **131**.

Open PR snapshot: 2026-11-30T03:43:52.961Z; 9 open PRs, complete pagination. See [snapshot](open-pull-requests.json).

`merged ancestry` means every branch commit is reachable from captured main, even if main later edited its files. `matching change snapshot` means the branch's net changed paths equal main (including modes and deletions); unique history may remain, so it gets no deletion proposal. `not proven` includes divergent files, ambiguous ancestry and Git errors.

Every same-repository open-PR branch is protected regardless of containment. These observations are not live deletion approval. Refetch, refresh the complete open-PR snapshot and review again before any manual deletion. A head lease detects branch movement but cannot detect a newly opened PR.

The generator reads fetched refs and never fetches or deletes branches. The companion [proposal](proposed-branch-deletions.sh) contains only comments and performs no actions if run.

Regenerate after `git fetch --prune origin` using Node 24:

```sh
node scripts/list-stale-branches.mjs --github --output=docs/branch-inventory
# Without GitHub CLI: supply a fresh complete connector snapshot explicitly.
node scripts/list-stale-branches.mjs --github --github-snapshot=docs/branch-inventory/open-pull-requests.json --output=docs/branch-inventory
```

## Abandoned review

A branch is flagged when it has no open PR in the complete snapshot and its last commit is strictly more than 45 days old at the observation time. Exactly 45 days, future or invalid dates, and missing PR metadata do not qualify. This review category may overlap merged ancestry; age does not prove that work is merged or disposable. Only proven merged ancestry can appear in the commented deletion proposal.

Net branch changes compare the unique merge base of captured main and head with that head, not the full difference from today's main. An ancestor head therefore has zero net branch changes even when main later edited its files. Changed-path counts include additions, deletions, binary files and mode-only changes; renames count as a deletion and addition. Text-line totals exclude binary contents. Zero-line paths include mode-only changes and empty-file changes. An unavailable comparison is not containment evidence.

| Branch | Last commit | Containment evidence | Net branch changes |
| --- | --- | --- | --- |
| agent/account-role-authority-20260824 | 2026-08-24T20:15:09-07:00 | not proven | 3 changed paths; +81/-9 text lines |
| agent/auth-confirmation-resend-20260816 | 2026-08-24T08:21:38-07:00 | not proven | 5 changed paths; +115/-8 text lines |
| agent/build30-improvements-20260824 | 2026-08-24T18:00:00-07:00 | not proven | 13 changed paths; +837/-409 text lines |
| agent/cloud-sync-recovery-20260815 | 2026-08-15T10:19:27-07:00 | not proven | 4 changed paths; +156/-35 text lines |
| agent/display-installed-build-20260815 | 2026-08-15T09:05:11-07:00 | not proven | 3 changed paths; +15/-1 text lines |
| agent/eas-npm10-lockfile | 2026-08-10T23:38:53-07:00 | not proven | 1 changed path; +15/-12 text lines |
| agent/eas-npm10-lockfile-repair-20260815 | 2026-08-15T08:08:19-07:00 | not proven | 1 changed path; +15/-12 text lines |
| agent/fleet-dashboard-data-states-20260815 | 2026-08-15T10:50:24-07:00 | not proven | 3 changed paths; +120/-19 text lines |
| agent/fleet-dashboard-performance-20260824 | 2026-08-24T22:18:59-07:00 | not proven | 4 changed paths; +55/-33 text lines |
| agent/fleet-gps-copy-20260815 | 2026-08-24T15:52:41-07:00 | not proven | 2 changed paths; +18/-10 text lines |
| agent/fleet-journey-cleanup-20260824 | 2026-08-24T21:21:33-07:00 | not proven | 10 changed paths; +217/-63 text lines |
| agent/fleet-web-simplification-20260824 | 2026-08-24T19:39:13-07:00 | not proven | 8 changed paths; +889/-71 text lines |
| agent/history-edit-race-20260815 | 2026-08-15T10:28:38-07:00 | not proven | 4 changed paths; +159/-31 text lines |
| agent/homepage-3d-journey-nav-repair-20260815 | 2026-08-15T19:59:17-07:00 | not proven | 7 changed paths; +165/-33 text lines; 1 binary path |
| agent/homepage-journey-recovery-20260815 | 2026-08-15T17:29:23-07:00 | not proven | 9 changed paths; +267/-80 text lines |
| agent/login-recovery-20260815 | 2026-08-15T11:13:11-07:00 | not proven | 7 changed paths; +325/-23 text lines |
| agent/manager-role-display-repair-20260816 | 2026-08-16T15:47:13-07:00 | not proven | 4 changed paths; +116/-6 text lines |
| agent/native-alert-brand-refresh | 2026-08-08T11:13:32-07:00 | not proven | 12 changed paths; +37/-10 text lines; 7 binary paths |
| agent/navigation-auth-state-repair-20260816 | 2026-08-16T14:58:48-07:00 | not proven | 7 changed paths; +158/-23 text lines |
| agent/passkey-auth-20260815 | 2026-08-15T13:16:07-07:00 | not proven | 15 changed paths; +560/-16 text lines |
| agent/passkey-mobile-repair-20260815 | 2026-08-15T13:51:50-07:00 | not proven | 6 changed paths; +75/-10 text lines |
| agent/production-stylesheet-cache-repair-20260815 | 2026-08-15T18:20:12-07:00 | not proven | 4 changed paths; +10/-7 text lines |
| agent/race-safe-watch-preference-20260815 | 2026-08-15T09:47:26-07:00 | not proven | 3 changed paths; +206/-25 text lines |
| agent/reliability-improvements-20260815 | 2026-08-15T07:58:35-07:00 | not proven | 8 changed paths; +293/-123 text lines |
| agent/replace-unsourced-homepage-stats | 2026-08-09T15:13:07-07:00 | not proven | 5 changed paths; +89/-39 text lines |
| agent/safari-passkey-loader-repair-20260815 | 2026-08-15T14:30:54-07:00 | not proven | 15 changed paths; +386/-46 text lines |
| agent/safe-stop-finder | 2026-08-10T18:39:28-07:00 | not proven | 22 changed paths; +1244/-516 text lines |
| agent/sensitivity-persistence-20260815 | 2026-08-15T10:09:14-07:00 | not proven | 2 changed paths; +35/-7 text lines |
| agent/settings-persistence-20260815 | 2026-08-15T09:58:17-07:00 | not proven | 4 changed paths; +299/-12 text lines |
| agent/site-liquid-glass-20260815 | 2026-08-15T12:53:58-07:00 | not proven | 23 changed paths; +325/-1 text lines |
| audit/github-bug-fixes | 2026-09-26T11:44:14-07:00 | not proven | 107 changed paths; +5852/-638 text lines |
| codex/account-deletion-release-20260912 | 2026-09-12T10:08:09-07:00 | not proven | 14 changed paths; +386/-13 text lines |
| codex/agent-development-rules | 2026-10-03T12:11:17-07:00 | not proven | 1 changed path; +26/-0 text lines |
| codex/android-camera-minimum | 2026-10-03T13:25:52-07:00 | not proven | 4 changed paths; +43/-1 text lines |
| codex/android-watch-linking | 2026-10-03T12:34:18-07:00 | not proven | 2 changed paths; +21/-0 text lines |
| codex/approved-upgrades-2026-09-27 | 2026-09-29T19:52:23-07:00 | merged ancestry | 0 changed paths; +0/-0 text lines |
| codex/atomic-event-quotas | 2026-10-03T12:27:35-07:00 | not proven | 5 changed paths; +144/-3 text lines |
| codex/automate-asset-releases | 2026-10-03T12:03:21-07:00 | not proven | 4 changed paths; +167/-2 text lines |
| codex/billing-customer-idempotency | 2026-09-29T21:04:14-07:00 | merged ancestry | 0 changed paths; +0/-0 text lines |
| codex/billing-webhook-permanent-errors | 2026-09-29T20:56:12-07:00 | merged ancestry | 0 changed paths; +0/-0 text lines |
| codex/bounded-fatigue-summary | 2026-10-03T11:32:58-07:00 | not proven | 8 changed paths; +833/-14 text lines |
| codex/bounded-pinned-ci | 2026-10-03T09:38:48-07:00 | not proven | 5 changed paths; +49/-15 text lines |
| codex/browser-summary-values | 2026-10-03T15:06:55-07:00 | not proven | 27 changed paths; +1735/-32 text lines |
| codex/build-30-performance-20260830 | 2026-08-30T15:26:06-07:00 | not proven | 18 changed paths; +456/-70 text lines |
| codex/complete-ci-skip-guard | 2026-10-03T12:55:44-07:00 | not proven | 1 changed path; +1/-1 text lines |
| codex/controlled-startup-evidence | 2026-10-03T16:20:34-07:00 | not proven | 4 changed paths; +65/-0 text lines |
| codex/current-development-docs | 2026-10-03T13:57:57-07:00 | not proven | 2 changed paths; +18/-32 text lines |
| codex/current-source-race-tests | 2026-09-29T21:17:20-07:00 | merged ancestry | 0 changed paths; +0/-0 text lines |
| codex/dependency-audit-reports | 2026-10-03T15:48:16-07:00 | not proven | 5 changed paths; +105/-0 text lines |
| codex/dependency-monitoring | 2026-10-03T12:24:36-07:00 | not proven | 2 changed paths; +48/-0 text lines |
| codex/durable-native-session-summary | 2026-10-03T11:49:32-07:00 | not proven | 8 changed paths; +291/-16 text lines |
| codex/durable-web-session-summary | 2026-10-03T12:16:49-07:00 | not proven | 18 changed paths; +1574/-21 text lines |
| codex/dynamic-asset-tests-20260929 | 2026-09-29T20:40:00-07:00 | merged ancestry | 0 changed paths; +0/-0 text lines |
| codex/elapsed-fatigue-experiment | 2026-10-03T13:07:01-07:00 | not proven | 19 changed paths; +1601/-20 text lines |
| codex/exclude-development-files | 2026-10-03T09:15:25-07:00 | not proven | 9 changed paths; +21/-2 text lines; 6 binary paths |
| codex/extract-driver-app-script-20260829 | 2026-08-29T10:51:43-07:00 | not proven | 11 changed paths; +480/-477 text lines |
| codex/fix-watch-transfer-crash-20260901 | 2026-09-01T21:31:29-07:00 | not proven | 9 changed paths; +116/-29 text lines |
| codex/fleet-dashboard-commercial-value-20260828 | 2026-08-28T20:57:09-07:00 | not proven | 9 changed paths; +224/-32 text lines |
| codex/full-bug-fix-20260830 | 2026-08-30T09:46:59-07:00 | not proven | 5 changed paths; +109/-24 text lines |
| codex/full-migration-replay | 2026-10-03T14:23:52-07:00 | not proven | 2 changed paths; +31/-6 text lines |
| codex/history-record-identity | 2026-10-03T11:39:13-07:00 | not proven | 2 changed paths; +29/-19 text lines |
| codex/immutable-site-assets | 2026-09-14T17:13:50-07:00 | not proven | 126 changed paths; +6598/-6440 text lines |
| codex/isolate-browser-server | 2026-10-03T13:33:44-07:00 | matching change snapshot | 1 changed path; +3/-1 text lines |
| codex/isolated-release-fixtures | 2026-10-03T12:44:48-07:00 | not proven | 1 changed path; +10/-8 text lines |
| codex/migration-readiness-report | 2026-10-03T15:55:42-07:00 | not proven | 4 changed paths; +71/-2 text lines |
| codex/monitor-runtime-performance-20260828 | 2026-08-28T19:44:57-07:00 | not proven | 6 changed paths; +331/-633 text lines |
| codex/native-parked-baseline | 2026-10-03T14:05:46-07:00 | not proven | 10 changed paths; +253/-16 text lines |
| codex/native-session-completion | 2026-10-03T15:06:18-07:00 | not proven | 8 changed paths; +225/-64 text lines |
| codex/native-setup-reliability-upgrade-20260901 | 2026-09-01T16:08:55-07:00 | not proven | 15 changed paths; +950/-32 text lines |
| codex/passkey-profile-signup | 2026-09-14T22:03:11-07:00 | not proven | 24 changed paths; +1329/-66 text lines |
| codex/performance-upgrades-20260829 | 2026-08-30T15:09:32-07:00 | not proven | 35 changed paths; +1259/-191 text lines |
| codex/pixel-ear-experiment | 2026-10-03T13:19:28-07:00 | not proven | 21 changed paths; +1662/-22 text lines |
| codex/preserve-driver-profile | 2026-10-03T09:21:55-07:00 | not proven | 4 changed paths; +46/-4 text lines |
| codex/private-static-files | 2026-10-03T13:04:57-07:00 | matching change snapshot | 2 changed paths; +8/-3 text lines |
| codex/release-process-guide | 2026-09-29T21:25:22-07:00 | merged ancestry | 0 changed paths; +0/-0 text lines |
| codex/reliable-sync-reporting-20260912 | 2026-09-13T23:48:13-07:00 | not proven | 70 changed paths; +5068/-945 text lines; 3 binary paths |
| codex/remove-obsolete-xss-header | 2026-10-03T13:29:30-07:00 | not proven | 1 changed path; +0/-4 text lines |
| codex/reserve-asset-history | 2026-10-03T13:40:51-07:00 | not proven | 3 changed paths; +39/-3 text lines |
| codex/retire-assets-2026-10-10 | 2026-10-10T14:08:29-07:00 | not proven | 36 changed paths; +833/-3394 text lines |
| codex/retire-stale-assets-2026-09-29 | 2026-09-29T20:48:22-07:00 | merged ancestry | 0 changed paths; +0/-0 text lines |
| codex/review-and-bug-templates | 2026-10-03T15:34:45-07:00 | matching change snapshot | 2 changed paths; +31/-0 text lines |
| codex/safety-alert-improvements-20260901 | 2026-09-01T19:15:40-07:00 | not proven | 20 changed paths; +483/-60 text lines; 1 binary path |
| codex/security-reporting-guidance | 2026-10-03T14:32:09-07:00 | matching change snapshot | 1 changed path; +11/-0 text lines |
| codex/self-host-mediapipe | 2026-09-14T17:34:33-07:00 | not proven | 50 changed paths; +2492/-106 text lines; 4 binary paths; 1 zero-line path |
| codex/session-cloud-outcomes | 2026-10-03T15:15:05-07:00 | not proven | 9 changed paths; +154/-12 text lines |
| codex/session-finalization-integrity | 2026-10-03T09:28:34-07:00 | not proven | 2 changed paths; +50/-5 text lines |
| codex/stable-local-session-ids | 2026-10-03T13:50:20-07:00 | not proven | 6 changed paths; +97/-13 text lines |
| codex/stale-branch-inventory | 2026-10-03T14:15:25-07:00 | not proven | 1 changed path; +34/-0 text lines |
| codex/static-asset-size-budgets | 2026-10-03T15:41:25-07:00 | not proven | 5 changed paths; +42/-2 text lines |
| codex/tasks-vision-comparison | 2026-10-03T13:54:42-07:00 | not proven | 32 changed paths; +19872/-24 text lines; 3 binary paths |
| codex/truthful-native-summaries | 2026-10-03T14:45:51-07:00 | not proven | 5 changed paths; +48/-23 text lines |
| codex/unobserved-native-telemetry | 2026-10-03T16:04:19-07:00 | not proven | 8 changed paths; +50/-17 text lines |
| codex/unskippable-ci-2026-09-29 | 2026-09-29T20:32:46-07:00 | merged ancestry | 0 changed paths; +0/-0 text lines |
| codex/validate-session-event-input | 2026-10-03T11:56:20-07:00 | not proven | 3 changed paths; +42/-17 text lines |
| codex/validate-session-recovery | 2026-10-03T09:46:40-07:00 | not proven | 2 changed paths; +52/-10 text lines |
| codex/verification-evidence-timeouts | 2026-10-03T15:27:38-07:00 | matching change snapshot | 1 changed path; +6/-3 text lines |
| codex/verification-receipts | 2026-10-03T13:19:59-07:00 | not proven | 7 changed paths; +96/-0 text lines |
| codex/verified-native-cloud-ack | 2026-10-03T16:12:31-07:00 | not proven | 3 changed paths; +37/-7 text lines |
| codex/version-browser-history | 2026-10-03T14:41:10-07:00 | not proven | 24 changed paths; +1646/-32 text lines |
| codex/version-native-history | 2026-10-03T14:38:13-07:00 | not proven | 6 changed paths; +99/-29 text lines |
| codex/watch-alert-ios-fleet-20260825 | 2026-08-25T19:22:53-07:00 | not proven | 46 changed paths; +895/-308 text lines |
| codex/web-detector-release-20260914 | 2026-09-14T16:15:32-07:00 | not proven | 35 changed paths; +913/-66 text lines; 3 binary paths |
| codex/web-fleet-affordability-20260830 | 2026-08-30T12:14:44-07:00 | not proven | 32 changed paths; +578/-118 text lines; 3 binary paths |
| dependabot/github_actions/actions/github-script-9.0.0 | 2026-10-03T23:50:36-07:00 | matching change snapshot | 1 changed path; +1/-1 text lines |
| development-readiness-2026-10-03 | 2026-10-03T08:39:08-07:00 | not proven | 3 changed paths; +90/-6 text lines |
| development/fleet-history-export | 2026-09-26T19:38:18-07:00 | not proven | 10 changed paths; +597/-26 text lines |
| development/fleet-history-filters | 2026-09-26T19:31:20-07:00 | not proven | 11 changed paths; +463/-22 text lines |
| development/history-alert-feedback | 2026-09-26T19:49:39-07:00 | not proven | 7 changed paths; +331/-91 text lines |
| development/history-summary-values | 2026-09-26T20:02:18-07:00 | not proven | 7 changed paths; +103/-17 text lines |
| development/independent-feature-work | 2026-09-26T19:19:54-07:00 | not proven | 15 changed paths; +882/-38 text lines |
| development/native-release-readiness | 2026-09-26T13:19:02-07:00 | not proven | 10 changed paths; +482/-90 text lines |
| development/pilot-readiness | 2026-09-26T14:31:37-07:00 | not proven | 23 changed paths; +552/-49 text lines |
| development/support-and-release-preparation | 2026-09-26T19:25:11-07:00 | not proven | 10 changed paths; +198/-15 text lines |
| feat/driver-startup-recovery | 2026-09-26T10:47:38-07:00 | not proven | 27 changed paths; +1520/-93 text lines |
| feat/fleet-follow-up-outcomes | 2026-09-20T21:15:06-07:00 | not proven | 13 changed paths; +518/-9 text lines |
| feat/fleet-query-indexes | 2026-09-20T21:25:50-07:00 | not proven | 6 changed paths; +97/-2 text lines |
| feat/fleet-refresh-recovery | 2026-09-26T09:30:40-07:00 | not proven | 27 changed paths; +1960/-66 text lines |
| feat/fusion-validation-session-planner | 2026-09-24T21:58:55-07:00 | not proven | 4 changed paths; +233/-14 text lines |
| feat/local-fusion-validation-dashboard | 2026-09-24T21:48:03-07:00 | not proven | 5 changed paths; +302/-3 text lines |
| feat/native-validation-lockfile | 2026-09-26T08:09:03-07:00 | not proven | 4 changed paths; +92/-3 text lines |
| feat/observation-only-sensor-fusion | 2026-09-24T21:33:21-07:00 | not proven | 9 changed paths; +823/-427 text lines |
| feat/parked-device-readiness | 2026-09-20T20:59:26-07:00 | not proven | 11 changed paths; +810/-254 text lines |
| feat/pilot-launch-checklist | 2026-09-24T22:45:15-07:00 | not proven | 7 changed paths; +124/-15 text lines |
| feat/pilot-quick-start-center | 2026-09-25T22:38:21-07:00 | not proven | 33 changed paths; +2041/-600 text lines |
| feat/privacy-safe-fleet-tv-mode | 2026-09-24T22:22:21-07:00 | not proven | 12 changed paths; +405/-5 text lines |
| feat/source-only-ux-improvements | 2026-09-23T06:48:45-07:00 | not proven | 66 changed paths; +3748/-1164 text lines |
| feat/web-pilot-reliability | 2026-09-26T08:49:44-07:00 | not proven | 37 changed paths; +1696/-204 text lines |
| fix/benchmark-input-validation | 2026-09-20T20:32:49-07:00 | not proven | 5 changed paths; +108/-26 text lines |
| fix/offline-response-body-recovery | 2026-09-26T10:11:22-07:00 | not proven | 10 changed paths; +458/-23 text lines |
| improve/approved-upgrades-sept26 | 2026-09-26T20:42:12-07:00 | not proven | 34 changed paths; +2580/-299 text lines |
| release/testflight | 2026-08-09T14:07:44-07:00 | not proven | 7 changed paths; +706/-89 text lines |

## All remote branches

| Branch | Captured head | Last commit | Containment evidence | Open PRs | Review proposal |
| --- | --- | --- | --- | --- | --- |
| agent/account-role-authority-20260824 | [7a399f61ffd7](https://github.com/pacheco415/Occulert/commit/7a399f61ffd7a66b20ce24e0a43743c4293d6c3e) | 2026-08-24T20:15:09-07:00 | not proven | none | inspect: abandoned |
| agent/auth-confirmation-resend-20260816 | [1726c4e4f75c](https://github.com/pacheco415/Occulert/commit/1726c4e4f75c487d66a9fbf2b41788ad5c6bb383) | 2026-08-24T08:21:38-07:00 | not proven | none | inspect: abandoned |
| agent/build30-improvements-20260824 | [2b920d5cca04](https://github.com/pacheco415/Occulert/commit/2b920d5cca04c478ceaa1e8e2355bb59a6cb26c5) | 2026-08-24T18:00:00-07:00 | not proven | none | inspect: abandoned |
| agent/cloud-sync-recovery-20260815 | [80a744d9cf05](https://github.com/pacheco415/Occulert/commit/80a744d9cf0564e6aa4cf37c42a651758d9a2e97) | 2026-08-15T10:19:27-07:00 | not proven | none | inspect: abandoned |
| agent/display-installed-build-20260815 | [40e7bad64b21](https://github.com/pacheco415/Occulert/commit/40e7bad64b2119c94d8775555c7e2d8357381042) | 2026-08-15T09:05:11-07:00 | not proven | none | inspect: abandoned |
| agent/eas-npm10-lockfile | [aa3204a2dfba](https://github.com/pacheco415/Occulert/commit/aa3204a2dfbaacf3404bf430c1aa0c98df2750b4) | 2026-08-10T23:38:53-07:00 | not proven | none | inspect: abandoned |
| agent/eas-npm10-lockfile-repair-20260815 | [4f5fe63605db](https://github.com/pacheco415/Occulert/commit/4f5fe63605dbcc758d237835067c402ae14069ed) | 2026-08-15T08:08:19-07:00 | not proven | none | inspect: abandoned |
| agent/fleet-dashboard-data-states-20260815 | [a3b93995e4e6](https://github.com/pacheco415/Occulert/commit/a3b93995e4e6177423d9f27ac1ace373518c7f97) | 2026-08-15T10:50:24-07:00 | not proven | none | inspect: abandoned |
| agent/fleet-dashboard-performance-20260824 | [ba2338f57385](https://github.com/pacheco415/Occulert/commit/ba2338f573859c19652d28dc38d8c9b9a000e633) | 2026-08-24T22:18:59-07:00 | not proven | none | inspect: abandoned |
| agent/fleet-gps-copy-20260815 | [124fa0c8cc6d](https://github.com/pacheco415/Occulert/commit/124fa0c8cc6de9fa99943ecfc83c25cdb2588cec) | 2026-08-24T15:52:41-07:00 | not proven | none | inspect: abandoned |
| agent/fleet-journey-cleanup-20260824 | [c664816b231a](https://github.com/pacheco415/Occulert/commit/c664816b231a2f6303c473152a492bdc0fee33ad) | 2026-08-24T21:21:33-07:00 | not proven | none | inspect: abandoned |
| agent/fleet-web-simplification-20260824 | [efd788a2812c](https://github.com/pacheco415/Occulert/commit/efd788a2812c4d20b7eb67c6257e3a907d6be3d7) | 2026-08-24T19:39:13-07:00 | not proven | none | inspect: abandoned |
| agent/history-edit-race-20260815 | [f236b7ae8031](https://github.com/pacheco415/Occulert/commit/f236b7ae8031fe4ec76856ae70a8f63ee14a194d) | 2026-08-15T10:28:38-07:00 | not proven | none | inspect: abandoned |
| agent/homepage-3d-journey-nav-repair-20260815 | [32ae96ae02c3](https://github.com/pacheco415/Occulert/commit/32ae96ae02c3d4acb0c702ddb993b10da13abdbf) | 2026-08-15T19:59:17-07:00 | not proven | none | inspect: abandoned |
| agent/homepage-journey-recovery-20260815 | [f1b859a920c2](https://github.com/pacheco415/Occulert/commit/f1b859a920c2d1e326f8926e57048ef7627206e3) | 2026-08-15T17:29:23-07:00 | not proven | none | inspect: abandoned |
| agent/login-recovery-20260815 | [3bdc460bad7e](https://github.com/pacheco415/Occulert/commit/3bdc460bad7e798b00c3643906f7f360dce0e080) | 2026-08-15T11:13:11-07:00 | not proven | none | inspect: abandoned |
| agent/manager-role-display-repair-20260816 | [05e9daee7005](https://github.com/pacheco415/Occulert/commit/05e9daee7005b68ca9a3f4bedc051974275a69b7) | 2026-08-16T15:47:13-07:00 | not proven | none | inspect: abandoned |
| agent/native-alert-brand-refresh | [ae27bbfecb4c](https://github.com/pacheco415/Occulert/commit/ae27bbfecb4c89ed99ce333cc5ce4f56da0a59ef) | 2026-08-08T11:13:32-07:00 | not proven | none | inspect: abandoned |
| agent/navigation-auth-state-repair-20260816 | [acf82d28510d](https://github.com/pacheco415/Occulert/commit/acf82d28510d92ea0a77359b796c4d03b67cc788) | 2026-08-16T14:58:48-07:00 | not proven | none | inspect: abandoned |
| agent/passkey-auth-20260815 | [7c8f6b12ed73](https://github.com/pacheco415/Occulert/commit/7c8f6b12ed730f7b7ac972487082022f881703f3) | 2026-08-15T13:16:07-07:00 | not proven | none | inspect: abandoned |
| agent/passkey-mobile-repair-20260815 | [f88c1f259407](https://github.com/pacheco415/Occulert/commit/f88c1f259407b6763d87c938552257729d10ef80) | 2026-08-15T13:51:50-07:00 | not proven | none | inspect: abandoned |
| agent/production-stylesheet-cache-repair-20260815 | [b49af561e5a5](https://github.com/pacheco415/Occulert/commit/b49af561e5a5636577d97efcf8be07491811b9b7) | 2026-08-15T18:20:12-07:00 | not proven | none | inspect: abandoned |
| agent/race-safe-watch-preference-20260815 | [b9cef90780a5](https://github.com/pacheco415/Occulert/commit/b9cef90780a57f16ecdfb226ad401ca2372b2932) | 2026-08-15T09:47:26-07:00 | not proven | none | inspect: abandoned |
| agent/reliability-improvements-20260815 | [240f751458d2](https://github.com/pacheco415/Occulert/commit/240f751458d2ace0cfb98acb4bcdb7d7b1a1efbb) | 2026-08-15T07:58:35-07:00 | not proven | none | inspect: abandoned |
| agent/replace-unsourced-homepage-stats | [0cb649907e7a](https://github.com/pacheco415/Occulert/commit/0cb649907e7a88c7c75ef412f1a3bc753f8646c8) | 2026-08-09T15:13:07-07:00 | not proven | none | inspect: abandoned |
| agent/safari-passkey-loader-repair-20260815 | [8cbcb9ea1665](https://github.com/pacheco415/Occulert/commit/8cbcb9ea1665393bde709330099dc3440a524318) | 2026-08-15T14:30:54-07:00 | not proven | none | inspect: abandoned |
| agent/safe-stop-finder | [5b3995cb9a18](https://github.com/pacheco415/Occulert/commit/5b3995cb9a1853fcfbd3f0c1e646f53e0d61dd7a) | 2026-08-10T18:39:28-07:00 | not proven | none | inspect: abandoned |
| agent/sensitivity-persistence-20260815 | [55c3cc9050fa](https://github.com/pacheco415/Occulert/commit/55c3cc9050faf7a53bbd2db55c8422e694194d72) | 2026-08-15T10:09:14-07:00 | not proven | none | inspect: abandoned |
| agent/settings-persistence-20260815 | [9ce5c35339ae](https://github.com/pacheco415/Occulert/commit/9ce5c35339aeb39fca5f7d21ce972f7c17192cc7) | 2026-08-15T09:58:17-07:00 | not proven | none | inspect: abandoned |
| agent/site-liquid-glass-20260815 | [cc1eb71181c5](https://github.com/pacheco415/Occulert/commit/cc1eb71181c51ac43b84ff14b48d14f88a1e1b7b) | 2026-08-15T12:53:58-07:00 | not proven | none | inspect: abandoned |
| audit/github-bug-fixes | [f50559ccfc54](https://github.com/pacheco415/Occulert/commit/f50559ccfc54600a1bc0c57af444749152952a77) | 2026-09-26T11:44:14-07:00 | not proven | none | inspect: abandoned |
| claude/vision-roadmap | [374bed28f7d5](https://github.com/pacheco415/Occulert/commit/374bed28f7d5ccf627cc03c5b9e8cfb80a13cb32) | 2026-10-28T19:44:39-07:00 | not proven | none | keep / inspect |
| codex/account-deletion-release-20260912 | [acc7a8cd9fbd](https://github.com/pacheco415/Occulert/commit/acc7a8cd9fbd00738a8b3e46fda416e58b7e90c4) | 2026-09-12T10:08:09-07:00 | not proven | none | inspect: abandoned |
| codex/agent-development-rules | [590579131f0c](https://github.com/pacheco415/Occulert/commit/590579131f0c23cd74d239bad43da1cb26d28cfd) | 2026-10-03T12:11:17-07:00 | not proven | none | inspect: abandoned |
| codex/alert-notification-tag | [7d2e0521f786](https://github.com/pacheco415/Occulert/commit/7d2e0521f7866e30e07af6d52498260b1c409fff) | 2026-11-13T06:56:08Z | not proven | none | keep / inspect |
| codex/android-camera-minimum | [49f0c1c8b78f](https://github.com/pacheco415/Occulert/commit/49f0c1c8b78f2f6a6706bdb607277aaaeedfa824) | 2026-10-03T13:25:52-07:00 | not proven | none | inspect: abandoned |
| codex/android-watch-linking | [1b5272e61114](https://github.com/pacheco415/Occulert/commit/1b5272e61114f626adbd7dfe1bb9df82c19c53be) | 2026-10-03T12:34:18-07:00 | not proven | none | inspect: abandoned |
| codex/approved-upgrades-2026-09-27 | [3f5bc5895645](https://github.com/pacheco415/Occulert/commit/3f5bc589564540ed890552f81063531215ac017f) | 2026-09-29T19:52:23-07:00 | merged ancestry | none | review merged branch |
| codex/asset-build-proposal | [6816edca70c8](https://github.com/pacheco415/Occulert/commit/6816edca70c8a7c6dfab12a6dd6bbfd7b01b5414) | 2026-11-24T16:51:09-08:00 | not proven | [#517](https://github.com/pacheco415/Occulert/pull/517) | keep: open PR |
| codex/atomic-event-quotas | [0ac0ab771acc](https://github.com/pacheco415/Occulert/commit/0ac0ab771acc25265acf5eadf4177f33b7bfcb5a) | 2026-10-03T12:27:35-07:00 | not proven | none | inspect: abandoned |
| codex/automate-asset-releases | [d23ee9288593](https://github.com/pacheco415/Occulert/commit/d23ee9288593b049e36575feb7556715a5c0c17e) | 2026-10-03T12:03:21-07:00 | not proven | none | inspect: abandoned |
| codex/billing-customer-idempotency | [87820dd8aebf](https://github.com/pacheco415/Occulert/commit/87820dd8aebfe127044d5dadb937c49819fe6cad) | 2026-09-29T21:04:14-07:00 | merged ancestry | none | review merged branch |
| codex/billing-webhook-permanent-errors | [74c429561e0d](https://github.com/pacheco415/Occulert/commit/74c429561e0d6ef08166f101a0c2e178548675eb) | 2026-09-29T20:56:12-07:00 | merged ancestry | none | review merged branch |
| codex/bounded-fatigue-summary | [64c30a764625](https://github.com/pacheco415/Occulert/commit/64c30a7646255939e4d0dec60c69b86b34221bf8) | 2026-10-03T11:32:58-07:00 | not proven | none | inspect: abandoned |
| codex/bounded-pinned-ci | [40b113711fdb](https://github.com/pacheco415/Occulert/commit/40b113711fdb6bb630723070994718eb0f30edf4) | 2026-10-03T09:38:48-07:00 | not proven | none | inspect: abandoned |
| codex/branch-cleanup-list | [b68d47b7ada0](https://github.com/pacheco415/Occulert/commit/b68d47b7ada090d1346ff8d975ecac8550a9be09) | 2026-11-29T08:36:51-08:00 | not proven | [#550](https://github.com/pacheco415/Occulert/pull/550) | keep: open PR |
| codex/browser-summary-values | [f480d891af45](https://github.com/pacheco415/Occulert/commit/f480d891af4519074c3a34eb65361db8c23e2aeb) | 2026-10-03T15:06:55-07:00 | not proven | none | inspect: abandoned |
| codex/build-30-performance-20260830 | [9ac85d1a7530](https://github.com/pacheco415/Occulert/commit/9ac85d1a7530bd2ac492a23d435033b7b37b9519) | 2026-08-30T15:26:06-07:00 | not proven | none | inspect: abandoned |
| codex/complete-ci-skip-guard | [bae5efa30615](https://github.com/pacheco415/Occulert/commit/bae5efa30615901a212fc3ee4ca47b8c3a22b111) | 2026-10-03T12:55:44-07:00 | not proven | none | inspect: abandoned |
| codex/controlled-startup-evidence | [a9c92b421795](https://github.com/pacheco415/Occulert/commit/a9c92b421795c17378fd68d9780191b86f00fdbc) | 2026-10-03T16:20:34-07:00 | not proven | none | inspect: abandoned |
| codex/csv-export-download | [cc417ad91347](https://github.com/pacheco415/Occulert/commit/cc417ad913470e50b9d7a2dc24a9d42d4ab41737) | 2026-11-29T19:17:10-08:00 | not proven | [#564](https://github.com/pacheco415/Occulert/pull/564) | keep: open PR |
| codex/current-development-docs | [f7451a75a998](https://github.com/pacheco415/Occulert/commit/f7451a75a9982da54539b896e4140bb034c48c5f) | 2026-10-03T13:57:57-07:00 | not proven | none | inspect: abandoned |
| codex/current-source-race-tests | [07e9577d8efb](https://github.com/pacheco415/Occulert/commit/07e9577d8efb4f75780a2540116d51903d02f400) | 2026-09-29T21:17:20-07:00 | merged ancestry | none | review merged branch |
| codex/dashboard-demo-grammar | [49d7645384d0](https://github.com/pacheco415/Occulert/commit/49d7645384d077369fe75970d8901a5df707d202) | 2026-11-29T19:15:58-08:00 | not proven | [#565](https://github.com/pacheco415/Occulert/pull/565) | keep: open PR |
| codex/dependency-audit-reports | [977114d76e9d](https://github.com/pacheco415/Occulert/commit/977114d76e9ddd66c0cc6272c107a259e94ebd6f) | 2026-10-03T15:48:16-07:00 | not proven | none | inspect: abandoned |
| codex/dependency-monitoring | [4dc033df3fad](https://github.com/pacheco415/Occulert/commit/4dc033df3fadb7d153f4d5f500e2d6af3b10e3fa) | 2026-10-03T12:24:36-07:00 | not proven | none | inspect: abandoned |
| codex/durable-native-session-summary | [97b5ad99d1dd](https://github.com/pacheco415/Occulert/commit/97b5ad99d1dd3272ce169b38a3831a2800edac6a) | 2026-10-03T11:49:32-07:00 | not proven | none | inspect: abandoned |
| codex/durable-web-session-summary | [7c04f235294b](https://github.com/pacheco415/Occulert/commit/7c04f235294b83c3998560e8b7a12718d444eb03) | 2026-10-03T12:16:49-07:00 | not proven | none | inspect: abandoned |
| codex/dynamic-asset-tests-20260929 | [2e100a27ac15](https://github.com/pacheco415/Occulert/commit/2e100a27ac15f575abbfb314a8bb07cc0789ca3c) | 2026-09-29T20:40:00-07:00 | merged ancestry | none | review merged branch |
| codex/elapsed-fatigue-experiment | [3c4b148e2f32](https://github.com/pacheco415/Occulert/commit/3c4b148e2f324106b8c79f35a336954a670a9ca3) | 2026-10-03T13:07:01-07:00 | not proven | none | inspect: abandoned |
| codex/event-occurred-at | [a6aa1bf49c5b](https://github.com/pacheco415/Occulert/commit/a6aa1bf49c5b589ea7ed3585ce33473d8e0c70b5) | 2026-10-28T19:03:41-07:00 | not proven | none | keep / inspect |
| codex/exclude-development-files | [70263555de1f](https://github.com/pacheco415/Occulert/commit/70263555de1f7ddb608a9f143216c929e49b8b80) | 2026-10-03T09:15:25-07:00 | not proven | none | inspect: abandoned |
| codex/expo-patch-lock-resolution | [6ed9a312ecfa](https://github.com/pacheco415/Occulert/commit/6ed9a312ecfa6ee5b2f660a2bc72f003617518e0) | 2026-11-17T14:11:29-08:00 | matching change snapshot | none | keep / inspect |
| codex/extract-driver-app-script-20260829 | [e6ed4b65d29e](https://github.com/pacheco415/Occulert/commit/e6ed4b65d29ef943251c49de86f815c91b7d4518) | 2026-08-29T10:51:43-07:00 | not proven | none | inspect: abandoned |
| codex/fix-watch-transfer-crash-20260901 | [6d156099d3e5](https://github.com/pacheco415/Occulert/commit/6d156099d3e5649ca23f484bf033c0b56b0cc022) | 2026-09-01T21:31:29-07:00 | not proven | none | inspect: abandoned |
| codex/fleet-ask-client-timeout | [5f6b4e2e482d](https://github.com/pacheco415/Occulert/commit/5f6b4e2e482d2b37dd767756c5e791bddf304b93) | 2026-11-23T21:49:00-08:00 | not proven | none | keep / inspect |
| codex/fleet-dashboard-commercial-value-20260828 | [beeeda78413b](https://github.com/pacheco415/Occulert/commit/beeeda78413ba6eef0cc4df307002f8a07c904ee) | 2026-08-28T20:57:09-07:00 | not proven | none | inspect: abandoned |
| codex/fleet-header-brand | [c74aa8a7ad24](https://github.com/pacheco415/Occulert/commit/c74aa8a7ad24c9fe9f7af1bb001f6a61ceac1da4) | 2026-11-29T19:32:29-08:00 | merged ancestry | none | review merged branch |
| codex/fleet-offboarding | [cabb047e3de9](https://github.com/pacheco415/Occulert/commit/cabb047e3de9db23c1ce6ecd6182a49e989f5021) | 2026-10-29T22:03:53-07:00 | not proven | none | keep / inspect |
| codex/full-bug-fix-20260830 | [3b56c85cf67e](https://github.com/pacheco415/Occulert/commit/3b56c85cf67ec118b2374ad74142851f0b179264) | 2026-08-30T09:46:59-07:00 | not proven | none | inspect: abandoned |
| codex/full-migration-replay | [343f07800b89](https://github.com/pacheco415/Occulert/commit/343f07800b89836b304c0baa35a486bf5ebeec8d) | 2026-10-03T14:23:52-07:00 | not proven | none | inspect: abandoned |
| codex/hero-claim | [255a18ccd3bd](https://github.com/pacheco415/Occulert/commit/255a18ccd3bd21cba5859a344f756ffe80fcbd7d) | 2026-11-29T18:15:47-08:00 | not proven | [#538](https://github.com/pacheco415/Occulert/pull/538) | keep: open PR |
| codex/history-record-identity | [a48f44c627ab](https://github.com/pacheco415/Occulert/commit/a48f44c627abc20e3cf823856e6fb29de76bc9df) | 2026-10-03T11:39:13-07:00 | not proven | none | inspect: abandoned |
| codex/immutable-site-assets | [32bc010822e8](https://github.com/pacheco415/Occulert/commit/32bc010822e83ff2ba667fd7937932e21fa7f3d2) | 2026-09-14T17:13:50-07:00 | not proven | none | inspect: abandoned |
| codex/isolate-browser-server | [f5b0dc17981b](https://github.com/pacheco415/Occulert/commit/f5b0dc17981b6bedeeb204247aae664b8a52bf14) | 2026-10-03T13:33:44-07:00 | matching change snapshot | none | inspect: abandoned |
| codex/isolated-release-fixtures | [042536d48eb2](https://github.com/pacheco415/Occulert/commit/042536d48eb28bd1fc73df3d31580342c6f5f3a4) | 2026-10-03T12:44:48-07:00 | not proven | none | inspect: abandoned |
| codex/migration-readiness-report | [84e0342b217f](https://github.com/pacheco415/Occulert/commit/84e0342b217f51bdf29b292c977662b5dd22e02f) | 2026-10-03T15:55:42-07:00 | not proven | none | inspect: abandoned |
| codex/mobile-language-picker | [2a1fc0030ec6](https://github.com/pacheco415/Occulert/commit/2a1fc0030ec6268d66f9e695305ffa53b5d9ffdf) | 2026-11-29T19:16:40-08:00 | not proven | [#562](https://github.com/pacheco415/Occulert/pull/562) | keep: open PR |
| codex/monitor-runtime-performance-20260828 | [c6b91b576576](https://github.com/pacheco415/Occulert/commit/c6b91b576576813f84aa1f233a64f9c8fe1e4ddb) | 2026-08-28T19:44:57-07:00 | not proven | none | inspect: abandoned |
| codex/native-parked-baseline | [746df43e52ae](https://github.com/pacheco415/Occulert/commit/746df43e52aeb7c373d9e6556deb37a047a00adb) | 2026-10-03T14:05:46-07:00 | not proven | none | inspect: abandoned |
| codex/native-session-completion | [912663e1d08a](https://github.com/pacheco415/Occulert/commit/912663e1d08a13a1ff7a3b9b56dfb736a1c56075) | 2026-10-03T15:06:18-07:00 | not proven | none | inspect: abandoned |
| codex/native-setup-reliability-upgrade-20260901 | [6f7995e18a6f](https://github.com/pacheco415/Occulert/commit/6f7995e18a6fbb825d6284a9855a5715db3f738f) | 2026-09-01T16:08:55-07:00 | not proven | none | inspect: abandoned |
| codex/native-test-renderer | [c43297bbb585](https://github.com/pacheco415/Occulert/commit/c43297bbb5853052df4323e2c59baaeca2a7cffd) | 2026-11-29T17:24:27-08:00 | not proven | [#551](https://github.com/pacheco415/Occulert/pull/551) | keep: open PR |
| codex/passkey-profile-signup | [7e1557f17d63](https://github.com/pacheco415/Occulert/commit/7e1557f17d63155e0be1306c19a1a8ba66da5aa8) | 2026-09-14T22:03:11-07:00 | not proven | none | inspect: abandoned |
| codex/performance-upgrades-20260829 | [096762bef6ab](https://github.com/pacheco415/Occulert/commit/096762bef6ab1737afdb2e40f6d7fbafd2bac36c) | 2026-08-30T15:09:32-07:00 | not proven | none | inspect: abandoned |
| codex/pixel-ear-experiment | [c5ae3d254047](https://github.com/pacheco415/Occulert/commit/c5ae3d2540471c0640e40188b13f65abb95d2c62) | 2026-10-03T13:19:28-07:00 | not proven | none | inspect: abandoned |
| codex/preserve-driver-profile | [9fbfd34f018f](https://github.com/pacheco415/Occulert/commit/9fbfd34f018f1a8ab0984f54df81660662090c6a) | 2026-10-03T09:21:55-07:00 | not proven | none | inspect: abandoned |
| codex/private-static-files | [73cf51737b6a](https://github.com/pacheco415/Occulert/commit/73cf51737b6a28111786c45a15885330c161d753) | 2026-10-03T13:04:57-07:00 | matching change snapshot | none | inspect: abandoned |
| codex/release-process-guide | [5dd7a3942274](https://github.com/pacheco415/Occulert/commit/5dd7a39422745f563726a0852e2dc39a5c2d0aca) | 2026-09-29T21:25:22-07:00 | merged ancestry | none | review merged branch |
| codex/reliable-sync-reporting-20260912 | [81e9f5ef2e63](https://github.com/pacheco415/Occulert/commit/81e9f5ef2e6345b9e74f2b9e947b0de58320306a) | 2026-09-13T23:48:13-07:00 | not proven | none | inspect: abandoned |
| codex/remove-obsolete-xss-header | [5d1902fec21d](https://github.com/pacheco415/Occulert/commit/5d1902fec21d8dabc7614c342db5b6e654682c91) | 2026-10-03T13:29:30-07:00 | not proven | none | inspect: abandoned |
| codex/remove-occulert-sync | [8828f5348688](https://github.com/pacheco415/Occulert/commit/8828f5348688293f36c49f5ac6f386cafbc51aa4) | 2026-11-13T06:55:56Z | not proven | none | keep / inspect |
| codex/report-body-string | [01eb5588928d](https://github.com/pacheco415/Occulert/commit/01eb5588928df53a7d523f0c85a490fa6972e613) | 2026-11-29T17:23:08-08:00 | not proven | [#554](https://github.com/pacheco415/Occulert/pull/554) | keep: open PR |
| codex/reserve-asset-history | [4db2aad17952](https://github.com/pacheco415/Occulert/commit/4db2aad17952e32514b2c8a4ad4401537fd83783) | 2026-10-03T13:40:51-07:00 | not proven | none | inspect: abandoned |
| codex/retire-assets-2026-10-10 | [fe047bebf503](https://github.com/pacheco415/Occulert/commit/fe047bebf503fea12d6bd430cd71353ef1c847e8) | 2026-10-10T14:08:29-07:00 | not proven | none | inspect: abandoned |
| codex/retire-stale-assets-2026-09-29 | [d3063c1ce87a](https://github.com/pacheco415/Occulert/commit/d3063c1ce87af1aa022c5a5c823def3199f7bc64) | 2026-09-29T20:48:22-07:00 | merged ancestry | none | review merged branch |
| codex/review-and-bug-templates | [cc89cf5703fd](https://github.com/pacheco415/Occulert/commit/cc89cf5703fd7a349f192a085a764695e0e962ac) | 2026-10-03T15:34:45-07:00 | matching change snapshot | none | inspect: abandoned |
| codex/safety-alert-improvements-20260901 | [6ecdf875c4e1](https://github.com/pacheco415/Occulert/commit/6ecdf875c4e10ff80318c6b476e14ad7856f20c4) | 2026-09-01T19:15:40-07:00 | not proven | none | inspect: abandoned |
| codex/score-formula-provenance | [6ee4bd3a84ae](https://github.com/pacheco415/Occulert/commit/6ee4bd3a84ae3e406b75575b8b7c40ba2af0a34c) | 2026-11-29T18:19:22-08:00 | not proven | [#553](https://github.com/pacheco415/Occulert/pull/553) | keep: open PR |
| codex/security-reporting-guidance | [ff97a110d24b](https://github.com/pacheco415/Occulert/commit/ff97a110d24bbdb1c9669aef78d8df172d36fc9e) | 2026-10-03T14:32:09-07:00 | matching change snapshot | none | inspect: abandoned |
| codex/self-host-mediapipe | [a5849d6203a8](https://github.com/pacheco415/Occulert/commit/a5849d6203a882a311bf652191b08828a1121879) | 2026-09-14T17:34:33-07:00 | not proven | none | inspect: abandoned |
| codex/session-cloud-outcomes | [c1c86f91ac19](https://github.com/pacheco415/Occulert/commit/c1c86f91ac19d1a9fdbe7ef6307beaf340705db1) | 2026-10-03T15:15:05-07:00 | not proven | none | inspect: abandoned |
| codex/session-finalization-integrity | [db95f12441b8](https://github.com/pacheco415/Occulert/commit/db95f12441b8051848f25ae0aa20c92b38b49fd4) | 2026-10-03T09:28:34-07:00 | not proven | none | inspect: abandoned |
| codex/session-log-reset | [bba6ee6d4f85](https://github.com/pacheco415/Occulert/commit/bba6ee6d4f852b22b2257fb065b81c959dc30bfa) | 2026-11-13T06:56:00Z | not proven | none | keep / inspect |
| codex/stable-local-session-ids | [18b47f217d4c](https://github.com/pacheco415/Occulert/commit/18b47f217d4ca94a8d7a99d89605127deb430bfa) | 2026-10-03T13:50:20-07:00 | not proven | none | inspect: abandoned |
| codex/stale-branch-inventory | [9945eb231d04](https://github.com/pacheco415/Occulert/commit/9945eb231d04c8a6ec92ae3320e23041c60bea46) | 2026-10-03T14:15:25-07:00 | not proven | none | inspect: abandoned |
| codex/static-asset-size-budgets | [aeef38671bdf](https://github.com/pacheco415/Occulert/commit/aeef38671bdfa0e684aeddaaeb87e3eae6b0e180) | 2026-10-03T15:41:25-07:00 | not proven | none | inspect: abandoned |
| codex/sw-exact-origin | [6ac31a19d35e](https://github.com/pacheco415/Occulert/commit/6ac31a19d35e7e305bc6be35d1ad454a0adfd1d5) | 2026-10-25T10:24:15-07:00 | not proven | none | keep / inspect |
| codex/sw-same-origin-cache | [fb426f4dc392](https://github.com/pacheco415/Occulert/commit/fb426f4dc392ed9263c30f0145cd6abca3b7c49e) | 2026-10-25T10:21:39-07:00 | not proven | none | keep / inspect |
| codex/tasks-blink-replay-prepared | [9ebf99413506](https://github.com/pacheco415/Occulert/commit/9ebf994135062dd3d507049e250d3b2fc164ea49) | 2026-11-17T15:03:14-08:00 | merged ancestry | none | review merged branch |
| codex/tasks-vision-comparison | [4c71a7329da4](https://github.com/pacheco415/Occulert/commit/4c71a7329da42174e631d93909814c47c786c0ac) | 2026-10-03T13:54:42-07:00 | not proven | none | inspect: abandoned |
| codex/truthful-native-summaries | [e5bd74b25a26](https://github.com/pacheco415/Occulert/commit/e5bd74b25a26e5e1912018c47be6a0e02e80cbe7) | 2026-10-03T14:45:51-07:00 | not proven | none | inspect: abandoned |
| codex/unobserved-native-telemetry | [4dd6b6d9746d](https://github.com/pacheco415/Occulert/commit/4dd6b6d9746da6fcbb9addfed3b4bbd11d7b0b52) | 2026-10-03T16:04:19-07:00 | not proven | none | inspect: abandoned |
| codex/unskippable-ci-2026-09-29 | [d73ddaae81ef](https://github.com/pacheco415/Occulert/commit/d73ddaae81efb283ee88688b58b06bafafe537bf) | 2026-09-29T20:32:46-07:00 | merged ancestry | none | review merged branch |
| codex/validate-session-event-input | [42efc3d3356e](https://github.com/pacheco415/Occulert/commit/42efc3d3356ea2a11b5ac2230b44fb398a13beec) | 2026-10-03T11:56:20-07:00 | not proven | none | inspect: abandoned |
| codex/validate-session-recovery | [439b512542de](https://github.com/pacheco415/Occulert/commit/439b512542de81777e72cab57efcef036cd7e199) | 2026-10-03T09:46:40-07:00 | not proven | none | inspect: abandoned |
| codex/verification-evidence-timeouts | [9e126e9cd706](https://github.com/pacheco415/Occulert/commit/9e126e9cd7068f33fe7f131021092296696c04bd) | 2026-10-03T15:27:38-07:00 | matching change snapshot | none | inspect: abandoned |
| codex/verification-receipts | [0043f21e329a](https://github.com/pacheco415/Occulert/commit/0043f21e329aac50dddd5904417303fd28605712) | 2026-10-03T13:19:59-07:00 | not proven | none | inspect: abandoned |
| codex/verified-native-cloud-ack | [0afa2f912cb2](https://github.com/pacheco415/Occulert/commit/0afa2f912cb21a95d0ccf382ebf2ea362bd7c5a2) | 2026-10-03T16:12:31-07:00 | not proven | none | inspect: abandoned |
| codex/verify-android-concurrent-camera-probe | [ffd59d8ffca6](https://github.com/pacheco415/Occulert/commit/ffd59d8ffca6066b7923b22742303389d3dccd40) | 2026-11-17T14:33:16-08:00 | not proven | none | keep / inspect |
| codex/verify-tasks-blink-replay | [631bf9f86753](https://github.com/pacheco415/Occulert/commit/631bf9f867535d2c3246f193463b2031fa36e643) | 2026-11-17T15:03:22-08:00 | not proven | none | keep / inspect |
| codex/version-browser-history | [e8f6940743c0](https://github.com/pacheco415/Occulert/commit/e8f6940743c03423a46062d27b889070cc7cc970) | 2026-10-03T14:41:10-07:00 | not proven | none | inspect: abandoned |
| codex/version-native-history | [59540e61cabd](https://github.com/pacheco415/Occulert/commit/59540e61cabdf9ce803a9efc23e623e0745b8278) | 2026-10-03T14:38:13-07:00 | not proven | none | inspect: abandoned |
| codex/watch-alert-ios-fleet-20260825 | [70bd960054d8](https://github.com/pacheco415/Occulert/commit/70bd960054d846ce2ad4491600d3a6a7d7ce70b0) | 2026-08-25T19:22:53-07:00 | not proven | none | inspect: abandoned |
| codex/web-detector-release-20260914 | [e335eb40f909](https://github.com/pacheco415/Occulert/commit/e335eb40f90945f6630881ecb54de669358dec18) | 2026-09-14T16:15:32-07:00 | not proven | none | inspect: abandoned |
| codex/web-fleet-affordability-20260830 | [829b3665df05](https://github.com/pacheco415/Occulert/commit/829b3665df05511caabf96f6c77b59d40320aaf4) | 2026-08-30T12:14:44-07:00 | not proven | none | inspect: abandoned |
| dependabot/github_actions/actions/github-script-9.0.0 | [a1a54babd8ef](https://github.com/pacheco415/Occulert/commit/a1a54babd8efa86cd3bb11f5b34fb5380a8a817b) | 2026-10-03T23:50:36-07:00 | matching change snapshot | none | inspect: abandoned |
| dependabot/github_actions/weekly-actions-1a2b6da459 | [a47a3390ab8f](https://github.com/pacheco415/Occulert/commit/a47a3390ab8fe1e785f81a6c7135fe0ab90cb139) | 2026-11-07T15:23:09Z | not proven | none | keep / inspect |
| dependabot/npm_and_yarn/eslint-10.14.0 | [42bc918b0cde](https://github.com/pacheco415/Occulert/commit/42bc918b0cde46722187408fdb2c1f59acf9b34f) | 2026-11-08T02:11:23Z | not proven | none | keep / inspect |
| development-readiness-2026-10-03 | [1dd2a2b403d5](https://github.com/pacheco415/Occulert/commit/1dd2a2b403d58e26148d8e0a0e972975ec7aa19d) | 2026-10-03T08:39:08-07:00 | not proven | none | inspect: abandoned |
| development/fleet-history-export | [40ecf21dc016](https://github.com/pacheco415/Occulert/commit/40ecf21dc016c1474110564d96836c0f4ef7104b) | 2026-09-26T19:38:18-07:00 | not proven | none | inspect: abandoned |
| development/fleet-history-filters | [2f7891d36762](https://github.com/pacheco415/Occulert/commit/2f7891d367628c498a778689ff33a43f2bc16076) | 2026-09-26T19:31:20-07:00 | not proven | none | inspect: abandoned |
| development/history-alert-feedback | [432f1c7940d6](https://github.com/pacheco415/Occulert/commit/432f1c7940d6e7511861ee8d79d9acb7dc9864b2) | 2026-09-26T19:49:39-07:00 | not proven | none | inspect: abandoned |
| development/history-summary-values | [570933cfd683](https://github.com/pacheco415/Occulert/commit/570933cfd683868cc54597d8fbb642867d643799) | 2026-09-26T20:02:18-07:00 | not proven | none | inspect: abandoned |
| development/independent-feature-work | [0e2876315d4f](https://github.com/pacheco415/Occulert/commit/0e2876315d4f77fed6efac0c4a194aa525801667) | 2026-09-26T19:19:54-07:00 | not proven | none | inspect: abandoned |
| development/native-release-readiness | [f16730b985b2](https://github.com/pacheco415/Occulert/commit/f16730b985b2cc1eedea4b1fed00297fc658476f) | 2026-09-26T13:19:02-07:00 | not proven | none | inspect: abandoned |
| development/pilot-readiness | [d647586fe84e](https://github.com/pacheco415/Occulert/commit/d647586fe84ea31af9a5289d4963289c64dc01d7) | 2026-09-26T14:31:37-07:00 | not proven | none | inspect: abandoned |
| development/support-and-release-preparation | [753dea7bdedc](https://github.com/pacheco415/Occulert/commit/753dea7bdedc9c356bb2b5d072bbab0419668528) | 2026-09-26T19:25:11-07:00 | not proven | none | inspect: abandoned |
| feat/driver-startup-recovery | [030391b02ff7](https://github.com/pacheco415/Occulert/commit/030391b02ff73402360e5f35695f4897e12562c3) | 2026-09-26T10:47:38-07:00 | not proven | none | inspect: abandoned |
| feat/fleet-follow-up-outcomes | [61e7c4a15da1](https://github.com/pacheco415/Occulert/commit/61e7c4a15da1221eb3a92e170ef0b48d9a8b25de) | 2026-09-20T21:15:06-07:00 | not proven | none | inspect: abandoned |
| feat/fleet-query-indexes | [a4ff3d19233f](https://github.com/pacheco415/Occulert/commit/a4ff3d19233f8f1ffb1dc551fc27688c1cb0f0a8) | 2026-09-20T21:25:50-07:00 | not proven | none | inspect: abandoned |
| feat/fleet-refresh-recovery | [d3af4085eb13](https://github.com/pacheco415/Occulert/commit/d3af4085eb13ac58ab0bd2ed3e5c0d5cd704bc95) | 2026-09-26T09:30:40-07:00 | not proven | none | inspect: abandoned |
| feat/fusion-validation-session-planner | [42b8f341d29c](https://github.com/pacheco415/Occulert/commit/42b8f341d29c412c1a7ea97ac5e060e83043376f) | 2026-09-24T21:58:55-07:00 | not proven | none | inspect: abandoned |
| feat/local-fusion-validation-dashboard | [3fd6562dd753](https://github.com/pacheco415/Occulert/commit/3fd6562dd753df7f24e4f0914b06fedd2b5c8fea) | 2026-09-24T21:48:03-07:00 | not proven | none | inspect: abandoned |
| feat/native-validation-lockfile | [9cc2656bc0b2](https://github.com/pacheco415/Occulert/commit/9cc2656bc0b2736ebf22bcb8a467f3df667f63f3) | 2026-09-26T08:09:03-07:00 | not proven | none | inspect: abandoned |
| feat/observation-only-sensor-fusion | [7b6d57c8a9c0](https://github.com/pacheco415/Occulert/commit/7b6d57c8a9c0f980a171b237803a81fd0e458c2d) | 2026-09-24T21:33:21-07:00 | not proven | none | inspect: abandoned |
| feat/parked-device-readiness | [f2356608e3e4](https://github.com/pacheco415/Occulert/commit/f2356608e3e4a88fe3cbd0f69617912afa200807) | 2026-09-20T20:59:26-07:00 | not proven | none | inspect: abandoned |
| feat/pilot-launch-checklist | [e0fd230619f2](https://github.com/pacheco415/Occulert/commit/e0fd230619f2b6e4b13a05e08cc1f3cb9ebf3fde) | 2026-09-24T22:45:15-07:00 | not proven | none | inspect: abandoned |
| feat/pilot-quick-start-center | [391a14f18f8f](https://github.com/pacheco415/Occulert/commit/391a14f18f8f8febac1265ff88e51e2cd4f34023) | 2026-09-25T22:38:21-07:00 | not proven | none | inspect: abandoned |
| feat/privacy-safe-fleet-tv-mode | [9d3d4846d134](https://github.com/pacheco415/Occulert/commit/9d3d4846d13442357f0253e00bc863f7b6b644ba) | 2026-09-24T22:22:21-07:00 | not proven | none | inspect: abandoned |
| feat/source-only-ux-improvements | [2b2a8d7caad7](https://github.com/pacheco415/Occulert/commit/2b2a8d7caad79f5c2fc4116f9268f0e4b9e705c8) | 2026-09-23T06:48:45-07:00 | not proven | none | inspect: abandoned |
| feat/web-pilot-reliability | [287f332f2c0e](https://github.com/pacheco415/Occulert/commit/287f332f2c0e716b3f86bb21e2ba754ee6d98721) | 2026-09-26T08:49:44-07:00 | not proven | none | inspect: abandoned |
| fix/benchmark-input-validation | [416948e983c1](https://github.com/pacheco415/Occulert/commit/416948e983c173e8bd8f88c59cf75baf90c50c76) | 2026-09-20T20:32:49-07:00 | not proven | none | inspect: abandoned |
| fix/offline-response-body-recovery | [cffcf5b9c97d](https://github.com/pacheco415/Occulert/commit/cffcf5b9c97dfb63d4f094b10d5ed3757a08a066) | 2026-09-26T10:11:22-07:00 | not proven | none | inspect: abandoned |
| improve/approved-upgrades-sept26 | [97a4bafb59aa](https://github.com/pacheco415/Occulert/commit/97a4bafb59aad1faf33393a855d5259a7569b96d) | 2026-09-26T20:42:12-07:00 | not proven | none | inspect: abandoned |
| release/testflight | [0cba473b6019](https://github.com/pacheco415/Occulert/commit/0cba473b601940ddcdb1843ff0c6b96ba4350f86) | 2026-08-09T14:07:44-07:00 | not proven | none | inspect: abandoned |
| review/parked-check-pilot-step | [3608c0cc6b2d](https://github.com/pacheco415/Occulert/commit/3608c0cc6b2d1aa5b50b927b0ebf119b089c3dfb) | 2026-11-13T07:23:35Z | not proven | none | keep / inspect |
