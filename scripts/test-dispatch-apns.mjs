import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../api/_lib/dispatch-apns.js', import.meta.url), 'utf8');
const token = 'ab'.repeat(32);
const signing = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const asPem = pair => pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
const sensitiveHeaders = Symbol('sensitive');

// No socket implementation or real environment is available inside the fixture.
function setup() {
  const env = { OCCULERT_DISPATCH_APNS_ENV: 'sandbox', OCCULERT_DISPATCH_APNS_TEAM_ID: 'ABCD123456',
    OCCULERT_DISPATCH_APNS_KEY_ID: 'EFGH123456', OCCULERT_DISPATCH_APNS_PRIVATE_KEY: asPem(signing) };
  const f = { env, now: 1800000000, budget: 12000, sessions: [], requests: [], timers: new Map(), logs: [] };
  const http2 = {
    sensitiveHeaders,
    connect(origin, options) {
      const session = Object.assign(new EventEmitter(), {
        origin, options, connecting: false,
        setTimeout(ms, cb) { session.idle = cb; }, unref() {},
        close() { session.closed = true; },
        destroy() { session.destroyed = true; },
        request(headers) {
          const stream = Object.assign(new EventEmitter(), {
            headers, end(body) { stream.payload = body; },
            destroy() { stream.destroyed = true; stream.emit('close'); },
            respond(status, body = '') {
              stream.emit('response', { ':status': status, location: 'https://wrong.invalid/' });
              for (const part of [body.slice(0, 5), body.slice(5)]) if (part) stream.emit('data', Buffer.from(part));
              stream.emit('end');
              stream.emit('close');
            },
          });
          f.requests.push(stream);
          return stream;
        },
      });
      f.sessions.push(session);
      return session;
    },
  };
  const module = { exports: {} };
  const imports = { 'node:crypto': crypto, 'node:http2': http2, './provider-budget': {
    remainingProviderMs(ms) {
      if (f.budget <= 0) throw Error('exhausted');
      return Math.min(ms, f.budget);
    },
  } };
  vm.runInNewContext(source, {
    module, require: name => imports[name], process: { env }, Buffer, Date: { now: () => f.now * 1000 },
    console: new Proxy({}, { get: () => (...args) => f.logs.push(args) }),
    setTimeout(fn, ms) { const id = Symbol(); f.timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { f.timers.delete(id); },
  });
  return Object.assign(f, module.exports);
}

test('Apple transport uses only the dedicated P-256 key, exact environment and canonical token bytes', async () => {
  const f = setup();
  const env = f.env;
  assert.equal(f.configured(), true);
  env.APPLE_PRIVATE_KEY = asPem(signing);
  env.APPLE_TEAM_ID = env.OCCULERT_DISPATCH_APNS_TEAM_ID;
  env.APPLE_KEY_ID = env.OCCULERT_DISPATCH_APNS_KEY_ID;
  for (const field of ['ENV', 'KEY_ID', 'TEAM_ID', 'PRIVATE_KEY']) {
    const key = 'OCCULERT_DISPATCH_APNS_' + field;
    const original = env[key];
    for (const invalid of ['', 'bad-value', 'https://wrong.invalid', 'ABCDEFGHI\n']) {
      env[key] = invalid;
      assert.equal(f.configured(), false);
      assert.equal(await f.sendDispatch(token), 'unavailable');
    }
    env[key] = original;
  }
  env.OCCULERT_DISPATCH_APNS_PRIVATE_KEY = asPem(crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' }));
  assert.equal(f.configured(), false);
  env.OCCULERT_DISPATCH_APNS_PRIVATE_KEY = asPem(signing).replaceAll('\n', '\\n');
  assert.equal(f.configured(), true);
  for (const bad of [null, [token], '', 'aa'.repeat(15), token + 'f', token + '?test', token.toUpperCase(), 'ff'.repeat(257)]) {
    assert.equal(await f.sendDispatch(bad), 'unavailable');
  }
  f.budget = 0;
  assert.equal(await f.sendDispatch(token), 'unavailable');
  assert.equal(f.sessions.length, 0);
  assert.equal(f.timers.size, 0);
  assert.equal(f.logs.length, 0);
});

test('one fixed, non-stored alert uses the chosen Apple origin and only the matching provider credentials', async () => {
  const f = setup();
  async function send(deviceToken) {
    const sent = f.sendDispatch(deviceToken);
    const { headers, payload, respond } = f.requests.at(-1);
    assert.deepEqual(JSON.parse(payload), { aps: { alert: 'Open Occulert to review the work board.' } });
    assert.deepEqual([...headers[sensitiveHeaders]], [':path', 'authorization']);
    assert.deepEqual(Object.fromEntries(Object.entries(headers)), {
      ':method': 'POST', ':path': '/3/device/' + deviceToken, 'content-type': 'application/json',
      'apns-topic': 'com.occulert.app', 'apns-push-type': 'alert', 'apns-expiration': '0',
      'apns-priority': '10', 'apns-collapse-id': 'occulert-dispatch', authorization: headers.authorization,
    });
    assert.match(headers.authorization, /^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    respond(200);
    assert.equal(await sent, 'accepted');
    assert.equal(f.timers.size, 0);
    return headers.authorization.slice(7);
  }
  const first = await send('12'.repeat(16));
  const [header, claims, sig] = first.split('.');
  const decode = part => JSON.parse(Buffer.from(part, 'base64url'));
  assert.deepEqual(decode(header), { alg: 'ES256', kid: 'EFGH123456' });
  assert.deepEqual(decode(claims), { iss: 'ABCD123456', iat: f.now });
  assert.equal(crypto.verify('sha256', Buffer.from(header + '.' + claims),
    { key: signing.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')), true);
  assert.equal(f.sessions[0].origin, 'https://api.sandbox.push.apple.com');
  assert.equal(f.sessions[0].options.rejectUnauthorized, true);
  f.now += 2699;
  assert.equal(await send('cd'.repeat(256)), first);
  f.now++;
  const refreshed = await send(token);
  assert.equal(decode(refreshed.split('.')[1]).iat, f.now);
  assert.equal(f.sessions.length, 1);
  f.env.OCCULERT_DISPATCH_APNS_ENV = 'production';
  f.env.OCCULERT_DISPATCH_APNS_KEY_ID = 'NEWKEY1234';
  const rotated = await send(token);
  assert.equal(decode(rotated.split('.')[0]).kid, 'NEWKEY1234');
  assert.equal(f.sessions[0].closed, true);
  assert.equal(f.sessions[1].origin, 'https://api.push.apple.com');
  f.sessions[1].emit('goaway');
  await send(token);
  assert.equal(f.sessions.length, 3);
  assert.equal(f.logs.length, 0);
});

test('only permanent device rejections retire a registration, without retries, redirects or logging', async () => {
  const f = setup();
  for (const [status, reason, expected] of [
    [400, 'BadDeviceToken', 'invalid'], [410, 'ExpiredToken', 'invalid'], [410, 'Unregistered', 'invalid'],
    [403, 'ExpiredProviderToken'], [403, 'InvalidProviderToken'], [400, 'DeviceTokenNotForTopic'],
    [429, 'TooManyRequests'], [503, 'ServiceUnavailable'], [302, 'Unregistered'], [410, 'BadDeviceToken'],
    [410, null], [410, 'x'.repeat(1200)], [200, 'failure'],
  ]) {
    const before = f.requests.length;
    const result = f.sendDispatch(token);
    f.requests.at(-1).respond(status, reason === null ? 'not json' : JSON.stringify({ reason }));
    assert.equal(await result, expected || 'unavailable');
    assert.equal(f.requests.length, before + 1);
    assert.equal(f.timers.size, 0);
  }
  assert.equal(f.sessions.length, 1);
  assert.equal(f.logs.length, 0);
});

test('one shrinking deadline covers connection, headers and body, even with late responses', async () => {
  for (const phase of ['connect', 'headers', 'body', 'aborted', 'error']) {
    const f = setup();
    if (phase === 'body') f.budget = 37;
    const sent = f.sendDispatch(token);
    const stream = f.requests[0], timer = [...f.timers.values()][0];
    assert.equal(timer.ms, phase === 'body' ? 37 : 1000);
    if (phase === 'connect') f.sessions[0].connecting = true;
    if (phase === 'body') stream.emit('response', { ':status': 200 });
    if (phase === 'aborted' || phase === 'error') stream.emit(phase, Error('private device path'));
    else timer.fn();
    assert.equal(await sent, 'unavailable');
    if (phase === 'connect') assert.equal(f.sessions[0].destroyed, true);
    assert.equal(stream.destroyed, true);
    stream.respond(200);
    f.sessions[0].emit('error', Error('transport failure'));
    assert.equal(f.requests.length, 1);
    assert.equal(f.timers.size, 0);
    assert.equal(f.logs.length, 0);
  }
});
