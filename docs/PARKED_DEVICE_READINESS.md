# Parked device readiness

On September 26, the user reported TestFlight 1.0.0 build 52 iPhone installation
and general functionality, Watch launch, and foreground/background urgent alert
display and wrist vibration. These observations apply only to that build.
Follow the [roadmap](APP_ROADMAP.md) and repeat the checks below on the
actual candidate. Confirm its version and build before testing.

The native package versions are recorded in `native-app/package.json`
and its lockfile. Clean installation must remain reproducible with `npm ci`;
the EAS-matching Node 22.23.1/npm 10.9.8 job and Node 24 source verification
check different runtime contracts.

The pre-drive screen now shows a read-only snapshot of front-camera availability
and permission, saved phone alert settings, optional Watch alert readiness, and
compatible-headphone motion availability. It links to the existing Settings
audio and Watch tests.

Camera permission does not mean a face is visible. Saved sound/vibration choices
do not prove that an alert was heard or felt. Watch reachability does not prove
background delivery. Headphone motion availability does not identify the current
audio route or establish a validated fatigue signal. These distinctions appear
in the screen copy; there is no overall safe-to-drive or all-devices-ready badge.

Checks run when the screen becomes focused or the app returns to the foreground,
and can be refreshed manually. Results expire after 30 seconds. Backgrounding or
leaving the screen invalidates pending reads. Duplicate refresh taps are ignored.
Each independent source has a three-second deadline; failures remain unconfirmed
without hiding other results. Failed storage reads do not masquerade as default
enabled settings.

This check does not request permissions, start camera capture or motion updates,
read health records, emit audio/haptics, change saved preferences, store results,
or upload diagnostics. It does not alter the existing safety confirmation,
monitor-start checks, scoring, or alert logic. Phone-only use remains supported.

## Navigation and alert output on iPhone

While parked, start spoken directions or set up Maps on the car display.
Keep Occulert full screen on the mounted phone with the screen unlocked.
Keep iPhone Duo folded. Switching the phone to Maps or locking it stops eye
monitoring. This workflow needs checks on the exact build and vehicle.

Pre-drive and Settings read only the output category from
[the iOS audio route](https://developer.apple.com/documentation/avfaudio/avaudiosession/currentroute).
They never activate a session, select an output or inspect device names for
this check. Bluetooth alone cannot distinguish AirPods from a car. The
snapshot can change when playback begins. The existing Settings audio test
still requires a tap and should be repeated after a change of output.

The focused screen listens for route changes while active. Each change
invalidates the previous read. The result expires after 30 seconds. A missing
bridge, an empty route or a three-second timeout leaves it unconfirmed.
The output check runs independently from the Watch and motion checks. None
of these checks changes monitoring, audio policy or alert thresholds.

Device details also show whether a new, unconfigured camera session reports
[multitasking support](https://developer.apple.com/documentation/avfoundation/avcapturesession/ismultitaskingcameraaccesssupported).
That says nothing about delivery of frames from the running monitor. This
check never enables multitasking. Keep the [Split View experiment](../native-app/docs/CAMERA_MULTITASKING_EXPERIMENT.md)
separate from the parked front/rear camera test. Neither detects road hazards.

### Parked acceptance on the candidate build

Record the build, OS, phone and Watch models, audio category and observed
results. Use no names, routes, images or Health readings. Keep the car parked.

| Setup | What to verify |
| --- | --- |
| Phone alone, then car audio or one compatible earbud | Test the sound in Settings during a spoken direction. Note if either cue is inaudible or directions fail to return to normal volume. Test phone vibration separately. |
| Disconnect during the check | Verify the prior output clears and the new category matches iOS. Retest sound. A motion permission change alone must never identify the audio output. |
| Watch active, then inactive with notifications allowed, then Focus enabled | Only a positive reply confirms receipt by the companion. Check the actual tap, delay or missed alert separately. Repeat without the Watch and verify phone alerts independently. |
| Compatible headphones with motion enabled | Stop and restart monitoring, then leave and reopen the app. Check that late samples and errors from the previous session cannot appear in the next one. |
| Optional Apple Health summary | Check the saved summary date and the separate HRV sample date before refreshing. Readings outside the seven days ending at capture are omitted. Remove the summary and verify that it stays removed. Phone setup must still work with access off or missing data. No summary may clear a driver to drive. |
| Folded Duo, then lock or switch apps | Check camera framing and eye visibility before starting. Verify monitoring stops on foreground loss. A new session requires a parked restart. |
| Separate experimental build only | Check camera continuity beside Maps, fold transitions, thermal pressure and alert audibility. Record lost frames and interruptions independently of the capability label. |

## Validation

`npm run test:native-setup` includes readiness status, stale-data, independent
failure, and timeout regressions. Also run the root `npm run verify`, native
TypeScript checks, and the iOS JavaScript bundle export.

Before treating the screen as device-verified, check the installed candidate build.

- Open pre-drive with no Watch or headphones; review the phone-only status.
- Try camera permission denied and granted. Grant/revoke access in iOS Settings
  and return; ensure the status refreshes without starting capture.
- Disable phone sound and vibration; confirm Both off appears after returning
  from app Settings. Re-enable the desired settings explicitly.
- Enable Watch alerts with the companion closed/open and with it disconnected.
  Test the wrist alert separately while parked.
- Connect/disconnect compatible headphones; compare Motion denied, permission
  pending, and available. Confirm audio availability is not inferred from motion.
- Wait 30 seconds; affirmative statuses must change to Check again.
- Rapidly refresh, visit Settings, return, and background/foreground the app;
  no old request may restore an outdated snapshot.
- Check VoiceOver and the largest supported text sizes; all actions remain usable.
- Proceed through the existing confirmations and camera setup to monitoring.

These checks require the installed native TestFlight build and any physical
accessories included in the test. Passing a bundle export or simulated readiness tests is not evidence
of real alert delivery, fatigue accuracy, or simultaneous-camera support.
