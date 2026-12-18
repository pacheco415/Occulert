# Private weekly driver recap

A driver in a paid fleet can request a recap while parked in native History. The recap covers completed drives saved in the previous 168 hours on this phone, across all History filters. The action appears only after at least two eligible drives. The screen shows the exact totals before sharing and alongside the result. Claude's English response is transient. Leaving History, changing accounts or replacing the source records clears it. There is no manager view, email delivery or scheduled generation.

## What is shared

The app makes an authenticated eligibility GET with no history. Only tapping **Write my weekly recap** sends counts to Occulert. The API verifies the bearer token again, resolves the active driver, checks the fleet owner's subscription through the existing payment verification and cache, and reserves one generation. Pilot and preview grants do not qualify. The API sends a fixed instruction, model settings and the following JSON to Anthropic.

| Field | Meaning | Bounds |
| --- | --- | --- |
| `drives` | Distinct qualifying completed drives | Integer from 2 to 50, the local History capacity |
| `monitoredMinutes` | Total recorded seconds divided by 60 | Positive, up to 10,080, rounded to two decimals |
| `longestMinutes` | Longest drive in minutes | Positive, at most total minutes, rounded to two decimals |
| `alerts` | Total recorded alert transitions | Integer from 0 to 604,800, at most the rounded-up recorded seconds |
| `alertsPerHour` | Alerts multiplied by 60 and divided by displayed total minutes | Rounded to two decimals |
| `alertsByBlock` | Six counts in local time at alert onset, starting at 00, 04, 08, 12, 16 and 20 hours | Nonnegative integers summing to the alert total |

No names, identifiers, tokens, locations, images, medical information, raw movement, free text, per-drive records or individual timestamps go to Anthropic. The driver’s access token goes only to Occulert for authentication. The server stores quota metadata only for this feature and never logs or saves recap text. This is independent of fleet session sync. The API cannot validate the truth of user-supplied totals and they have no effect on monitoring or fleet reports.

## How records qualify

When the build switch is on, new ordinary signed-in sessions count transitions in six local time blocks. History stores these counters and a random tag whose account mapping stays in the device keychain. A session spanning an account change is excluded. No cloud session fields change. The model sees only summed blocks and cannot infer how long into a drive an alert occurred. History lacks exact alert times, so there is no first-alert field.

Legacy, interrupted, future, malformed, anonymous, simulator, baseline experiment and other-account sessions are excluded. An unavailable local keychain mapping also excludes records. Counts reflect only the retained records. A drive ending inside the window contributes its full duration. If the displayed counts change before tapping, the driver reviews them again.

## API and limits

Both methods use `/api/driver-recap` in the shared dispatcher. The response is uncached. GET returns eligibility only. POST accepts exactly the six fields and returns up to 600 characters of plain text. Claude is instructed to write three or four sentences, acknowledge sparse data, offer at most one suggestion about rest or break timing, and avoid medical advice or any assurance of driving readiness. Reject incomplete responses and prohibited wording. Text filters cannot establish factual accuracy or replace human evaluation.

| Status | Handling |
| --- | --- |
| 200 | Eligible or generated successfully |
| 400 / 405 | Invalid counts, query or method |
| 401 / 403 | Sign-in or active paid driver membership required |
| 429 | A reservation is still active. `Retry-After` gives seconds remaining |
| 501 | Missing configuration or disabled. Hide the action for the visit |
| 502 / 504 | Service, output validation or timeout failure |

A service-role function checks membership again under lock and reserves a rolling seven days per account, across devices and fleet changes. Only the account UUID, reservation time and unique ticket are stored. Deleting the account cascades. A failed generation makes one release attempt using the matching ticket. A late release cannot clear a newer reservation. If the database or network fails after admission, the slot can remain occupied until expiry. There is no automatic POST retry. A successfully generated recap cannot be retrieved again after leaving History.

## Deployment and rollback

Leave both switches unset for development by default. Apply and verify `supabase/migrations/20261212235500_driver_recap_quota.sql` **before turning on the server flag**. Confirm the existing paid subscription, Supabase and provider settings in [backend setup](../BACKEND_SETUP.md). Separate approval is required for enablement and spend limits. Review privacy wording and sample responses before any pilot.

The server requires `OCCULERT_DRIVER_RECAP_ENABLED=1` and the native binary requires `EXPO_PUBLIC_DRIVER_RECAP=1`. Neither switch enables other AI features. To stop generation, unset the server flag, redeploy and verify 501. Omit the native switch on the next build to stop local collection as well.

Run `npm run test:driver-recap` from the repository root and again from `native-app`. Also run both verification suites. Tests use simulated provider responses and local PostgreSQL fixtures. Before release, verify a paid and an unpaid test account, cancellation, offline behavior, rotating accounts on one phone, the weekly limit, and absence of recap data in fleet views.
