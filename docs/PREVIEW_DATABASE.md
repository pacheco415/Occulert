# Separate the preview database from production

**Owner review required.** Rich and Claude perform these steps after merge. No
new database, credential or migration is provisioned by merging the guard.

## What changes

When Vercel sets `VERCEL_ENV=preview`, the API requires a separate hosted
Supabase HTTPS project origin. The production ref is
`wbsynfcjpwlgdzioqpoa`. If the URL is missing, malformed, points there, or
uses a custom alias, every current API entry returns an uncached HTTP 503
with `error: "preview_database_not_configured"`. This also blocks
`/api/public-config` from giving a preview browser the production anon key.
The shared transport checks again before Auth, JWKS, REST or admin calls.
Production and local development keep their existing behavior.

**Remove the production credentials from Preview even with the guard.**
A branch can change server code. Older deployments also retain their own
configuration. This check protects the routes in this version, while
credential separation protects live data from other preview code.

## 1. Isolate the environments

- [ ] Restrict preview access with deployment protection. Review team, project
  and branch overrides. Record variable names and scopes only. Keep production
  values in Production and remove their Preview scope, including All Environments
  assignments. If only a combined entry exists, preserve Production when
  changing the scope. Prefer a period of unavailable previews over shared keys.
- [ ] Check Vercel exposes the [system environment variables](https://vercel.com/docs/environment-variables/system-environment-variables)
  to the server. Confirm `VERCEL_ENV` is `preview` on a preview. Do not infer it
  from a client header. Review old deployments and restrict or remove those
  with live credentials. If a key may have been exposed, arrange rotation and
  check access logs with the owner.
- [ ] In the [Supabase dashboard](https://supabase.com/dashboard), choose an
  organization with a free project slot and create an **empty** Free project,
  for example `occulert-preview`. If there is no free slot, pause before any
  paid upgrade. Use a distinct database password in a password manager.
  Compare its project ref and URL with the production ref above. Do not clone,
  restore or export production. Keep production OAuth callbacks and real
  email delivery out of this project.

## 2. Apply the reviewed migration chain

Use a reviewed checkout of merged `main`, Node 24 and the
[Supabase CLI with explicit remote selection](https://supabase.com/docs/reference/cli/supabase-db-push)
(v3 or compatible). Check `supabase db push --help` for `--remote` and
`--skip-vault`. Authenticate with `supabase login` or supply a short-lived
`SUPABASE_ACCESS_TOKEN` in the operator shell. If needed, supply only the
preview project's database password as `SUPABASE_DB_PASSWORD` through a
secret manager. Neither credential belongs in a preview deployment.

Set `PREVIEW_REF` in that shell to the **20-character project ref** from
step 1. Check the printed target and pending migrations on the dry run first.

```sh
node scripts/apply-migrations-to-preview-db.mjs "$PREVIEW_REF"
node scripts/apply-migrations-to-preview-db.mjs "$PREVIEW_REF" --apply
node scripts/apply-migrations-to-preview-db.mjs "$PREVIEW_REF"
```

The first and last calls request a remote dry run. Only `--apply` confirms
writes. The wrapper rejects the production ref, URLs, malformed refs and extra
options before starting the CLI. It runs in a temporary directory with only
the canonical `supabase/migrations/*.sql` chain in timestamp order, starting
at `20260701000000_baseline.sql`. It passes `--remote=<ref>` directly, with
no linked target, roles file, seed or vault updates. Never replay `db/` too.
After success the final dry run should have no pending migrations.

In the preview SQL editor run the following metadata query and compare the
result with the local filenames. Confirm RLS, grants and schema definitions
as described in [migration readiness](MIGRATION_READINESS.md). Stop on a
mismatch or partial failure and inspect the ledger before retrying. Do not
mark an unapplied version as applied or reset a shared database.

```sql
select version from supabase_migrations.schema_migrations order by version;
```

## 3. Add synthetic data only

- [ ] Enable the sign-in method used in the test. Restrict Auth redirects
  to the protected preview origin. Create two unrelated test owners and one
  test driver using controlled test inboxes. Use fictional fleet names and
  placeholder vehicles such as `DEMO-01`.
- [ ] Under the test accounts, use the normal fleet and invitation flows
  or a reviewed fixture in the preview project. Add one invented completed
  session and one empty fleet. Verify the second owner cannot read the
  first fleet. Never reuse actual account IDs, trips, locations, recordings,
  customer data or credentials. Keep external message delivery and live
  payment integrations disabled.

## 4. Assign Preview-only variables and redeploy

Use [Vercel environment variables](https://vercel.com/docs/environment-variables)
in the Occulert project. Scope each new value to **Preview only** and check
for branch-specific overrides. Keep the three Production entries unchanged.

| Name | Value from the new project |
| --- | --- |
| `SUPABASE_URL` | HTTPS project origin, with no path |
| `SUPABASE_ANON_KEY` | Preview anon or compatible publishable key |
| `SUPABASE_SERVICE_ROLE_KEY` | Preview service-role credential, server only |

- [ ] Redeploy the reviewed preview. Never put the service key in browser
  variables, source, CI output or screenshots. Confirm public config returns
  only the preview origin and browser-safe credentials. A missing credential
  on a separate origin may still trigger a route's normal setup error.
- [ ] Test an authenticated read and a synthetic write. Verify the row appears
  in the preview project. Check that a production request still has the
  expected production origin without printing the credential values.
- [ ] The web CSP and native app currently pin the production host. A separate
  preview database enables server routes. Test those routes with preview
  tokens first. Browser Auth requires a separately reviewed preview-only CSP
  for that exact host, and native testing requires a separately pinned build.
  Never widen the production policy or use a production token as a shortcut.
- [ ] If isolation fails, restrict the deployment and remove the Preview
  credentials, then redeploy with the guard. Keep Production scoped to
  Production. Review logs and reconcile the preview ledger before re-enabling.

Run `node --test scripts/test-preview-database.mjs` for the offline checks.
The tests intercept provider calls and CLI invocations. They do not connect
to a hosted database or prove that Vercel scopes are set correctly.
