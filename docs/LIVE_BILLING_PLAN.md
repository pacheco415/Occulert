# Occulert live billing readiness plan

**Decision pending. This is a plan only.** Merging this document authorizes no
charges, configuration changes, migrations or new handling of live Stripe
data. Keep [the test integration](BILLING_INTEGRATION.md) in test mode.
Only PR 11 below may introduce a live billing adapter, after owner review.
Activating sales needs a separate go-ahead from Rich.

## Boundaries for every phase

- **Monitoring and safety alerts are always available.** Never check a plan,
  connection to Stripe or payment status to start, continue or end a drive,
  deliver an alert, sync a session or view existing safety records.
- The four existing `/api/billing-*` endpoints stay test-only. Test status
  and `fleet_billing_test` are informational. Keep
  `OCCULERT_ENTITLEMENT_ENFORCEMENT_ENABLED` off. A browser return URL,
  client-supplied fleet ID or `fleets.plan` cannot grant access.
- [Paid fleet access](../api/_lib/fleet-paid-access.js) and
  [account deletion](../api/_lib/live-subscription-cleanup.js) already use
  separate, restricted live Stripe permissions for manually provisioned
  subscriptions. Preserve their scope. Never reuse those credentials for
  Checkout or replace paid verification with test entitlements.
- PRs 1–10 use synthetic fixtures, isolated test data and Stripe test mode.
  Keep negative tests for live keys, live objects and cross-owner access.
  Each PR must pass the required checks. Run `npm ci && npm run verify`,
  relevant database tests and the browser suite for UI changes. Follow
  [the release guide](../RELEASING.md) for versioned assets.

## Owner decisions before launch

- [ ] Rich activates the Stripe account himself. Enter business details,
  bank account and tax ID directly in Stripe. Keep these out of chat, Git,
  issues, screenshots and deployment logs.
- [ ] Confirm final prices and currency. Proposed monthly flat prices are
  **Starter $9** and **Growth $25** in USD. Confirm trial duration, limits,
  grace period and cancellation terms before publishing an offer.
- [ ] Have counsel reconcile [Privacy](../privacy.html#liability) (the greater
  of $10 or prior 12 months' payments) with [Safety](../safety.html) (prior
  12 months' payments capped at $10). Record approval of one consistent text.
- [ ] Approve the refund policy, including partial periods and disputes.
- [ ] Approve updated Terms of Service covering renewal, cancellation,
  payment failure, refunds and account deletion. Approve the effective date
  and how acceptance is recorded.
- [ ] Confirm launch markets, tax and invoice obligations with a qualified
  adviser, decide whether to use Stripe Tax, and approve any fees.
- [ ] Assign a billing support owner and backup, verify the inbox and
  agree on escalation and response targets.

## Phase 1 · Define the product in test mode

### PR 1 — Plan rules and safety regression tests

Use the [pricing comparison](../fleet-pricing.html) as a proposal. Offer one
owner workspace with 7-day and 30-day reports and privacy-limited export.
The 30-day free trial includes up to 5 monthly active drivers. Starter and
Growth continue the workspace after trial with limits of 10 and 30 and
email support. No automatic charge when a free trial ends.

Compute decisions on the server after verifying the bearer token and current
ownership. In a test-only simulation, pause new invitations at the limit
or after expiry. Preserve existing drivers, reports, exports, account
management and support. Unknown usage means “unavailable” and cannot block
an invitation. The [monthly count](FLEET_MONTHLY_ACTIVITY.md) is based on
reported activity. Never use it for overage charges or promise a hard seat
cap. Keep optional AI access under its existing separate checks.

**Acceptance tests.** Exercise 4/5/6, 9/10/11 and 29/30/31 drivers,
trial expiry, missing usage, forged claims and a second owner. Verify no
production enforcement. Repeat an end-to-end drive and alert test on each
plan, over limit, after cancellation and with Stripe offline. Assert no
billing lookup on those paths.

### PR 2 — Bound failed-payment grace

Today `past_due` keeps its reported plan indefinitely. Propose **seven days**
for a previously paid renewal, starting at the first verified failure for
that unpaid invoice. Save the UTC deadline once. Recompute on reads as well
as events. Show the owner the deadline and a payment-update action. A failed
initial payment grants nothing. When grace ends, fall back to free access
without renewing the trial. Restore only on verified payment and a valid
current subscription. Terminal status takes precedence over grace.

**Acceptance tests.** Use a frozen clock just before, at and after the
deadline. Duplicate failures, retries, stale events and a job outage cannot
extend grace. Cover late payment, initial failure, `unpaid` and cancellation
during grace. No failed invoice deletes records.

### PR 3 — Cancellation and published terms

Propose period-end cancellation in the hosted portal. Show the exact end
date and retain paid benefits through the confirmed paid period. Accept a
resumption only while the subscription remains renewable. Confirm immediate
cancellation separately for deletion or authorized support. Never promise
a refund as a side effect of canceling. Keep plan swaps, pauses and quantity
edits disabled until designed. Align pricing, Privacy, Safety, Terms and
receipt links with the approved policy before offering sales.

**Acceptance tests.** Schedule, undo and complete a cancellation in test
mode. Test the period boundary, immediate cancellation, a late paid event
for a canceled subscription and a new subscription with a different ID.
Check displayed dates, term versions and links on both owner surfaces.

## Phase 2 · Make billing recoverable

### PR 4 — Durable provisioning ledger

Add a timestamped migration with an isolated test ledger and a reviewed
schema for future separate live storage. Record the operation before contacting
Stripe. Bind owner, fleet, mode, Stripe account, customer, reservation,
Checkout Session, subscription ID, price, status and billing period. Uniquely
index provider IDs within account and mode. Retain prior subscription IDs.
Require verified metadata and a matching customer. Persist the subscription
ID at provisioning, including manual provisioning, before granting access.
If Stripe succeeds while storage fails, keep the operation pending for PR 5.
Commit the event receipt and state change atomically.

Enable RLS, grant only the required service-role privileges, and revoke
function execution from public, anon and authenticated. Do not store card
details or full events. Establish approved retention for minimal reconciliation
records independent of Auth cascades.

**Acceptance tests.** Run PGlite migration and permissions tests. Race two
checkouts and replay events in reverse order. Test a crash between creation
and save, duplicate IDs, a mismatched owner and cross-mode records. One
valid subscription maps to one owner and fleet. Unresolved records grant
nothing and remain discoverable.

### PR 5 — Recover stuck Checkout reservations automatically

Run a bounded worker under a per-fleet lease. Within the existing safe retry
window reuse the same scoped [idempotency key](https://docs.stripe.com/api/idempotent_requests)
and exact request. At 23 hours with no saved session, handle
`checkout_recovery_required` by inspecting Stripe for that customer,
operation, plan and subscription. Never blindly create a replacement.
Reattach a unique open session, reconcile a completed one through PR 6,
or release a confirmed expired session only after excluding a subscription
and other open sessions. Quarantine ambiguous or incomplete results for
support. Record retries, backoff and the oldest unresolved age.

**Acceptance tests.** Simulate lost responses, two workers, 22:59 and
23:00 elapsed, a stale lease, pagination, timeouts, zero or multiple
matches and each session state. Repeating recovery cannot create a second
subscription or clear an uncertain reservation.

### PR 6 — Reconcile missed webhooks

Use the same verified current-state reducer for signed events and a scheduled
repair job. Preserve the subscription lease and transaction checks. Propose
an hourly scan of stale and pending records and a daily paginated comparison
in both directions. Persist a cursor and resume after interruption. Compare
customer, owner, fleet, subscription, invoice, price, status and period.
Flag orphaned, refunded, disputed or conflicting records for review and
invalidate stale paid-access cache entries. Alert support on a missed run,
a growing backlog or unresolved mismatches. Authenticate the job and bound
provider requests. Confirm scheduler capacity before activation.

**Acceptance tests.** Drop a creation, payment, failure and deletion event
in turn. Repair each without browser input. Replay duplicates and stale
events during a run. Test rate limiting, a crash after a page, a changed
owner and a missing local row. A second clean run makes zero changes.

### PR 7 — Reconcile before account deletion

Serialize deletion with provisioning. Block new purchases, resolve in-flight
Checkout Sessions and snapshot all recorded IDs. Combine these with the
existing owner metadata search and paginated subscription list. Re-read
each candidate, verify account, mode, customer and ownership, cancel each
renewable subscription and confirm terminal state. Check again before
deleting Auth. Keep the existing test-customer cleanup separate. On an
incomplete read, conflict or unconfirmed cancellation return a retryable
503 and retain the account. Make partial progress resumable.

**Acceptance tests.** Include a subscription absent from search, a manual
subscription missing from the ledger, multiple pages, checkout completing
concurrently, stale ownership, a timeout on the second cancellation and an
Auth deletion failure. Retry safely. No other owner's subscription changes,
no renewable subscription survives successful deletion and a late webhook
cannot recreate access.

## Phase 3 · Prove the purchase and support experience

### PR 8 — Tax, invoices and refunds

Compare [Stripe Tax in Checkout](https://docs.stripe.com/tax/checkout)
with a reviewed alternative for the approved markets. Document registration
coverage, product classification, billing address collection, tax-inclusive
versus exclusive display, fees, invoice fields, credits and reporting
responsibility. Restrict unsupported markets until reviewed. Configure the
chosen treatment in test mode. Provide hosted receipts and invoice history
to the verified owner. Require a confirmed total before payment.

**Acceptance tests.** Run taxable and exempt fixtures, an incomplete address,
an unsupported market, a renewal and a partial and full refund. Reconcile
currency, subtotal, tax, total and credits across Checkout, invoice and
receipt. An unresolved calculation prevents purchase. A different owner
cannot obtain an invoice.

### PR 9 — Accessible billing controls

Add a shared owner-only flow to the [fleet dashboard](../fleet-dashboard.html)
and [Account](../account.html). Label test mode prominently. Show price,
usage, renewal or end date, grace, outstanding payment, cancellation and
support. Use hosted Checkout and the [customer portal](https://docs.stripe.com/billing/subscriptions/customer-portal).
Disable repeat submission, preserve the retry key, and show pending status
until server confirmation. Recheck ownership on every action. Keep payment
prompts out of driving views.

**Acceptance tests.** Use Playwright on both pages at desktop and mobile
widths. Cover keyboard-only navigation, visible and restored focus, text
labels, announced errors and pending states, zoom, contrast and a manual
screen-reader pass. Test back navigation, expired login, a double click,
forged success URL, delayed webhook and an owner switch mid-request.

### PR 10 — Support runbook and test rehearsal

Link both pages to a verified support channel, proposed `hello@occulert.com`.
Give users an opaque case reference. Triage duplicate charges, failed
renewals, refunds, cancellation and recovery separately. Verify ownership
through the signed-in account before any disclosure or action. Route disputes
and refunds to an authorized reviewer. Log the decision and resolution.
Never ask for card data, credentials or tokens. Rehearse the
[test dry run](BILLING_INTEGRATION.md#dry-run-sequence) for both plans.

**Acceptance tests.** Walk through a wrong-owner request, a missing invoice,
a stuck Checkout and a duplicate refund request. Verify redaction, escalation,
a single authorized resolution and confirmation to the owner. Record test
results and a successful rollback rehearsal without secrets.

## Phase 4 · Explicit release gates

### PR 11 — Separate live adapter, disabled by default

**First PR permitted to add new live handling.** Require completed owner
decisions, PRs 1–10, successful test rehearsals and explicit review by Rich.
Use separate live storage and routes for Checkout, status, portal and
`POST https://www.occulert.com/api/billing-live-webhook`. Register the path
in the existing API router and preserve the original request stream. Keep
the test routes unchanged. Reject live requests outside Production even if
credentials exist. Do not let a caller choose the mode.

Proposed server-only Vercel **Production** configuration follows. No values
are set by this plan.

| Proposed variable | Purpose |
| --- | --- |
| `STRIPE_LIVE_SECRET_KEY` | Dedicated least-privilege server credential for the reviewed billing operations |
| `STRIPE_LIVE_WEBHOOK_SECRET` | Signing secret unique to the new endpoint |
| `STRIPE_LIVE_PRICE_STARTER`, `STRIPE_LIVE_PRICE_GROWTH` | Verified monthly live price IDs for the approved amounts and currency |
| `STRIPE_LIVE_PORTAL_CONFIGURATION_ID` | Approved cancellation, invoice and payment-method settings |
| `STRIPE_LIVE_ACCOUNT_ID` | Expected Stripe account for preflight and reconciliation |
| `OCCULERT_LIVE_BILLING_ENABLED` | Default off. Enables servicing after production preflight |
| `OCCULERT_LIVE_CHECKOUT_ENABLED` | Independent sales switch, default off. Requires servicing and approved rollout scope |

Pin the approved return origin through `OCCULERT_BILLING_SITE_ORIGIN`.
Keep `STRIPE_TEST_*`, `STRIPE_FLEET_ACCESS_READ_KEY` and
`STRIPE_LIVE_SUBSCRIPTION_CANCEL_KEY` separate. Validate the account, API
version, live flags, price cadence, currency, amount, portal and storage
before allowing sales. No fallback to test mode or a different account.

Subscribe the live endpoint to the five [existing events](BILLING_INTEGRATION.md#owner-setup-required-before-an-end-to-end-dry-run)
plus `checkout.session.completed` and `checkout.session.expired`. Handle
refund and dispute notifications with the reviewed reconciliation path.
Verify the [signature](https://docs.stripe.com/webhooks/signature),
timestamp, mode, current provider object and ownership before mutation.
Deduplicate event IDs and retry transient failures.

**Acceptance tests.** Use stubbed transports in CI. A missing setting, wrong
account, preview, crossed key or object, wrong endpoint secret, modified raw
body or stale signature cannot start Checkout or write live state. With
sales off, authenticated servicing and reconciliation still work. Existing
test routes always reject live credentials and objects.

### PR 12 — Rehearse cutover and rollback before opening sales

Add a server-side rollout allowlist, a read-only preflight and an operator
checklist. Verify both switches default off. No PR merge itself opens sales.

**Acceptance tests.** Rehearse an allowlisted owner, an unlisted owner,
an in-flight payment at shutdown, lost delivery and recovery in test mode.
Prove that disabling sales blocks the API even with a stale browser and
that a rollback preserves the ledger and active subscriptions.

#### Switch-over checklist

- [ ] Record Rich's go-ahead, release commit, operator and rollback build.
  Verify green checks, approved terms, support coverage and test evidence.
- [ ] Apply reviewed migrations before dependent code. Verify permissions,
  restore readiness and the absence of live settings on previews. Deploy
  with sales off. Confirm the production account, prices, portal and origin.
- [ ] Configure the live endpoint and its signing secret. Enable servicing
  only. Verify delivery, reconciliation and alerting. Reconcile and backfill
  manual subscriptions by ID. Resolve every mismatch before opening sales.
- [ ] With explicit authorization for a real purchase, enable one approved
  fleet. Verify exactly one subscription, correct invoice, access and portal
  and a clean reconciliation. Pause on any discrepancy.
- [ ] Expand only after owner sign-off. Monitor failed payments, endpoint
  errors, duplicate reservations, backlog age and support reports.

#### Rollback checklist

- [ ] On duplicate billing, incorrect prices, ownership errors or missed
  state updates, turn off new Checkout immediately and verify rejection
  directly. Inventory outstanding sessions, expire open ones where safe,
  and reconcile completed payments before retrying anything.
- [ ] Keep signed webhooks, portal access, cancellation, deletion cleanup
  and reconciliation operating on the last compatible build. Never roll
  back by deleting the ledger or pointing live customers at test routes.
- [ ] Preserve redacted evidence. Reconcile affected customers, process
  approved corrections once, notify affected owners through support and
  rerun the safety checks. Require a clean comparison and fresh approval
  before reopening sales.
