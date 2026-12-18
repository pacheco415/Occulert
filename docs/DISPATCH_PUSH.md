# Manager dispatch reminders

This is a disabled iPhone pilot. It adds a control to the fleet owner's
dashboard. It leaves the camera, monitoring, Watch alerts and location
sharing alone. No signing, rollout or delivery acceptance is recorded here.

## During a shift

1. On a supported build, open the manager dashboard while parked. Allow
   notifications in iOS, then separately choose **Turn on for 8 hours**.
   One iPhone can enroll per fleet. The board shows the server expiry in
   local time. Enrollment never renews automatically.
2. A new pickup after delivery can trigger a reminder. Parked relief needs
   the separate relief workflow in PR #624. The entire alert reads
   “Open Occulert to review the work board.” It carries no names, counts,
   reasons, locations, truck IDs, links, sound or badge.
3. Open the work board and refresh. Acknowledge the request there and
   coordinate the handoff directly. A reminder can be missed or delayed.
   Opening it neither acknowledges the request nor assigns a ride.
4. Choose **Turn off for this fleet** before sharing a phone or changing
   accounts. The app requests local unregistration immediately. Confirm the
   remote change with **Check notification status** if the connection fails.
   An earlier message may still arrive. Signing out stops local registration
   but the fleet enrollment may remain until revoked or expired. To move to
   another phone, turn off the previous enrollment first.

## Delivery and privacy

The server verifies the signed-in owner for each `POST /api/fleet-dispatch-push`
request. Status returns availability, enrollment, expiry and revision only.
The app never saves the Apple token to local storage or a retry queue. The
server stores an encrypted token bound to its environment, fleet and
revision, plus a keyed lookup value to prevent simultaneous reuse.

Delivery stops at expiry. Expired token material and the owner ID may remain
stored until a matching status check, claim or device reuse clears them.
There is no scheduled purge. Explicit revocation, owner transfer and a
confirmed invalid device clear the registration. The revision remains to
reject stale writes. Review retention and device identifier disclosures
before any pilot. Exclude request bodies, APNs paths, tokens and credentials
from logging and tracing.

After the driver write commits, a separate database check verifies an open,
unacknowledged request from the current driver, fleet and trip. The request
must follow enrollment and be at most 60 seconds old. The server limits
attempts to one per fleet per 30 seconds. It skips replays, stale requests
and work with too little time left. It uses one collapse ID and zero APNs
expiration, with no resend or backlog. Failed delivery leaves the driver's
saved request intact. Apple acceptance alone cannot confirm display.

## Release gates

- Obtain owner approval for the database and privacy changes. Before merge,
  apply `20261218054000_fleet_dispatch_push.sql` after
  `20261211050208_fleet_operations.sql`. Verify RLS on
  `fleet_dispatch_devices`, service-role grants and denial of table and
  function access to public, anon and authenticated roles. Verify the
  ownership trigger. No new credentials are needed for these checks.
- Keep the server flags unset until separately approved. Enrollment and
  sending require both `OCCULERT_FLEET_OPERATIONS_ENABLED=1` and
  `OCCULERT_FLEET_DISPATCH_PUSH_ENABLED=1`. Status and revocation remain
  available when the flags are off.
- Server only, use an independent random 32-byte key encoded as 64 lowercase
  hex characters in `OCCULERT_DISPATCH_TOKEN_KEY`. Supply
  `OCCULERT_DISPATCH_APNS_TEAM_ID`, `OCCULERT_DISPATCH_APNS_KEY_ID` and
  `OCCULERT_DISPATCH_APNS_PRIVATE_KEY` from a dedicated APNs signing key.
  Keep Sign in with Apple keys separate. Isolate credentials and databases
  between environments.
- Set `OCCULERT_DISPATCH_APNS_ENV` to `sandbox` only outside Vercel
  production. The `production` value requires `VERCEL_ENV=production`.
  The native API is pinned to www.occulert.com. A sandbox device test
  requires a separately reviewed build pinned to an isolated test backend
  with synthetic accounts. The checked-in app cannot enroll against sandbox
  by changing the build flag alone.
- Review Apple capabilities, privacy disclosures and provisioning before a
  device build. Set `OCCULERT_DISPATCH_PUSH_BUILD` consistently during Expo
  configuration and pod installation. Use `sandbox` for development and
  `production` for a separately approved distribution build. Inspect the
  signed app's bundle ID, aps-environment and privacy manifest. Leave the
  variable unset for ordinary builds. Simulator Trace stays disabled for push.

## Acceptance and rollback

Use synthetic fleets on two physical iPhones after approval. Check denial,
permission without enrollment, expiry, offline opt-out, duplicate taps,
conflicting phones, sign-out during registration and ownership transfer.
Test a locked phone, foreground, background, Focus, delayed and failed
delivery. Confirm the exact message and that ordinary arrivals, replayed
requests and acknowledgments never send. Verify camera and Watch behavior
separately. Keep direct dispatch available throughout testing.

To pause, remove the dispatch flag and deploy the configuration. Keep the
status and revoke path available. Before rotating the token protection key
or resuming after a consent change, invalidate existing registrations and
require fresh opt-in. Keep work records intact.
