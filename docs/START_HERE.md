# Start here: how Occulert gets built

This page is for Rich, the owner. Everything else in `docs/` is detail for
Codex and Claude; you don't need to read it to ship a change.

## The loop

1. **Ask.** Tell Codex what drivers or fleet managers should see. Use prompt A
   below.
2. **Codex opens a pull request (PR).** GitHub runs the checks by itself. They
   take about 10 minutes.
3. **Approve it.** Open the PR in the GitHub app or website. If it says
   **Draft**, tap **Ready for review**. Then tap **Enable auto-merge**.
4. **It ships itself.** When every check is green, the PR merges, and Vercel puts
   it live on occulert.com within a few minutes.

If you're not sure about a PR, ask Claude to review it first (prompt C).

**iPhone and Watch app:** merged changes only reach phones after a new
TestFlight build (prompt F).

## When a PR gets stuck

| What GitHub shows | What to do |
| --- | --- |
| **This branch is out-of-date** | Tap **Update branch**. Checks run again and auto-merge continues. |
| **This branch has conflicts** | Another PR landed first. Paste prompt B into Codex, or ask Claude to refresh it. |
| A red ✗ on a check | Ask Claude: "Why is Occulert PR #__ failing? Fix it." |
| Still a draft | Codex left it unfinished on purpose. Its description says what's missing. |

Conflicts are normal. Every website PR gives its changed files new version
numbers, so two PRs open at once often clash. Merging one PR at a time avoids
most of them.

## What runs without you

- **Checks on every PR:** website rules and tests (`audit`), Chrome and Safari
  tests (`smoke`), iPhone and Watch builds (`typecheck`, `eas-install`, `Watch
  notification freshness`), and a guard that stops anyone skipping the checks.
  Nothing can merge until all of them pass.
All times are Pacific.

- **Monday 5 AM:** Dependabot opens one bundled update PR per folder instead of
  a pile of small ones. Playwright and esbuild are left out because they
  have to be updated together with other pinned files.
- **Monday 8:17 AM (9:17 in summer):** a GitHub check warns if old website files
  are close to their removal deadline. If they pass it, the website check
  fails on every PR.
- **Monday 10:37 AM:** a scheduled Claude task removes those old files in a
  cleanup PR and merges it once it's green. It also merges the website and
  GitHub Actions dependency bundles if they passed, and sends you a short list
  of anything that needs you. iPhone app dependency bundles wait for you.
- **Security:** OpenGrep checks JavaScript and TypeScript. Gitleaks checks
  the current files for possible credentials. Both run on GitHub runners.
  Public builds also run CodeQL. Dependency audits run on package changes.

## Only you can do these

- Decide what to build next, and say yes or no to PRs.
- Sign in to Apple for TestFlight, and test builds on a real iPhone and Watch.
- Turn switches in the Vercel, Supabase and Stripe dashboards on or off. Claude
  can walk you through them.
- Read these PRs yourself, or have Claude review them, before you turn on
  auto-merge: anything that changes **alert timing or detection**,
  **privacy or consent**, **billing**, or adds a **database migration**.

## Copy-paste prompts

**A. New change (to Codex)**

```text
Task: <what drivers or fleet managers should see, in one or two sentences>.
Follow AGENTS.md and RELEASING.md. One task, one branch, one PR.
Run npm ci && npm run verify before opening the PR, plus the native-app
verify if you touch native-app. Start the PR description with two
plain-English sentences for the owner and an "Owner actions" list
("None" if nothing).
```

**B. Fix a PR that conflicts (to Codex)**

```text
PR #<number> conflicts with main. Fetch every branch and PR head as RELEASING.md
"Prepared branch asset names" describes, rebase onto current main, and rebuild
its asset release with fresh versions. Never pick one side of
asset-versions.json, asset-integrity.json, sw.js or vercel.json. Run
npm ci && npm run verify, push, and report the results in the PR.
```

**C. Review and ship (to Claude)**

```text
Review Occulert PR #<number> for bugs, security, privacy and anything that
changes what drivers see. If it's safe, mark it ready and turn on auto-merge.
Tell me in plain English what it changes and anything I need to do.
```

**D. Where do things stand? (to Claude)**

```text
What's the state of Occulert? Check open PRs, failing checks, Vercel and
Supabase, and tell me the three things that most need me.
```

**E. The site is broken (to Claude)**

```text
occulert.com is broken: <what you see>. Roll Vercel back to the last good
deployment first, then find the cause and open a fix PR.
```

**F. New iPhone build (to Claude)**

```text
Prepare a new Occulert TestFlight build from current main. Follow
docs/TESTFLIGHT_CONTROL.md, tell me what changed since the last build, and stop
before anything that needs my Apple sign-in.
```

## Where to look next

- [Status](STATUS.md): dated facts about the site, TestFlight and source.
- [App roadmap](APP_ROADMAP.md): what's planned and what evidence each step needs.
- [Releasing](../RELEASING.md): the exact release rules Codex and Claude follow.
