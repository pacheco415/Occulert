'use strict';
const db = require('../supabase');
const { validJsonBody, isUuid } = require('../validation');
const { json } = require('../responses');
const { available, validToken, validRevision, sealRegistration } = require('../dispatch-push');
const { withProviderBudget } = require('../provider-budget');

function validPreference(body) {
  const keys = ['action', 'environment', 'expected_fleet_id'];
  if (!['enable', 'disable', 'status'].includes(body.action)
    || !['sandbox', 'production'].includes(body.environment) || !isUuid(body.expected_fleet_id)) return false;
  if (body.action !== 'status') {
    keys.push('revision');
    if (!validRevision(body.revision) || body.revision >= 2147483647) return false;
  }
  if (body.action === 'enable') {
    keys.push('token');
    if (!validToken(body.token)) return false;
  }
  return Object.keys(body).length === keys.length && keys.every(key => Object.hasOwn(body, key));
}

module.exports = withProviderBudget(async (request, response) => {
  response.setHeader('Vary', 'Authorization');
  const fail = (status, error) => json(response, status, { ok: false, error });
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    return fail(405, 'method_not_allowed');
  }
  if (request.url.includes('?') || Object.keys(request.query || {}).length) return fail(400, 'invalid_query');
  if (!validJsonBody(request, 1024)) return fail(415, 'invalid_json_body');
  if (!validPreference(request.body)) return fail(400, 'invalid_request');
  const { action, environment, expected_fleet_id, revision, token } = request.body;
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return fail(501, 'backend_not_configured');
  try {
    const enabledHere = available(environment);
    // Reading or withdrawing consent stays possible after a rollout is stopped.
    if (action === 'enable' && !enabledHere) return fail(501, 'dispatch_disabled');
    const user = await db.verifyAccessToken(db.bearerToken(request), { freshUser: true });
    if (!user || !isUuid(user.id)) return fail(401, 'unauthorized');
    if (!user.email || !(user.email_confirmed_at || user.confirmed_at)) return fail(403, 'email_not_verified');
    const body = { p_actor_id: user.id, p_expected_fleet_id: expected_fleet_id, p_action: action };
    if (action !== 'status') body.p_revision = revision;
    if (action === 'enable') Object.assign(body, sealRegistration(token, expected_fleet_id, revision + 1, environment));
    const value = await db.pgFetch('rpc/fleet_dispatch_preference', { method: 'POST', body });
    if (typeof value?.enabled !== 'boolean' || !validRevision(value.revision)
      || (value.enabled ? typeof value.expires_at !== 'string' || !Number.isFinite(Date.parse(value.expires_at)) : value.expires_at !== null)
      || action !== 'status' && (value.revision !== revision + 1 || value.enabled !== (action === 'enable'))) {
      return fail(503, 'dispatch_unavailable');
    }
    return json(response, 200, { ok: true, preference: { enabled: value.enabled, revision: value.revision,
      expires_at: value.expires_at, available: enabledHere } });
  } catch (error) {
    if (error?.details?.code === 'P0001') {
      const reason = error.details.message;
      if (reason === 'fleet_not_found') return fail(403, reason);
      if (reason === 'invalid_request') return fail(400, reason);
      if (['push_changed', 'push_conflict', 'fleet_changed'].includes(reason)) return fail(409, reason);
    }
    return fail(503, 'dispatch_unavailable');
  }
});
