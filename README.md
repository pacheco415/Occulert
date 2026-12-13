# 👁 Occulert™ — AI Drowsiness Detection

**Stop Drowsy Driving Before It Stops You.**

Occulert is a prototype real-time AI drowsiness detection platform that uses your phone's front camera to estimate eye openness and fatigue patterns. When it detects warning signs, it can trigger phone-based alerts to help remind the driver to pull over safely.

🌐 **Live at [occulert.com](https://www.occulert.com)**

**Working on Occulert?** Start with the one-page [Start here](docs/START_HERE.md)
guide: how a change ships, what runs by itself, and copy-paste prompts.

Current source, deployment and native build facts are in
[Status](docs/STATUS.md). Product scope and evidence requirements are in the
[app roadmap](docs/APP_ROADMAP.md).

- **Current status:** see [Status](docs/STATUS.md) for the dated website,
  TestFlight, source, pull request and migration snapshots.
- **Verification:** pull requests require site, browser, native compatibility and
  Watch checks. Follow [RELEASING.md](RELEASING.md) for local verification and release.
- **Native delivery:** merged source and website updates require a new native binary
  to reach installed iPhone and Watch apps. Recheck build capacity before building.
- **Detection and later projects:** threshold tuning, fusion, paid entitlements and
  additional platforms retain the roadmap's decision and evidence requirements.

Keep exact release receipts and device results in dated documents;
[archived roadmap records](docs/archive/APP_ROADMAP_2026-09-28.md) preserve earlier evidence.

---

## ✨ Features

- 👁 **AI Eye Tracking** — Uses MediaPipe FaceMesh landmarks to estimate eye openness.
- ⚡ **Fast Alerts** — Designed to warn quickly when signs of fatigue appear.
- 🔒 **Privacy First** — Camera processing runs on device; these workflows do not upload camera video, audio, or raw motion.
- 📍 **Opt-In GPS** — Location tracking is off by default and only starts when enabled.
- ☁️ **Opt-In Cloud Sync** — Fleet cloud sync is off by default. When enabled it uses Supabase Auth with fleet-scoped row-level security.
- 📊 **Session Event Log** — Alerts and fatigue metrics can be saved locally in the browser.
- 📱 **PWA Installable** — Add the browser monitor to an iPhone or Android Home Screen. Native iPhone/Watch distribution is separate.

---

## ⚠️ Safety Notice

Occulert is an assistive prototype. It cannot guarantee crash prevention, driver alertness, emergency response, or legal compliance. Do not drive while tired. Do not interact with the app while actively driving. If you feel drowsy, pull over safely and rest.

---

## 📱 Device Compatibility

| Device | Support |
|---|---|
| iPhone Safari | ✅ Supported, keep screen unlocked |
| iPhone Duo | Policy: folded driving only; device acceptance pending. Unfolded uses the inner camera (lower confidence, untested at night). |
| Android Chrome | ✅ Supported |
| Phone vibration | Device/browser dependent; iOS Safari does not support vibration |
| Wearables / earbuds | May work through paired-device behavior, not guaranteed |
| GPS / fleet dashboard | Optional and consent-based |

Duo camera accuracy and side-by-side monitoring are unverified. The
[Duo readiness policy and device checks](docs/DEVICE_ROADMAP_2026_2028.md#iphone-duo-driving-mode-policy-and-acceptance)
separate the intended driving mode from completed physical-device validation.

---

## 🚗 Who It's For

- Uber, Lyft, and rideshare drivers
- Amazon, FedEx, and delivery drivers
- Long-haul truck drivers
- Everyday commuters
- Fleet managers and commercial operators

---

## 📁 File Structure

```text
occulert/
├── index.html              # Landing page
├── app.html                # Driver monitoring app
├── driver-app.v*.js        # Browser monitoring; active version in asset-versions.json
├── fleet-dashboard.html    # Protected manager workflow + separate demo
├── fleet-display.html      # Protected read-only TV aggregate view
├── pilot-guide.html        # Released manager-and-driver quick start
├── fleet-pricing.html      # Managed early-access fleet plans
├── pilot-signup.html       # Pilot and rollout qualification form
├── session-history.html    # Local session history
├── privacy.html            # Privacy policy
├── safety.html             # Safety disclaimer
├── login.html              # Driver / fleet manager sign-in
├── account.html            # Account and profile
├── fleet-onboarding.html   # Fleet creation and driver invitations
├── accept-invite.html      # Invitation acceptance
├── manifest.json           # PWA manifest
├── sw.js                   # Service worker
├── occulert-backend.v*.js   # Auth/API client; active version in asset-versions.json
├── api/                    # Vercel serverless endpoints
├── db/schema.sql           # Initial schema and RLS policies
├── supabase/migrations/    # Subsequent protected schema/function changes
├── native-app/             # Private iPhone/Watch source
├── docs/STATUS.md           # Dated deployment, source and build facts
├── docs/APP_ROADMAP.md      # Product scope, backlog and evidence requirements
├── docs/PILOT_OVERVIEW.md   # One-page voluntary 30-day pilot overview
├── docs/PILOT_OUTREACH.md   # Qualification and unsent outreach drafts
└── BACKEND_SETUP.md        # Backend configuration guide
```

---

## 🚀 How to Use

1. Go to **[occulert.com](https://www.occulert.com)** on your iPhone or Android.
2. Tap **Launch App**.
3. While safely parked, secure the phone in a lawful mount facing you.
4. Tap **Start Monitoring**.
5. Allow camera access.
6. Keep the browser visible and screen unlocked.
7. Choose cloud sync deliberately if you want protected fleet session records;
   GPS is a separate optional choice and is not needed for monitoring or a pilot.

---

## 🔐 Backend / Fleet Security

Review [backend setup](BACKEND_SETUP.md), the initial schema, and subsequent
migrations before handling real fleet data. Server endpoints derive driver and
fleet scope from verified identity; invitations use hashed one-time tokens.
Protected manager reports exclude coordinates, personal media, and raw motion.
TV further excludes identities and individual scores. Summaries use adaptive
polling and the latest 50 sessions; a 7/30-day view can be incomplete. Metrics
are unverified client reports. Never expose the Supabase service-role key to a
browser; `/api/public-config` serves only publishable configuration.

## 🧪 Site Audit

Run the static safety checks before deploying:

```bash
npm run audit:site
```

The audit checks local links/assets, inline script/style extraction, the Supabase public-config contract, no-store cache rules for sensitive helper files, CSP headers, protected session and invitation handling, and the bundled native alert sound.

## 📬 Pilot Lead Capture

Pilot signup sends validated requests to the protected server endpoint without
retaining contact details in browser localStorage. With the Supabase server
variables from `BACKEND_SETUP.md`, requests are stored in `pilot_leads`. To
additionally forward requests, set:

```bash
PILOT_LEADS_WEBHOOK_URL=https://your-webhook-endpoint.example
OCCULERT_ALLOWED_ORIGINS=https://www.occulert.com,https://occulert.com
```

The `/api/pilot-leads` endpoint requires same-origin JSON submissions, validates
required fields and form timing, strips oversized values, rate limits bursts,
and only forwards to an HTTPS webhook.

The [pilot package](docs/PILOT_OUTREACH.md) includes a one-page overview,
qualification questions, and unsent email drafts for one fleet owner and up to
five voluntary drivers over 30 days. Reviews evaluate participation, setup,
missing data, and workflow; they do not establish detection accuracy. No
external outreach has been sent by this source work.

---

## 💚 Support the Project

Occulert is free because safety should be accessible. If it helped you, consider supporting:

- **GoFundMe:** [Support Occulert](https://gofund.me/bc4aab056)

---

## 👤 About

Built by **Richard Pacheco** — an automotive technology student and fleet driver from San Francisco, CA.

> *"No one should lose their life because they fell asleep at the wheel."*

---

## 📬 Contact

- General questions and support — [hello@occulert.com](mailto:hello@occulert.com)
- Fleet trials, pilots and pricing — [fleet@occulert.com](mailto:fleet@occulert.com)
- Founder contact — [About Occulert](https://www.occulert.com/about.html)
- Instagram: [@occulert](https://instagram.com/occulert)
- X / Twitter: [@occulert](https://x.com/occulert)

---

© 2026 Occulert™ · All rights reserved · San Francisco, CA
