-- Production predates Supabase's 2026-10-30 default-privilege change. A
-- read-only catalog check on 2026-12-10 found pg_default_acl still granting
-- anon and authenticated every privilege on new public tables and sequences,
-- and EXECUTE on new public functions, that the postgres role creates. That
-- role owns everything a migration or the dashboard SQL editor creates.
--
-- Every existing migration revokes those roles explicitly, so no current
-- object is exposed. The risk is the next object: a table created in the SQL
-- editor starts without RLS, and with these defaults it is immediately
-- readable and writable through the Data API by anyone holding the public
-- anon key from /api/public-config.
--
-- Remove the browser roles from postgres's public-schema defaults so a missed
-- revoke fails closed. This changes no existing object or data, and keeps the
-- service_role defaults the API relies on. PostgreSQL's built-in EXECUTE grant
-- to PUBLIC on functions is global and unaffected, so every new function must
-- still revoke execute from public, anon and authenticated explicitly.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated;
