// Explicit operations context, independently authorized by the database from
// the verified actor. Client fleet/check-in IDs are only stale-view fences.
const { pgFetch, verifyAccessToken, bearerToken } = require('../supabase');
const { validJsonBody, isUuid } = require('../validation');
const { json } = require('../responses');
const { MODES, ERROR_STATUS, parseOperation, projectSnapshot, projectMutation } = require('../fleet-operations');
const { notifyDispatch } = require('../dispatch-push');

function queryMode(request) {
  try {
    const params = new URL(request.url, 'https://www.occulert.com').searchParams;
    if (request.method === 'GET') {
      if (params.size !== 1 || !MODES.has(params.get('mode'))) return null;
      if (request.query && (Object.keys(request.query).length !== 1 || request.query.mode !== params.get('mode'))) return null;
      return params.get('mode');
    }
    return params.size === 0 && (!request.query || Object.keys(request.query).length === 0) ? '' : null;
  } catch { return null; }
}

module.exports = async function handler(request, response) {
  response.setHeader('Vary', 'Authorization');
  if (!['GET', 'POST'].includes(request.method)) {
    response.setHeader('Allow', 'GET, POST');
    return json(response, 405, { ok: false, error: 'method_not_allowed' });
  }
  if (process.env.OCCULERT_FLEET_OPERATIONS_ENABLED !== '1') return json(response, 501, { ok: false, error: 'operations_disabled' });
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return json(response, 501, { ok: false, error: 'backend_not_configured' });
  const mode = queryMode(request);
  if (mode === null) return json(response, 400, { ok: false, error: 'invalid_query' });
  const allowRides = process.env.OCCULERT_FLEET_PICKUP_RIDES_ENABLED === '1';
  let operation;
  if (request.method === 'POST') {
    if (!validJsonBody(request, 4096)) return json(response, 415, { ok: false, error: 'invalid_json_body' });
    operation = parseOperation(request.body);
    if (operation && !allowRides && ['allow_pickup_offer', 'offer_pickup', 'withdraw_pickup', 'accept_pickup_ride', 'decline_pickup_ride'].includes(operation.action)) {
      return json(response, 501, { ok: false, error: 'operations_disabled' });
    }
    if (!operation) return json(response, 400, { ok: false, error: 'invalid_request' });
  }
  try {
    const user = await verifyAccessToken(bearerToken(request), { freshUser: true });
    if (!user || !isUuid(user.id)) return json(response, 401, { ok: false, error: 'unauthorized' });
    if (!user.email || !(user.email_confirmed_at || user.confirmed_at)) return json(response, 403, { ok: false, error: 'email_not_verified' });
    if (request.method === 'GET') {
      const snapshot = await pgFetch('rpc/fleet_operations_snapshot', { method: 'POST', body: { p_actor_id: user.id, p_mode: mode } });
      // Rollback also tolerates a newer or unavailable ride projection.
      if (!allowRides && snapshot) delete snapshot.rides;
      const operations = projectSnapshot(snapshot, mode);
      if (!allowRides) {
        for (const shift of operations.checkins) if (shift.pickup) delete shift.pickup.offers_allowed;
      }
      return json(response, 200, { ok: true, operations });
    }
    const result = await pgFetch('rpc/fleet_operations_mutate', { method: 'POST', body: {
      p_actor_id: user.id, p_mode: operation.mode, p_request_id: operation.request_id,
      p_action: operation.action, p_data: operation.data,
    } });
    const receipt = projectMutation(result, operation);
    await notifyDispatch(user.id, operation, receipt);
    return json(response, 200, { ok: true, result: receipt });
  } catch (error) {
    const code = error?.details?.code, message = error?.details?.message;
    if (code === 'P0001' && Object.hasOwn(ERROR_STATUS, message)) {
      if (message === 'operations_rate_limited') response.setHeader('Retry-After', '3600');
      return json(response, ERROR_STATUS[message], { ok: false, error: message });
    }
    if (['42883', '42P01', 'PGRST202', 'PGRST205'].includes(code)) return json(response, 503, { ok: false, error: 'operations_not_ready' });
    if (code === '23505') return json(response, 409, { ok: false, error: 'request_conflict' });
    return json(response, 503, { ok: false, error: 'operations_unavailable' });
  }
};
module.exports = require('../provider-budget').withProviderBudget(module.exports);
