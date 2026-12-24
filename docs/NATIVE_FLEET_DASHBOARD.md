# Fleet dashboard on iPhone

A fleet owner can sign in with the existing email and password in Settings. Home then shows **Fleet dashboard** with the company name. Settings also offers **Open fleet dashboard**. A driver who signs in with a non-owner account can still start monitoring. The Home recovery check runs independently of fleet access.

Accounts created with an email link or passkey can set a password on the website before signing in to the app. **Open full dashboard on occulert.com** opens the default browser, which uses its own sign-in. Fleet creation, follow-ups, driver edits, exports and billing are available on the website.

Build 65 contains the owner summary. The expanded source in this change adds
the driver roster, invitation controls and the [fleet work board](FLEET_OPERATIONS.md).
These additions require a new native build. The work board also requires its
database migration and server flag; source preparation does not activate it.
The owner's two separately named test fleets remain separate accounts and
datasets.

## Expanded manager and driver tools

The manager's work board has Overview, People, Trucks and Activity tabs.
It shows checked-in drivers, driver-reported availability, active truck trips,
the last shared location when a driver explicitly provides one, completed
movements, and fuel notes. Managers can register trucks. Both roles can read
their fleet's truck movements; a driver sees only their own check-in, location
and fuel entries. The Home **My shift** action is independent of the owner
shortcut and opens check-in/out, available/break, truck departure/arrival and
fuel entry. These work statuses never alter detection, alerts or safety scores.
The safety action returns to Home's existing recovery and pre-drive flow.

The roster labels describe membership. Check the work board for availability.

### Driver invitations

Creating an invitation leaves it unsent. Choose **Share invitation** to
open the share sheet. The app keeps the one-time link in memory while you
stay on this screen. Switching accounts, leaving the screen or putting the
app in the background clears the link. The list cannot recreate it.

Sharing pauses while the app refreshes the latest 100 invitations. If the
connection drops, stay on the screen and choose **Refresh invitations**
when you reconnect. Sharing returns only if the list still confirms the
same pending invitation, email address and expiry. A successful refresh
that omits the invitation or shows a change clears the saved link.

When an invitation expires, its actions disappear without a network request.
Refresh to see acceptances or revocations made elsewhere. If the list changes
while a replacement or revocation dialog is open, select the invitation again
and confirm from the refreshed list.

## What the summary shows

The app displays the company and plan, the active count in the loaded roster, the number of loaded sessions, their alert total, and the server’s count of active drivers this month when available. The two active-driver counts describe different things. The latest 50 sessions appear newest first, with driver name, start time, duration, alerts, maximum fatigue, safety score and score source (web, iPhone or Android app). The website and phone apps calculate safety scores differently, so a note appears when the loaded scores come from more than one app or some omit their source, matching the website. Plans use the website's names (Free trial, Starter, Growth). A dash indicates a missing measurement or source. Zero is a reported value. Drivers’ phones supply these unverified reports. The figures cannot determine fitness to drive.

## AI fleet summary

On the owner dashboard, choose **7 days** or **30 days**, then **Write summary**.
This requests the same period report and daily summary as the web dashboard.
The server uses the full reporting window, independent of the latest 50 sessions
shown on the phone. It may send reporting dates, aggregate counts and comparisons
to Claude. No local history, names, coordinates or media are supplied by the app.
Check the reporting window and generation time against the full report. **Hide
summary** clears the text on this phone. The server keeps its existing daily cache.

Only the button requests a summary. Opening the screen, changing the period,
refreshing the dashboard and returning from the background never generate one.
If a request is already in progress, the app leaves the next check to the owner.
A timeout can occur after generation started. The app does not retry automatically.

The phone sends the displayed fleet ID as an extra precondition in the
`X-Occulert-Expected-Fleet` header to `GET /api/fleet-insights?days=7` or
`?days=30`. The server verifies the current session and resolves the owner’s
fleet. A mismatch returns 409 before checking billing or reserving generation.
The phone requires `X-Occulert-Fleet-Verified: 1` to display a summary.
Deploy this server support before distributing a build with the card. Existing
web requests omit the header and keep their current response. The existing
[plan and quota checks](FLEET_INSIGHTS.md) apply to both clients.

## Identity, privacy and refresh

The server verifies the stored bearer token on both summary requests. The owner lookup uses `GET /api/fleets`. The summary uses `GET /api/fleet-summary?include_events=0`. Those requests supply no role, owner ID or fleet ID. Only the account that owns the fleet qualifies for the owner summary. Operations use a separate endpoint whose requested manager/driver context and stale-view preconditions never grant authority; see the work-board contract.

If a login is still saved on the phone but the server rejects it, the screen says the sign-in is no longer accepted and asks the owner to sign out and sign in again in Settings. The fleet read never clears the saved login itself, so pending driver uploads and the sharing switch are unchanged.

Roster and session details stay in memory. The view clears on sign-out, account replacement, backgrounding or leaving the screen. Returning to the screen, returning to the foreground or pulling to refresh requests the current summary. A stale response cannot restore the previous account’s data. The summary excludes events, personal media, coordinates and raw motion. Reading it is independent of the driver’s sharing switch.

The separate work-board response can include an explicitly shared location for
the current check-in. That point is never added to the safety summary or AI
report. Maps actions re-read the work board and require the same check-in and
consent revision before opening the newly verified point. Revoked, expired,
outage and changed-account responses never fall back to cached coordinates.

## Next TestFlight device checks

Record the build number and source commit, device, iOS version, date, tester and result for each row. Use test accounts and synthetic driver names. Leave unchecked until exercised on the installed build.

| Check | Action and expected result |
|---|---|
| Fleet owner | Sign in with sharing off. Look for the company shortcut on Home and the row in Settings. Compare roster, session order, zero and missing measurements, and monthly count with the same fleet on the web. Pull to refresh, switch apps and return. Sharing stays off. |
| AI fleet summary | On an approved test fleet, request each period. Check the window, timestamp and totals against the web report. Tap twice quickly and confirm a single request. Switch accounts or background the app while waiting. Confirm the answer stays cleared. A noneligible account must receive no summary. |
| Non-owner | Sign in with an ordinary driver account. Home and Settings omit the shortcut. Open the fleet route directly and confirm it offers website onboarding. |
| Signed out | Open the fleet route with no stored login. Follow the Settings action and check the fleet sign-in guidance. |
| Airplane mode | Go offline before opening the dashboard. Check the retry state and confirm Home allows Start after local recovery finishes. Restore connectivity and retry. |
| Sign out with a dashboard in the navigation stack | Open the dashboard, navigate to Settings and sign out. Return immediately, including while a slow refresh is pending. The former company, roster and sessions must stay cleared. |
| Second account | Sign in as another fleet owner on the same phone. Verify only the second company and its drivers appear from both entry points, including after returning from the background. |
| Rejected login | Revoke the test owner's sessions on the server, then open the dashboard. Expect the sign-in-not-accepted message and a Settings action. Sign out and sign in again; the summary returns. |
| Score source | With sessions recorded from the web app and the iPhone app, check each session's source label and the mixed-source note against the website. |
| Browser | Open the full dashboard. Check browser sign-in independently, then return to the app. |
| VoiceOver | Navigate Home, Settings and the summary. Check button labels and hints, metric labels with values, driver headings and the retry action. |
| Large text | Use the largest accessibility text size. Check long names and values wrap, actions remain reachable and each session can be read by scrolling. |

Also exercise invitation create/share/replace/revoke, delayed dialogs, expired
links and account changes on the exact new build. Use synthetic recipients;
creating and sharing a real invitation is a separate deliberate tester action.
Complete the [operations device cases](FLEET_OPERATIONS.md#device-acceptance)
before claiming the work tools accepted on iPhone. English remains the runtime
language; the seven translation drafts remain hidden pending review.
