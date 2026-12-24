import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const require = createRequire(import.meta.url);
const libPath = require.resolve("../api/_lib/supabase.js");
const { serverStorageConfigured } = require(libPath);

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
process.env.SUPABASE_ANON_KEY = "test-public-anon-key";
delete process.env.PILOT_LEADS_WEBHOOK_URL;

const verifiedUser = {
  id: "user-1",
  email: "manager@example.com",
  email_confirmed_at: "2026-07-19T00:00:00.000Z",
};

function eventReply(body) {
  return { event: { id: "00000000-0000-4000-8000-000000000002", session_id: body.p_session_id,
    type: body.p_type, fatigue_score: body.p_fatigue_score, confidence: body.p_confidence,
    latitude: body.p_latitude, longitude: body.p_longitude }, client_event_id: null, replayed: false };
}

function sessionReply(body, extra = {}) {
  return { session: { id: body.p_session_id || "00000000-0000-4000-8000-000000000001",
    driver_id: "driver-1", fleet_id: "fleet-1", started_at: new Date().toISOString(), ended_at: null,
    device: body.p_device, browser: body.p_browser, detector_pipeline: body.p_detector_pipeline,
    detector_version: body.p_detector_version, app_version: body.p_app_version, ...extra }, replayed: false };
}

function accountWriteReply(options, operation, userId = verifiedUser.id) {
  assert.equal(options.method, "POST");
  assert.deepEqual(options.body, { p_user_id: userId, p_operation: operation });
  return { allowed: true, user_id: userId, operation };
}

function loadHandler(path, pgFetch, user = verifiedUser) {
  const handlerPath = require.resolve(path);
  delete require.cache[handlerPath];
  require.cache[libPath] = {
    id: libPath,
    filename: libPath,
    loaded: true,
    exports: {
      pgFetch,
      verifyAccessToken: async () => user,
      bearerToken: () => "valid-token",
      serverStorageConfigured,
    },
  };
  return require(path);
}

function request(method, body, ip = "203.0.113.10") {
  return {
    method,
    body,
    headers: {
      authorization: "Bearer valid-token",
      "content-type": "application/json",
      origin: "https://www.occulert.com",
      host: "www.occulert.com",
      "x-vercel-forwarded-for": ip,
    },
  };
}

async function invoke(handler, req) {
  const headers = {};
  const res = {
    statusCode: 200,
    setHeader(name, value) { headers[name.toLowerCase()] = String(value); },
    end(value) { this.body = value ? JSON.parse(value) : null; },
  };
  await handler(req, res);
  return { status: res.statusCode, body: res.body, headers };
}

let allowSessionUpdate = false;
let sessionPatchParams;
let patchedSession;
let insertedSession;
const sessions = loadHandler("../api/sessions.js", async (table, options = {}) => {
  if (table === "drivers") return [{ id: "driver-1", fleet_id: "fleet-1" }];
  if (table === "rpc/start_rate_limited_session" && options.method === "POST") {
    insertedSession = options.body;
    return sessionReply(options.body);
  }
  if (table === "sessions" && !options.method) return allowSessionUpdate ? [{ id: "00000000-0000-4000-8000-000000000001", started_at: "2026-07-19T00:00:00.000Z", ended_at: null }] : [];
  if (table === "sessions" && options.method === "PATCH") {
    sessionPatchParams = options.params;
    patchedSession = options.body;
    return allowSessionUpdate ? [{ id: "00000000-0000-4000-8000-000000000001" }] : [];
  }
  throw new Error(`unexpected sessions call: ${table}`);
});

const startedSession = await invoke(sessions, request("POST", {
  device: "iPhone",
  detector_pipeline: "ios_mlkit_eye_probability",
  detector_version: "mlkit-probability-perclos-1",
  app_version: "v1.0.0 (52)",
  fleet_id: "attacker-fleet",
}));
assert.equal(startedSession.status, 200);
assert.equal(insertedSession.p_user_id, verifiedUser.id);
assert.equal(insertedSession.p_driver_id, undefined, "the database derives driver identity");
assert.equal(insertedSession.p_fleet_id, undefined, "the client cannot choose fleet for its session");
assert.equal(insertedSession.p_started_at, undefined, "the database assigns start time");
assert.equal(insertedSession.p_detector_pipeline, "ios_mlkit_eye_probability");
assert.equal(insertedSession.p_detector_version, "mlkit-probability-perclos-1");
assert.equal(insertedSession.p_app_version, "v1.0.0 (52)");

// Postgres text refuses NUL and unpaired surrogates. Sending either used to
// fail the whole start as a provider outage instead of saving a clean label.
const unstorableLabels = await invoke(sessions, request("POST", {
  device: "iPhone\u0000 15", browser: "x".repeat(239) + "\u{1F600}", detector_version: { toString() { return "forged"; } },
}));
assert.equal(unstorableLabels.status, 200);
assert.equal(insertedSession.p_device, "iPhone 15");
assert.equal(insertedSession.p_browser, "x".repeat(239) + "\uFFFD", "a cut that splits an emoji must not leave an unpaired surrogate");
assert.equal(insertedSession.p_browser.isWellFormed(), true);
const nonTextLabels = await invoke(sessions, request("POST", { device: { toString() { return "forged"; } }, browser: ["a"] }));
assert.equal(nonTextLabels.status, 200);
assert.equal(insertedSession.p_device, null, "non-string labels are unknown, not coerced");
assert.equal(insertedSession.p_browser, null);

await invoke(sessions, request("POST", {
  detector_pipeline: "attacker_pipeline",
  detector_version: "<script>",
  app_version: "bad/value",
}));
assert.equal(insertedSession.p_detector_pipeline, null, "only documented detector families are accepted");
assert.equal(insertedSession.p_detector_version, null, "provenance labels are limited to safe text");
assert.equal(insertedSession.p_app_version, null, "app labels are limited to safe text");

const patchBody = { session_id: "00000000-0000-4000-8000-000000000001", average_fatigue: 30, max_fatigue: 60, safety_score: 80 };
const deniedPatch = await invoke(sessions, request("PATCH", patchBody));
assert.equal(deniedPatch.status, 404, "a session not owned by the authenticated driver must stay hidden");
assert.equal(sessionPatchParams, undefined, "hidden sessions must never be patched");

allowSessionUpdate = true;
const allowedPatch = await invoke(sessions, request("PATCH", patchBody));
assert.equal(allowedPatch.status, 200, "the authenticated driver must still be able to finish their own session");

const blankMetricsPatch = await invoke(sessions, request("PATCH", {
  session_id: "00000000-0000-4000-8000-000000000001",
  average_fatigue: null,
  max_fatigue: "",
  safety_score: false,
}));
assert.equal(blankMetricsPatch.status, 200);
assert.equal(patchedSession.average_fatigue, null, "explicitly absent fatigue must not become 0");
assert.equal(patchedSession.max_fatigue, null, "blank fatigue must not become 0");
assert.equal(patchedSession.safety_score, null, "boolean metrics must not become 0");

let allowEventSession = false;
let insertedEvent;
const events = loadHandler("../api/events.js", async (table, options = {}) => {
  if (table === "drivers") return [{ id: "driver-1" }];
  if (table === "sessions") return allowEventSession ? [{ id: "00000000-0000-4000-8000-000000000001", started_at: "2026-07-19T00:00:00.000Z", ended_at: null }] : [];
  if (table === "rpc/record_idempotent_event") {
    const result = eventReply(options.body);
    insertedEvent = result.event;
    return result;
  }
  throw new Error(`unexpected events call: ${table}`);
});

const eventBody = { session_id: "00000000-0000-4000-8000-000000000001", type: "drowsy", fatigue_score: 140, confidence: -5, latitude: 120, longitude: -240 };
const deniedEvent = await invoke(events, request("POST", eventBody));
assert.equal(deniedEvent.status, 404, "events must not be written to another driver's session");

allowEventSession = true;
const allowedEvent = await invoke(events, request("POST", eventBody));
assert.equal(allowedEvent.status, 200, "events for the authenticated driver's session must still be accepted");
assert.equal(allowedEvent.body.telemetry_trust, "unverified_client_report");
assert.equal(insertedEvent.fatigue_score, 100);
assert.equal(insertedEvent.confidence, 0);
assert.equal(insertedEvent.latitude, null, "invalid latitude must not invent a pole coordinate");
assert.equal(insertedEvent.longitude, null, "invalid longitude must not invent a date-line coordinate");

for (const [latitude, longitude, expectedLatitude, expectedLongitude] of [
  [200, 45, null, 45], [45, -500, 45, null],
  [-90, -180, -90, -180], [90, 180, 90, 180],
  [-90.0001, 180.0001, null, null], [90.0001, -180.0001, null, null],
  [0, 0, 0, 0], ['0', '0', 0, 0],
  ['-90', '180', -90, 180], [' 37.7749 ', '-122.4194', 37.7749, -122.4194],
  ['200', '-500', null, null], [true, false, null, null],
  [[], {}, null, null], ['Infinity', 'not a coordinate', null, null],
]) {
  const result = await invoke(events, request('POST', { ...eventBody, latitude, longitude }));
  assert.equal(result.status, 200, 'an invalid optional coordinate must not discard the alert');
  assert.equal(insertedEvent.latitude, expectedLatitude);
  assert.equal(insertedEvent.longitude, expectedLongitude);
  assert.equal(insertedEvent.fatigue_score, 100, 'score clamping retains its existing contract');
  assert.equal(insertedEvent.confidence, 0, 'confidence clamping retains its existing contract');
}

const eventWithoutLocation = await invoke(events, request("POST", {
  session_id: "00000000-0000-4000-8000-000000000001",
  type: "drowsy",
  fatigue_score: 25,
  latitude: null,
  longitude: "",
}));
assert.equal(eventWithoutLocation.status, 200);
assert.equal(insertedEvent.latitude, null, "explicitly absent latitude must not become 0");
assert.equal(insertedEvent.longitude, null, "explicitly absent longitude must not become 0");

// JSON values must not acquire an allowed event type through string coercion.
{
  let storageCalls = 0;
  const invalidTypeEvents = loadHandler("../api/events.js", async () => {
    storageCalls++;
    throw new Error("invalid event types must be rejected before storage");
  });
  for (const type of [["drowsy"], { toString: "drowsy" }, { type: "drowsy" }, true, 7, null]) {
    const result = await invoke(invalidTypeEvents, request("POST", { ...eventBody, type }));
    assert.equal(result.status, 400, `reject malformed event type ${JSON.stringify(type)}`);
    assert.equal(result.body.error, "invalid_event");
  }
  assert.equal(storageCalls, 0, "malformed event types must never query or mutate storage");
}

// A detection can precede an asynchronously created server session even with
// synchronized clocks. Omitted timestamps have a separate server-assigned meaning.
{
  const RealDate = Date;
  let now = RealDate.parse("2026-10-27T12:00:00.000Z");
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };
  try {
    let releaseDriver, signalDriverLookup;
    const driverLookupStarted = new Promise(resolve => { signalDriverLookup = resolve; });
    const driverReady = new Promise(resolve => { releaseDriver = resolve; });
    let storedSession;
    const delayedStart = loadHandler("../api/sessions.js", async (table, options = {}) => {
      if (table === "drivers") { signalDriverLookup(); await driverReady; return [{ id: "driver-1" }]; }
      assert.equal(table, "rpc/start_rate_limited_session");
      assert.equal(options.method, "POST");
      assert.equal(options.body.p_started_at, undefined);
      storedSession = sessionReply(options.body).session;
      return { session: storedSession, replayed: false };
    });
    const starting = invoke(delayedStart, request("POST", {}));
    await driverLookupStarted;
    const detectedAt = new Date().toISOString();
    now += 30000;
    releaseDriver();
    assert.equal((await starting).status, 200);
    assert.equal(storedSession.started_at, new Date().toISOString());
    assert.ok(detectedAt < storedSession.started_at);
    let writes = 0, saved;
    const delayedEvents = loadHandler("../api/events.js", async (table, options = {}) => {
      if (table === "drivers") return [{ id: "driver-1" }];
      if (table === "sessions") return [storedSession];
      assert.equal(table, "rpc/record_idempotent_event");
      writes++;
      saved = options.body;
      return eventReply(saved);
    });
    for (const occurred_at of [detectedAt, new Date(now + 5000).toISOString()]) {
      const rejected = await invoke(delayedEvents, request("POST", { ...eventBody, occurred_at }));
      assert.equal(rejected.status, 400);
      assert.equal(rejected.body.error, "invalid_occurred_at");
    }
    assert.equal(writes, 0, "pre-session and ahead-clock timestamps cannot write");
    assert.equal((await invoke(delayedEvents, request("POST", eventBody))).status, 200);
    assert.equal(saved.p_occurred_at, null, "omission delegates to database processing time, not detection time");
    storedSession.ended_at = new Date(now).toISOString();
    now += 30000;
    assert.equal((await invoke(delayedEvents, request("POST", eventBody))).status, 200);
    assert.equal(saved.p_occurred_at, null, "during grace the atomic RPC assigns the bounded session-end time");
    assert.equal(writes, 2, "each successful invocation writes once; the API does not resend rejected calls");
  } finally { globalThis.Date = RealDate; }
}

// Client event time must stay inside the owned session; finished sessions have a short delivery grace.
{
  const now = Date.now();
  const start = new Date(now - 600000).toISOString();
  const finish = new Date(now - 30000).toISOString();
  let row = { id: "session-1", started_at: start, ended_at: finish };
  let writes = 0;
  let saved;
  const timedEvents = loadHandler("../api/events.js", async (table, options = {}) => {
    if (table === "drivers") return [{ id: "driver-1" }];
    if (table === "sessions") {
      assert.equal(options.params.driver_id, "eq.driver-1");
      assert.equal(options.params.select, "id,started_at,ended_at");
      return [row];
    }
    assert.equal(table, "rpc/record_idempotent_event");
    writes++;
    saved = options.body;
    return eventReply(saved);
  });
  for (const occurred_at of [start, finish]) {
    assert.equal((await invoke(timedEvents, request("POST", { ...eventBody, occurred_at }))).status, 200);
    assert.equal(saved.p_occurred_at, occurred_at);
  }
  assert.equal((await invoke(timedEvents, request("POST", eventBody))).status, 200);
  assert.equal(saved.p_occurred_at, null, "legacy grace omission stays a server-assigned intent");
  const previousWrites = writes;
  for (const occurred_at of [new Date(now - 600001).toISOString(), new Date(now).toISOString(), "invalid", null, 42]) {
    const result = await invoke(timedEvents, request("POST", { ...eventBody, occurred_at }));
    assert.equal(result.status, 400);
    assert.equal(result.body.error, "invalid_occurred_at");
  }
  assert.equal(writes, previousWrites, "invalid event time must not write data");
  row.ended_at = new Date(now - 180000).toISOString();
  const stale = await invoke(timedEvents, request("POST", eventBody));
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, "session_ended");
  assert.equal(writes, previousWrites);
  row.ended_at = null;
  assert.equal((await invoke(timedEvents, request("POST", { ...eventBody, occurred_at: finish }))).status, 200);
}

// Use the actual API with a fixed clock to catch calendar normalization,
// timezone ambiguity, sub-millisecond bounds, and the exact delivery grace.
{
  const originalNow = Date.now;
  const now = Date.parse("2026-03-03T13:00:00.000Z");
  Date.now = () => now;
  let row = { id: eventBody.session_id, started_at: "2026-03-01T00:00:00.000Z", ended_at: "2026-03-03T12:59:30.000000Z" };
  let writes = 0;
  let saved;
  const strictEvents = loadHandler("../api/events.js", async (table, options = {}) => {
    if (table === "drivers") return [{ id: "driver-1" }];
    if (table === "sessions") {
      assert.equal(options.params.driver_id, "eq.driver-1");
      assert.equal(options.params.id, "eq." + eventBody.session_id);
      return [row];
    }
    assert.equal(table, "rpc/record_idempotent_event");
    writes++;
    saved = options.body;
    return eventReply(saved);
  });
  try {
    assert.equal((await invoke(strictEvents, request("POST", eventBody))).status, 200);
    assert.equal(saved.p_occurred_at, null);
    const beforeInvalid = writes;
    for (const occurred_at of [
      "2026-02-31T12:00:00Z", "2026-02-29T12:00:00Z",
      "2026-03-02T12:00:00", "2026-03-02", "2026-03-02T24:00:00Z",
      "2026-03-02T12:00:00+14:01", "2026-03-02T12:00:00Z\n",
      "2026-03-03T12:59:30.000001Z", "2026-02-28T23:59:59.999999Z",
    ]) {
      const result = await invoke(strictEvents, request("POST", { ...eventBody, occurred_at }));
      assert.equal(result.status, 400, occurred_at);
      assert.equal(result.body.error, "invalid_occurred_at");
    }
    assert.equal(writes, beforeInvalid, "invalid ISO timestamps or precise bounds must not reach the insert");
    for (const occurred_at of ["2026-03-03T12:00:00.123456Z", "2026-03-03T13:00:00.123456+01:00", "2026-03-03T07:00:00.123456-05:00"]) {
      assert.equal((await invoke(strictEvents, request("POST", { ...eventBody, occurred_at }))).status, 200);
      assert.equal(saved.p_occurred_at, occurred_at, "accepted timestamps must preserve timezone and microsecond precision for storage");
    }
    row.ended_at = "2026-03-03T12:58:00.000000Z";
    assert.equal((await invoke(strictEvents, request("POST", eventBody))).status, 200, "exactly two minutes remains inside the delivery grace");
    assert.equal(saved.p_occurred_at, null);
    row.ended_at = "2026-03-03T12:57:59.999999Z";
    const beforeStale = writes;
    assert.equal((await invoke(strictEvents, request("POST", eventBody))).status, 409);
    assert.equal(writes, beforeStale);
    row.ended_at = null;
    assert.equal((await invoke(strictEvents, request("POST", eventBody))).status, 200);
    assert.equal(saved.p_occurred_at, null, "open sessions delegate omitted time to the same atomic server clock");
    row.started_at = "2024-02-28T00:00:00Z";
    assert.equal((await invoke(strictEvents, request("POST", { ...eventBody, occurred_at: "2024-02-29T12:00:00Z" }))).status, 200, "a real leap day remains valid");
    row.started_at = "2026-03-04T00:00:00Z";
    const beforeInvalidSession = writes;
    assert.equal((await invoke(strictEvents, request("POST", eventBody))).status, 502);
    row.started_at = "invalid";
    assert.equal((await invoke(strictEvents, request("POST", eventBody))).status, 502);
    row.started_at = "2026-03-01T00:00:00Z";
    row.ended_at = "invalid";
    assert.equal((await invoke(strictEvents, request("POST", eventBody))).status, 502);
    assert.equal(writes, beforeInvalidSession, "invalid stored intervals must fail without inventing event times");
  } finally { Date.now = originalNow; }
}

// Finalization is immutable and accepts delayed client finish timestamps.
for (const finish of ['2026-07-19T00:05:00.000Z', '2026-07-18T00:00:00.000Z', '2999-01-01T00:00:00.000Z', 'invalid']) {
  let row = { id: "00000000-0000-4000-8000-000000000001", started_at: "2026-07-19T00:00:00.000Z", ended_at: null };
  let patches = 0;
  const finalizing = loadHandler("../api/sessions.js", async (table, options = {}) => {
    if (table === "drivers") return [{ id: "driver-1" }];
    assert.equal(options.params.driver_id, "eq.driver-1");
    if (!options.method) return [row];
    assert.equal(options.params.ended_at, "is.null");
    patches++;
    row = { ...row, ...options.body };
    return [row];
  });
  const before = Date.now();
  const first = await invoke(finalizing, request("PATCH", { session_id: "00000000-0000-4000-8000-000000000001", ended_at: finish, safety_score: 80 }));
  assert.equal(first.status, 200);
  if (finish === '2026-07-19T00:05:00.000Z') assert.equal(row.ended_at, finish);
  else assert.ok(Date.parse(row.ended_at) >= before && Date.parse(row.ended_at) <= Date.now());
  const again = await invoke(finalizing, request("PATCH", { session_id: "00000000-0000-4000-8000-000000000001", safety_score: 0 }));
  assert.deepEqual(again.body.session, first.body.session);
  assert.equal(patches, 1);
}
// Finalization uses the same real calendar and microsecond boundaries as
// incoming events. A delayed close must not truncate away the last event.
{
  const originalNow = Date.now;
  const now = "2026-10-01T12:00:10.000Z";
  const start = "2026-10-01T12:00:00.000500+00:00";
  try {
    Date.now = () => Date.parse(now);
    for (const [started_at, finish, expected] of [
      [start, "2026-10-01T12:00:00.000600Z", "2026-10-01T12:00:00.000600Z"],
      [start, "2026-10-01T05:00:00.000500-07:00", "2026-10-01T05:00:00.000500-07:00"],
      [start, "2026-10-01T12:00:00.000499Z", now],
      [start, "2026-10-01T12:02:10.000000Z", "2026-10-01T12:02:10.000000Z"],
      [start, "2026-10-01T12:02:10.000001Z", now],
      [start, "2026-09-31T12:00:04Z", now],
      [start, "2026-10-01T12:00:04", now],
      ["2026-10-01T12:00:10.000300Z", undefined, "2026-10-01T12:00:10.000300Z"],
      ["invalid", undefined, null],
      ["2026-10-01T12:02:10.000001Z", undefined, null],
    ]) {
      let write = null;
      const handler = loadHandler("../api/sessions.js", async (table, options = {}) => {
        if (table === "drivers") return [{ id: "driver-1" }];
        const row = { id: patchBody.session_id, started_at, ended_at: null };
        if (!options.method) return [row];
        write = options.body.ended_at;
        return [{ ...row, ...options.body }];
      });
      const result = await invoke(handler, request("PATCH", { ...patchBody, ended_at: finish }));
      assert.equal(result.status, expected === null ? 502 : 200);
      assert.equal(write, expected);
    }
  } finally { Date.now = originalNow; }
}
let raceRead = 0;
const concurrentClose = loadHandler("../api/sessions.js", async (table, options = {}) => {
  if (table === "drivers") return [{ id: "driver-1" }];
  if (options.method === "PATCH") return [];
  return [{ id: "00000000-0000-4000-8000-000000000001", started_at: "2026-07-19T00:00:00.000Z", ended_at: ++raceRead > 1 ? "2026-07-19T00:05:00.000Z" : null, safety_score: 77 }];
});
const raceClose = await invoke(concurrentClose, request("PATCH", { session_id: "00000000-0000-4000-8000-000000000001", safety_score: 1 }));
assert.equal(raceClose.status, 200);
assert.equal(raceClose.body.session.safety_score, 77);

for (const badId of ['not-a-uuid', 7, {}, '00000000-0000-4000-8000-000000000001.extra']) {
  const session = await invoke(sessions, request("PATCH", { session_id: badId }));
  assert.equal(session.status, 400);
  assert.equal(session.body.error, "invalid_session_id");
  const event = await invoke(events, request("POST", { session_id: badId, type: "drowsy" }));
  assert.equal(event.status, 400);
  assert.equal(event.body.error, "invalid_session_id");
}
await invoke(sessions, request("PATCH", { session_id: "00000000-0000-4000-8000-000000000001", alert_count: 2.7, head_nod_count: 1.2 }));
assert.equal(patchedSession.alert_count, 3);
assert.equal(patchedSession.head_nod_count, 1);
for (const body of [null, true, "text", 3, []]) {
  assert.equal((await invoke(sessions, request("POST", body))).status, 415);
  assert.equal((await invoke(events, request("POST", body))).status, 415);
}

let insertedProfile;
const profile = loadHandler("../api/profile.js", async (table, options = {}) => {
  if (table === "rpc/reserve_account_write") return accountWriteReply(options, "profile");
  assert.equal(table, "drivers");
  if (!options.method) return [];
  if (options.method === "POST") {
    insertedProfile = options.body;
    return [{ id: "driver-1", ...options.body }];
  }
  throw new Error(`unexpected profile call: ${options.method}`);
});
const savedProfile = await invoke(profile, request("POST", {
  name: "Test Driver",
  vehicle: "Van 12",
  fleet_id: "attacker-chosen-fleet",
  role: "fleet-owner",
}));
assert.equal(savedProfile.status, 200);
assert.equal(insertedProfile.user_id, "user-1");
assert.equal(insertedProfile.fleet_id, null, "drivers must not self-assign fleet membership");
assert.equal(Object.hasOwn(insertedProfile, "role"), false, "privileged roles must not be accepted from the browser");

// Parsed JSON fields must never become display text through String coercion.
const nonTextValues = [{}, { toString: "not callable" }, ["Coerced label"], [], 17, 0, true, false, null];
for (const field of ["name", "vehicle"]) {
  for (const value of nonTextValues) {
    insertedProfile = undefined;
    const result = await invoke(profile, request("POST", { name: "Valid Driver", vehicle: "TRK-7", [field]: value }));
    assert.equal(result.status, 200, `${field} ${JSON.stringify(value)} is missing during onboarding`);
    assert.equal(insertedProfile.name, field === "name" ? "manager" : "Valid Driver");
    assert.equal(insertedProfile.vehicle_id, field === "vehicle" ? null : "TRK-7");
  }
}
await invoke(profile, request("POST", { name: "  José\u0000 🚚  ", vehicle: "  Camión\u0000 7  " }));
assert.equal(insertedProfile.name, "José 🚚");
assert.equal(insertedProfile.vehicle_id, "Camión 7");

for (const [email, metadata, expected] of [
  ['x7k2abc9de@privaterelay.appleid.com', {}, 'Occulert Driver'],
  ['x7k2abc9de@privaterelay.appleid.com', { full_name: 'Ana Rivera' }, 'Ana Rivera'],
  ['x7k2abc9de@privaterelay.appleid.com', { name: 'Ana' }, 'Ana'],
  ['regular@example.com', {}, 'regular'],
]) {
  const onboarding = loadHandler('../api/profile.js', async (table, options = {}) => {
    if (table === 'rpc/reserve_account_write') return accountWriteReply(options, 'profile');
    if (!options.method) return [];
    assert.equal(options.body.name, expected);
    return [{ id: 'driver-1', ...options.body }];
  }, { ...verifiedUser, email, user_metadata: metadata });
  assert.equal((await invoke(onboarding, request('POST', {}))).status, 200);
}

// Invalid input is an omitted update, including the concurrent-insert fallback.
for (const race of [false, true]) {
  for (const field of ["name", "vehicle"]) {
    for (const value of nonTextValues) {
      let row = { id: "driver-1", user_id: "user-1", name: "Existing Driver", vehicle_id: "TRK-7", fleet_id: "fleet-1", active: false };
      let raced = false, patch;
      const update = loadHandler("../api/profile.js", async (table, options = {}) => {
        if (table === "rpc/reserve_account_write") return accountWriteReply(options, "profile");
        assert.equal(table, "drivers");
        if (!options.method) return race && !raced ? [] : [row];
        if (options.method === "POST") { raced = true; throw { details: { code: "23505" } }; }
        assert.equal(options.method, "PATCH");
        assert.equal(options.params.user_id, "eq.user-1");
        patch = options.body;
        row = { ...row, ...patch };
        return [row];
      });
      const result = await invoke(update, request("POST", { [field]: value }));
      assert.equal(result.status, 200);
      assert.deepEqual(patch, { email: verifiedUser.email }, `${field} must not overwrite a saved field; insert race=${race}`);
      assert.equal(row.name, "Existing Driver");
      assert.equal(row.vehicle_id, "TRK-7");
      assert.equal(row.fleet_id, "fleet-1");
      assert.equal(row.active, false);
      assert.equal(raced, race);
    }
  }
}

// Native onboarding sends {} repeatedly, including during a concurrent insert.
for (const race of [false, true]) {
  let row = { id: "driver-1", user_id: "user-1", name: "John Smith", email: "old@example.com", vehicle_id: "TRK-7", fleet_id: "fleet-1", active: false };
  let raced = false;
  const updatingProfile = loadHandler("../api/profile.js", async (_table, options = {}) => {
    if (_table === "rpc/reserve_account_write") return accountWriteReply(options, "profile");
    if (!options.method) return race && !raced ? [] : [row];
    if (options.method === "POST") { raced = true; throw { details: { code: "23505" } }; }
    assert.equal(options.method, "PATCH");
    assert.equal(options.params.user_id, "eq.user-1");
    row = { ...row, ...options.body };
    return [row];
  });
  const refreshed = await invoke(updatingProfile, request("POST", { fleet_id: "attacker", active: true }));
  assert.equal(refreshed.status, 200);
  assert.equal(row.name, "John Smith");
  assert.equal(row.vehicle_id, "TRK-7");
  assert.equal(row.active, false);
  assert.equal(row.fleet_id, "fleet-1");
  assert.equal(row.email, verifiedUser.email);
  await invoke(updatingProfile, request("POST", { name: "New" }));
  assert.equal(row.name, "New");
  assert.equal(row.vehicle_id, "TRK-7");
  await invoke(updatingProfile, request("POST", { vehicle: "" }));
  assert.equal(row.vehicle_id, null);
}
const defaultProfile = await invoke(profile, request("POST", {}));
assert.equal(defaultProfile.status, 200);
assert.equal(insertedProfile.name, "manager");
assert.equal(insertedProfile.active, true);
for (const body of [null, true, "text", 3, []]) {
  assert.equal((await invoke(profile, request("POST", body))).status, 415);
}

let insertedFleet;
const fleets = loadHandler("../api/fleets.js", async (table, options = {}) => {
  if (table === "rpc/reserve_account_write") return accountWriteReply(options, "fleet");
  assert.equal(table, "fleets");
  if (!options.method) {
    assert.equal(options.params.owner_user_id, "eq.user-1");
    return [];
  }
  if (options.method === "POST") {
    insertedFleet = options.body;
    return [{ id: "fleet-1", created_at: new Date().toISOString(), ...options.body }];
  }
  throw new Error(`unexpected fleet call: ${options.method}`);
});
const createdFleet = await invoke(fleets, request("POST", {
  company_name: "Safe Transit",
  owner_user_id: "attacker-user",
  plan: "enterprise",
  role: "admin",
}));
assert.equal(createdFleet.status, 201);
assert.equal(insertedFleet.owner_user_id, "user-1", "fleet ownership must come from the verified access token");
assert.equal(insertedFleet.plan, "trial", "browser callers must not choose privileged plans");
assert.equal(Object.hasOwn(insertedFleet, "role"), false, "browser callers must not create privileged roles");
assert.deepEqual(Object.keys(createdFleet.body.fleet).sort(), ["company_name", "created_at", "id", "plan"],
  "fleet creation must answer with the same fields as the owner's fleet lookup");
for (const value of [...nonTextValues, undefined, "", "   "]) {
  insertedFleet = undefined;
  const result = await invoke(fleets, request("POST", { company_name: value }));
  assert.equal(result.status, 400, `company_name ${JSON.stringify(value)} must be missing`);
  assert.equal(result.body.error, "invalid_company_name");
  assert.equal(insertedFleet, undefined, "invalid company names must not reach storage");
}
const unicodeFleet = await invoke(fleets, request("POST", { company_name: "  Flota\u0000 José 🚚  " }));
assert.equal(unicodeFleet.status, 201);
assert.equal(insertedFleet.company_name, "Flota José 🚚");

const unverifiedFleet = loadHandler("../api/fleets.js", async () => {
  throw new Error("database must not be called for an unverified owner");
}, { id: "user-2", email: "unverified@example.com" });
const unverifiedFleetResult = await invoke(unverifiedFleet, request("POST", { company_name: "Unverified Fleet" }));
assert.equal(unverifiedFleetResult.status, 403);
assert.equal(unverifiedFleetResult.body.error, "email_not_verified");

const malformedFleetBodies = [undefined, null, false, true, 0, 3, "text", "{", "[]", []];
for (const route of ["../api/fleets.js", "../api/fleet-invitations.js", "../api/accept-invitation.js"]) {
  let mutations = 0;
  const malformed = loadHandler(route, async (table, options = {}) => {
    // Fleet creation may read the authenticated owner's existing fleet before
    // validating a body; invitation handlers reject the body before any read.
    if (route === "../api/fleets.js" && table === "fleets" && !options.method) {
      assert.equal(options.params.owner_user_id, "eq.user-1");
      return [];
    }
    mutations += 1;
    throw new Error("invalid bodies must not reach invitation storage or write data");
  });
  for (const body of [...malformedFleetBodies, { padding: "x".repeat(4096) }]) {
    const result = await invoke(malformed, request("POST", body));
    assert.equal(result.status, 415, `${route} must reject non-object or oversized bodies`);
    assert.equal(result.body.error, "invalid_json_body");
  }
  for (const contentType of [undefined, "text/plain"]) {
    const req = request("POST", { company_name: "Fleet", email: "driver@example.com", token: "a".repeat(43) });
    if (contentType === undefined) delete req.headers["content-type"];
    else req.headers["content-type"] = contentType;
    assert.equal((await invoke(malformed, req)).status, 415, `${route} must require JSON media`);
  }
  assert.equal(mutations, 0, `${route} malformed requests must never reach a write`);

  for (const [user, status, error] of [
    [null, 401, "unauthorized"],
    [{ id: "unverified-user", email: "unverified@example.com" }, 403, "email_not_verified"],
  ]) {
    let calls = 0;
    const unauthenticated = loadHandler(route, async () => { calls += 1; return []; }, user);
    const result = await invoke(unauthenticated, request("POST", {
      company_name: "Fleet", email: verifiedUser.email, email_confirmed_at: verifiedUser.email_confirmed_at,
      confirmed_at: verifiedUser.email_confirmed_at, owner_user_id: verifiedUser.id,
      fleet_id: "fleet-1", role: "admin", token: "a".repeat(43),
    }));
    assert.equal(result.status, status, `${route} must reject browser-supplied authentication claims`);
    assert.equal(result.body.error, error);
    assert.equal(calls, 0, `${route} must authenticate and verify email before storage`);
  }
}

let invitationRpcBody;
const invitations = loadHandler("../api/fleet-invitations.js", async (table, options = {}) => {
  if (table === "fleets") {
    assert.equal(options.params.owner_user_id, "eq.user-1");
    return [{ id: "fleet-1", company_name: "Safe Transit", plan: "trial" }];
  }
  assert.equal(table, "rpc/create_fleet_invitation");
  assert.equal(options.method, "POST");
  invitationRpcBody = options.body;
  return { id: "11111111-1111-4111-8111-111111111111", email: "driver@example.com", expires_at: new Date(Date.now() + 60000).toISOString() };
});
const createdInvitation = await invoke(invitations, request("POST", {
  email: "Driver@Example.com", fleet_id: "attacker-fleet", invited_by: "attacker",
  owner_user_id: "attacker", owner_email: "attacker@example.com", role: "admin",
}));
assert.equal(createdInvitation.status, 201);
assert.equal(invitationRpcBody.p_fleet_id, "fleet-1");
assert.equal(invitationRpcBody.p_owner_user_id, "user-1");
assert.equal(invitationRpcBody.p_owner_email, verifiedUser.email);
assert.equal(invitationRpcBody.p_email, "driver@example.com");
assert.equal(invitationRpcBody.p_replace_invitation_id, null);
assert.deepEqual(Object.keys(invitationRpcBody).sort(), [
  "p_email", "p_fleet_id", "p_owner_email", "p_owner_user_id", "p_replace_invitation_id", "p_token_hash",
]);
assert.match(invitationRpcBody.p_token_hash, /^[0-9a-f]{64}$/);
const originalHash = invitationRpcBody.p_token_hash;
const rawInviteToken = createdInvitation.body.invitation.accept_path.split("#token=")[1];
assert.ok(rawInviteToken.length >= 32);
assert.equal(JSON.stringify(invitationRpcBody).includes(rawInviteToken), false, "only a digest may reach the database");
assert.equal(JSON.stringify(createdInvitation.body).includes(originalHash), false);
// 241 characters whose first 240 are a different valid address: truncating
// would invite someone else. Over-long and NUL-bearing addresses are refused.
const truncatable = "a".repeat(228) + "@example.com" + "x";
assert.equal(truncatable.length, 241);
for (const email of [truncatable, "a".repeat(229) + "@example.com", "driver\0@example.com", "dri\0ver@example.com"]) {
  invitationRpcBody = undefined;
  const refused = await invoke(invitations, request("POST", { email }));
  assert.equal(refused.status, 400, `invitation email ${JSON.stringify(email.slice(-20))} must be refused`);
  assert.equal(refused.body.error, "invalid_email");
  assert.equal(invitationRpcBody, undefined, "a refused address must not reach the database");
}
const longestAllowed = "b".repeat(228) + "@example.com";
assert.equal(longestAllowed.length, 240);
assert.equal((await invoke(invitations, request("POST", { email: longestAllowed.toUpperCase() }))).status, 201);
assert.equal(invitationRpcBody.p_email, longestAllowed);
const replacementId = "22222222-2222-4222-8222-222222222222";
const replacedInvitation = await invoke(invitations, request("POST", { replace_invitation_id: replacementId, email: "attacker@example.com" }));
assert.equal(replacedInvitation.status, 201);
assert.equal(invitationRpcBody.p_replace_invitation_id, replacementId);
assert.equal(invitationRpcBody.p_email, null, "the transaction reuses the stored invited email");
assert.notEqual(invitationRpcBody.p_token_hash, originalHash);

for (const [message, status, retry] of [
  ["active_invitation_exists", 409], ["too_many_pending_invitations", 429],
  ["invitation_rate_limited", 429, "3600"], ["resend_too_soon", 429, "60"],
  ["invitation_not_found", 404], ["fleet_not_found", 403], ["invalid_email", 400],
]) {
  const failed = loadHandler("../api/fleet-invitations.js", async (table) => {
    if (table === "fleets") return [{ id: "fleet-1" }];
    assert.equal(table, "rpc/create_fleet_invitation");
    const error = new Error("database detail"); error.details = { code: "P0001", message }; throw error;
  });
  const result = await invoke(failed, request("POST", { email: "driver@example.com" }));
  assert.equal(result.status, status); assert.equal(result.body.error, message);
  if (retry) assert.equal(result.headers["retry-after"], retry);
}

let invitationListSelect;
const listInvitations = loadHandler("../api/fleet-invitations.js", async (table, options = {}) => {
  if (table === "fleets") return [{ id: "fleet-1", company_name: "Safe Transit", plan: "trial" }];
  invitationListSelect = options.params.select;
  return [{ id: "invite-1", email: "driver@example.com", expires_at: new Date(Date.now() + 60000).toISOString() }];
});
const invitationList = await invoke(listInvitations, request("GET"));
assert.equal(invitationList.status, 200);
assert.equal(invitationListSelect.includes("token_hash"), false, "invitation listings must never select token hashes");


const nonOwnerInvitations = loadHandler("../api/fleet-invitations.js", async (table, options = {}) => {
  if (table === "fleets") {
    assert.equal(options.params.owner_user_id, "eq.user-1");
    return [];
  }
  throw new Error("a non-owner must not reach invitation data");
});
const nonOwnerInviteResult = await invoke(nonOwnerInvitations, request("POST", {
  email: "driver@example.com", fleet_id: "attacker-fleet", owner_user_id: "attacker", role: "admin",
}));
assert.equal(nonOwnerInviteResult.status, 403, "only a server-verified fleet owner may invite drivers");

let revocationCall;
let revocable = true;
const revokeInvitation = loadHandler("../api/fleet-invitations.js", async (table, options = {}) => {
  if (table === "fleets") {
    assert.equal(options.params.owner_user_id, "eq.user-1");
    return [{ id: "fleet-1" }];
  }
  assert.equal(table, "fleet_invitations");
  revocationCall = options;
  // PostgREST answers a PATCH with the stored row; model its private columns.
  return revocable ? [{ id: replacementId, email: "driver@example.com", revoked_at: options.body.revoked_at,
    token_hash: "a".repeat(64), invited_by: "user-1", accepted_by: null, fleet_id: "fleet-1" }] : [];
});
const revokedInvitation = await invoke(revokeInvitation, request("DELETE", {
  invitation_id: replacementId, fleet_id: "attacker-fleet", owner_user_id: "attacker", accepted_at: null,
}));
assert.equal(revokedInvitation.status, 200);
assert.equal(revocationCall.method, "PATCH");
assert.deepEqual(revocationCall.params, {
  select: "id,email,expires_at,accepted_at,revoked_at,created_at",
  id: `eq.${replacementId}`, fleet_id: "eq.fleet-1", accepted_at: "is.null", revoked_at: "is.null",
});
assert.equal(revocationCall.params.select.includes("token_hash"), false, "revocation must never select token hashes");
assert.deepEqual(Object.keys(revokedInvitation.body.invitation).sort(), ["email", "id", "revoked_at"],
  "a revoked invitation must answer with listing fields only");
assert.equal(JSON.stringify(revokedInvitation.body).includes("a".repeat(64)), false, "the stored token digest must stay on the server");
assert.deepEqual(Object.keys(revocationCall.body), ["revoked_at"]);
assert.ok(Number.isFinite(Date.parse(revocationCall.body.revoked_at)));
revocable = false;
const unavailableRevocation = await invoke(revokeInvitation, request("DELETE", { invitation_id: replacementId }));
assert.equal(unavailableRevocation.status, 404, "foreign, accepted or already revoked invitations cannot be changed");
assert.equal(unavailableRevocation.body.error, "invitation_not_found");

let acceptanceCall;
const acceptInvitation = loadHandler("../api/accept-invitation.js", async (table, options = {}) => {
  acceptanceCall = { table, options };
  return [{ fleet_id: "fleet-1", company_name: "Safe Transit", driver_id: "driver-1" }];
}, { id: "driver-user", email: "driver@example.com", email_confirmed_at: "2026-07-19T00:00:00.000Z" });
const acceptedInvitation = await invoke(acceptInvitation, request("POST", {
  token: rawInviteToken, user_id: "attacker-user", driver_id: "attacker-driver", fleet_id: "attacker-fleet",
  email: "attacker@example.com", role: "admin", email_confirmed_at: "2099-01-01T00:00:00Z",
}));
assert.equal(acceptedInvitation.status, 200);
assert.equal(acceptanceCall.table, "rpc/accept_fleet_invitation");
assert.equal(acceptanceCall.options.method, "POST");
assert.equal(acceptanceCall.options.body.p_user_id, "driver-user");
assert.equal(acceptanceCall.options.body.p_user_email, "driver@example.com");
assert.match(acceptanceCall.options.body.p_token_hash, /^[0-9a-f]{64}$/);
assert.deepEqual(Object.keys(acceptanceCall.options.body).sort(), ["p_token_hash", "p_user_email", "p_user_id"]);
assert.equal(JSON.stringify(acceptanceCall).includes(rawInviteToken), false, "the raw token must be hashed before the database call");

const mismatchedInvitation = loadHandler("../api/accept-invitation.js", async () => {
  const error = new Error("database rejected mismatched email");
  error.details = { message: "invitation_email_mismatch" };
  throw error;
}, { id: "attacker-user", email: "attacker@example.com", email_confirmed_at: "2026-07-19T00:00:00.000Z" });
const mismatchedResult = await invoke(mismatchedInvitation, request("POST", { token: rawInviteToken }));
assert.equal(mismatchedResult.status, 403);
assert.equal(mismatchedResult.body.error, "invitation_email_mismatch");

const fleetSummaryCalls = [];
const fleetSessionId = "11111111-1111-4111-8111-111111111111";
const fleetSummary = loadHandler("../api/fleet-summary.js", async (table, options = {}) => {
  fleetSummaryCalls.push({ table, options });
  if (table === "fleets") return [{ id: "fleet-1", company_name: "Safe Transit", plan: "trial" }];
  if (table === "drivers") return [{ id: "driver-1", name: "Driver", active: true, vehicle_id: "Van 12" }];
  if (table === "sessions") return [{ id: fleetSessionId, driver_id: "driver-1", safety_score: 74 }];
  if (table === "events") return [{
    id: "event-1",
    session_id: fleetSessionId,
    type: "drowsy",
    fatigue_score: 68,
    confidence: 91,
    latitude: 37.7749,
    longitude: -122.4194,
    created_at: "2026-08-01T17:00:00.000Z",
  }];
  if (table === "fleet_billing_test") return [{ plan: "growth", status: "active", stripe_customer_id: "cus_private" }];
  throw new Error(`unexpected fleet summary call: ${table}`);
});
const fleetSummaryResult = await invoke(fleetSummary, request("GET"));
assert.equal(fleetSummaryResult.status, 200);
// The test-mode plan summary reads two columns for the server-owned fleet and
// returns no Stripe identifier. Usage is unknown here, so it is neither within
// nor over the limit, and nothing is enforced by default.
assert.deepEqual(fleetSummaryCalls.find(call => call.table === "fleet_billing_test").options,
  { params: { select: "plan,status", fleet_id: "eq.fleet-1", limit: "1" } });
assert.equal(fleetSummaryResult.body.entitlements.plan, "growth");
assert.equal(fleetSummaryResult.body.entitlements.enforced, false);
assert.equal(fleetSummaryResult.body.entitlements.usage, null);
assert.equal(fleetSummaryResult.body.entitlements.within_limit, null);
assert.doesNotMatch(JSON.stringify(fleetSummaryResult.body), /cus_private|stripe/i);
assert.equal(fleetSummaryCalls[0].options.params.owner_user_id, "eq.user-1");
assert.equal(fleetSummaryCalls[1].options.params.fleet_id, "eq.fleet-1");
assert.equal(fleetSummaryCalls[1].options.params.limit, "500");
assert.equal(fleetSummaryCalls[1].options.params.order, "id.asc");
assert.equal(fleetSummaryCalls[2].options.params.fleet_id, "eq.fleet-1");
assert.equal(fleetSummaryCalls[3].table, "events");
assert.equal(fleetSummaryCalls[3].options.params.session_id, `in.(${fleetSessionId})`);
assert.doesNotMatch(fleetSummaryCalls[3].options.params.select, /latitude|longitude/i);
assert.equal(fleetSummaryResult.body.telemetry_trust, "unverified_client_report");
assert.equal(fleetSummaryResult.body.events_included, true);
assert.equal(fleetSummaryResult.body.roster_limit, 500);
assert.match(fleetSummaryResult.headers["server-timing"], /fleet;dur=\d+, roster;dur=\d+, events;dur=\d+/);
assert.deepEqual(fleetSummaryResult.body.privacy, {
  includes_location: false,
  includes_personal_media: false,
  includes_raw_motion: false,
});
assert.equal(Object.hasOwn(fleetSummaryResult.body.events[0], "latitude"), false);
assert.equal(Object.hasOwn(fleetSummaryResult.body.events[0], "longitude"), false);

// Model a provider returning extra columns despite the narrow selects. The
// public contract must also be enforced at the final response boundary.
{
  const rows = {
    fleets: [{ id: "fleet-1", company_name: "Transit", plan: "trial", owner_user_id: "private-owner" }],
    drivers: [{ id: "driver-1", name: "Driver", active: false, vehicle_id: null, email: "private-email", user_id: "private-user" }],
    sessions: [{ id: fleetSessionId, driver_id: "driver-1", safety_score: 0, average_fatigue: null,
      device: "private-device", raw_motion: ["private-motion"], location: "private-location" }],
    events: [{ id: "event-1", session_id: fleetSessionId, type: "drowsy", confidence: 0, personal_media: "private-media" }],
    fleet_billing_test: [],
  };
  const handler = loadHandler("../api/fleet-summary.js", async table => rows[table] ?? null);
  const result = await invoke(handler, request("GET"));
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.fleet, { id: "fleet-1", company_name: "Transit", plan: "trial" });
  assert.deepEqual(result.body.drivers, [{ id: "driver-1", name: "Driver", active: false, vehicle_id: null }]);
  assert.deepEqual(result.body.sessions, [{ id: fleetSessionId, driver_id: "driver-1", safety_score: 0, average_fatigue: null }]);
  assert.deepEqual(result.body.events, [{ id: "event-1", session_id: fleetSessionId, type: "drowsy", confidence: 0 }]);
  assert.doesNotMatch(JSON.stringify(result.body), /private-/);
  rows.events[0].session_id = "22222222-2222-4222-8222-222222222222";
  const unrelated = await invoke(handler, request("GET"));
  assert.equal(unrelated.status, 502);
  assert.deepEqual(unrelated.body, { ok: false, error: "supabase_error" });
  rows.events = [];
  rows.drivers[0].name = { email: "private-nested" };
  assert.equal((await invoke(handler, request("GET"))).status, 502);
  rows.drivers = Array(501).fill({ id: "driver-1" });
  assert.equal((await invoke(handler, request("GET"))).status, 502);
}

const lightweightSummaryCalls = [];
const lightweightSummary = loadHandler("../api/fleet-summary.js", async (table) => {
  lightweightSummaryCalls.push(table);
  if (table === "fleets") return [{ id: "fleet-1", company_name: "Safe Transit", plan: "trial" }];
  if (table === "drivers") return [];
  if (table === "sessions") return [{ id: fleetSessionId, driver_id: "driver-1" }];
  if (table === "rpc/fleet_monthly_activity") return null;
  if (table === "fleet_billing_test") return [];
  throw new Error("a lightweight fleet refresh must not query events");
});
const lightweightRequest = request("GET");
lightweightRequest.url = "/api/fleet-summary?include_events=0";
const lightweightResult = await invoke(lightweightSummary, lightweightRequest);
assert.equal(lightweightResult.status, 200);
// The plan summary adds exactly one bounded read to every refresh.
assert.deepEqual(lightweightSummaryCalls, ["fleets", "drivers", "sessions", "rpc/fleet_monthly_activity", "fleet_billing_test"]);
assert.equal(lightweightResult.body.monthly_activity, null);
assert.equal(lightweightResult.body.entitlements.plan, "trial");
assert.equal(lightweightResult.body.entitlements.plan_source, "no_subscription");
assert.equal(lightweightResult.body.entitlements.usage, null);
assert.equal(lightweightResult.body.events_included, false);
assert.deepEqual(lightweightResult.body.events, []);

// Exercise real bounded query results in different insertion orders: the
// roster's 500 rows, the latest 50 sessions and the latest 200 tied events.
const orderingDb = new PGlite();
try {
  await orderingDb.exec(`
    create table sessions (id uuid primary key, fleet_id uuid, driver_id uuid,
      started_at timestamptz not null, ended_at timestamptz, average_fatigue numeric,
      max_fatigue numeric, safety_score numeric, alert_count integer, head_nod_count integer,
      detector_pipeline text, detector_version text, app_version text);
    create index sessions_fleet_started_id_idx on sessions (fleet_id, started_at desc, id desc);
    create table drivers (id uuid primary key, fleet_id uuid, name text, active boolean, vehicle_id text);
    create table events (id uuid primary key, session_id uuid, type text,
      fatigue_score numeric, confidence numeric, created_at timestamptz);
  `);
  const sessionId = n => `11111111-1111-4111-8111-${n.toString(16).padStart(12, "0")}`;
  const rosterId = n => `44444444-4444-4444-8444-${n.toString(16).padStart(12, "0")}`;
  const eventId = n => `55555555-5555-4555-8555-${n.toString(16).padStart(12, "0")}`;
  const ownedFleetId = "22222222-2222-4222-8222-222222222222";
  const otherFleetId = "33333333-3333-4333-8333-333333333333";
  const driverId = rosterId(1);
  const ownedDrivers = Array.from({ length: 501 }, (_, i) => ({
    id: rosterId(i + 1), fleet_id: ownedFleetId, name: `Synthetic driver ${i + 1}`, active: true,
  }));
  const foreignDrivers = [{ id: rosterId(0), fleet_id: otherFleetId, name: "Excluded driver", active: true }];
  const ownedRows = Array.from({ length: 66 }, (_, i) => ({
    id: sessionId(i + 1), fleet_id: ownedFleetId, driver_id: driverId,
    started_at: i < 3 ? "2026-09-26T12:00:00Z" : i < 63 ? "2026-09-25T12:00:00Z" : "2026-09-24T12:00:00Z",
  }));
  const foreignRows = Array.from({ length: 3 }, (_, i) => ({
    id: sessionId(101 + i), fleet_id: otherFleetId, driver_id: driverId,
    started_at: "2026-09-27T12:00:00Z",
  }));
  const expectedIds = [3, 2, 1, ...Array.from({ length: 47 }, (_, i) => 63 - i)].map(sessionId);
  const expectedDriverIds = Array.from({ length: 500 }, (_, i) => rosterId(i + 1));
  const ownedEvents = Array.from({ length: 209 }, (_, i) => ({
    id: eventId(i + 1), session_id: sessionId(3), type: "drowsy", fatigue_score: 40, confidence: 90,
    created_at: i < 2 ? "2026-09-26T12:00:00Z" : i < 207 ? "2026-09-25T12:00:00Z" : "2026-09-24T12:00:00Z",
  }));
  const foreignEvents = [{ id: eventId(999), session_id: sessionId(101), type: "drowsy", created_at: "2026-09-27T12:00:00Z" }];
  const expectedEventIds = [2, 1, ...Array.from({ length: 198 }, (_, i) => 207 - i)].map(eventId);
  function sqlOrder(order, allowed, direction) {
    if (!order) return "";
    return " order by " + order.split(",").map(term => {
      const [column, suppliedDirection] = term.split(".");
      assert.ok(allowed.includes(column));
      assert.equal(suppliedDirection, direction);
      return `${column} ${direction}`;
    }).join(",");
  }
  const eventScopes = [], followupScopes = [];
  const fetchOrderedRows = async (table, { params }) => {
    if (table === "fleets") {
      assert.equal(params.owner_user_id, "eq." + verifiedUser.id);
      return [{ id: ownedFleetId, company_name: "Owned Fleet" }];
    }
    if (table === "drivers") {
      assert.equal(params.fleet_id, "eq." + ownedFleetId);
      assert.doesNotMatch(params.select, /email|latitude|longitude|location|raw_motion/i);
      if (params.id) {
        assert.equal(params.limit, '50');
        return (await orderingDb.query(`select ${params.select} from drivers where fleet_id=$1 and id=any($2::uuid[]) limit $3`,
          [ownedFleetId, params.id.slice(4, -1).split(','), Number(params.limit)])).rows;
      }
      return (await orderingDb.query(`select ${params.select} from drivers where fleet_id=$1${sqlOrder(params.order, ["id"], "asc")} limit $2`,
        [ownedFleetId, params.limit ? Number(params.limit) : 1000])).rows;
    }
    if (table === "sessions") {
      assert.equal(params.fleet_id, "eq." + ownedFleetId);
      assert.equal(params.limit, "50");
      assert.doesNotMatch(params.select, /latitude|longitude|location|raw_motion/i);
      const order = params.order.split(",").map(term => {
        const [column, direction] = term.split(".");
        assert.ok(["started_at", "id"].includes(column));
        assert.equal(direction, "desc");
        return `${column} desc`;
      }).join(",");
      return (await orderingDb.query(`select ${params.select} from sessions where fleet_id=$1 order by ${order} limit $2`,
        [ownedFleetId, Number(params.limit)])).rows;
    }
    if (table === "events" || table === "fleet_session_followups") {
      if (table === "events") {
        assert.equal(params.limit, "200");
        assert.doesNotMatch(params.select, /latitude|longitude/i);
        eventScopes.push(params.session_id);
        return (await orderingDb.query(`select ${params.select} from events where session_id=any($1::uuid[])${sqlOrder(params.order, ["created_at", "id"], "desc")} limit $2`,
          [params.session_id.slice(4, -1).split(","), Number(params.limit)])).rows;
      } else followupScopes.push(params.session_id);
      return [];
    }
    throw new Error(`unexpected ordering fixture query: ${table}`);
  };
  const orderedSummary = loadHandler("../api/fleet-summary.js", fetchOrderedRows);
  const orderedFollowups = loadHandler("../api/fleet-followups.js", fetchOrderedRows);
  for (const reverse of [false, true]) {
    const ordered = rows => reverse ? [...rows].reverse() : rows;
    await orderingDb.exec("truncate sessions,drivers,events");
    await orderingDb.query(`insert into sessions (id,fleet_id,driver_id,started_at)
      select id,fleet_id,driver_id,started_at from jsonb_to_recordset($1::jsonb)
      as fixture(id uuid,fleet_id uuid,driver_id uuid,started_at timestamptz)`, [JSON.stringify(ordered([...ownedRows, ...foreignRows]))]);
    await orderingDb.query(`insert into drivers (id,fleet_id,name,active)
      select id,fleet_id,name,active from jsonb_to_recordset($1::jsonb)
      as fixture(id uuid,fleet_id uuid,name text,active boolean)`, [JSON.stringify(ordered([...ownedDrivers, ...foreignDrivers]))]);
    await orderingDb.query(`insert into events (id,session_id,type,fatigue_score,confidence,created_at)
      select id,session_id,type,fatigue_score,confidence,created_at from jsonb_to_recordset($1::jsonb)
      as fixture(id uuid,session_id uuid,type text,fatigue_score numeric,confidence numeric,created_at timestamptz)`, [JSON.stringify(ordered([...ownedEvents, ...foreignEvents]))]);
    const summary = await invoke(orderedSummary, request("GET"));
    const followups = await invoke(orderedFollowups, request("GET"));
    assert.equal(summary.status, 200);
    assert.equal(followups.status, 200);
    assert.deepEqual(summary.body.sessions.map(row => row.id), expectedIds);
    assert.deepEqual(summary.body.drivers.map(row => row.id), expectedDriverIds, "a stable page of at most 500 owned drivers is returned");
    assert.deepEqual(summary.body.events.map(row => row.id), expectedEventIds, "tied events keep a stable latest 200 selection");
    assert.equal(summary.body.roster_limit, 500, "the response states its bound without claiming truncation or completeness");
    assert.deepEqual(followups.body.sessions.map(row => row.id), expectedIds);
    assert.equal(summary.body.telemetry_trust, "unverified_client_report");
    assert.deepEqual(summary.body.privacy, fleetSummaryResult.body.privacy);
    assert.equal(summary.headers["cache-control"], "no-store");
  }
  const expectedScopes = Array(2).fill(`in.(${expectedIds.join(",")})`);
  assert.deepEqual(eventScopes, expectedScopes, "events must use exactly the selected 50 sessions in both insertion orders");
  assert.deepEqual(followupScopes, expectedScopes, "follow-ups must use the same bounded session selection");
} finally {
  await orderingDb.close();
}

const publicConfigPath = require.resolve("../api/public-config.js");
delete require.cache[publicConfigPath];
const publicConfig = require(publicConfigPath);
const configResult = await invoke(publicConfig, request("GET"));
assert.equal(configResult.status, 200);
assert.equal(configResult.body.supabase.configured, true);
assert.equal(configResult.body.supabase.url, "https://example.supabase.co");
assert.equal(configResult.body.supabase.anonKey, "test-public-anon-key");
assert.equal(JSON.stringify(configResult.body).includes("test-service-role"), false, "public config must never expose the service-role key");

let storedLead;
const pilotRateCounts = new Map();
const pilotLeads = loadHandler("../api/pilot-leads.js", async (table, options = {}) => {
  if (table === "rpc/check_pilot_lead_rate_limit") {
    const key = options.body.p_rate_key;
    const count = (pilotRateCounts.get(key) || 0) + 1;
    pilotRateCounts.set(key, count);
    return [{ allowed: count <= 5, retry_after_seconds: 900 }];
  }
  assert.equal(table, "pilot_leads");
  storedLead = options.body;
  return [{ id: "lead-1", ...options.body }];
});

const validLead = {
  name: "Test Driver",
  company: "Test Fleet",
  email: "driver@example.com",
  source: "browser-controlled-source",
  startedAt: new Date(Date.now() - 3000).toISOString(),
  website: "",
};
const missingTiming = await invoke(pilotLeads, request("POST", { ...validLead, startedAt: "" }, "203.0.113.20"));
assert.equal(missingTiming.status, 400, "pilot form timing metadata is required");
const botLead = await invoke(pilotLeads, request("POST", { ...validLead, website: "https://spam.example" }, "203.0.113.21"));
assert.equal(botLead.status, 400, "the honeypot must reject automated submissions");
const stored = await invoke(pilotLeads, request("POST", validLead, "203.0.113.22"));
assert.equal(stored.status, 200);
assert.equal(stored.body.stored, true);
assert.equal(storedLead.email, "driver@example.com");
assert.equal(storedLead.use_case, null);
for (const [index, email] of [truncatable, "driver\0@example.com"].entries()) {
  storedLead = undefined;
  const refusedLead = await invoke(pilotLeads, request("POST", { ...validLead, email }, `203.0.113.${40 + index}`));
  assert.equal(refusedLead.status, 400, "over-long or NUL-bearing contact addresses must be refused, not shortened");
  assert.equal(refusedLead.body.error, "invalid_lead");
  assert.equal(storedLead, undefined);
}
assert.equal((await invoke(pilotLeads, request("POST", { ...validLead, email: ` ${longestAllowed.toUpperCase()} ` }, "203.0.113.42"))).status, 200);
assert.equal(storedLead.email, longestAllowed);
assert.equal(storedLead.source, "pilot-signup-page", "browser callers must not choose arbitrary lead sources");
// Keep this field matrix independent of the separate rate-window fixture.
// Only the verified storage boundary is mocked; real field validation runs.
let strictLeadWrite;
const strictLeads = loadHandler("../api/pilot-leads.js", async (table, options = {}) => {
  if (table === "rpc/check_pilot_lead_rate_limit") return [{ allowed: true }];
  assert.equal(table, "pilot_leads");
  assert.equal(options.method, "POST");
  strictLeadWrite = options.body;
  return [{ id: "lead-strict", ...options.body }];
});
const optionalLeadFields = { role: "role", phone: "phone", fleet: "fleet", useCase: "use_case", message: "message" };
for (const field of ["name", "company", "email", ...Object.keys(optionalLeadFields)]) {
  // An array containing a valid email would pass the old String() path.
  for (const value of [...nonTextValues, [validLead[field] || "Valid label"], undefined, "", "   "]) {
    strictLeadWrite = undefined;
    const result = await invoke(strictLeads, request("POST", { ...validLead, [field]: value }));
    if (Object.hasOwn(optionalLeadFields, field)) {
      assert.equal(result.status, 200, `${field} ${JSON.stringify(value)} is an omitted optional field`);
      assert.equal(strictLeadWrite[optionalLeadFields[field]], null);
      assert.equal(strictLeadWrite.name, validLead.name);
      assert.equal(strictLeadWrite.company, validLead.company);
      assert.equal(strictLeadWrite.email, validLead.email);
    } else {
      assert.equal(result.status, 400, `${field} ${JSON.stringify(value)} is a missing required field`);
      assert.equal(result.body.error, "invalid_lead");
      assert.equal(strictLeadWrite, undefined, "missing required lead fields must not reach storage");
    }
  }
}
for (const value of [...nonTextValues, [validLead.startedAt], undefined, ""]) {
  strictLeadWrite = undefined;
  const result = await invoke(strictLeads, request("POST", { ...validLead, startedAt: value }));
  assert.equal(result.status, 400, "non-text timing metadata must not pass through array coercion");
  assert.equal(result.body.error, "invalid_lead");
  assert.equal(strictLeadWrite, undefined);
}
// Elapsed time comes from the page's own clock. A device clock set fast, a
// wrong time zone, or a tab left open for hours must not turn away a real
// request, whatever absolute start time the page also sends.
const { startedAt: _omittedStart, ...elapsedOnlyLead } = validLead;
for (const [label, lead] of [
  ["a device clock five minutes fast", { ...validLead, startedAt: new Date(Date.now() + 5 * 60e3).toISOString(), elapsedMs: 45e3 }],
  ["a device clock eight hours slow", { ...validLead, startedAt: new Date(Date.now() - 8 * 3600e3).toISOString(), elapsedMs: 90e3 }],
  ["a tab left open for three hours", { ...validLead, startedAt: new Date(Date.now() - 3 * 3600e3).toISOString(), elapsedMs: 3 * 3600e3 }],
  ["elapsed time alone", { ...elapsedOnlyLead, elapsedMs: 2000 }],
]) {
  strictLeadWrite = undefined;
  const result = await invoke(strictLeads, request("POST", lead));
  assert.equal(result.status, 200, `${label} must not block a real lead`);
  assert.equal(strictLeadWrite?.email, validLead.email);
}
for (const elapsedMs of [...nonTextValues, 1999, 0, -5000, 2500.5, "3000", [3000], 1e300, Number.MAX_SAFE_INTEGER + 2]) {
  strictLeadWrite = undefined;
  const result = await invoke(strictLeads, request("POST", { ...validLead, elapsedMs }));
  assert.equal(result.status, 400, `elapsed form time ${JSON.stringify(elapsedMs)} must be a whole number of at least two seconds`);
  assert.equal(result.body.error, "invalid_lead");
  assert.equal(strictLeadWrite, undefined, "a too-fast or malformed elapsed time must not fall back to the start time");
}
// Pages cached before elapsedMs existed keep the absolute-time rule.
for (const [label, startedAt] of [["one second ago", 1e3], ["three hours ago", 3 * 3600e3]]) {
  strictLeadWrite = undefined;
  const result = await invoke(strictLeads, request("POST", { ...validLead, startedAt: new Date(Date.now() - startedAt).toISOString() }));
  assert.equal(result.status, 400, `a legacy start time ${label} keeps its existing limit`);
  assert.equal(strictLeadWrite, undefined);
}
for (const value of [...nonTextValues.filter(value => value !== null), "https://spam.example", "   ", "\t\n", "\0"]) {
  strictLeadWrite = undefined;
  const result = await invoke(strictLeads, request("POST", { ...validLead, website: value }));
  assert.equal(result.status, 400, `a filled honeypot ${JSON.stringify(value)} must be rejected without coercion or cleaning`);
  assert.equal(result.body.error, "invalid_lead");
  assert.equal(strictLeadWrite, undefined, "a filled honeypot must not reach storage");
}
const leadWithoutWebsite = { ...validLead };
delete leadWithoutWebsite.website;
for (const [label, lead] of [
  ["missing", leadWithoutWebsite],
  ["undefined", { ...validLead, website: undefined }],
  ["null", { ...validLead, website: null }],
  ["empty string", { ...validLead, website: "" }],
]) {
  strictLeadWrite = undefined;
  const result = await invoke(strictLeads, request("POST", lead));
  assert.equal(result.status, 200, `a ${label} honeypot must remain accepted`);
  assert.equal(result.body.stored, true);
  assert.ok(strictLeadWrite, "an accepted lead must reach storage");
}
for (const field of ["name", "company", ...Object.keys(optionalLeadFields)]) {
  const result = await invoke(strictLeads, request("POST", { ...validLead, [field]: "  José\u0000 🚚  " }));
  assert.equal(result.status, 200);
  assert.equal(strictLeadWrite[optionalLeadFields[field] || field], "José 🚚");
}
await invoke(strictLeads, request("POST", { ...validLead, email: "  DRIVER@EXAMPLE.COM  " }));
assert.equal(strictLeadWrite.email, "driver@example.com", "valid email normalization must remain unchanged");
const originalNotifyFetch = globalThis.fetch;
try {
  process.env.LEAD_NOTIFY_WEBHOOK_URL = 'https://notify.example.invalid/hook';
  let notice;
  let notifyCalls = 0;
  globalThis.fetch = async (url, options) => {
    notifyCalls++;
    assert.equal(url, process.env.LEAD_NOTIFY_WEBHOOK_URL);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error', 'metadata must not follow redirects to another destination');
    assert.deepEqual(options.headers, { 'Content-Type': 'application/json' });
    assert.ok(options.signal instanceof AbortSignal);
    notice = JSON.parse(options.body);
    return { ok: true };
  };
  const notified = await invoke(pilotLeads, request("POST", validLead, "203.0.113.35"));
  assert.equal(notified.status, 200);
  assert.deepEqual(Object.keys(notice).sort(), ['lead_id', 'received_at', 'source', 'type']);
  assert.equal(notice.type, 'occulert.pilot_lead.created');
  assert.equal(notice.lead_id, 'lead-1');
  assert.equal(notice.source, 'pilot-signup-page');
  assert.ok(Number.isFinite(Date.parse(notice.received_at)));
  assert.ok(!JSON.stringify(notice).includes(validLead.email));
  assert.ok(!JSON.stringify(notice).includes(validLead.name));
  assert.ok(!JSON.stringify(notice).includes(validLead.company));
  assert.equal(notifyCalls, 1);
  globalThis.fetch = async () => { throw new Error('notification unavailable'); };
  assert.equal((await invoke(pilotLeads, request("POST", validLead, "203.0.113.36"))).status, 200);
  // Assert outside the handler: notification deliberately catches fetch errors.
  notifyCalls = 0;
  globalThis.fetch = async () => { notifyCalls++; return { ok: true }; };
  for (const [index, destination] of ['', 'not a URL', 'http://notify.example.invalid/hook', 'https://user:password@notify.example.invalid/hook'].entries()) {
    process.env.LEAD_NOTIFY_WEBHOOK_URL = destination;
    assert.equal((await invoke(pilotLeads, request("POST", validLead, `203.0.113.${70 + index}`))).status, 200);
  }
  assert.equal(notifyCalls, 0, 'unset, invalid, insecure and credential-bearing destinations must not be called');
  process.env.LEAD_NOTIFY_WEBHOOK_URL = 'https://notify.example.invalid/hook';
  const noLeadId = loadHandler('../api/pilot-leads.js', async (table, options = {}) => {
    if (table === 'rpc/check_pilot_lead_rate_limit') return [{ allowed: true }];
    assert.equal(table, 'pilot_leads');
    return [{ ...options.body }];
  });
  assert.equal((await invoke(noLeadId, request('POST', validLead, '203.0.113.74'))).status, 200);
  assert.equal(notifyCalls, 0, 'missing stored lead identity must not send a notification');
  let timeoutSignal;
  globalThis.fetch = async (_url, options) => { timeoutSignal = options.signal; return new Promise(() => {}); };
  const timedOutNotice = await invoke(pilotLeads, request('POST', validLead, '203.0.113.75'));
  assert.equal(timedOutNotice.status, 200, 'a stalled notification must not fail stored lead delivery');
  assert.equal(timeoutSignal.aborted, true, 'the three-second deadline must abort the pending notification');
} finally {
  delete process.env.LEAD_NOTIFY_WEBHOOK_URL;
  globalThis.fetch = originalNotifyFetch;
}

const paidRollout = await invoke(pilotLeads, request("POST", {
  ...validLead,
  interest: "paid_rollout",
  plan: "starter",
  timeline: "within-30-days",
  goal: "manager-workflow",
  message: "We want a small-fleet rollout.",
}, "203.0.113.24"));
assert.equal(paidRollout.status, 200);
assert.equal(storedLead.source, "paid-rollout-page", "the server must preserve the allowlisted paid-rollout conversion path");
assert.match(storedLead.message, /Starter — \$9 \/ month/);
assert.match(storedLead.message, /Desired start: Within 30 days/);
assert.match(storedLead.message, /Primary goal: Reduce manager review time/);
assert.match(storedLead.message, /We want a small-fleet rollout\./);

const shortPaidRequest = await invoke(pilotLeads, request("POST", {
  ...validLead,
  interest: "paid_rollout",
  plan: "growth",
}, "203.0.113.27"));
assert.equal(shortPaidRequest.status, 200, "the short initial request does not require timing or goal answers");
assert.equal(storedLead.message, "Plan interest: Growth — $25 / month");

const freeTrial = await invoke(pilotLeads, request("POST", {
  ...validLead,
  interest: "free_trial",
  plan: "free-trial",
  timeline: "one-to-three-months",
  goal: "participation",
}, "203.0.113.25"));
assert.equal(freeTrial.status, 200);
assert.equal(storedLead.source, "free-trial-page");
assert.match(storedLead.message, /Free Fleet Trial — \$0 \/ 30 days/);

const inheritedQualification = Object.assign(Object.create({
  plan: "constructor",
  timeline: "__proto__",
  goal: "toString",
}), validLead, { message: "Customer note only." });
const genericPilot = await invoke(pilotLeads, request("POST", inheritedQualification, "203.0.113.26"));
assert.equal(genericPilot.status, 200, "generic pilot requests must not coerce inherited qualification keys");
assert.equal(storedLead.message, "Customer note only.");

for (const [index, invalidFields] of [
  { plan: "enterprise", timeline: "within-30-days", goal: "manager-workflow" },
  { plan: "constructor", timeline: "within-30-days", goal: "manager-workflow" },
  { plan: "starter", timeline: "__proto__", goal: "manager-workflow" },
  { plan: "starter", timeline: "within-30-days", goal: "toString" },
  { plan: ["starter"], timeline: "within-30-days", goal: "manager-workflow" },
  { plan: { toString: () => "starter" }, timeline: "within-30-days", goal: "manager-workflow" },
  { plan: "starter", timeline: ["within-30-days"], goal: "manager-workflow" },
  { plan: "starter", timeline: "within-30-days", goal: { value: "manager-workflow" } },
  { interest: "free_trial", plan: "starter", timeline: "within-30-days", goal: "manager-workflow" },
  { interest: "paid_rollout", plan: "free-trial", timeline: "within-30-days", goal: "manager-workflow" },
].entries()) {
  const invalidCommercialLead = await invoke(pilotLeads, request("POST", {
    ...validLead,
    interest: "paid_rollout",
    ...invalidFields,
  }, `203.0.113.${40 + index}`));
  assert.equal(invalidCommercialLead.status, 400, `commercial qualification case ${index + 1} must be rejected`);
}

const unavailableRateLimit = loadHandler("../api/pilot-leads.js", async (table) => {
  assert.equal(table, "rpc/check_pilot_lead_rate_limit");
  throw Object.assign(new Error("supabase_unavailable"), { provider: "supabase", status: 503 });
});
const unavailableRateResult = await invoke(unavailableRateLimit, request("POST", validLead, "203.0.113.23"));
assert.equal(unavailableRateResult.status, 503, "pilot contact writes must fail closed if durable throttling is unavailable");
assert.equal(unavailableRateResult.body.error, "rate_limit_unavailable");

// A failed or uncertain configured-store write must not send contact data to
// a second destination. Also cover an empty success response (not saved).
const originalFetch = globalThis.fetch;
process.env.PILOT_LEADS_WEBHOOK_URL = "https://webhook.example.invalid/fixture";
const webhookRequests = [];
globalThis.fetch = async (...args) => { webhookRequests.push(args); return { ok: true }; };
try {
  for (const outcome of ["reject", "empty"]) {
    const failedStore = loadHandler("../api/pilot-leads.js", async (table) => {
      if (table === "rpc/check_pilot_lead_rate_limit") return [{ allowed: true }];
      assert.equal(table, "pilot_leads");
      if (outcome === "reject") throw new Error("fixture uncertain insert result");
      return [];
    });
    const result = await invoke(failedStore, request("POST", validLead, "203.0.113.99"));
    assert.equal(result.status, 502); assert.equal(result.body.error, "storage_unavailable");
  }
  assert.deepEqual(webhookRequests, [], "contact PII must stay with the configured primary store even if its outcome is uncertain");
} finally { globalThis.fetch = originalFetch; delete process.env.PILOT_LEADS_WEBHOOK_URL; }

let rateLimited;
for (let i = 0; i < 6; i += 1) {
  rateLimited = await invoke(pilotLeads, request("POST", { ...validLead, startedAt: "" }, "203.0.113.30"));
}
assert.equal(rateLimited.status, 429, "submission bursts must be rate limited");
assert.ok(Number(rateLimited.headers["retry-after"]) > 0);


for(const mediaType of ['application/jsonp','not-application/json','text/plain']){
 for(const handler of [sessions,events,profile]){
  const req=request('POST',{});req.headers['content-type']=mediaType;
  assert.equal((await invoke(handler,req)).status,415);
 }
}

// Shared numeric validation must keep measured zero separate from absence.
const zeroMetrics = { average_fatigue: 0, max_fatigue: 0, safety_score: 0, alert_count: 0, head_nod_count: 0 };
assert.equal((await invoke(sessions, request("PATCH", { session_id: patchBody.session_id, ...zeroMetrics }))).status, 200);
for (const field of Object.keys(zeroMetrics)) assert.equal(patchedSession[field], 0);
assert.equal((await invoke(events, request("POST", { ...eventBody, fatigue_score: 0, confidence: 0, latitude: 0, longitude: 0 }))).status, 200);
for (const field of ["fatigue_score", "confidence", "latitude", "longitude"]) assert.equal(insertedEvent[field], 0);

// The profile retains its 2 KB limit and sessions/events their 4 KB limit.
// Test the exact serialized boundary through each actual route before storage.
for (const [route, limit, fields] of [
 ["../api/profile.js", 2048, {}],
 ["../api/sessions.js", 4096, {}],
 ["../api/events.js", 4096, { session_id: patchBody.session_id, type: "drowsy" }],
]) {
 const calls = [];
 const bounded = loadHandler(route, async (table, options = {}) => {
  calls.push({ table, options });
  if (table === "rpc/reserve_account_write") return accountWriteReply(options, "profile");
  if (table === "drivers" && !options.method) {
   assert.equal(options.params.user_id, "eq.user-1");
   return [{ id: "driver-1", fleet_id: "fleet-1", name: "Existing Driver", vehicle_id: "TRK-7" }];
  }
  if (table === "sessions" && !options.method) {
   assert.equal(options.params.driver_id, "eq.driver-1");
   return [{ id: patchBody.session_id, started_at: new Date(Date.now() - 60000).toISOString(), ended_at: null }];
  }
  if (table === "rpc/start_rate_limited_session") return sessionReply(options.body);
  if (table === "rpc/record_idempotent_event") return eventReply(options.body);
  assert.ok(["POST", "PATCH"].includes(options.method));
  return [{ id: table === "sessions" ? patchBody.session_id : "record-1", ...options.body }];
 });
 const body = { ...fields, padding: "" };
 body.padding = "x".repeat(limit - JSON.stringify(body).length);
 assert.equal(JSON.stringify(body).length, limit);
 const accepted = await invoke(bounded, request("POST", body));
 assert.equal(accepted.status, 200, `${route} must accept its exact body-size limit`);
 assert.equal(accepted.body.ok, true);
 assert.equal(accepted.headers["cache-control"], "no-store");
 assert.equal(accepted.headers["content-type"], "application/json; charset=utf-8");
 assert.equal(calls.filter(call => call.options.method).length, route === "../api/profile.js" ? 2 : 1);
 assert.equal(calls.filter(call => call.table === "rpc/reserve_account_write").length, route === "../api/profile.js" ? 1 : 0);
 calls.length = 0;
 const oversized = await invoke(bounded, request("POST", { ...body, padding: body.padding + "x" }));
 assert.equal(oversized.status, 415);
 assert.deepEqual(oversized.body, { ok: false, error: "invalid_json_body" });
 assert.equal(oversized.headers["cache-control"], "no-store");
 assert.equal(calls.length, 0, `${route} must reject oversized bodies before any storage call`);
 const wrongMedia = request("POST", fields);
 wrongMedia.headers["content-type"] = "application/jsonp; charset=utf-8";
 assert.equal((await invoke(bounded, wrongMedia)).status, 415);
 assert.equal(calls.length, 0);
 const method = await invoke(bounded, request("PUT", fields));
 assert.equal(method.status, 405);
 assert.deepEqual(method.body, { ok: false, error: "method_not_allowed" });
 assert.ok(method.headers.allow.includes("POST"));
 assert.equal(method.headers["cache-control"], "no-store");
}

// Repeat-safe starts retain the existing UUID identity across the atomic quota RPC.
const retryStartId = "f89d1cf9-893f-4fb6-a924-6669b4568221";
const originalStart = {
 id: retryStartId, driver_id: "driver-1", fleet_id: "old-fleet", started_at: "2026-10-03T10:00:00.000Z",
 device: "Original device", detector_pipeline: "web_mediapipe_ear", detector_version: "original-detector",
 app_version: "original-app", ended_at: null,
};
for (const ended of [false, true]) for (const race of [false, true]) {
 const storedStart = ended ? { ...originalStart, ended_at: "2026-10-03T10:15:00.000Z", safety_score: 77, alert_count: 2 } : originalStart;
 let reads = 0, inserts = 0;
 const handler = loadHandler("../api/sessions.js", async (table, options = {}) => {
  if (table === "drivers") {
   assert.equal(options.params.user_id, "eq.user-1");
   return [{ id: "driver-1", fleet_id: "new-fleet" }];
  }
  if (!options.method) {
   assert.equal(table, "sessions");
   assert.deepEqual(options.params, { id: "eq." + retryStartId, driver_id: "eq.driver-1", select: "*", limit: "1" });
   reads++;
   return race && reads === 1 ? [] : [storedStart];
  }
  assert.equal(table, "rpc/start_rate_limited_session");
  assert.equal(options.method, "POST");inserts++;
  assert.equal(options.body.p_session_id, retryStartId);
  assert.equal(options.body.p_user_id, "user-1");
  assert.equal(options.body.p_driver_id, undefined);
  assert.equal(options.body.p_fleet_id, undefined);
  return { session: storedStart, replayed: true };
 });
 const replay = await invoke(handler, request("POST", {
  session_id: retryStartId, driver_id: "attacker-driver", fleet_id: "attacker-fleet", device: "Changed device",
  detector_pipeline: "ios_mlkit_eye_probability", detector_version: "changed-detector", app_version: "changed-app",
  started_at: "2099-01-01T00:00:00Z", ended_at: null, safety_score: 0, alert_count: 99,
 }));
 assert.equal(replay.status, 200);assert.deepEqual(replay.body.session, storedStart);
 assert.equal(replay.headers["cache-control"], "no-store");
 assert.equal(replay.body.session_start_protocol, "client_uuid_v1");assert.equal(inserts, race ? 1 : 0);
}
let firstStart;
const freshStart = loadHandler("../api/sessions.js", async (table, options = {}) => {
 if (table === "drivers") return [{ id: "driver-1", fleet_id: "fleet-1" }];
 if (!options.method) return [];
 assert.equal(table, "rpc/start_rate_limited_session");
 firstStart = options.body;return sessionReply(options.body);
});
assert.equal((await invoke(freshStart, request("POST", { session_id: retryStartId, driver_id: "attacker", fleet_id: "attacker" }))).status, 200);
assert.equal(firstStart.p_session_id, retryStartId);assert.equal(firstStart.p_user_id, "user-1");
assert.equal(firstStart.p_driver_id, undefined);assert.equal(firstStart.p_fleet_id, undefined);
for (const session_id of [null, "", "bad", 42, {}, []]) assert.equal((await invoke(freshStart, request("POST", { session_id }))).status, 400);
const foreignStart = loadHandler("../api/sessions.js", async (table, options = {}) => {
 if (table === "drivers") return [{ id: "driver-1", fleet_id: "fleet-1" }];
 if (!options.method) { assert.equal(options.params.driver_id, "eq.driver-1");return []; }
 assert.equal(table, "rpc/start_rate_limited_session");
 return { error: "session_id_conflict" };
});
const conflict = await invoke(foreignStart, request("POST", { session_id: retryStartId }));
assert.equal(conflict.status, 409);assert.deepEqual(conflict.body, { ok: false, error: "session_id_conflict" });
const failedStart = loadHandler("../api/sessions.js", async (table, options = {}) => {
 if (table === "drivers") return [{ id: "driver-1", fleet_id: "fleet-1" }];
 if (!options.method) return [];
 throw { details: { code: "23503" } };
});
assert.equal((await invoke(failedStart, request("POST", { session_id: retryStartId }))).status, 502);

// Read-only start recovery cannot create sessions or expose another driver.
for (const found of [true, false]) {
 const lookup = loadHandler("../api/sessions.js", async (table, options = {}) => {
  if (table === "drivers") return [{ id: "driver-1", fleet_id: "fleet-1" }];
  assert.equal(table, "sessions");assert.equal(options.method, undefined);
  assert.deepEqual(options.params, { id: "eq." + retryStartId, driver_id: "eq.driver-1", select: "*", limit: "1" });
  return found ? [originalStart] : [];
 });
 const response = await invoke(lookup, { ...request("GET"), query: { session_id: retryStartId, driver_id: "attacker" } });
 assert.equal(response.status, 200);assert.deepEqual(response.body.session, found ? originalStart : null);
 assert.equal(response.body.session_lookup_protocol, "client_uuid_lookup_v1");assert.equal(response.headers["cache-control"], "no-store");
}
const invalidLookup = loadHandler("../api/sessions.js", async () => {assert.fail("invalid lookup must not reach database");});
for (const session_id of [undefined, null, "", "bad", `${retryStartId}\n`, 42, [], {}, [retryStartId, retryStartId]]) assert.equal((await invoke(invalidLookup, { ...request("GET"), query: { session_id } })).status, 400);
assert.equal((await invoke(invalidLookup, request("GET"))).status, 400);
const deniedLookup = loadHandler("../api/sessions.js", async () => {assert.fail("unverified lookup must not reach database");}, null);
assert.equal((await invoke(deniedLookup, { ...request("GET"), query: { session_id: retryStartId } })).status, 401);
assert.equal((await invoke(deniedLookup, request("POST", { session_id: retryStartId, driver_id: "driver-1" }))).status, 401);
const missingProfileLookup = loadHandler("../api/sessions.js", async (table, options) => {
 assert.equal(table, "drivers");assert.equal(options.params.user_id, "eq.user-1");return [];
});
assert.equal((await invoke(missingProfileLookup, { ...request("GET"), query: { session_id: retryStartId, driver_id: "driver-1" } })).status, 403);
const recoveryConfig = require(publicConfigPath);
const savedGate = process.env.SESSION_START_RECOVERY_ENABLED;
try {
 delete process.env.SESSION_START_RECOVERY_ENABLED;
 assert.deepEqual((await invoke(recoveryConfig, request("GET"))).body.capabilities, {});
 for (const gate of ["false", "1", "TRUE", " true "]) {
  process.env.SESSION_START_RECOVERY_ENABLED = gate;
  assert.deepEqual((await invoke(recoveryConfig, request("GET"))).body.capabilities, {});
 }
 process.env.SESSION_START_RECOVERY_ENABLED = "true";
 const enabledConfig = await invoke(recoveryConfig, request("GET"));
 assert.deepEqual(enabledConfig.body, {
  ok: true,
  capabilities: { session_start_protocol: "client_uuid_v1", session_lookup_protocol: "client_uuid_lookup_v1" },
  supabase: { configured: true, url: "https://example.supabase.co", anonKey: "test-public-anon-key" },
 });
 assert.equal(JSON.stringify(enabledConfig.body).includes(process.env.SUPABASE_SERVICE_ROLE_KEY), false, "checking server storage presence must never publish its credential");
 const savedPublicKey = process.env.SUPABASE_ANON_KEY;
 try {delete process.env.SUPABASE_ANON_KEY;assert.deepEqual((await invoke(recoveryConfig, request("GET"))).body.capabilities, {});} finally {process.env.SUPABASE_ANON_KEY=savedPublicKey;}
 const savedServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
 try {
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const noStorage = loadHandler("../api/sessions.js", async () => assert.fail("unconfigured storage must not be queried"));
  assert.equal((await invoke(noStorage, request("POST", { session_id: retryStartId }))).status, 501);
  assert.deepEqual((await invoke(recoveryConfig, request("GET"))).body.capabilities, {}, "capabilities require configured session storage as well as public auth");
 } finally {process.env.SUPABASE_SERVICE_ROLE_KEY=savedServiceKey;}
} finally {if (savedGate===undefined) delete process.env.SESSION_START_RECOVERY_ENABLED;else process.env.SESSION_START_RECOVERY_ENABLED=savedGate;}

// Exercise the actual handler and reviewed quota RPC against the real schema.
// Both first reads finish before the RPCs, exercising the database replay path.
const startDb = new PGlite();
try {
 const startOwner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
 const startOther = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
 await startDb.exec(`
  create schema auth; create role anon; create role authenticated; create role service_role bypassrls;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$select null::uuid$$;
  insert into auth.users values ('${startOwner}'),('${startOther}');
 `);
 await startDb.exec(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8').replace('create extension if not exists "pgcrypto";', ''));
 await startDb.exec(readFileSync(new URL('../supabase/migrations/20261022120000_revoke_direct_table_access.sql', import.meta.url), 'utf8'));
 await startDb.exec(readFileSync(new URL('../supabase/migrations/20261031192453_session_start_quota.sql', import.meta.url), 'utf8'));
 const startFleet = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
 const otherStartFleet = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
 await startDb.exec(`insert into fleets(id,owner_user_id,company_name) values
  ('${startFleet}','${startOwner}','Original fleet'),('${otherStartFleet}','${startOther}','Foreign fleet');
  insert into drivers(id,user_id,fleet_id,name) values
  ('11111111-1111-4111-8111-111111111111','${startOwner}','${startFleet}','Owner'),
  ('22222222-2222-4222-8222-222222222222','${startOther}','${otherStartFleet}','Other');
  grant usage on schema public to service_role; set role service_role;`);
 let firstReads = 0, writes = 0, lostReply = false;
 let releaseReads;
 const simultaneousReads = new Promise(resolve => { releaseReads = resolve; });
 const sessionStore = async (table, options = {}) => {
  if (table === "drivers") return (await startDb.query("select id,fleet_id from drivers where user_id=$1 limit 1", [options.params.user_id.slice(3)])).rows;
  if (table === "sessions" && !options.method) {
   const rows = (await startDb.query("select * from sessions where id=$1 and driver_id=$2 limit 1", [options.params.id.slice(3), options.params.driver_id.slice(3)])).rows;
   if (options.params.id === `eq.${retryStartId}` && firstReads < 2) {
    if (++firstReads === 2) releaseReads();
    await simultaneousReads;
   }
   return rows;
  }
  assert.equal(table, "rpc/start_rate_limited_session");
  assert.equal(options.method, "POST", "start recovery uses the reviewed atomic create/replay RPC");
  writes += 1;
  const fields = ['p_user_id', 'p_session_id', 'p_device', 'p_browser', 'p_detector_pipeline', 'p_detector_version', 'p_app_version'];
  assert.deepEqual(Object.keys(options.body), fields);
  const result = (await startDb.query('select public.start_rate_limited_session($1::uuid,$2::uuid,$3::text,$4::text,$5::text,$6::text,$7::text) as result', fields.map(field => options.body[field]))).rows[0].result;
  if (lostReply) { lostReply = false; throw { status: 504 }; }
  return result;
 };
 const persistedStarts = loadHandler("../api/sessions.js", sessionStore, { id: startOwner });
 const concurrent = await Promise.all([
  invoke(persistedStarts, request("POST", { session_id: retryStartId, device: "First attempt", user_id: "foreign-user", driver_id: "foreign-driver", fleet_id: "foreign-fleet" })),
  invoke(persistedStarts, request("POST", { session_id: retryStartId, device: "Second attempt", started_at: "2099-01-01T00:00:00Z" })),
 ]);
 assert.equal(firstReads, 2);assert.equal(writes, 2);
 assert.ok(concurrent.every(response => response.status === 200));
 assert.deepEqual(concurrent[0].body.session, concurrent[1].body.session);
 assert.equal((await startDb.query("select count(*)::integer as count from sessions")).rows[0].count, 1);
 assert.equal(concurrent[0].body.session.driver_id, "11111111-1111-4111-8111-111111111111");
 assert.equal(concurrent[0].body.session.fleet_id, startFleet);
 assert.ok(Date.parse(concurrent[0].body.session.started_at) <= Date.now());

 await startDb.query("update sessions set ended_at='2026-10-03T10:15:00Z', safety_score=77, alert_count=2 where id=$1", [retryStartId]);
 await startDb.query("update drivers set fleet_id=null where user_id=$1", [startOwner]);
 const completed = (await startDb.query("select * from sessions where id=$1", [retryStartId])).rows[0];
 const replayCompleted = await invoke(persistedStarts, request("POST", { session_id: retryStartId, safety_score: 0, device: "Changed", fleet_id: "new-fleet" }));
 assert.equal(replayCompleted.status, 200);
 assert.deepEqual(replayCompleted.body.session, JSON.parse(JSON.stringify(completed)));
 assert.equal(writes, 2, "a completed replay must preserve the original historical row without another insert");

 const foreignStarts = loadHandler("../api/sessions.js", sessionStore, { id: startOther });
 const denied = await invoke(foreignStarts, request("POST", { session_id: retryStartId, driver_id: concurrent[0].body.session.driver_id, user_id: "user-1" }));
 assert.equal(denied.status, 409);assert.deepEqual(denied.body, { ok: false, error: "session_id_conflict" });
 const hidden = await invoke(foreignStarts, { ...request("GET"), query: { session_id: retryStartId, driver_id: concurrent[0].body.session.driver_id } });
 assert.equal(hidden.status, 200);assert.equal(hidden.body.session, null);
 assert.equal(hidden.headers["cache-control"], "no-store");
 assert.deepEqual((await startDb.query("select * from sessions where id=$1", [retryStartId])).rows[0], completed);

 const uncertainId = "33333333-3333-4333-8333-333333333333";
 const writesBeforeTimeout = writes;
 lostReply = true;
 const uncertain = await invoke(persistedStarts, request("POST", { session_id: uncertainId }));
 assert.equal(uncertain.status, 504, "a lost insert reply reports its known deadline");
 assert.equal(writes, writesBeforeTimeout + 1, "an uncertain write must never trigger an automatic insert retry");
 const recovered = await invoke(persistedStarts, { ...request("GET"), query: { session_id: uncertainId } });
 assert.equal(recovered.status, 200);assert.equal(recovered.body.session.id, uncertainId);
 assert.equal(writes, writesBeforeTimeout + 1, "lookup recovers an uncertain start without creating another drive");
 assert.equal((await startDb.query("select count(*)::integer as count from sessions")).rows[0].count, 2);
} finally { await startDb.close(); }

await import("./test-session-uuid-interoperability.mjs");

console.log("Occulert API security tests passed.");
