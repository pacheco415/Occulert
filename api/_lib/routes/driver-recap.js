const { json } = require('../responses');
const db = require('../supabase');
const { isUuid, validJsonBody } = require('../validation');
const { requestText } = require('../anthropic-text');
const paid = require('../fleet-paid-access');
const { withProviderBudget, remainingProviderMs, REQUEST_PROVIDER_BUDGET_MS } = require('../provider-budget');

const SYSTEM_PROMPT = [
  'Write 3–4 short plain English sentences directly to the driver about patterns in these seven-day counts only.',
  'The six alert counts are consecutive four-hour blocks of local time starting at midnight.',
  'Say when there is too little data. Never infer the time to a first alert or compare people.',
  'Give at most one suggestion, about rest or break timing. If you mention fatigue, point to rest.',
  'Never encourage continued driving, declare the driver fine or safe to drive, diagnose, or give medical advice.',
  'Stay under 600 characters. No headings, links or markup.',
].join(' ');

const fields = ['drives', 'monitoredMinutes', 'longestMinutes', 'alerts', 'alertsPerHour', 'alertsByBlock'];
const count = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const minutes = n => Number.isFinite(n) && n > 0 && n <= 10080 && Number(n.toFixed(2)) === n;

function validatedCounts(body) {
  if (Object.keys(body).length !== fields.length || !fields.every(key => Object.hasOwn(body, key))) return null;
  const { drives, monitoredMinutes, longestMinutes, alerts, alertsPerHour, alertsByBlock } = body;
  if (!count(drives, 50) || drives < 2 || !minutes(monitoredMinutes) || !minutes(longestMinutes)
    || longestMinutes > monitoredMinutes || (longestMinutes + 0.005) * drives + 0.005 < monitoredMinutes
    || !count(alerts, 604800) || alerts > Math.ceil(monitoredMinutes * 60)
    || alertsPerHour !== Number((alerts * 60 / monitoredMinutes).toFixed(2))
    || !Array.isArray(alertsByBlock) || alertsByBlock.length !== 6
    || !Array.from(alertsByBlock).every(n => count(n, alerts))
    || alertsByBlock.reduce((sum, n) => sum + n, 0) !== alerts) return null;
  return { drives, monitoredMinutes, longestMinutes, alerts, alertsPerHour, alertsByBlock: [...alertsByBlock] };
}

function acceptable(text) {
  const normalized = text.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/[’‘]/gu, "'").replace(/\s+/gu, ' ');
  const sentences = normalized.match(/[.!?]+(?=\s|$)/g)?.length ?? 0;
  const plain = normalized.replace(/[*_~`]/g, '').replace(/[^a-zA-Z'0-9]+/g, ' ');
  if (sentences < 3 || sentences > 4 || /\b(?:diagnos\w*|prescri\w*|medication|caffeine|crash prevention)\b/i.test(plain)) return false;
  if (/\b(?:drows\w*|tired|fatigue\w*|risk\w*)\b/i.test(plain) && !/\b(?:rest|breaks?)\b/i.test(plain)) return false;
  return text.length <= 600 && !/safe to drive|fit to drive|ok(?:ay)? to drive|you(?:'re| are) fine|guarantee|(?:safe|fine|fit|okay|ok|alert enough|good) (?:to|for) (?:keep |continue )?(?:driving|drive)|(?:keep|continue) driving|you (?:can|should) drive|you(?:'re| are) (?:safe|alert enough|fit|good to go)|prevents? crashes/i.test(plain)
    && !/https?:|www\./i.test(normalized)
    && /^[^<>]+[.!?]$/u.test(normalized);
}

async function membership(userId) {
  const rows = await db.pgFetch('drivers', { params: { user_id: 'eq.' + userId,
    active: 'eq.true', select: 'fleet_id,fleets!inner(owner_user_id)', limit: '2' } });
  if (!Array.isArray(rows) || rows.length !== 1) return null;
  const fleetId = rows[0]?.fleet_id;
  const owner = rows[0]?.fleets?.owner_user_id;
  if (!isUuid(fleetId) || !isUuid(owner)) return null;
  return { fleet: { id: fleetId }, actorId: owner };
}

module.exports = withProviderBudget(async (request, response) => {
  const fail = (status, error) => json(response, status, { ok: false, error });
  if (!['GET', 'POST'].includes(request.method)) {
    response.setHeader('Allow', 'GET, POST');
    return fail(405, 'method_not_allowed');
  }
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  const config = paid.paidAccessConfig();
  if (process.env.OCCULERT_DRIVER_RECAP_ENABLED !== '1' || !apiKey || !db.serverStorageConfigured()
    || !config || config.previewOnly) return fail(501, 'recap_not_configured');
  if (new URL(request.url, 'https://occulert.invalid').search || Object.keys(request.query || {}).length) {
    return fail(400, 'invalid_query');
  }
  const generate = request.method === 'POST';
  const input = generate && validJsonBody(request, 512) && validatedCounts(request.body);
  if (generate && !input) return fail(400, 'invalid_counts');

  let release;
  try {
    const user = await db.verifyAccessToken(db.bearerToken(request), { freshUser: true });
    if (!isUuid(user?.id)) return fail(401, 'unauthorized');
    const owner = await membership(user.id);
    if (!owner || !await paid.hasSubscriptionAccess(owner, config, false)) return fail(403, 'paid_fleet_required');
    // A preflight sends no history and consumes no generation quota.
    if (!generate) return json(response, 200, { ok: true, eligible: true });
    const model = process.env.OCCULERT_INSIGHTS_MODEL?.trim() || 'claude-haiku-5-5';
    if (model.includes(apiKey)) throw new Error('configuration');
    const reservation = await db.pgFetch('rpc/reserve_driver_recap', { method: 'POST',
      body: { p_user_id: user.id, p_fleet_id: owner.fleet.id, p_owner_id: owner.actorId } });
    if (reservation?.error === 'membership_changed') return fail(403, 'paid_fleet_required');
    if (reservation?.allowed === false && count(reservation.retry_after, 604800) && reservation.retry_after > 0) {
      response.setHeader('Retry-After', String(reservation.retry_after));
      return fail(429, 'recap_limit');
    }
    if (reservation?.allowed !== true || !isUuid(reservation.reservation_id)) throw new Error('reservation');
    release = { p_user_id: user.id, p_reservation_id: reservation.reservation_id };
    const recap = await requestText({ feature: 'driver_recap', apiKey, model, systemPrompt: SYSTEM_PROMPT,
      input, maxLength: 600, rejectTruncation: true, timeoutMs: remainingProviderMs(REQUEST_PROVIDER_BUDGET_MS) - 2500 });
    if (!acceptable(recap)) throw new Error('output');
    release = null;
    return json(response, 200, { ok: true, recap });
  } catch (error) {
    if (release) {
      try { await db.pgFetch('rpc/release_driver_recap', { method: 'POST', body: release }); }
      catch { /* An uncertain release must not be retried. */ }
    }
    return fail(error?.status === 504 ? 504 : 502, 'recap_unavailable');
  }
});
