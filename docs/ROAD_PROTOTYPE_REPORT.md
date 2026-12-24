# D2 · Parked camera prototype

**Decision on December 12, 2026** — Block promotion. Baseline source is
`8222e89` (D1). No release or TestFlight changes.

## B · VisionCamera 5.2.4 source gate failed

Before changing the adapter, I tested the [tagged package](https://github.com/margelo/react-native-vision-camera/tree/v5.2.4/packages/react-native-vision-camera)
with `node scripts/probe-road-session.mjs /path/to/packages/react-native-vision-camera`
from native-app. Expected exit 1 on this tag. The [session contract](https://github.com/margelo/react-native-vision-camera/blob/v5.2.4/packages/react-native-vision-camera/src/specs/session/CameraSession.nitro.ts)
does not offer a pre-commit cost check. In the [Swift implementation](https://github.com/margelo/react-native-vision-camera/blob/v5.2.4/packages/react-native-vision-camera/ios/Hybrid%20Objects/HybridCameraSession.swift#L11-L87)
the owner is internal, its serial queue private, and configuration commits in
defer. A custom frame output can supply sample buffers but has no public
transaction on that queue to check both costs and veto rear activation before
commit. Reading a preview's session afterward would be too late. Reconfiguring
with only the front also resolves the surviving input with isMultiCam false
and can change its format (lines 46, 81 and 147). That fails the required
control contract for the stock adapter. It does not establish a measured stall
or rule out an upstream extension. No second probe session or vendor patch.

| Inspected tag file | SHA-256 of inspected source |
| --- | --- |
| package.json | `1bb917d00db7e3b141dbdbda21a49fcf7894a2695433ad360b13835f79e57faf` |
| src/specs/session/CameraSession.nitro.ts | `99825a812746ddfd15ddf229be61341bbc048b6094955debb0c94b01cdd59b4f` |
| ios/Hybrid Objects/HybridCameraSession.swift | `f9eb7da0b96b59b28f55b2a7c63f36cf3719274cd610e5700c7e5fcd1237ab0f` |

This is a source probe only. No v5 npm archive was installed or certified.
Keep the v4 lock and switch the isolated prototype to option A.

## A · Native fallback in a separate iOS development client

Use the internal `road-multicam-prototype` profile, Debug configuration,
bundle `com.occulert.app.cameralab`, and the iOS 27.1+ SDK and device. The
Pod condition and native bundle marker are independent of JS. The ordinary
app retains VisionCamera 4.7.3 and detector 1.10.2. The lab uses their same
declared GoogleMLKit/FaceDetection 8.0.0 requirement directly. Check the built
Podfile.lock before comparisons. No 2.1 detector, ML Kit 9, camera major
upgrade, new worklet adapter, signing, submission or OTA update.

This build opens only the parked test. Granting access and starting a test
are separate actions. Keep the mount upright in portrait. One front output
runs fast ML Kit classification and sends the latest scalar sample to the
existing setup assessment. The native direction observation uses the loaded
foreground root view. There is no video preview, account, cloud sync, alert
loop, route into monitoring, road model or recording. Stopping, losing
foreground or interruption ends the run without automatic resumption.

The selected logical pair must share a supported set. The active physical
lens, map revision, rear ID and load policy must match before enabling rear.
The graph checks the active formats and its own costs and pressure. Unsupported
defaults block the test instead of silently changing the driver format.
The rear only counts deliveries on a separate discarding queue. Five FPS in
the evaluation policy is a future analysis budget, not a sensor rate.
The native timer checks conditions every 50 ms. Heat, pressure, direction
loss, a rear gap or failed attachment latch rear off. A healthy run also
removes rear at three seconds and ends at five. The two seconds remaining
exercise the same driver queue and clock. If the whole session fails, stop.
A planned removal alone cannot establish driver health.

## Comparison and evidence

### Capture timing and coverage, December 24

The parked check now uses the same host clock for both cameras. It requires
a driver sample captured strictly between two valid rear frames, followed by
another driver sample captured after planned removal. A late inference result
cannot change which interval the frame belongs to. The rear counter rejects
missing image buffers, pre-admission frames, duplicate or decreasing timestamps,
future frames and frames more than 500 ms old.

The five-second check rejects a driver gap over 500 ms from the start request
to the first capture, between accepted samples, or through the final check.
The final decision and the last sample update use the same lock. A lens change
observed during inference or on a throttled frame invalidates the run even
if the original lens returns. Rear gaps over 600 ms from admission through
planned removal remain failures when a later frame arrives between timer
checks. These limits apply only to this parked experiment.

The screen requires elapsed time from the native run. Older lab builds lack
this evidence. For N samples, the N+1 intervals including both boundaries
must be able to cover the elapsed time at the reported maximum gap. Missing
or inconsistent timing data cannot count as a completed test.

The display separates driver sample counts, faces found and samples with
both eye probabilities available. A closed eye can have a valid probability
of zero. A missing eye cannot. Camera overlap alone cannot establish face
visibility, eye tracking accuracy, road recognition or parity with the driver
app. Only aggregate counts and the overlap result are added to the local
display. No video, images or per-frame time series are saved or sent.

The Swift fixture covers delayed inference, reversed callback order, strict
boundary times, invalid rear frames, missing eyes and physical lens changes.
The screen logic also rejects incomplete or obsolete native results. These
are synthetic checks. All physical comparison items below remain open.

| Gate | Current driver binary | Isolated candidate | Disposition |
| --- | --- | --- | --- |
| Exact build and Pods | Source baseline only | Profile prebuild generated separate bundle, no signed build | Open |
| Delivery | Numeric eyes, pose, bounds, dimensions, explicit no-face | Same fields, largest area, unavailable eye = -1, portrait leftMirrored | Source match only. Compare physical signs, dimensions, mirroring and face selection |
| Sample cadence | 100/200 ms before inference | Same intervals, serial driver, late-frame discard | Synthetic throttle, busy and exception checks passed |
| Frame ownership | v4 managed frames | Synchronous borrowed buffers and one scoped retain/release | Instrumented Swift object lifetimes passed. Hardware memory trace open |
| Driver continuity | No simultaneous rear stream | Removal preserves last driver timestamp, accepts subsequent driver samples | Injected pressure and stale-session tests passed. Physical gaps unmeasured |
| Frame age | Unmeasured | Unmeasured. Peak capture-to-native-result in ms from converted PTS | Open. JS receipt time never substitutes for capture time |
| Inference time | Unmeasured | Unmeasured. Peak native classification and scalar conversion in ms | Open |
| Alert parity | Released monitoring only | No alerts in this harness | Open. No inference of equivalence from unit tests |

Record exact builds, device, lens, formats, orientation, lighting and mount.
Using consented labeled comparisons, collect driver coverage and unavailable
eyes, capture age and inference distributions, max gaps, rear count and
samples after removal. Run pressure, unfolding, denied permission, failed
connection, interruption and rapid restart cases. A zero rear count or no
subsequent driver samples cannot pass. The screen shows local peak values for
accepted samples only. It rejects stale results over 500 ms, a lab-only
limit. Do not extrapolate timing distributions from peaks. Compare event
timelines and missed/false alerts separately against the current binary.

Physical Duo, preview integration, sustained 30/60 minute thermal and battery
runs, background restrictions, audio and Watch routes remain open. Sustained
testing is outside this short parked permission and needs separate review.
Keep this branch unmerged until parity and owner review. No road signals
enter scoring, alerts, History or fleet reporting.
