'use strict';

const { createCipheriv, createDecipheriv, createHmac, randomBytes } = require('node:crypto');
const db = require('./supabase');
const { isUuid } = require('./validation');
const { withProviderCap, remainingProviderMs } = require('./provider-budget');
const apns = require('./dispatch-apns');

const validToken = token => typeof token === 'string' && /^(?:[0-9a-f]{2}){16,256}$/.test(token);
const validRevision = n => Number.isSafeInteger(n) && n >= 0 && n <= 2147483647;
function available(environment) {
  const env = process.env;
  if (env.OCCULERT_FLEET_OPERATIONS_ENABLED !== '1' || env.OCCULERT_FLEET_DISPATCH_PUSH_ENABLED !== '1'
    || !/^[a-f0-9]{64}$/.test(env.OCCULERT_DISPATCH_TOKEN_KEY || '') || environment !== env.OCCULERT_DISPATCH_APNS_ENV) return false;
  // Preview builds must never talk to production APNs, even with inherited variables.
  if (environment === 'production' ? env.VERCEL_ENV !== 'production'
    : environment !== 'sandbox' || env.VERCEL_ENV === 'production') return false;
  return apns.configured();
}

// Bind each sealed token to its environment, fleet and single registration.
// The keyed lookup value enforces unique devices without storing the APNs token in plaintext.
const derive = purpose => createHmac('sha256', Buffer.from(process.env.OCCULERT_DISPATCH_TOKEN_KEY, 'hex'))
  .update('occulert-dispatch-v1/' + purpose).digest();
const context = (fleet, revision, environment) => Buffer.from([environment, fleet.toLowerCase(), revision].join('/'));
function sealRegistration(token, fleet, revision, environment) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derive('storage'), iv);
  cipher.setAAD(context(fleet, revision, environment));
  const ciphertext = Buffer.concat([cipher.update(token, 'ascii'), cipher.final()]);
  return {
    p_token_box: Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64'),
    p_token_hash: createHmac('sha256', derive('index')).update(environment + '/' + token).digest('hex'),
  };
}
function openRegistration(claim, environment) {
  if (typeof claim.token_box !== 'string' || claim.token_box.length < 80 || claim.token_box.length > 1500) return null;
  const box = Buffer.from(claim.token_box, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', derive('storage'), box.subarray(0, 12));
  decipher.setAAD(context(claim.fleet_id, claim.revision, environment));
  decipher.setAuthTag(box.subarray(12, 28));
  const token = Buffer.concat([decipher.update(box.subarray(28)), decipher.final()]).toString('utf8');
  return validToken(token) ? token : null;
}

async function notifyDispatch(actor, operation, receipt) {
  // A receipt already exists. Delivery cannot change the driver's write result.
  try {
    if (receipt.replayed !== false || operation.mode !== 'driver'
      || !(operation.action === 'request_relief' || operation.action === 'end_trip' && operation.data.needs_pickup === true)) return;
    const environment = process.env.OCCULERT_DISPATCH_APNS_ENV;
    if (!available(environment) || remainingProviderMs(12000) < 7000) return;
    await withProviderCap(1600, async () => {
      const claim = await db.pgFetch('rpc/fleet_dispatch_claim', { method: 'POST',
        body: { p_actor_id: actor, p_request_id: receipt.request_id } });
      if (!claim || !isUuid(claim.fleet_id) || claim.fleet_id !== operation.data.expected_fleet_id.toLowerCase()
        || !validRevision(claim.revision) || !available(environment)) return;
      const token = openRegistration(claim, environment);
      if (!token || remainingProviderMs(1000) < 150) return;
      if (await apns.sendDispatch(token) === 'invalid') {
        await db.pgFetch('rpc/fleet_dispatch_invalidate', { method: 'POST',
          body: { p_fleet_id: claim.fleet_id, p_revision: claim.revision } });
      }
    });
  } catch {
    // No retry, no tokens or provider diagnostics in logs or the driver's receipt.
  }
}

module.exports = { available, validToken, validRevision, sealRegistration, notifyDispatch };
