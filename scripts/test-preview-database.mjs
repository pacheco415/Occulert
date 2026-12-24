import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { pushPreview } from './apply-migrations-to-preview-db.mjs';
import { SUPABASE_HOST } from './lib/csp-policy.mjs';

const require = createRequire(import.meta.url);
const db = require('../api/_lib/supabase');
const { previewDatabaseBlocked, PRODUCTION_REF } = require('../api/_lib/preview-database');
const live = 'https://' + SUPABASE_HOST;
const ref = 'abcdefghijklmnopqrst';
const isolated = 'https://' + ref + '.supabase.co';
const errorCode = 'preview_database_not_configured';

function configure(t, deployment, url) {
  const settings = { VERCEL_ENV: deployment, SUPABASE_URL: url,
    SUPABASE_SERVICE_ROLE_KEY: 'fixture-service', SUPABASE_ANON_KEY: 'fixture-public' };
  for (const [key, value] of Object.entries(settings)) {
    const old = process.env[key];
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
}

function response() {
  return { headers: {}, setHeader(key, value) { this.headers[key] = value; },
    end(value) { this.body = JSON.parse(value); } };
}

test('preview requires a separate hosted HTTPS origin and ignores caller-controlled environment hints', () => {
  assert.equal(PRODUCTION_REF + '.supabase.co', SUPABASE_HOST);
  // Encode the first hostname byte explicitly so this case still exercises
  // URL normalization if the configured project ref changes.
  const encodedLive = 'https://%' + SUPABASE_HOST.charCodeAt(0).toString(16) + SUPABASE_HOST.slice(1);
  assert.notEqual(encodedLive, live);
  assert.equal(new URL(encodedLive).origin, live);
  for (const url of [live, live + '/', live.toUpperCase() + ':443/', live + '.', '  ' + live + '  ',
    live + '/rest/v1', live + '?test=1', live.replace('https:', 'http:'), encodedLive,
    live.replace('https://', 'https://user@'), live + '.invalid', '', undefined, 'broken', 'http://localhost']) {
    assert.equal(previewDatabaseBlocked({ VERCEL_ENV: 'preview', SUPABASE_URL: url }), true, String(url));
  }
  assert.equal(previewDatabaseBlocked({ VERCEL_ENV: 'preview', SUPABASE_URL: isolated + '/' }), false);
});

test('every deployed entry and routed child returns the same uncached 503 before any provider call', async t => {
  configure(t, 'preview', live);
  const network = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected request'); });
  const logs = t.mock.method(console, 'error', () => {});
  const dispatcher = require('../api/[endpoint].js');
  const files = dir => readdirSync(new URL('../api/' + dir, import.meta.url)).filter(name => name.endsWith('.js'));
  const routes = files('').filter(name => name !== '[endpoint].js').map(file => [file, require('../api/' + file)]);
  for (const file of files('_lib/routes/')) {
    routes.push([file, dispatcher], [file, require('../api/_lib/routes/' + file)]);
  }
  for (const [file, handler] of routes) {
    const res = response();
    const url = '/api/' + file.slice(0, -3);
    await handler({ url, method: 'GET', headers: { host: 'www.occulert.com', 'x-vercel-env': 'production',
      authorization: 'Bearer fixture' } }, res);
    assert.equal(res.statusCode, 503, url);
    assert.deepEqual(res.body, { ok: false, error: errorCode }, url);
    assert.equal(res.headers['Cache-Control'], 'no-store');
    assert.ok(res.headers['X-Occulert-Request-ID']);
  }
  assert.equal(network.mock.callCount(), 0);
  assert.doesNotMatch(JSON.stringify(logs.mock.calls.map(call => call.arguments)), /fixture|supabase\.co/);
});

test('preview dispatch writes stop before authentication, storage and push when the database is missing or live', async t => {
  configure(t, 'preview', undefined);
  const apns = require('../api/_lib/dispatch-apns');
  const unexpected = () => { throw Error('unexpected provider call'); };
  const calls = [t.mock.method(db, 'verifyAccessToken', unexpected), t.mock.method(db, 'pgFetch', unexpected),
    t.mock.method(apns, 'sendDispatch', unexpected), t.mock.method(globalThis, 'fetch', unexpected)];
  t.mock.method(console, 'error', () => {});
  const dispatcher = require('../api/[endpoint].js');
  for (const url of [undefined, live]) {
    if (url) process.env.SUPABASE_URL = url;
    for (const [route, action] of [['fleet-dispatch-push', 'enable'], ['fleet-operations', 'end_trip']]) {
      const res = response();
      await dispatcher({ url: '/api/' + route, method: 'POST', body: { action },
        headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' } }, res);
      assert.equal(res.statusCode, 503);
      assert.deepEqual(res.body, { ok: false, error: errorCode });
      assert.equal(res.headers['Cache-Control'], 'no-store');
    }
  }
  for (const call of calls) assert.equal(call.mock.callCount(), 0);
});

test('direct REST, RPC, Auth, JWKS, admin and low-level transport calls stop before fetch', async t => {
  configure(t, 'preview', live);
  const network = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected request'); });
  assert.equal(db.serverStorageConfigured(), false);
  for (const run of [
    () => db.pgFetch('sessions'), () => db.pgFetch('rpc/example', { method: 'POST', body: {} }),
    () => db.verifyAccessToken('example'), () => db.verifyAccessToken('example', { cachedIdentity: true }),
    () => db.deleteAuthUser('example'), () => db.fetchTextWithDeadline(live + '/auth/v1/user', {}),
  ]) await assert.rejects(run, { message: errorCode, status: 503 });
  process.env.SUPABASE_URL = isolated;
  await assert.rejects(() => db.fetchTextWithDeadline(live + '/rest/v1/a', {}), { message: errorCode, status: 503 });
  assert.equal(network.mock.callCount(), 0);
});

for (const [env, url] of [['production', live], ['development', live], [undefined, 'http://localhost:54321'], ['preview', isolated]]) {
  test('permitted database traffic for ' + (env ?? 'local development'), async t => {
    configure(t, env, url);
    const network = t.mock.method(globalThis, 'fetch', async () => Response.json([]));
    assert.equal(db.serverStorageConfigured(), true);
    assert.deepEqual(await db.pgFetch('sessions'), []);
    assert.equal(String(network.mock.calls[0].arguments[0]), url + '/rest/v1/sessions');
    const res = response();
    await require('../api/public-config')({ method: 'GET', headers: { 'x-vercel-env': 'preview' } }, res);
    assert.equal(res.statusCode, 200);
    if (env === 'preview') assert.equal(res.body.supabase.url, isolated);
  });
}

test('migration wrapper refuses production, ambiguous refs and extra options before spawning', () => {
  let calls = 0;
  for (const args of [[], [PRODUCTION_REF], [PRODUCTION_REF, '--apply'], [PRODUCTION_REF.toUpperCase()],
    [' ' + PRODUCTION_REF], [live], [ref, '--linked'], [ref, '--apply', '--remote=' + PRODUCTION_REF],
    ['postgres://invalid'], ['../other'], [ref + 'x'], ['--apply']]) {
    assert.throws(() => pushPreview(args, { launch: () => { calls++; } }), /Refusing|Usage/);
  }
  assert.equal(calls, 0);
});

test('isolated migration directory contains the exact canonical chain with explicit remote and no fallback', () => {
  const source = new URL('../supabase/migrations/', import.meta.url);
  const expected = readdirSync(source).filter(name => name.endsWith('.sql')).sort();
  for (const mode of [[], ['--apply']]) {
    let dir;
    pushPreview([ref, ...mode], { env: { SUPABASE_DB_PASSWORD: 'fake', SUPABASE_YES: '1', DATABASE_URL: live,
      SUPABASE_PROJECT_REF: PRODUCTION_REF, PGHOST: 'ignored', SUPABASE_SERVICE_ROLE_KEY: 'private' },
      launch(name, args, options) {
        dir = options.cwd;
        assert.equal(name, 'supabase');
        assert.deepEqual(args, ['db', 'push', '--remote=' + ref, '--skip-vault', mode.length ? '--yes' : '--dry-run']);
        assert.equal(options.shell, false);
        assert.deepEqual(options.env, { SUPABASE_DB_PASSWORD: 'fake' });
        assert.deepEqual(readdirSync(join(dir, 'supabase')).sort(), ['config.toml', 'migrations']);
        const staged = join(dir, 'supabase', 'migrations');
        assert.deepEqual(readdirSync(staged).sort(), expected);
        for (const file of expected) assert.deepEqual(readFileSync(join(staged, file)), readFileSync(new URL(file, source)));
        return { status: 0 };
      } });
    assert.equal(existsSync(dir), false);
  }
  let failedDir;
  assert.throws(() => pushPreview([ref, '--apply'], { launch(name, args, options) {
    failedDir = options.cwd; return { status: 1 };
  } }), /failed/);
  assert.equal(existsSync(failedDir), false);
});
