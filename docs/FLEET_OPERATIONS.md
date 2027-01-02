# Fleet operations: manager work board and driver shifts

## Delivery state

This change prepares a working native fleet operations foundation for Richard's
requested transfer-driver workflow. Build 65 has the earlier owner summary;
this source does not update that installed binary. The new server endpoint is
disabled unless `OCCULERT_FLEET_OPERATIONS_ENABLED=1`. No production migration,
flag change, TestFlight build or real fleet-data change is part of source
preparation. A review preview uses synthetic data only.

The product is meant for quick updates while parked: check in, mark work
availability, choose a truck, record where it is going, record arrival and add
fuel or notes. Existing Occulert pre-drive checks, on-device detection, alerts,
Watch delivery and deliberately shared session summaries remain separate.
Availability is a driver's work status, never a computed safety clearance.

## What each role can do

| Workflow | Fleet manager | Driver |
|---|---|---|
| People | Read roster, check-in, availability and active trip | Read own check-in; set available or on break |
| Pickup after delivery | See requests by stop, review active trips to that destination and acknowledge each driver separately | Request a pickup at arrival, see wait time and acknowledgment on Overview, confirm boarding or cancel |
| Check-in | See checked-in totals and individual state | Check in; check out with confirmation |
| Trucks | Register truck/unit number and optional description; read current and latest movement | Choose an available truck while available |
| Movements | Read fleet's active and recent from/to records, driver, times and notes | Read the same fleet movement board; start and finish own trip |
| Fuel | Read fleet fuel entries | Record own fuel stop, optional amount, gallons/liters, USD cost, odometer and notes |
| Location | Read a driver's voluntarily shared last point and its time/accuracy | Opt in per check-in; explicitly update one point; remove sharing |
| Invitations | Create, share, replace or revoke one-time invitation links | Accept invitation using the existing website flow |
| Driver relief | Review open requests and acknowledge each one | Confirm you are parked on an active trip, request relief and close the request after coordinating |
| Replacement driver | Assign an available driver, withdraw an offer and review completed handoffs | Confirm arrival at the truck or decline as the replacement. The original driver confirms the key exchange. |
| Safety | Read the existing protected session summary | Open Home's pre-drive path and use existing monitoring |

The current manager role is the verified account that owns the fleet. It does
not introduce delegated managers, dispatch assignments or an administrator
role. An account's owned fleet and joined driver fleet may differ; manager and
driver contexts are resolved independently by the server. Client-supplied
mode and IDs cannot grant access. No account or test fleet is combined.

### Foreground dispatch updates

On the native manager screen, **Start dispatch updates** checks the board
immediately. The next check starts 30 seconds after the previous read
finishes. The opt-in lasts only while that screen stays active. Managers
can use **Stop dispatch updates** at any time. Manual refresh still works
without opting in.

A banner above the scrolling dashboard counts pickups that still need
acknowledgment. On builds that also support driver relief, it counts those
requests separately. It shows no names, locations or trip details.
**Review requests** opens Overview. The manager must still acknowledge
each request and arrange help directly. Acknowledged pickups move to a
separate count in the banner until the driver closes the request or leaves
the shift. Acknowledged relief requests remain on the board.

Each check uses the existing authenticated manager read, including any
points already shared with the manager. It never requests a new device
location, retries a write, changes availability or starts a dispatch.
Checks pause during truck entry, replacement selection, handoff confirmation
or an unresolved work update. Canceling an assignment prompt returns to
the picker. Close it to resume checks. Manual refresh discards the selection
and invalidates an open confirmation. Backgrounding, leaving, changing
accounts or losing access ends the session. A failed
check removes the board. Refresh and start updates again after recovery.

There is no background delivery, lock-screen notification or delivery
guarantee. A request that opens and closes between reads may never appear.
Keep using direct contact for help. For pilot testing, use two parked
devices and test delayed reads, repeated requests, acknowledgment, loss of
connectivity, switching accounts, and stopping during an outstanding check.

### Trip and record semantics

A driver must be checked in and available before starting a truck trip. The
database permits only one active trip per driver and per truck. **Start truck
trip** requires a free, active truck. A truck waiting for a relief driver
stays occupied. Fuel entry remains available for any active truck, including
one on a trip. Refresh the board after a truck becomes available.

The trip records from/to text,
server-timed departure, optional starting odometer and departure notes. The
driver's display name is captured at departure. A later profile rename or
move to another fleet cannot rewrite that historical name or expose the new
fleet's profile through a former fleet's movement board.
Finishing it records arrival time, optional ending odometer and arrival notes.
An ending odometer cannot precede the starting reading. Trip cards show the
starting and ending readings in the truck’s displayed units. In Activity,
each fuel stop shows its own reading when recorded. A zero stays visible
and a missing reading is omitted.

### Pickup after delivery

For an ordinary arrival, **Save** finishes the trip and restores availability.
While parked at the recorded destination, **Save and request pickup** finishes
the same trip and opens a request in one transaction. The truck is released.
The driver stays on break with a separate **Waiting for pickup** label and
count. An open request blocks availability changes and new truck assignments.
No phone location is needed. Coordinate the actual ride through normal fleet
channels. [Optional manager reminders](DISPATCH_PUSH.md) require separate
approval, configuration and opt-in. They are off by default. The board
never assigns a vehicle automatically.

Only the requesting driver and fleet owner see the original request on the
current check-in, even after the trip leaves the 100 most recent records.
[Pickup offers](#optional-pickup-offers) have a separate opt-in for sharing
with a selected driver. The stop is the existing trip destination. Arrival notes are visible to
other drivers as part of normal truck history, so keep private details out.
Manager acknowledgment records the first acknowledgment time. Arrange the
ride and pickup time directly with dispatch.

While a pickup is open on the native driver's Overview, the board checks
for changes 30 seconds after the previous read finishes. Wait time uses
the server time at the last refresh. Checks pause on other tabs, while
editing or confirming an action, or during an unresolved update. They stop
on leaving the screen, backgrounding, a failed read or a closed request.
Refresh manually after a failed read. No new location is collected and no
update is retried. Checkout and stopping location sharing take priority over
an in-flight check.

The manager overview groups requests by the entire destination name.
The stop with the oldest request comes first, then the oldest driver request
within each stop. Minutes waited use the server time at the last refresh.
The board ignores case, extra spaces and equivalent Unicode forms. It keeps
branch numbers, punctuation and accents distinct. Each matching active trip
appears once in its pickup group, with the truck, driver, route and start
time. The truck and roster entry must be active and the driver checked in on
a trip. Drivers waiting for pickup are excluded from these suggestions.

Matching runs only on the current manager snapshot. It uses no location
points, does not contact anyone and makes no estimate of arrival or spare
seats. The same name can refer to different places. Refresh and confirm the
exact stop and seating with dispatch before arranging a ride.

The driver can confirm boarding or cancel, with or without acknowledgment.
Both actions require confirmation, remove the open request and leave the
driver on break until an explicit availability change. Checkout and membership
changes clear the request. Its acknowledgment timestamp is then removed.
The completed trip and usual action receipts remain. No reason, alert or
health data is included. Pickup commands use the same request UUID rules as
other operations and must match both the open check-in and the delivered trip.

### Optional pickup offers

This feature is disabled by default. Without it, coordinate the ride
directly. Pickup offers do not transfer truck keys or assign a new trip.

1. While parked, the waiting driver can allow the manager to share this
   request with a selected driver. Every request starts private. A manager's
   acknowledgment by itself never grants sharing permission or confirms a ride.
2. The manager selects a matching active trip and confirms the driver, truck
   and destination. The offer is tied to both check-ins and the selected
   operator’s current relief revision. If the truck changes hands and later
   returns to that same operator, refresh and review the new assignment first.
   The rider sees a pending offer. Each trip can have one offer at a time.
3. The selected driver refreshes Overview while parked, then declines or
   confirms that they are parked and shares a whole number of seats (1–12)
   and minutes to arrival (1–180). Only the two participants and manager
   receive the offer. If the rider’s trip is outside the 100 most recent trips
   or has no name, the selected driver sees a reminder to confirm the rider
   with dispatch. No phone location, alert, health or contact data is added.
4. A confirmed ride shows the truck, driver, seats and estimated arrival.
   The estimate uses the server acceptance time plus the driver's estimate.
   It is not a live route calculation. Check the refresh time and confirm the
   meeting directly with dispatch. There is no automatic call or rider message.
5. Withdrawing or declining removes the offer. The request stays acknowledged
   and another offer is possible. Confirming boarding or canceling the request
   removes the offer and clears permission. A new check-in, changed operator,
   relief request or arrival can also remove a ride. Coordinate before ending
   the trip. Closed requests cannot be reopened by retrying an earlier action.

After a lost response, refresh the board. An unchanged, unresolved offer can
be retried with its original request ID. A changed shift, completed acceptance,
replacement or withdrawn offer clears the corresponding obsolete retry. A
pending cancellation or checkout blocks retries of the earlier opt-in.

### Trip and fuel records

Checking out closes an open trip as **Arrival unconfirmed**. A membership
change closes it with a different reason. Neither event invents an arrival.
Drivers can record fuel for an active fleet truck while checked in. A matching
own active trip is linked when present; a general truck fuel entry can exist
without a trip. Fuel amount is optional: missing stays missing, never zero.
When supplied, quantity must be positive. Cost is labeled USD. Notes do not
upload a photograph, receipt, camera frame or audio recording.

The initial release reads up to 200 trucks, roster drivers, current check-ins
and active trips. If current fleet data exceeds the cap, it returns an
explicit failure instead of showing partial availability totals. Recent
history includes at most 100 ended/closed trips and 100 fuel entries. A
manager receives fleet fuel entries; a driver receives only their own.
The operations tables retain work history until the applicable driver/fleet
deletion cascade; this version adds no scheduled retention purge or history
export. The request receipt ledger is retained to support duplicate detection.

### Find a truck in Activity

In **Activity**, enter all or part of the unit number to narrow the visible
trips, completed handoffs and fuel log together. **Clear search** restores
the list. The filter works on the records already on the phone. It does
not look up older trips outside the recent history window. A dispatch
update refreshes matches without clearing the search. Leaving Activity,
backgrounding the app or changing accounts clears it.

On the manager board a fuel entry shows who recorded it when that driver
has a name in the current roster. A route appears only when the linked trip
and truck both match a trip on the board. A change of driver during a
handoff leaves the original fuel entry with the person who recorded it.

**Last 24 hours**, **Last 7 days** and **Last 30 days** filter the same
loaded records using the board update time. Open trips remain visible.
Other rows use the trip closure, completed handoff or fuel log time.
**All loaded** removes the time filter. A manager sees confirmed arrivals
and fuel stops in the filtered results. A checkout or change of membership
does not count as an arrival. Gallons and liters stay separate. The board
shows how many entries include quantity and cost, including recorded zero
costs. Totals cover only the loaded matches, which can be fewer than all
records in the selected period.

### Reuse a recent stop while parked

In the truck trip form, open the recent stops under **From** or **To** and
choose a name to fill that field. Both lists use up to four distinct stops
from completed trips on the current board, so a destination can become the
start of a return trip. Confirm the branch or gate, edit either field and
tap **Save** when ready. Selecting a stop does not send an update, look up
a position or store another copy of the route.

### Driver relief during a trip

When parked during an active trip, select **Request a relief driver** and
confirm **I’m parked · Send request**. This is a driver statement. The app
does not detect parking. It places the driver on break and keeps the trip
open with the same truck. Other drivers cannot claim the truck. The driver
cannot mark themselves available or record arrival with an open request.

Contact dispatch directly to arrange help. This request does not call
emergency services. The manager
must refresh to see requests on the overview, oldest first. Acknowledgment
records the first time the manager acknowledged the request. The driver
refreshes to see it. Acknowledgment by itself changes no assignment.

After coordinating, only the driver can use **Close relief request** to
return the work status to **On a trip**. This is not clearance to drive.
If the driver instead checks out, the request closes, shared location is
removed and the trip ends without a confirmed arrival. Membership changes
also close the request. Ending a shift and recording an arrival are distinct.

Only the requesting driver and the manager receive the request on the
driver's current check-in. Shared trip records contain no relief fields.
The request adds no reason, health information, camera data or position.
Separately shared points follow the existing location rules. Closing clears
the request and acknowledgment timestamps. The shift revision and ordinary
operation receipts, including action names, remain. Request and close both
advance the revision so delayed commands cannot change a later request on
the same trip. Retrying a request after a lost response requires refreshing,
confirming that the driver is parked again and reusing the original UUID.

### Replacement drivers and key exchange

1. After acknowledging a request, the owner selects **Choose a replacement**.
   Search checks the active, checked-in drivers who are available, have no
   truck and have no other relief assignment. Confirm the driver and truck.
   Arrange the meeting directly and refresh each board after changes.
2. The replacement sees the offer under **My shift**. Only when both drivers
   are parked together does the replacement confirm **I’m at the truck**.
   The original driver still holds the active trip and the truck.
3. After giving the replacement the keys, the original driver selects
   **Confirm key exchange**. This transfers the existing trip atomically.
   The original driver stays on break. The replacement becomes the current
   operator. The route, departure time, odometer, notes and fuel stay on the
   same trip. Arrival remains a separate action.
4. In **Activity**, review the truck, both recorded names and the exchange
   time. The manager sees the fleet's latest 50 completed handoffs. Drivers
   see up to 50 of their own. Open offers are independent of that limit.

The two confirmations are self-reported. They do not verify physical
presence, fitness or key possession. Keep coordinating directly. An offer
excludes the replacement from the available count. The manager may withdraw
it or the replacement may decline before the exchange. If the replacement
takes a break or starts another trip the offer clears and the original
request stays open. Closing the request, checking out or leaving the fleet
clears pending assignments. Neither driver inherits the other's location
sharing choices. Handoffs collect no coordinates or medical information.

The database checks the acting account, fleet, live check-ins, active
trip and specific assignment again on each change. Assignment and transfer
advance the original shift's relief revision. A newer client sends that
revision with arrival too. If the same driver takes back a trip during the
same check-in, an older client without a revision cannot record its arrival.
Refreshing and explicitly retrying a confirmation requires reconfirming it.
The original request UUID prevents duplicate changes.

Pending assignment rows are removed on cancellation. Completed rows store
the trip, truck, driver, check-in and participant account references, the
recorded names and timestamps. They remain linked to the trip and shifts,
so deleting a linked trip or check-in can remove the history. The work
board exposes no other participant's check-in or account identifier in
these rows. The normal fleet trip view shows the current or final operator.

## Location boundary

Location is off at each new check-in. The driver must first read the sharing
explanation and allow it for that check-in, then press **Update shared
location** for each point. The app requests only foreground WhenInUse
permission. It requests no background or Always access and does not observe
a route. Denying permission leaves other work tools usable.

The service retains one point per open check-in: latitude, longitude, accuracy
and observation time. Only the driver and their fleet manager receive it.
Other drivers receive no peer positions. Points older than 15 minutes are
excluded from responses; the next operations read or write physically clears
expired coordinates. Opt-out, checkout and membership changes clear the point
immediately. Already open screens observe a remote removal when refreshed.
Maps actions perform a fresh authorized read before opening a point and
require the same check-in and consent revision. A read failure does not open
cached coordinates. No point is added to fatigue-session summaries, AI input,
invitation data, public aggregate TV views, or the request receipt ledger.

The phone bridge discards readings if the account or foreground scope changes,
the 30-second request deadline expires, or the result is mock, malformed,
older than 60 seconds, or too inaccurate for the contract. A native permission
sheet can temporarily hide the view while awaiting the same bounded request;
actual backgrounding destroys it. The one-shot native position API does not
expose cancellation of an already pending provider request. Cancellation here
means discarding its result and preventing late submission, not claiming the
provider stopped immediately.

Each existing-shift mutation names the displayed check-in. Sharing changes and
position updates also name its consent revision. An off/on transition advances
that revision, so a delayed point prepared under previous consent cannot
reappear. The server locks the actor/fleet and independently checks current
ownership, membership, shift and truck state. A local mode switch never
transfers a prepared update to another fleet.

## Reliability and access controls

`GET /api/fleet-operations?mode=manager|driver` reads the appropriate context.
`POST /api/fleet-operations` accepts an allowlisted operation, a request UUID
and `expected_fleet_id`, plus the action's fields. The fleet ID is a stale-view
precondition, not authority. Verified bearer identity is rechecked server-side
and active membership is resolved in the service-only database functions.
New tables have RLS, explicit service-role CRUD grants and no direct anon or
authenticated access. Functions have a fixed search path and revoked browser
execution. Errors never expose service secrets or another fleet's records.

The transaction records the UUID, normalized payload digest and resulting
entity ID. A repeat with the same actor, context and body returns the original
receipt; conflicting reuse is rejected. Receipt lookup precedes current-shift
checks so a successful checkout can be acknowledged after the shift closes.
The service allows 300 accepted new requests per actor in a rolling hour.
Returning an existing receipt is free. Drivers can still check out, turn off
active location sharing and cancel their own open pickup after reaching the
limit. Cancellation closes only the pickup on the specified shift and trip,
removes its offer and clears permission. Boarding and new opt-ins still count
toward the limit.

The client keeps work data and pending receipts only in foreground memory.
It never silently retries a write. An unknown response requires a fresh read
before another action. Explicit retry sends the original command and UUID.
Ordinary changes remain blocked while an uncertain receipt is unresolved;
privacy exits can proceed after revalidation and retain their own uncertain
receipts if necessary. Retry controls identify the affected action. Changing
account, backgrounding or leaving clears the view and in-memory pending
commands. After returning, inspect current activity before entering a
replacement. This version has no offline work queue or automatic background
sync, and does not claim to resolve a lost response across app termination.

## Rollout and recovery

1. Review the prepared source and exact-head required checks. Confirm the
   operations flag is absent/off in the target environment.
2. With project-owner approval, inspect the canonical migration ledger and
   apply missing prerequisites in order, then
   `20261211050208_fleet_operations.sql`. Do not replay an existing baseline.
   Pickup support is included in that pending migration. If an environment
   already applied a draft of it, stop and prepare a forward migration for
   that environment instead of reapplying the file.
   For relief support, review and apply the separate forward migration
   `20261218050500_fleet_driver_relief.sql` after the base operations schema.
   For handoffs, apply and verify `20261218062000_fleet_relief_handoffs.sql`
   after relief and before merging dependent code. Verify that both the
   wrapper and base functions are restricted to the service role.
   Do not replay the original migration on an upgraded database.
3. Independently verify tables, indexes, constraints, service grants, RLS,
   function execution ACLs and the driver-membership cleanup trigger. Use
   synthetic accounts to verify cross-fleet denial and receipt replay.
4. Deploy reviewed routes with the flag still off. The existing twelve-function
   deployment budget stays intact. A missing database function fails closed;
   there is no direct-insert fallback.
5. Review the new phone purpose text, public privacy copy and corresponding App
   Store privacy answers. The schema-2 source/IPA gates require precisely the
   reviewed foreground location capability. Watch receives no location access.
6. Prepare and inspect a new iPhone/Watch build through the existing TestFlight
   control. Approval to build or submit this feature must bind that exact
   source and archive. Build 65's acceptance does not certify it.
7. Enable the flag only for the approved testing environment/fleets and complete
   the physical cases below. The flag applies to the environment, not an
   individual fleet; restrict testing accounts and environment accordingly.
   Confirm both the manager and the driver have builds with relief support
   first. Older managers cannot see these requests. On a pre-relief server the
   updated driver UI hides relief controls when the check-in lacks a revision.
   Require handoff support on all three devices. A board without the
   `handoffs` field keeps the existing relief controls and hides assignments.

Disabling the flag stops both reads and writes to these operations routes and
leaves existing safety paths available. It does not delete retained work data
or immediately run expiry cleanup. If the flag must be turned off urgently,
remove current points through an authorized administrative cleanup as part of
incident recovery; re-enable only after the cause is understood. Routine
rollback leaves the schema in place, avoiding destructive history loss.

## Local review preview

After installing the root and native dependencies, run
`node native-app/scripts/preview-fleet-manager.mjs` from the repository root.
Open the generated `native-app/.cache/fleet-preview/index.html` in a local browser. It
renders the actual native `FleetOperationsPanel` through React Native Web,
with a manager/driver switch and synthetic records. Tabs and forms use the
real component; mocked work updates affect only memory and reset on reload.

On **Manager**, find Alex and Casey waiting at Riverside warehouse. Truck
101 is on a trip to the same destination. Acknowledge Alex's request, then
switch to **Driver** and confirm boarding or cancel. Switch back to see Casey
still waiting. To try a new request as Alex, mark yourself available, start
a trip, then use **Arrived · End trip** and **Save and request pickup**.
Both roles use the same fictional board until reload or **Reset sample data**.

The preview says **sample data** throughout. Its bundle excludes the real
cloud, authentication and location modules, blocks network requests, and
replaces Maps/navigation with explanatory notices. This is a review tool,
not an iOS simulator, live account session or evidence of device acceptance.

For the relief walkthrough, run
`node native-app/scripts/preview-fleet-manager.mjs --relief` and open
`native-app/.cache/fleet-preview/relief.html`. Alex starts with Truck 102.
Request relief, switch to **Manager** to acknowledge, then switch back to
**Driver** to review and close it. **Reset sample** restores the initial trip.
The role switch reads the shared fictional board. Two real devices require a
manual refresh.

For the full transfer, run `node native-app/scripts/preview-fleet-manager.mjs --handoff`
and open `native-app/.cache/fleet-preview/handoff.html`. Alex has parked
Truck 102 and the manager has acknowledged the request. Assign Casey,
switch to **Casey** to confirm the meeting, then **Alex** to confirm the
keys changed hands. Check **Activity** and use **Reset sample** to start over.

## Device acceptance

Record exact build/source, device/iOS, tester, date and result. Use parked
devices, synthetic drivers and an isolated approved fleet. All rows remain
unverified until exercised on that binary.

| Case | Expected behavior |
|---|---|
| Owner and driver accounts | Owner sees work board and invitations; joined driver sees My shift. An unjoined or signed-out account gets clear guidance. |
| Two accounts/fleets | Switch accounts with open forms, dialogs and delayed responses; former data stays cleared and no prepared write reaches the new fleet. |
| Check-in and availability | Check in once; manager refresh sees the driver. Available/break changes appear accurately. Check-out removes the open shift. |
| Pickup after arrival | At a parked drop-off request pickup. The truck becomes free. Only the owner and requesting driver see the request. With manager dispatch updates on, acknowledge it and check the separate waiting count. Leave the driver's Overview open for the next check. Verify the acknowledgment appears without manual refresh, confirm boarding and check that the count clears on the next manager check. The driver stays on break. |
| Optional pickup offers | Use two fleets with test accounts. Before opt-in, verify no offer can be made. After opt-in, offer a matching trip and verify the rider sees pending until the selected driver accepts while parked. Test decline, a stale offer after a key exchange, a lost response, expired estimates, boarding, cancellation and checkout. Refresh an unrelated driver and the other fleet at each step and verify no offer or consent appears. |
| Shared pickup stop | Request two pickups with the same destination and start a third driver's trip to that stop. Verify a single match on the manager board, two independent acknowledgments and no match on the driver screen. Ending that trip removes the match on refresh. |
| Pickup recovery | Try a lost response, cancellation, checkout and a stale confirmation. A retry cannot open a duplicate request or close a newer one. Check normal arrival without pickup too. |
| Truck collision | Two drivers attempt the same truck. Only one starts a trip; the other refreshes to an unavailable-truck result. |
| Truck choices | With no active units, verify trip start and fuel entry are disabled. With all active units occupied, verify fuel entry remains available. Free one truck and refresh. Only that truck should be selectable for a new trip. |
| Departure and arrival | Both roles see from/to, unit, driver and notes. Arrival records an end; check-out without arrival remains unconfirmed. |
| Search by truck | Search a partial unit number in Activity. Check trips, handoffs and fuel for that unit. Clear the filter. After a handoff, confirm the fuel record still credits the driver who entered it. |
| Fuel and missing values | Record amount/cost/odometer/notes; verify manager visibility, driver self-scope and absence of peer fuel. Omitted values stay missing. |
| Lost write response | Interrupt transport after a possible accepted write, refresh, then explicitly retry its named action. The original UUID produces one record. Privacy exits remain accessible after the refresh. |
| Location denied | Deny the OS prompt. Check-in, trip and fuel workflows remain available. No point is sent. |
| Location approved | Opt in, update once, compare time/accuracy and last shared Maps action. No automatic refresh of location occurs while moving or backgrounded. |
| Prompt interruptions | Switch accounts/background or leave a permission sheet unresolved. No stale GPS result is submitted. |
| Revocation and expiry | Turn sharing off, check out, change membership, or wait past expiry. Manager's fresh read and Maps action cannot reuse the former point. Off/on rejects an older delayed update. |
| Outage | Reads show unavailable; uncertain writes require review. Cached locations never open after failed revalidation. Local safety remains independent. |
| Accessibility | VoiceOver, large text, long unit/names, keyboard, small screen and landscape: tabs, fields, status and actions remain reachable and labeled. |
| Driver relief | On a parked device, confirm the request, refresh the manager board and acknowledge it. Verify the driver's break and truck assignment persist, another driver sees no request, and closing the request leaves the trip open. |
| Handoff | With three parked devices, test assignment, refusal, withdrawal, duplicate taps, loss of connection, checkout and a completed key exchange. Verify only the new driver can finish the trip and that an unrelated fourth driver cannot read the exchange. |
| Relief recovery | Reopen on the same trip and test an old acknowledgment and close. Neither changes the new request. Exercise lost responses, location opt-out and checkout while waiting. |
| Safety continuity | Use the existing pre-drive/recovery flow and monitoring, Watch and audio acceptance. Work records do not change thresholds or delivery. |

Automated evidence includes real migration replay and role denial in PGlite,
API/model projection tests, actual React hook/panel interaction tests, the
foreground location bridge, Expo introspection/prebuild, and source/IPA fixture
gates. A single-connection embedded database does not establish production
multi-connection performance, and Linux signing fixtures do not substitute for
the macOS archive inspection or physical device tests.

## Deliberately later scope

This foundation does not yet include an always-live map, background tracking,
dispatcher-assigned work queues, push job offers, route optimization, a full
truck maintenance/inspection workflow, fuel receipt photos, configurable
currencies, payroll/timekeeping certification, or integration with U-Haul.
These are future product choices. The current workflow is an independent
Occulert design, with explicit work updates and the existing safety tools.
