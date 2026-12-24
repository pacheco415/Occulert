// Server-only, best-effort dispatch notices. This transport cannot accept a
// destination host, topic, message or app metadata from a caller.
const http2 = require('node:http2');
const { createHash, createPrivateKey, sign } = require('node:crypto');
const { remainingProviderMs } = require('./provider-budget');

const payload = JSON.stringify({ aps: { alert: 'Open Occulert to review the work board.' } });
const id = /^[A-Z0-9]{10}$/;
let cached;

function provider() {
  const { OCCULERT_DISPATCH_APNS_ENV: environment, OCCULERT_DISPATCH_APNS_TEAM_ID: team,
    OCCULERT_DISPATCH_APNS_KEY_ID: kid, OCCULERT_DISPATCH_APNS_PRIVATE_KEY: pem } = process.env;
  if (!['sandbox', 'production'].includes(environment) || !id.test(team) || !id.test(kid)
    || !pem || pem.length > 4096 || !pem.startsWith('-----BEGIN PRIVATE KEY-----')) return null;
  const origin = environment === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
  const fingerprint = createHash('sha256').update(pem).digest('hex');
  if (cached && cached.origin === origin && cached.team === team && cached.kid === kid
    && cached.fingerprint === fingerprint) return cached;
  const key = createPrivateKey(pem.replace(/\\n/g, '\n'));
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
  cached?.session?.close();
  cached = { origin, team, kid, key, fingerprint };
  return cached;
}

function configured() {
  try { return !!provider(); } catch { return false; }
}

function authorization(config) {
  const iat = Math.floor(Date.now() / 1000);
  // APNs expects a new provider token every 20–60 minutes on a warm connection.
  if (config.jwt && iat >= config.issued && iat - config.issued < 45 * 60) return config.jwt;
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'ES256', kid: config.kid });
  const claims = encode({ iss: config.team, iat });
  const input = header + '.' + claims;
  const signature = sign('sha256', Buffer.from(input), { key: config.key, dsaEncoding: 'ieee-p1363' });
  config.jwt = 'bearer ' + input + '.' + signature.toString('base64url');
  config.issued = iat;
  return config.jwt;
}

function connection(config) {
  if (config.session && !config.session.closed && !config.session.destroyed) return config.session;
  const session = http2.connect(config.origin, { minVersion: 'TLSv1.2', rejectUnauthorized: true,
    settings: { enablePush: false } });
  session.on('error', () => session.destroy());
  session.on('goaway', () => session.close());
  session.setTimeout(90_000, () => session.close());
  session.unref();
  config.session = session;
  return session;
}

function outcome(status, body) {
  // Acceptance says nothing about display or acknowledgment. Only retire
  // registrations on explicit device failures, never on provider key errors.
  if (status === 200 && body.length === 0) return 'accepted';
  if (status !== 400 && status !== 410) return 'unavailable';
  try {
    const reason = JSON.parse(body)?.reason;
    if (status === 400 && reason === 'BadDeviceToken') return 'invalid';
    if (status === 410 && (reason === 'Unregistered' || reason === 'ExpiredToken')) return 'invalid';
  } catch { /* Never log the provider response or the device path. */ }
  return 'unavailable';
}

function sendDispatch(token) {
  return new Promise(resolve => {
    let timer, session, stream, status, settled = false, size = 0;
    const chunks = [];
    function finish(result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    }
    function fail() {
      if (settled) return;
      finish('unavailable');
      stream?.destroy();
      // Do not leave a queued POST behind on a stalled connection.
      if (session?.connecting) session.destroy();
    }
    try {
      if (typeof token !== 'string' || !/^(?:[0-9a-f]{2}){16,256}$/.test(token)) return finish('unavailable');
      timer = setTimeout(fail, remainingProviderMs(1000));
      const config = provider();
      if (!config) return finish('unavailable');
      const bearer = authorization(config);
      session = connection(config);
      stream = session.request({
        ':method': 'POST', ':path': '/3/device/' + token,
        [http2.sensitiveHeaders]: [':path', 'authorization'],
        authorization: bearer, 'content-type': 'application/json',
        'apns-topic': 'com.occulert.app', 'apns-push-type': 'alert',
        'apns-expiration': '0', 'apns-priority': '10', 'apns-collapse-id': 'occulert-dispatch',
      });
      stream.on('error', fail);
      stream.once('aborted', fail);
      stream.once('close', fail);
      stream.once('response', headers => { status = headers[':status']; });
      stream.on('data', chunk => {
        if (settled) return;
        size += chunk.length;
        if (size > 1024) return fail();
        chunks.push(chunk);
      });
      stream.once('end', () => {
        if (!settled) finish(outcome(status, Buffer.concat(chunks).toString('utf8')));
      });
      stream.end(payload);
    } catch { fail(); }
  });
}

module.exports = { configured, sendDispatch };
