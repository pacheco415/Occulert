# App Review notes — draft for native source

Updated December 19, 2026 for iPhone and Watch build 1.0.0 (67).
The [archive report](https://github.com/pacheco415/Occulert/actions/runs/50526747833)
covers signatures, capabilities and privacy manifests. Parked device testing
and [App Privacy review](APP_STORE_PRIVACY.md) remain open. Confirm the
general feature notes from the October 3 review on the intended devices.

## Draft feature notes

Occulert's camera-based fatigue monitoring runs while its monitoring/setup screen
is in the foreground. Live frames are processed on device; the app does not save
or upload camera video/photos. Leaving the foreground stops face monitoring and
optional headphone motion, plays a distinct short warning and ends the session.
Restart monitoring only while safely parked. The app does not provide background
camera monitoring or determine fitness to drive.

The audio background mode permits a short bundled alert or monitoring-paused
warning to finish during foreground loss. Short-cue players release the audio
session after playback. Layout cleanup pauses only the departing screen's players
before Expo's passive disposal; it does not globally disable another playing cue.
Silent-mode playback, speaker/Bluetooth routing and restoration of external music
volume must be checked on the submitted binary before using these notes as attested
device behavior. Apple's 2.5.4 requirement concerns intended background-service
use; this source change does not establish an App Review outcome.
[Apple App Review guidelines](https://developer.apple.com/app-store/review/guidelines/#software-requirements)

An optional parked readiness test runs the supported front/rear camera pair for
five seconds, counts frames and reports device pressure/thermal labels. It does
not save images/video, upload data, or implement rear-camera road monitoring.
The UI starts it only in the foreground; backgrounding invalidates its result.

Apple Health connection is optional and read-only. It reads recent sleep analysis
and HRV SDNN, stores a small protected local pre-drive summary and does not write
Health data or change fatigue alerts. Compatible-headphone motion is optional
local observation, without changing alert thresholds or scores. The optional Watch
companion receives recent status/alerts and uses local notifications/haptics; it
does not independently monitor the driver's eyes or read Watch HealthKit data.

Core monitoring works without sign-in. Optional cloud sign-in authenticates through
Supabase and creates/refreshes a driver profile; separate session sync starts off
and sends account-linked summary metrics/events when enabled. Pending completions
retry only for the current signed-in consenting owner. Disabling sync/signing out
clears pending uploads; deleting local history does not delete cloud records or
clear that separate outbox. Experimental baseline builds suppress session sync.

History exports use a user-selected share sheet. Support feedback opens an editable
Mail draft, with a second Share choice if Mail is unavailable; nothing is sent
automatically. Safe-stop search sends a selected phrase to an external app
after monitoring stops. Local HealthKit values, raw
motion, media and local performance diagnostics are excluded from automatic sync.
SDK diagnostics are separate and require the privacy review described above.

## Parked review of fleet features

Confirm the work board is enabled in the review environment. Use matching
builds and dedicated accounts in a test fleet with sample records. Keep
session sync off to verify that work actions have separate controls.

1. As a joined driver, open **My shift** and tap **Check in for work**.
   Availability, truck movements, fuel and pickup requests work without GPS.
   Mark yourself available, choose a truck and start a trip. Use fictional
   stops and notes because fleet drivers can see them.
2. To test one position, select **Allow location sharing for this check-in**,
   then tap **Update shared location**. Declining the iPhone permission
   leaves the other shift tools available. Each update requires another tap.
3. On the fleet owner's phone, refresh the board to see the last point and its
   time for up to 15 minutes. Only the owner and that driver can view it.
   Opening the point in Maps
   passes the coordinates to Apple Maps after an access check. Remove sharing
   or check out as the driver, then refresh the owner view to verify removal.
   A new check-in starts with sharing off.
4. While parked on the test trip, request relief. The owner acknowledges
   the request and assigns an available second driver. That driver confirms
   arrival before the first driver confirms the key exchange. Coordinate
   directly. Foreground dispatch updates require the manager board to stay open.
5. With eligible paid access and summaries enabled, the owner can choose
   7 or 30 days and tap **Write summary**. New summaries use aggregate
   counts and dates sent to Anthropic. Opening the dashboard alone never
   starts generation. Reviewers can test other features without this step.

## Evidence to supply with the actual submission

Provide working review credentials through App Store Connect and keep them
out of this document. Confirm final version/build and environment
flags, generated purpose strings, Health read authorization without a write prompt,
optional denied permissions, short-cue completion/overlap, foreground loss, Stop,
screen disposal, restored navigation/music volume and Watch behavior on devices.
Use parked testing; do not ask reviewers to drive to trigger alerts. Keep medical,
accuracy and driving-safety claims limited to available validated evidence.
