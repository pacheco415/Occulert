// GET /api/fleet-summary -> bounded roster, recent sessions, and privacy-limited
// events for the authenticated fleet manager's server-owned fleet.
// Returns 501 when the required Supabase environment is not configured.

const supabaseLib = require("./_lib/supabase");
const { supabaseErrorStatus } = require("./_lib/supabase-errors");
const pgFetch = supabaseLib.pgFetch;
const verifyAccessToken = supabaseLib.verifyAccessToken;
const bearerToken = supabaseLib.bearerToken;
const { isUuid } = require("./_lib/validation");

const { json } = require("./_lib/responses");
const ROSTER_LIMIT = 500;
const { monthlyActivity } = require('./_lib/fleet-monthly-activity');
const { entitlementSummary, testBillingState } = require('./_lib/fleet-entitlements');

// Apply the same field limits to the returned rows as to the database query.
// A provider adding a column must not silently change a manager's response.
const FLEET_FIELDS = "id,company_name,plan";
const DRIVER_FIELDS = "id,name,active,vehicle_id";
const SESSION_FIELDS = "id,driver_id,started_at,ended_at,average_fatigue,max_fatigue,safety_score,alert_count,head_nod_count,detector_pipeline,detector_version,app_version";
const EVENT_FIELDS = "id,session_id,type,fatigue_score,confidence,created_at";

function summaryRows(rows, fields, limit) {
  if (!Array.isArray(rows) || rows.length > limit) throw new Error("invalid_summary_rows");
  const keys = fields.split(",");
  return rows.map(row => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("invalid_summary_row");
    const result = {};
    for (const key of keys) {
      if (!Object.hasOwn(row, key)) continue;
      const value = row[key];
      // The SQL adapter returns Date for timestamps. PostgREST returns text.
      if (value instanceof Date && ["started_at", "ended_at", "created_at"].includes(key)) {
        result[key] = value.toISOString();
      } else {
        if (value !== null && typeof value === "object") throw new Error("invalid_summary_field");
        result[key] = value;
      }
    }
    return result;
  });
}

function shouldIncludeEvents(request) {
  let value = request.query && request.query.include_events;
  if (Array.isArray(value)) value = value[0];
  if (value === undefined && request.url) {
    try {
      value = new URL(request.url, "https://www.occulert.com").searchParams.get("include_events");
    } catch (error) {}
  }
  return value !== "0" && value !== "false";
}

module.exports = async function handler(request, response) {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return json(response, 501, {
      ok: false,
      error: "backend_not_configured",
      message: "Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to enable the fleet dashboard API. See BACKEND_SETUP.md.",
    });
  }

  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return json(response, 405, { ok: false, error: "method_not_allowed" });
  }

  let user;
  try {
    user = await verifyAccessToken(bearerToken(request), { cachedIdentity: true });
    if (!user) {
      return json(response, 401, { ok: false, error: "unauthorized" });
    }
    const requestStartedAt = Date.now();
    const fleets = await pgFetch("fleets", {
      params: { select: FLEET_FIELDS, owner_user_id: "eq." + user.id, limit: "1" },
    });
    const [fleet] = summaryRows(fleets, FLEET_FIELDS, 1);
    if (!fleet) {
      return json(response, 403, { ok: false, error: "fleet_not_found" });
    }
    const fleetLookupMs = Date.now() - requestStartedAt;

    const rosterStartedAt = Date.now();
    const rosterResults = await Promise.all([pgFetch("drivers", {
      params: {
        select: DRIVER_FIELDS,
        fleet_id: "eq." + fleet.id,
        order: "id.asc",
        limit: String(ROSTER_LIMIT),
      },
    }), pgFetch("sessions", {
      params: {
        select: SESSION_FIELDS,
        fleet_id: "eq." + fleet.id,
        order: "started_at.desc,id.desc",
        limit: "50",
      },
    })]);
    const drivers = summaryRows(rosterResults[0], DRIVER_FIELDS, ROSTER_LIMIT);
    // An unusable session ID cannot identify a dashboard row or authorize
    // an event lookup. Discard those rows before bounding the usable snapshot.
    const sessions = summaryRows(rosterResults[1].filter(row => isUuid(row?.id)), SESSION_FIELDS, 50);
    const rosterLookupMs = Date.now() - rosterStartedAt;

    const includeEvents = shouldIncludeEvents(request);
    const sessionIds = sessions.map(session => session.id);
    let events = [];
    const eventsStartedAt = Date.now();
    if (includeEvents && sessionIds.length) {
      const eventRows = await pgFetch("events", {
        params: {
          select: EVENT_FIELDS,
          session_id: "in.(" + sessionIds.join(",") + ")",
          order: "created_at.desc,id.desc",
          limit: "200",
        },
      });
      const requested = new Set(sessionIds.map(id => id.toLowerCase()));
      events = summaryRows(eventRows, EVENT_FIELDS, 200);
      for (const event of events) {
        if (!isUuid(event.session_id) || !requested.has(event.session_id.toLowerCase())) {
          throw new Error("unexpected_event_session");
        }
        event.type = String(event.type || "").slice(0, 40);
      }
    }
    const eventsLookupMs = Date.now() - eventsStartedAt;

    // Optional until the migration is deployed. Failure is unavailable, never
    // a fabricated zero or a count inferred from the bounded session snapshot.
    // The test-mode plan summary is optional in the same way: a failed billing
    // read reports null and changes nothing else. Both reads run together and
    // are scoped by the verified owner and the server-owned fleet id only.
    const optional = async work => { try { return await work(); } catch { return undefined; } };
    const [monthlyValue, billing] = await Promise.all([
      optional(async () => monthlyActivity(await pgFetch('rpc/fleet_monthly_activity', {
        method: 'POST', body: { p_actor_id: user.id, p_fleet_id: fleet.id },
      }))),
      optional(() => testBillingState(pgFetch, fleet.id)),
    ]);
    const monthly = monthlyValue ?? null;
    const entitlements = billing === undefined ? null : entitlementSummary(billing, monthly);

    response.setHeader("Server-Timing", [
      "fleet;dur=" + fleetLookupMs,
      "roster;dur=" + rosterLookupMs,
      "events;dur=" + eventsLookupMs,
    ].join(", "));

    return json(response, 200, {
      ok: true,
      fleet: fleet,
      drivers: drivers,
      // The limit describes this snapshot, not a complete or truncated total.
      roster_limit: ROSTER_LIMIT,
      sessions: sessions,
      events: events,
      events_included: includeEvents,
      monthly_activity: monthly,
      // Informational test-mode plan summary; nothing is refused because of it.
      entitlements: entitlements,
      telemetry_trust: "unverified_client_report",
      detector_provenance_trust: "client_declared",
      privacy: {
        includes_location: false,
        includes_personal_media: false,
        includes_raw_motion: false,
      },
    });
  } catch (error) {
    return json(response, supabaseErrorStatus(error), { ok: false, error: "supabase_error" });
  }
};

module.exports = require("./_lib/provider-budget").withProviderBudget(module.exports);
