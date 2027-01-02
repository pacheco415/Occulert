# Occulert Native App

This directory contains the React Native (Expo) iPhone and Apple Watch source.
A saved private Android preview exists; no public Android release or physical
Android acceptance is recorded.

The latest recorded internal TestFlight delivery is **1.0.0 (62)** from
`bf7abe0bce2db34947b2f59f4989c3f1457266e8`. Apple showed Testing in the assigned group on November 14, 2026. This build predates the native fleet dashboard. See the [distribution record](../docs/STATUS.md) for the dated evidence and physical acceptance status.

The earlier private TestFlight **1.0.0 (56)** came from
`0d11ad22b66baab61ea9db6456bfaed837871537`.
Its October 3 release receipt and device checklist are [archived here](../docs/RELEASE_2026-10-04.md).

Historical build-52 source remains
`969849b0c551edb2de6f9230cbeecdce89346b6f`. On September 26, the user reported
build-52 iPhone installation/general functionality, Watch launch and
foreground/background urgent display/wrist vibration passes. Reported devices
were iPhone 17 Pro Max/iOS 27.2 and Apple Watch Ultra 4, with Watch software
described as 27.2; these details were not independently verified. Exact delay,
Focus/permission variations and individual accessory, safe-stop, recovery,
accessibility and battery/heat checks remain undocumented. Earlier
build-15/19/36 and build-49 feedback applies only to those exact builds.

Production EAS uses remote build numbers and automatic increment. Keep the
existing project, bundle and App Store identities; the next number is pending
remote assignment. Source changes and automated checks do not accept a binary
on physical devices.

## Fleet owner access

Sign in under Settings with the email and password for the account that owns the fleet. The native dashboard shows a read-only recent summary and opens the full website in the browser. Home offers the shortcut after the server confirms ownership. See [fleet scope and TestFlight device checks](../docs/NATIVE_FLEET_DASHBOARD.md).

The [optional iPhone dispatch reminder](../docs/DISPATCH_PUSH.md) is disabled
in standard builds. It has its own permission and enrollment steps and leaves
the camera monitor and Watch alerts unchanged.

## Why Native?

The PWA at occulert.com is the top-of-funnel entry point, but it has critical limitations:

- Camera and MediaPipe processing pauses when the screen locks or the browser is backgrounded
- No access to HealthKit (iOS) or Google Health Connect (Android) for HRV/sleep data
- No access to Bluetooth earbud accelerometer APIs
- No push notifications
- No real wakelock guarantee on iOS Safari

Native adds device APIs and a packaged Watch companion, but camera monitoring
still requires the foreground. Permission, accessory availability, and physical
alert delivery remain separate checks.

## Stack

- **React Native** via [Expo](https://expo.dev) - fastest path from web skills to native
- **TypeScript** - strongly typed for safety-critical logic
- **VisionCamera + ML Kit** - foreground camera access and on-device face/eye
  analysis
- **ML Kit face pose** - experimental pitch-cycle observations for future
  head-nod validation
- **React Native HealthKit** (iOS) - optional read-only HRV and sleep context
- **Watch UserNotifications** - explicit opt-in backup wrist notifications
- **Expo Haptics** - vibration alerts

## Setup

### Prerequisites
- Node 24 from `.nvmrc`; native CI also clean-installs with npm 10.9.8 on Node 24
- Use the project's Expo CLI through `npx expo`; native features need a custom development or TestFlight build
- iOS: Expo SDK 58 / React Native 0.88 with Xcode 27.1; the production EAS profile uses `sdk-58`
- Android source requires API 26 or later; the earlier private preview finished,
  while this candidate still needs its own build and physical acceptance

### Install
```bash
cd native-app
npm ci --include=dev
npm run verify
```

Verification includes dependency checks, TypeScript, compiled camera-binding
compatibility checks, audio lifecycle fixtures and
mounted History interactions using the actual TSX components with React. The
History fixtures substitute native storage, navigation and sharing bridges;
they do not establish physical device or signed-binary acceptance.

The native lockfile temporarily pins `glob` 14.0.6 for Apple target generation
and Expo configuration, and `minimatch` 11.0.9 for Expo fingerprinting. These
scoped overrides address GHSA-3g3m-2fjr-6pw4 (cancelled traversal continues)
and GHSA-g3hv-75wg-m249 (pattern preprocessing amplification) while preserving
the Expo 58, React Native and Apple target versions. They cross the upstream
consumers' declared major-version ranges, so updating or removing them requires
the dependency regressions, Expo configuration/autolinking checks, complete
native verification and macOS Watch generation/packaging gate. The regressions
exercise normal patterns, fingerprint exclusions/re-inclusions, cancellation
through every glob consumer and bounded rejection of hostile patterns.
Keep the dependency audit report and npm 10.9.8 EAS install check; do not replace
compatibility validation with an automatic major SDK downgrade.

The [unanswered-alert observer](../docs/UNANSWERED_ALERT_OBSERVATION.md) is a
default-off local experiment. It counts only aggregate candidates following
accepted critical phone software output and further fresh closed-eye samples;
it sends no messages and establishes neither perception nor vehicle movement.
Ordinary sessions collect none of these diagnostics. Root verification covers
its pure model; native verification also covers the actual output/analysis
adapters, local recovery and privacy boundaries.

The separately default-off [phone activity experiment](../docs/MOTION_ACTIVITY_OBSERVATION.md)
can label those local counts with fresh activity estimates after an explicit
Start. Automotive and stationary classifications can overlap and do not prove
vehicle movement. Both experiment flags must be enabled; ordinary sessions
make no new activity requests. Device permission and transition acceptance
remain open, and no messaging or alert changes are included.

Settings also contains optional [Apple emergency-readiness guides](../docs/EMERGENCY_READINESS_GUIDANCE.md),
linked from Pre-drive for review while safely parked. They explain Medical ID,
contacts, Emergency SOS, supported Crash Detection, Ultra Siren and Watch haptics
through Apple’s own instructions. Occulert does not inspect or change those
settings, activate emergency features or confirm readiness. This is reference
guidance; exact-build readability and browser-return checks remain open.

SDK 58 generates the UIKit scene lifecycle during prebuild. The current camera
stack still requires a physical-device build: Google ML Kit 8 excludes arm64
simulators, while the iPhone Duo simulator runs only arm64. Do not clear that
exclusion to claim simulator support. See [upgrade details](UPGRADE_README.md).
The separate [Simulator Trace variant](docs/SIMULATOR_TRACE.md) omits ML Kit
and feeds the real scoring path with synthetic input for layout/flow checks.

### Run
```bash
# iOS Simulator layout/scoring variant, with synthetic input
npm run ios:simulator-trace -- --device SIMULATOR_UUID

# Android emulator  
npx expo start --android

# Start the custom native development client; Expo Go cannot run these native modules
npx expo start --dev-client
```

## Project Structure

```
native-app/
|-- app/                    # Expo Router screens
|   |-- index.tsx           # Landing / home screen
|   |-- monitor.tsx         # Main monitoring screen (camera)
|   |-- pre-drive.tsx       # Parked checks + optional local Health context
|   |-- history.tsx         # History state, storage and asynchronous actions
|   `-- settings.tsx        # Sensitivity + preferences
|-- components/
|   |-- AlertSystem.tsx     # Alert triggering + haptics + audio
|   |-- CloudSyncCard.tsx   # Optional protected account sync
|   |-- history/           # Typed History filters, cards, reviews and diagnostics
|   `-- SensitivitySlider.tsx # Low/Med/High sensitivity control
|-- hooks/
|   `-- useEyeTracking.ts   # Eye openness + PERCLOS scoring
|-- lib/
|   |-- headNodDetector.ts  # Experimental face-pitch observation state machine
|   |-- history*Model.ts    # Pure review/filter models; original record indices retained
|   |-- historyShareMessage.ts # Existing summary and aggregate export whitelists
|   |-- sessionHistory.ts   # Serialized local session storage
|   |-- strings.ts          # Released English UI catalog + key-parity helpers
|   |-- strings/            # Domain copy, named formatter, hidden language drafts
|   `-- watchBridge.ts      # iPhone-to-Watch alert delivery
|-- constants/
|   `-- thresholds.ts       # Native sensitivity presets
|-- targets/
|   `-- occulert-watch/     # SwiftUI watchOS companion
|-- package.json
|-- app.json                # Expo config
`-- tsconfig.json
```

## UI copy

Home, Monitor, History, Settings and Pre-drive now read their UI copy from the
typed `lib/strings.ts` catalog, including navigation, accessibility text,
dialogs and their presentation helpers. This advances
[Vision Task 6.1](../docs/VISION_ROADMAP.md#task-61--native-localization).
Released wording remains English. Named templates preserve the existing
numeric/date formatting and History export output.

The seven other web-driver languages (`es`, `fr`, `pt`, `de`, `ar`, `zh`, `ja`)
each have a complete **unreviewed native translation draft**. They are hidden:
the app checks the device language at launch and uses English for unknown
or unreviewed languages. A reviewed catalog must pass validation before its
copy and layout direction can be used. Arabic selects right-to-left layout
when reviewed. Settings identifies the spoken cues as English.

`npm run test:strings` checks migrated files for hard-coded JSX, copy properties,
alert configurations and confirmation text. It also checks every draft key,
named placeholder, non-empty value, hidden-language gate and selected exact
English safety contracts. See [native localization](docs/LOCALIZATION.md) for
catalog structure, validation and the required fluent review before release.

## Phase Milestones

Build-15/19/52 statuses below describe dated evidence. They do not establish
physical acceptance of build 56 or the next release candidate.

| Milestone | Status |
|-----------|--------|
| Expo project initialized | Done - scaffold created |
| Native eye probability + PERCLOS scoring | Implemented - ML Kit + `useEyeTracking.ts`; browser EAR is a separate pipeline |
| Foreground camera monitoring (iOS) | Done - session-scoped `useKeepAwake` + VisionCamera in `monitor.tsx` |
| Screen-off / app-backgrounded camera monitoring | Not supported - keep the app foregrounded |
| Sensitivity slider | Done - `SensitivitySlider.tsx` + AsyncStorage |
| Alert system (haptic + audio) | Done - `AlertSystem.tsx` - expo-haptics + expo-audio |
| Earlier sustained-closure escalation | Source complete - prominent alert at 600 ms, stronger stage at 1.2 s; physical calibration pending |
| Foreground-loss spoken warning | Source complete - camera stops and a local warning begins immediately; physical validation pending |
| Apple Watch companion + wrist haptics | Build 52 user-reported launch and foreground/background urgent alert display/wrist vibration passes; exact timing and Focus/permission variations remain undocumented |
| Per-session pre-drive safety confirmation | Done - required before monitoring |
| Structured session alert review | Implemented - local felt-right / false / missed / late labels |
| Structured session test conditions | Done - private TestFlight build 15 |
| Pilot test-condition coverage summary | Done - private TestFlight build 15 |
| Tester-reported battery use + phone heat | Done - private TestFlight build 15 |
| Collapsible session reviews + completion status | Done - private TestFlight build 15 |
| Per-session app version + native build stamp | Done - private TestFlight build 15 |
| Local false/missed alert pattern summary | Done - private TestFlight build 15 |
| Pilot review checkpoint | Implemented - local 10-session Medium progress summary; not measured accuracy |
| Optional protected cloud session sync | Implemented - secure sign-in + explicit consent |
| Head-nod detection | Experimental local camera and compatible-headphone observations; does not trigger alerts or sync |
| HealthKit HRV/sleep integration | Done - optional read-only local context validated in private TestFlight build 19 |
| Pre-drive risk score screen | Foundation in source - factual sleep/HRV context only; no score or alert influence |
| Private iOS distribution | Saved receipt: TestFlight 1.0.0 (56), finished build/submission and Apple VALID / IN_BETA_TESTING; physical acceptance unrecorded. Next-release source and device checks are listed in the release intent. |

Pilot testers can send general feedback from Settings or attach basic session
metrics and a structured alert assessment from History. Alert assessments stay
on the iPhone unless the tester chooses to open an editable feedback email.
The app does not attach camera images, video, audio, raw motion readings, or
location.

History can also record lighting, eyewear, and phone position after the tester
is safely parked. These structured conditions stay local unless the tester
opens the editable session feedback email. These features are implemented;
earlier build-19 validation is historical, and exact-build acceptance remains open.

The same local review can capture subjective battery use and phone heat after
the tester parks. These are explicitly described as tester observations rather
than device measurements, remain out of cloud sync, and can be included in the
editable feedback email. A temperature warning tells the tester to stop using
Occulert and let the iPhone cool before another session.

Each new local session also preserves the sensitivity used for that session.
History counts reviewed Medium-sensitivity sessions toward the first 10-session
review checkpoint and summarizes felt-right, false, missed, and late ratings
without uploading those ratings.

Current native source includes Session History alert-feedback filters:
All feedback, Felt right, Unnecessary alert, Missed alert, Too late and Not
assessed. They compose with date and review-status filters, and shown summaries
and review navigation keep that selected scope. Counts are saved user
observations, not detection accuracy. Recovered partial records remain labeled
and excluded from complete-session progress. These source changes are included in the build-56 revision; automated verification
and exact-build physical acceptance remain separate. See
[alert-feedback preparation](../docs/HISTORY_ALERT_FEEDBACK.md).

When false or missed alerts are reviewed, History also groups their local
observation counts by sensitivity, lighting, eyewear, and phone position. The
app labels these as observations rather than error rates and calls out missing
test-condition context so small or incomplete samples are not overinterpreted.

The pre-drive screen can optionally request read access to Apple Health sleep
analysis and heart rate variability (SDNN). Occulert stores only a derived
24-hour sleep total and the latest HRV value in the iPhone keychain. It does not
write Health data, enable background HealthKit delivery, upload these values,
calculate medical or driving fitness, or use them to change fatigue scoring or
alerts. Apple Health access is requested only when the user taps the connect
button and can be changed later in iOS Health settings.

Drivers with an existing Occulert account can optionally sign in from Settings
and separately enable cloud session sync. Access and refresh tokens are stored
with Expo SecureStore. Synced data is limited to session timestamps, fatigue
scores, safety score, alert counts, and drowsy alert events. Monitoring and
local history continue to work when signed out or offline. Camera images,
video, audio, GPS location, and structured alert ratings are not uploaded.

## PWA Parity Checklist

Before App Store submission, the native app should match or exceed the PWA:
- [ ] Exact-build native ML Kit eye-probability/PERCLOS acceptance; browser EAR is separate
- [ ] Sensitivity control (Low / Med / High)
- [ ] Session event log
- [x] Fleet dashboard sync (optional)
- [ ] GPS opt-in
- [ ] Privacy-first (no video stored)
- [x] Per-session safety confirmation screen

---

*Occulert native source; release and physical evidence are recorded separately.*

## Connected Devices (AirPods & Apple Watch)

Occulert is designed to use the driver's existing Apple / Android hardware the
same way the web app does, but with deeper device access in a native build.

### Optional spoken critical alert

Only a build with `EXPO_PUBLIC_SPOKEN_ALERT=1` offers Settings → Alerts → Voice.
Voice starts off and requires audio alerts. Once per continuous critical episode,
after the final tone finishes, the phone's built-in voice says “You're showing
signs of drowsiness. Pull over safely.” English is the only reviewed line and
the fallback until other languages receive fluent review. Recovery, Stop or
a newer sequence cancels pending and active speech. No microphone is used.

Test on a parked phone through its speaker, AirPods and car audio before
enabling, including interruption, Silent mode, rapid recovery and audio
restoration. The system may mute speech in Silent mode. This optional cue
does not change the existing tones, timing, Watch messages or levels.

### AirPods / Bluetooth audio (source policy; device checks required)

`lib/audioSession.ts` requests playback through the system-selected audio route
(speaker, Bluetooth headphones or car audio). It requests that alerts:

- play with Silent mode enabled (`playsInSilentMode: true`),
- let a short audible cue finish across foreground loss,
- duck other audio during playback.

The five bundled short-cue players use `keepAudioSessionActive: false`; silence
does not retain the shared session. Owned layout cleanup pauses the departing
player before Expo disposal and preserves a concurrently playing newer cue.
These are source policies, not guarantees of heard audio, route selection or
external music/navigation restoration on a particular device.

iOS chooses the output. Pre-drive and Settings show the last observed output
category and recheck after route changes while those screens are active. A
Bluetooth route could be a car, a headset or another accessory. The app
never reads accessory names for this check. Older builds without the probe
show an unconfirmed result. Test sound and wrist delivery separately while
parked. See the [navigation and device checks](../docs/PARKED_DEVICE_READINESS.md#navigation-and-alert-output-on-iphone).

### Compatible-headphone motion diagnostics (observation only)

The private local Expo module in
`modules/occulert-headphone-motion/` uses Apple's
`CMHeadphoneMotionManager` to read processed motion from compatible connected
headphones during active foreground monitoring. iOS requires Motion access and
the `NSMotionUsageDescription` entry in `app.json` before updates can start.

The JavaScript adapter in `lib/headphoneMotion.ts` gracefully reports
`not-built`, unavailable, denied, and error states, so monitoring continues with
the camera when headphone motion cannot run. Transient pitch/yaw/roll samples
feed a separate candidate head-nod detector. Raw motion samples are discarded;
session history stores only sample and candidate counts plus the source status.

This path is diagnostic only. It does **not** change PERCLOS, fatigue scoring,
alerts, Watch haptics, or cloud payloads. Record the exact installed build for
physical checks; compatible-headphone calibration and independent validation remain
required before treating these observations as a validated signal.

### Directional in-ear alert pattern (physical acceptance pending)

Settings keeps the existing centered alert tone as the default and offers an
opt-in **Alternate L/R** pattern for stereo earbuds. The derived stereo assets
emphasize one channel at a time while retaining a quieter copy in the other ear,
then alternate emphasis across early and standard drowsiness alerts. Critical
and tracking-loss alerts always use the centered tone at full audibility.

The pattern never claims to detect a left/right hazard and does not depend on
headphone-motion observations. Speaker, car-audio, and single-earbud users
should leave the centered default selected. A physical stereo-earbud check on
the exact installed build remains required before treating this as device-verified.

### Apple Watch alerts (requires a development / TestFlight build)

Wrist haptics need a native watchOS companion app plus `WatchConnectivity`.
This **cannot run in Expo Go** - it requires a development build (EAS) or a
TestFlight build.

The phone side in `lib/watchBridge.ts` sends alerts through
`react-native-watch-connectivity`. The packaged SwiftUI companion lives in
`targets/occulert-watch/` and is added to EAS/Xcode by
`@bacons/apple-targets`. Its bundle identifier is provisioned separately from
the iPhone app.

The companion shows the latest alert and plays a direct Watch haptic while the
Watch app is active. Because WatchKit cannot play that direct haptic while the
app is inactive or backgrounded, the companion can also schedule a Time
Sensitive local notification after the tester explicitly enables background
alerts in the Watch app. Silent Mode still permits the notification haptic;
Focus and the user's notification settings remain authoritative.

The phone uses an immediate message when the Watch app is reachable and saves
the latest alert as application context when it is not. The live message is
dispatched before reachability checks and records acknowledgement round-trip
timing in the local session diagnostics. Background WatchConnectivity delivery
can be delayed; messages older than two seconds update the Watch display without
producing a late wrist tap. Occulert does not use the separate user-info transfer
queue because its native error callback can receive a missing payload. A
post-install guard also makes that callback nil-safe for transfers left by an
older build. The iPhone alert remains primary and Occulert must not promise a
guaranteed background wrist alert. Critical live alerts use a
stronger repeated direct haptic. Settings only enables the Watch switch when
iOS confirms that the companion is installed and includes a direct Watch alert
test. Expo Go remains a safe no-op because it cannot contain the Watch target.

The implemented source repeats the three-tap critical pattern every four seconds
while the Watch app is active and the latest iPhone status reports closed eyes
and is less than twelve seconds old. Each pattern retains its 400 ms tap spacing.
The continuous episode ends after sixty seconds and leaves a pull-over message;
new critical messages cannot extend that cap or add extra immediate patterns.
Late timers do not catch up with a burst. Without an eligible closed-eye status,
a fresh critical alert retains its original single three-tap pattern.

Open eyes, an explicit stop, stale or lost tracking, a lower or replayed
replacement alert, leaving the foreground, and receiver disposal cancel pending
critical feedback. Returning to the foreground or receiving another closed-eye
status does not restart canceled repetition. A fresh open-eye or stopped status
at or after the latest alert resets the episode; a later eligible critical alert
can start a new one. Older open/stop messages cancel feedback without renewing
the cap, and critical messages from before an accepted reset stay silent.
Ordinary alerts use two taps, 450 ms apart. A stop at or after the alert
decision cancels a pending second tap. A future-dated stop also cancels the
pending tap but leaves status unconfirmed. After an accepted stop, an alert
dated at or before that stop can update the latest-alert display without
starting wrist feedback or a new notification lookup.

The iPhone discards pending status sends when a newer status is requested,
including a stop or restart. A connection check alone does not cancel a send.
If an alert replaces the saved Watch context while a status is waiting on
connectivity, that status can still go to a reachable Watch live, but cannot
overwrite the saved alert. The two-second feedback window is unchanged.

Software verification compiles the actual receiver in the target's Swift 5 mode,
plus its policy and lifecycle in Swift 6. The strict lane omits only unchanged
framework delegate callbacks; the full lane exercises those callbacks too.
Both use controlled clocks and small WatchConnectivity, notification and haptic
stand-ins. They cover repeat
cadence, per-tap cancellation, freshness boundaries, replacement ordering, the
nonrenewable cap, delayed callbacks, lifecycle wiring and receiver disposal,
alongside the existing background notification cases. It does not build the
watchOS application or establish physical haptic timing, delivery or perception.
The four-second repetition and sixty-second cap need exact-build checks on a
paired Watch, including wrist lowering, app switching, open/stop updates,
notification permissions, Focus and sustained closed-eye status.

Build and submit both targets together with the production EAS profile. On the
physical devices, open the Occulert Watch app, enable background alerts, confirm
the iPhone reports the companion as installed, opt into Watch alerts, and test
both the active-app haptic and the background notification. Verify the phone
alert still works as the fallback.

For build 52, the user reported the TestFlight Watch **Open** button, then
confirmed the foreground urgent test displayed an alert and produced wrist
vibration. The background test was also reported to display a notification and
produce wrist vibration after returning to the watch face. These limited
passes do not supply exact delivery delay or Focus/permission variations and
do not accept any later binary or native changes. Repeat this protocol on the
next installed build and record the actual result.

### Background camera and reduced-mode boundary

iOS stops ordinary front-camera capture after Occulert leaves the foreground or
the screen locks. Occulert therefore ends and saves the session, starts a
distinct spoken/haptic warning, and shows an explicit stopped state when the app
returns. It does not claim that face monitoring continued invisibly.

Compatible-headphone motion remains an observation-only foreground diagnostic.
It is not presented as a reduced background detector because it has not been
validated as a drowsiness signal and iOS does not provide a general-purpose
background camera path for this app. A truly independent background face signal
would require supported dedicated camera hardware and separate validation.

Critical Alerts are also a separate Apple entitlement gate. Source must not add
or claim that entitlement until Apple approves the use case and a signed build
can be verified. See `CRITICAL_ALERTS_READINESS.md`.

### Android (Wear OS)

The [Wear OS feasibility spike](wear-os-spike/README.md) pairs a parked Android
test sender with a wrist receiver. The production Android app still excludes the
iOS Watch stub from autolinking. Current iOS
`UIBackgroundModes` contains only `audio`; headphone-motion observation requires
the foreground and does not use a Bluetooth-central background service.

### Message contract

Each alert sends: `{ type: 'occulert-alert', level, perclos, at }` where
`level` is one of `none | tracking | watch | alert | critical`.

### Android camera compatibility

The installed face detector requires Android API 26 (Android 8.0) or later.
`expo-build-properties` sets that minimum during managed prebuild. Older Android
versions are unsupported; do not override the detector's manifest requirement.

### Watch privacy manifest packaging

The phone and Watch have separate root privacy manifests. `ios.privacyManifests`
initializes the phone's generated manifest before the Watch target is created.
`./plugins/with-watch-privacy` must precede `@bacons/apple-targets` in the plugin
list: its mod runs after target generation and explicitly registers the Watch's
own manifest while excluding that file from implicit synchronized-folder copying.
This lets React Native's CocoaPods privacy aggregation recognize both resources
and aggregate phone dependencies only into the generated phone file. The local
mod also removes obsolete phone-manifest membership from an existing Watch target.
The tracked Watch manifest and its SystemBootTime reason `35F9.1` remain intact.

`npm run test:packaging` exercises real Expo introspection without an `ios/`
directory and clean/repeated clean prebuilds. The required macOS Watch workflow also
runs `node --test scripts/test-watch-privacy-xcode.mjs`: it uses the installed
React Native Ruby aggregation with real Xcodeproj objects, reproduces the old
duplicate-output failure, and builds both the locally repaired and cleanly
generated Watch targets without signing to inspect their copied manifests.
These checks do not establish signed-archive
acceptance or TestFlight availability; the release inspector still checks the
actual completed IPA before submission. The simulator profile excludes the
Watch target and its packaging plugin.

Use clean native generation for this release; its EAS archive excludes `ios/`.
The pinned Expo 58 CLI defaults to clean generation. Full `--no-clean` currently
fails in `@bacons/apple-targets` 5.0.0 while replacing an existing target's build
configuration list, before the local privacy mod executes. The same failure
occurs with the legacy configuration without this mod. The regression tests
therefore distinguish the local mod's repair of the actual RN-created graph
from complete clean Expo generation; they do not claim full soft-prebuild support.

### Camera location and microphone permissions

The VisionCamera config plugin explicitly sets `enableLocation: false` and
`enableMicrophonePermission: false`. Managed iOS prebuild writes
`$VCEnableLocation=false` into the Podfile, selecting the library's disabled
location path. On Android, these options leave location and audio-recording
permissions out of this plugin's additions. The existing camera-purpose text
and frame-processor defaults remain unchanged.

This setting addresses the linked location code without adding location access
or a location-purpose string. Verify the exact rebuilt signed archive and
Apple's ingestion result before recording the location warning as resolved;
configuration alone does not prove that every location symbol was removed.

### Android permissions

The app declares `CAMERA` for foreground monitoring and parked camera setup,
`VIBRATE` for haptic alerts, and retains the existing `WAKE_LOCK` declaration.
The installed `expo-keep-awake` uses the activity's `FLAG_KEEP_SCREEN_ON`, which
does not require `WAKE_LOCK`; retaining that permission is separate from the
foreground-service removal.

`FOREGROUND_SERVICE` is no longer app-declared. The `expo-audio` plugin's
`enableBackgroundPlayback: false` also prevents its default Android media
playback service and foreground-service permissions from being generated.
Android recording remains disabled. The explicit iOS `UIBackgroundModes: ["audio"]`
and runtime short-cue playback policy remain in place so the existing iOS
foreground-loss warning can finish.

The packaging tests pin the app-declared list and exercise the installed audio
plugin's Android manifest and iOS plist changes in memory. Dependencies and the
native template can contribute other permissions, such as audio settings or
network access; these tests do not establish the complete Gradle-merged manifest,
a signed Android build, or physical-device acceptance.
