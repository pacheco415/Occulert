import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { createAsyncMutationQueue } from '../lib/asyncMutationQueue.ts';
import { createCachedBooleanPreference } from '../lib/cachedBooleanPreference.ts';
import { createSessionSummaryOutbox } from '../lib/sessionSummaryOutbox.ts';
import { pinnedSupabaseConfig, SUPABASE_ORIGIN } from '../lib/supabaseHost.ts';
import { strings } from '../lib/strings.ts';
import { FLEET_OPERATION_REJECTIONS, fleetOperationCommandFrom, fleetOperationReceiptFrom, fleetOperationsFrom } from '../lib/fleetOperationsModel.ts';

const source = readFileSync(new URL('../lib/cloudSync.ts', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?;\s*/gm, '').replace(/^export /gm, '');
const moduleCode = stripTypeScriptTypes(source) +
  '\nObject.assign(api, { dispatchPreference, getManagedFleet, getFleetSummary, requestFleetInsight, getFleetInvitations, createFleetInvitation, replaceFleetInvitation, revokeFleetInvitation, getFleetOperations, writeFleetOperation, createFleetOperationRequestId, getFleetAccountVersion, signInToCloud, signOutOfCloud });';
const fleet = { id: 'fleet', company_name: 'Company', plan: 'trial' };
function fixture({ signedIn = true, locked = false, trace = false, refreshStatus = 200, expiresAt = 4e9 } = {}) {
  const calls = [], storage = [], keyWrites = [], timers = new Map(), api = {};
  const user = { id: 'owner', email: 'owner@example.com' };
  const token = { access_token: 'first', refresh_token: 'refresh', user, expires_at: expiresAt };
  const f = { calls, api, storage, keyWrites, timers, respond: () => Response.json({ fleet }),
    refreshRespond: () => Response.json({ ...token, access_token: 'second' }, { status: refreshStatus }),
    passwordUser: { id: 'other', email: 'other@example.com' } };
  vm.runInNewContext(moduleCode, { api, AbortController, strings, SIMULATOR_TRACE: trace,
    FLEET_OPERATION_REJECTIONS, fleetOperationCommandFrom, fleetOperationReceiptFrom, fleetOperationsFrom,
    uuid: { v4: () => '12345678-1234-4123-8123-123456789abc' },
    createAsyncMutationQueue, createCachedBooleanPreference, createSessionSummaryOutbox, pinnedSupabaseConfig,
    SecureStore: { isAvailableAsync: async () => true, getItemAsync: async () => {
      if (locked) throw Error('locked');
      return signedIn ? JSON.stringify(token) : null;
    }, setItemAsync: async (...args) => keyWrites.push(args), deleteItemAsync: async () => {} },
    AsyncStorage: Object.fromEntries(['getItem', 'setItem', 'removeItem'].map(op => [op, async (...args) => { storage.push([op, ...args]); return null; }])),
    setTimeout(fn, delay) { const key = {}; timers.set(key, { fn, delay }); return key; }, clearTimeout: key => timers.delete(key),
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith('/api/public-config')) return Response.json({ supabase: { configured: true, url: SUPABASE_ORIGIN, anonKey: 'public' } });
      if (url.includes('grant_type=refresh_token')) return f.refreshRespond();
      if (url.includes('grant_type=password')) return Response.json({ ...token, access_token: 'other', user: f.passwordUser });
      if (url.endsWith('/api/profile') || url.includes('/logout?')) return Response.json({});
      return f.respond(url, init);
    },
  });
  return f;
}
test('both fleet GETs send only bearer authority and project reviewed fields into memory', async () => {
  const f = fixture();
  const driver = { id: 'd', name: 'A', active: true, vehicle_id: null };
  const session = { id: 's', driver_id: 'd', started_at: '2026-01-01', ended_at: null, alert_count: 0, safety_score: null,
    average_fatigue: 0, max_fatigue: null };
  const monthly = { version: 1, definition: 'completed_session_v1', timezone: 'America/Los_Angeles', month: '2026-11', as_of: '2026-11-12', active_drivers: 0 };
  f.respond = () => Response.json({ fleet: { ...fleet, created_at: 'private' }, drivers: [{ ...driver, phone: 'private' }],
    sessions: [{ ...session, coordinates: [] }], events: [{}], billing: {}, monthly_activity: monthly, telemetry_trust: 'unverified_client_report' });
  assert.deepEqual(structuredClone(await f.api.getManagedFleet()), { status: 'owner', data: fleet });
  assert.deepEqual(structuredClone(await f.api.getFleetSummary()), { status: 'owner', data: {
    fleet, drivers: [driver], sessions: [{ ...session, detector_pipeline: null }], monthly_activity: monthly, telemetry_trust: 'unverified_client_report' } });
  assert.deepEqual(f.calls.map(c => c.url), ['https://www.occulert.com/api/fleets', 'https://www.occulert.com/api/fleet-summary?include_events=0']);
  for (const { init } of f.calls) {
    assert.equal(init.method, 'GET'); assert.equal(Object.hasOwn(init, 'body'), false);
    assert.deepEqual({ ...init.headers }, { Accept: 'application/json', Authorization: 'Bearer first' });
  }
  assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
});
test('missing fleet differs from other 403/404 errors, offline service and unreadable storage', async () => {
  for (const [method, code, error, status] of [
    ['getManagedFleet', 404, 'fleet_not_found', 'not_owner'], ['getFleetSummary', 403, 'fleet_not_found', 'not_owner'],
    ['getManagedFleet', 404, 'other', 'unavailable'], ['getFleetSummary', 403, 'other', 'unavailable'],
    ['getManagedFleet', 501, 'unconfigured', 'unavailable'], ['getFleetSummary', 503, 'offline', 'unavailable'],
  ]) {
    const f = fixture(); f.respond = () => Response.json({ error }, { status: code });
    assert.equal((await f.api[method]()).status, status); assert.equal(f.storage.length, 0);
  }
  for (const [options, status] of [[{ signedIn: false }, 'signed_out'], [{ locked: true }, 'unavailable'], [{ trace: true }, 'unavailable']]) {
    const f = fixture(options);
    for (const method of ['getManagedFleet', 'getFleetSummary']) assert.equal((await f.api[method]()).status, status);
    assert.equal(f.calls.length, 0); assert.equal(f.storage.length, 0);
  }
});
test('401 retries once after refresh and never changes driver sharing', async () => {
  // A rejected saved login reads as expired, not signed out: Settings still shows it until the driver signs out.
  for (const [refreshStatus, second, status] of [[200, 200, 'owner'], [200, 401, 'expired'], [401, 401, 'expired'], [503, 401, 'unavailable']]) {
    const f = fixture({ refreshStatus }); let attempts = 0;
    f.respond = (_url, init) => {
      attempts++;
      assert.equal(init.headers.Authorization, attempts === 1 ? 'Bearer first' : 'Bearer second');
      return Response.json({ fleet }, { status: attempts === 1 ? 401 : second });
    };
    assert.equal((await f.api.getManagedFleet()).status, status);
    assert.equal(attempts, refreshStatus === 200 ? 2 : 1);
    assert.equal(f.calls.filter(c => c.url.includes('grant_type=refresh_token')).length, 1);
    assert.equal(f.storage.length, 0);
    for (const [key, value] of f.keyWrites) {
      assert.equal(key, 'occulert.cloud.auth.v1'); assert.ok(!value.includes('company_name'));
    }
  }
});
test('late fleet data is discarded after a deadline, account switch or sign-out', async () => {
  for (const action of ['timeout', 'switch', 'logout']) {
    const f = fixture(); const start = Promise.withResolvers(), response = Promise.withResolvers();
    f.respond = () => { start.resolve(); return response.promise; };
    const result = f.api.getManagedFleet(); await start.promise;
    if (action === 'timeout') {
      for (const { delay, fn } of f.timers.values()) { assert.equal(delay, 8000); fn(); }
    } else if (action === 'switch') assert.equal((await f.api.signInToCloud('other@example.com', 'fixture')).ok, true);
    else await f.api.signOutOfCloud();
    response.resolve(Response.json({ fleet }));
    assert.equal((await result).status, 'unavailable');
  }
});
test('session score sources keep only the three declared detector pipelines', async () => {
  const f = fixture();
  const base = { driver_id: null, started_at: null, ended_at: null, average_fatigue: null, max_fatigue: null, safety_score: 80, alert_count: 0 };
  const pipelines = ['web_mediapipe_ear', 'ios_mlkit_eye_probability', 'android_mlkit_eye_probability', 'other', 7, '', undefined];
  f.respond = () => Response.json({ fleet, drivers: [], sessions: pipelines.map((detector_pipeline, i) =>
    ({ ...base, id: 's' + i, detector_pipeline, detector_version: 'private', app_version: 'private' })) });
  const result = structuredClone(await f.api.getFleetSummary());
  assert.equal(result.status, 'owner');
  assert.deepEqual(result.data.sessions.map(row => row.detector_pipeline),
    ['web_mediapipe_ear', 'ios_mlkit_eye_probability', 'android_mlkit_eye_probability', null, null, null, null]);
  for (const row of result.data.sessions) assert.deepEqual(Object.keys(row).sort(),
    ['alert_count', 'average_fatigue', 'detector_pipeline', 'driver_id', 'ended_at', 'id', 'max_fatigue', 'safety_score', 'started_at']);
});

const invitationId = '12345678-1234-4123-8123-123456789abc';
const replacementId = 'abcdef12-1234-4123-8123-123456789abc';
const invitation = { id: invitationId, email: 'driver@example.com', expires_at: '2026-12-17T12:00:00Z',
  accepted_at: null, revoked_at: null, created_at: '2026-12-10T12:00:00Z' };
const acceptPath = '/accept-invite.html#token=' + 'a'.repeat(43);
const createdInvitation = { id: invitationId, email: invitation.email, expires_at: invitation.expires_at, accept_path: acceptPath };
const invitationCalls = f => f.calls.filter(call => call.url.endsWith('/api/fleet-invitations'));
const success = row => Response.json({ ok: true, invitation: row }, { status: 201 });

test('fleet invitations expose reviewed fields and send only bearer authority with one exact action body', async () => {
  const f = fixture();
  f.respond = () => Response.json({ ok: true, fleet: { ...fleet, owner_user_id: 'private' },
    invitations: [{ ...invitation, token_hash: 'private', accept_path: acceptPath, created_by: 'private' }], events: [{}] });
  assert.deepEqual(structuredClone(await f.api.getFleetInvitations()), { status: 'owner', data: { fleet, invitations: [invitation] } });
  f.respond = () => success({ ...createdInvitation, token_hash: 'private', owner_user_id: 'private' });
  const expectedCreated = { status: 'owner', data: { id: invitationId, email: invitation.email,
    expires_at: invitation.expires_at, url: 'https://www.occulert.com' + acceptPath } };
  assert.deepEqual(structuredClone(await f.api.createFleetInvitation(' Driver@Example.com ', f.api.getFleetAccountVersion())), expectedCreated);
  f.respond = () => success({ ...createdInvitation, id: replacementId });
  assert.deepEqual(structuredClone(await f.api.replaceFleetInvitation(invitationId, f.api.getFleetAccountVersion())),
    { status: 'owner', data: { ...expectedCreated.data, id: replacementId } });
  const revoked = { ...invitation, revoked_at: '2026-12-10T12:10:00Z' };
  f.respond = () => Response.json({ ok: true, invitation: { ...revoked, token_hash: 'private' } });
  assert.deepEqual(structuredClone(await f.api.revokeFleetInvitation(invitationId, f.api.getFleetAccountVersion())), { status: 'owner', data: revoked });
  assert.deepEqual(invitationCalls(f).map(({ init }) => [init.method, init.body && JSON.parse(init.body)]), [
    ['GET', undefined], ['POST', { email: invitation.email }], ['POST', { replace_invitation_id: invitationId }], ['DELETE', { invitation_id: invitationId }],
  ]);
  for (const { init } of invitationCalls(f)) assert.deepEqual({ ...init.headers }, {
    Accept: 'application/json', Authorization: 'Bearer first', ...(init.method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
  });
  assert.equal(invitationCalls(f)[0].init.cache, 'no-store');
  assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
});

test('invalid invitation inputs do not issue requests or write storage', async () => {
  const f = fixture();
  for (const email of ['', 'missing-at.example.com', 'a@b', 'a b@example.com', 'a\0b@example.com', 'a\nb@example.com',
    '\ud800@example.com', 'a'.repeat(240) + '@example.com', null, {}]) {
    assert.equal((await f.api.createFleetInvitation(email, f.api.getFleetAccountVersion())).status, 'invalid_email');
  }
  for (const id of ['', 'not-uuid', invitationId + '?fleet=other', invitationId + '\n', null, {}]) {
    for (const action of ['replaceFleetInvitation', 'revokeFleetInvitation']) {
      assert.equal((await f.api[action](id, f.api.getFleetAccountVersion())).status, 'invalid_invitation');
    }
  }
  assert.equal(f.calls.length, 0); assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
});

test('invitation list rejects malformed, excessive or duplicated rows without retaining token fields', async () => {
  const f = fixture();
  for (const invitations of [null, {}, [null], [{ ...invitation, id: 'bad' }], [{ ...invitation, email: 'bad' }],
    [{ ...invitation, expires_at: 'bad' }], [{ ...invitation, accepted_at: undefined }],
    [invitation, invitation], Array.from({ length: 101 }, () => invitation)]) {
    f.respond = () => Response.json({ ok: true, fleet, invitations });
    assert.deepEqual(structuredClone(await f.api.getFleetInvitations()), { status: 'unavailable' });
  }
  f.respond = () => Response.json({ fleet, invitations: [invitation] });
  assert.equal((await f.api.getFleetInvitations()).status, 'unavailable');
  assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
});

test('created invitation URLs are pinned to one exact path and recipient before they can be shared', async () => {
  for (const path of ['https://other.example/' + acceptPath, '//other.example' + acceptPath, acceptPath + '\n',
    '/accept-invite.html?token=' + 'a'.repeat(43), acceptPath + '&extra=yes', acceptPath + 'a', acceptPath.slice(0, -1),
    '/accept-invite.html#token=' + 'a'.repeat(42) + '/', '/accept-invite.html#token=' + '%61'.repeat(43)]) {
    const f = fixture(); f.respond = () => success({ ...createdInvitation, accept_path: path });
    assert.deepEqual(structuredClone(await f.api.createFleetInvitation(invitation.email, f.api.getFleetAccountVersion())), { status: 'uncertain' });
    assert.equal(invitationCalls(f).length, 1); assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
  }
  for (const row of [{ ...createdInvitation, email: 'other@example.com' }, { ...createdInvitation, expires_at: 'invalid' },
    { ...createdInvitation, id: 'invalid' }, { ...createdInvitation, accept_path: null }]) {
    const f = fixture(); f.respond = () => success(row);
    assert.equal((await f.api.createFleetInvitation(invitation.email, f.api.getFleetAccountVersion())).status, 'uncertain');
  }
  const f = fixture(); f.respond = () => success(createdInvitation);
  assert.equal((await f.api.replaceFleetInvitation(invitationId, f.api.getFleetAccountVersion())).status, 'uncertain');
});

test('invitation failures are typed and a dispatched 401 is never automatically refreshed or retried', async () => {
  for (const [httpStatus, error, status] of [
    [401, 'unauthorized', 'expired'], [403, 'fleet_not_found', 'not_owner'], [403, 'email_not_verified', 'email_unverified'],
    [400, 'invalid_email', 'invalid_email'], [400, 'invalid_invitation_id', 'invalid_invitation'],
    [400, 'invalid_invitation', 'invalid_invitation'], [400, 'cannot_invite_self', 'cannot_invite_self'],
    [409, 'active_invitation_exists', 'active_invitation_exists'], [404, 'invitation_not_found', 'invitation_not_found'],
    [429, 'resend_too_soon', 'too_soon'], [429, 'too_many_pending_invitations', 'rate_limited'],
    [429, 'invitation_rate_limited', 'rate_limited'], [500, 'invalid_email', 'uncertain'], [403, 'other', 'uncertain'],
  ]) {
    const f = fixture(); f.respond = () => Response.json({ ok: false, error, private: 'not retained' }, { status: httpStatus });
    for (const [method, input] of [['createFleetInvitation', invitation.email], ['replaceFleetInvitation', invitationId], ['revokeFleetInvitation', invitationId]]) {
      const count = invitationCalls(f).length;
      assert.deepEqual(structuredClone(await f.api[method](input, f.api.getFleetAccountVersion())), { status });
      assert.equal(invitationCalls(f).length, count + 1);
    }
    assert.equal(f.calls.filter(call => call.url.includes('grant_type=refresh_token')).length, 0);
    assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
  }
});

test('invitation read failures distinguish email verification and preserve saved-login consent', async () => {
  for (const [httpStatus, error, status] of [[403, 'email_not_verified', 'email_unverified'],
    [403, 'fleet_not_found', 'not_owner'], [503, 'offline', 'unavailable'], [401, 'unauthorized', 'expired']]) {
    const f = fixture(); f.respond = () => Response.json({ error }, { status: httpStatus });
    assert.equal((await f.api.getFleetInvitations()).status, status);
    assert.equal(invitationCalls(f).length, httpStatus === 401 ? 2 : 1);
    assert.deepEqual(f.storage, []);
    assert.ok(f.keyWrites.every(([key]) => key === 'occulert.cloud.auth.v1'));
  }
});

test('signed-out, unreadable, simulator and stale-account invitation actions send no writes', async () => {
  for (const [options, status] of [[{ signedIn: false }, 'signed_out'], [{ locked: true }, 'unavailable'], [{ trace: true }, 'unavailable']]) {
    const f = fixture(options);
    assert.equal((await f.api.getFleetInvitations()).status, status);
    for (const [method, input] of [['createFleetInvitation', invitation.email], ['replaceFleetInvitation', invitationId], ['revokeFleetInvitation', invitationId]]) {
      assert.equal((await f.api[method](input, f.api.getFleetAccountVersion())).status, status);
    }
    assert.equal(invitationCalls(f).length, 0); assert.deepEqual(f.storage, []);
  }
  const f = fixture(); const before = f.api.getFleetAccountVersion();
  assert.equal((await f.api.signInToCloud('other@example.com', 'fixture')).ok, true);
  for (const stale of [before, NaN, undefined, -1]) {
    assert.equal((await f.api.createFleetInvitation(invitation.email, stale)).status, 'account_changed');
  }
  assert.equal(invitationCalls(f).length, 0);
});

test('account replacement or logout during pre-dispatch refresh prevents invitation writes', async () => {
  for (const action of ['switch', 'same-account', 'logout']) {
    const f = fixture({ expiresAt: 1 }); const started = Promise.withResolvers(), refreshed = Promise.withResolvers();
    f.refreshRespond = () => { started.resolve(); return refreshed.promise; };
    f.respond = () => success(createdInvitation);
    const result = f.api.createFleetInvitation(invitation.email, f.api.getFleetAccountVersion());
    await started.promise;
    if (action === 'logout') await f.api.signOutOfCloud();
    else {
      if (action === 'same-account') f.passwordUser = { id: 'owner', email: 'owner@example.com' };
      assert.equal((await f.api.signInToCloud(f.passwordUser.email, 'fixture')).ok, true);
    }
    refreshed.resolve(Response.json({ access_token: 'old-refresh', refresh_token: 'old-refresh-token',
      user: { id: 'owner', email: 'owner@example.com' }, expires_in: 3600 }));
    assert.deepEqual(structuredClone(await result), { status: 'account_changed' });
    assert.equal(invitationCalls(f).length, 0);
  }
});

test('same-account token refresh permits one invitation write without changing sharing or fleet epoch', async () => {
  const f = fixture({ expiresAt: 1 }); f.respond = () => success(createdInvitation);
  const version = f.api.getFleetAccountVersion();
  assert.equal((await f.api.createFleetInvitation(invitation.email, version)).status, 'owner');
  assert.equal(f.api.getFleetAccountVersion(), version);
  assert.equal(invitationCalls(f).length, 1);
  assert.equal(invitationCalls(f)[0].init.headers.Authorization, 'Bearer second');
  assert.equal(f.calls.filter(call => call.url.includes('grant_type=refresh_token')).length, 1);
  assert.deepEqual(f.storage, []);
  assert.equal(f.keyWrites.length, 1);
  assert.equal(f.keyWrites[0][0], 'occulert.cloud.auth.v1');
  for (const refreshStatus of [401, 503]) {
    const unavailable = fixture({ expiresAt: 1, refreshStatus });
    assert.equal((await unavailable.api.createFleetInvitation(invitation.email, unavailable.api.getFleetAccountVersion())).status,
      refreshStatus === 401 ? 'expired' : 'unavailable');
    assert.equal(invitationCalls(unavailable).length, 0); assert.deepEqual(unavailable.storage, []); assert.deepEqual(unavailable.keyWrites, []);
  }
});

test('an invitation response from a replaced account is discarded for every operation', async () => {
  for (const method of ['getFleetInvitations', 'createFleetInvitation', 'replaceFleetInvitation', 'revokeFleetInvitation']) {
    for (const action of ['switch', 'logout']) {
      const f = fixture(); const started = Promise.withResolvers(), response = Promise.withResolvers();
      f.respond = () => { started.resolve(); return response.promise; };
      const input = method === 'createFleetInvitation' ? invitation.email : invitationId;
      const result = f.api[method](input, f.api.getFleetAccountVersion());
      await started.promise;
      if (action === 'switch') assert.equal((await f.api.signInToCloud('other@example.com', 'fixture')).ok, true);
      else await f.api.signOutOfCloud();
      response.resolve(method === 'getFleetInvitations' ? Response.json({ ok: true, fleet, invitations: [invitation] })
        : method === 'revokeFleetInvitation' ? Response.json({ ok: true, invitation: { ...invitation, revoked_at: '2026-12-10T12:10:00Z' } })
          : success(createdInvitation));
      assert.deepEqual(structuredClone(await result), { status: 'account_changed' });
      assert.equal(invitationCalls(f).length, 1);
    }
  }
});

test('transport failures and malformed receipts after dispatch remain uncertain and are never replayed', async () => {
  for (const mode of ['network', 'timeout', 'server', 'malformed', 'bad-success', 'bad-revoke']) {
    const f = fixture(); const started = Promise.withResolvers(), response = Promise.withResolvers();
    f.respond = () => {
      started.resolve();
      if (mode === 'network') throw Error('offline');
      if (mode === 'timeout') return response.promise;
      if (mode === 'server') return Response.json({ error: 'supabase_error' }, { status: 503 });
      if (mode === 'malformed') return new Response('not-json', { status: 201 });
      if (mode === 'bad-success') return Response.json({ ok: false, invitation: createdInvitation }, { status: 201 });
      return Response.json({ ok: true, invitation });
    };
    const result = mode === 'bad-revoke' ? f.api.revokeFleetInvitation(invitationId, f.api.getFleetAccountVersion())
      : f.api.createFleetInvitation(invitation.email, f.api.getFleetAccountVersion());
    await started.promise;
    if (mode === 'timeout') {
      for (const { delay, fn } of f.timers.values()) { assert.equal(delay, 8000); fn(); }
    }
    assert.deepEqual(structuredClone(await result), { status: 'uncertain' });
    response.resolve(success(createdInvitation));
    assert.equal(invitationCalls(f).length, 1); assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
  }
});

const operationIds = {
  fleet: '00000001-1234-4123-8123-123456789abc', driver: '00000002-1234-4123-8123-123456789abc',
  truck: '00000003-1234-4123-8123-123456789abc', checkin: '00000004-1234-4123-8123-123456789abc',
  trip: '00000005-1234-4123-8123-123456789abc', fuel: '00000006-1234-4123-8123-123456789abc',
  request: '00000007-1234-4123-8123-123456789abc', other: '00000008-1234-4123-8123-123456789abc',
  replacement: '00000009-1234-4123-8123-123456789abc', handoff: '0000000a-1234-4123-8123-123456789abc',
};
const operationTime = '2026-12-11T05:00:00Z';
function operationsSnapshot(mode = 'manager') {
  return {
    version: 1, as_of: operationTime, fleet: { id: operationIds.fleet, company_name: 'Synthetic fleet' },
    viewer: { role: mode, driver_id: mode === 'driver' ? operationIds.driver : null },
    trucks: [{ id: operationIds.truck, unit_number: 'Unit 1', description: '', active: true, created_at: operationTime }],
    drivers: [{ id: operationIds.driver, name: 'Synthetic driver', active: true }],
    checkins: [{ id: operationIds.checkin, driver_id: operationIds.driver, checked_in_at: operationTime,
      availability: 'available', location_sharing: true, location_revision: 0,
      location: { latitude: 37, longitude: -122, accuracy_m: 5, observed_at: operationTime } }],
    active_trips: [{ id: operationIds.trip, truck_id: operationIds.truck, driver_id: operationIds.driver, driver_name: 'Synthetic driver',
      origin: 'Depot', destination: 'Warehouse', started_at: operationTime, ended_at: null, status: 'active',
      odometer_start: 0, odometer_end: null, start_notes: '', end_notes: '' }],
    recent_trips: [],
    fuel_entries: [{ id: operationIds.fuel, truck_id: operationIds.truck, trip_id: operationIds.trip,
      driver_id: operationIds.driver, recorded_at: operationTime, quantity: null, unit: 'gallons', total_cost: null,
      currency: 'USD', odometer: 0, notes: 'Fuel added' }],
    limits: { recent_trips: 100, fuel_entries: 100 },
  };
}
const operationCalls = f => f.calls.filter(call => call.url.includes('/api/fleet-operations'));
const operationCommand = (action = 'check_in', fields = {}) => ({
  mode: action === 'register_truck' ? 'manager' : 'driver', action, request_id: operationIds.request,
  expected_fleet_id: operationIds.fleet,
  ...(!['register_truck', 'check_in'].includes(action) ? { checkin_id: operationIds.checkin } : {}),
  ...(['set_location_sharing', 'update_location'].includes(action) ? { location_revision: 0 } : {}),
  ...(action === 'check_in' ? { location_sharing: false } : {}), ...fields,
});
const operationSuccess = (command, extra = {}) => Response.json({ ok: true, result: {
  request_id: command.request_id, action: command.action, entity_id: operationIds.checkin, replayed: false, ...extra,
} });

test('manager and driver operation reads carry explicit mode and project only reviewed ephemeral fields', async () => {
  for (const mode of ['manager', 'driver']) {
    const f = fixture(), expected = operationsSnapshot(mode), payload = structuredClone(expected);
    payload.private = 'not retained';
    payload.fleet.owner_user_id = 'not retained';
    payload.drivers[0].phone = 'not retained';
    payload.active_trips[0].coordinates = [1, 2];
    payload.fuel_entries[0].media = 'not retained';
    payload.checkins[0].location.raw_motion = 'not retained';
    f.respond = () => Response.json({ ok: true, operations: payload });
    assert.deepEqual(structuredClone(await f.api.getFleetOperations(mode)), { status: 'ready', data: expected });
    const [{ url, init }] = operationCalls(f);
    assert.equal(url, 'https://www.occulert.com/api/fleet-operations?mode=' + mode);
    assert.equal(init.method, 'GET'); assert.equal(init.cache, 'no-store'); assert.equal(init.body, undefined);
    assert.deepEqual({ ...init.headers }, { Accept: 'application/json', Authorization: 'Bearer first' });
    assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
  }
});

test('operation snapshots redact opted-out or stale points and reject wrong-context, malformed or excessive records', async () => {
  for (const edit of [
    row => { row.checkins[0].location_sharing = false; },
    row => { row.checkins[0].location.observed_at = '2026-12-11T04:44:59Z'; },
    row => { row.checkins[0].location.observed_at = '2026-12-11T05:01:01Z'; },
  ]) {
    const f = fixture(), row = operationsSnapshot(); edit(row);
    f.respond = () => Response.json({ ok: true, operations: row });
    const result = await f.api.getFleetOperations('manager');
    assert.equal(result.status, 'ready'); assert.equal(result.data.checkins[0].location, null);
    assert.deepEqual(f.storage, []);
  }
  for (const edit of [
    row => { row.viewer.role = 'manager'; }, row => { row.viewer.driver_id = operationIds.other; },
    row => { row.drivers[0].id = operationIds.other; }, row => { row.checkins[0].driver_id = operationIds.other; },
    row => { row.fuel_entries[0].driver_id = operationIds.other; }, row => { row.checkins[0].location.latitude = 91; },
    row => { row.checkins[0].location.accuracy_m = 10001; }, row => { row.checkins[0].location.observed_at = 'today'; },
    row => { row.checkins[0].location_revision = -1; }, row => { row.checkins[0].location_revision = undefined; },
    row => { row.checkins[0].location_revision = 2_147_483_648; },
    row => { row.trucks.push(row.trucks[0]); }, row => { row.drivers = Array.from({ length: 201 }, () => row.drivers[0]); },
    row => { row.recent_trips = Array.from({ length: 101 }, () => row.active_trips[0]); },
    row => { row.limits.fuel_entries = 101; }, row => { row.active_trips[0].ended_at = operationTime; },
    row => { row.active_trips[0].truck_id = operationIds.other; }, row => { row.fuel_entries[0].quantity = 0; },
  ]) {
    const f = fixture(), row = operationsSnapshot('driver'); edit(row);
    f.respond = () => Response.json({ ok: true, operations: row });
    assert.deepEqual(structuredClone(await f.api.getFleetOperations('driver')), { status: 'unavailable' });
  }
});

test('pickups are private shift details, independent of recent trip history', () => {
  const pickup = { trip_id: operationIds.trip, destination: 'Warehouse', requested_at: operationTime, acknowledged_at: null };
  const view = operationsSnapshot('driver');
  view.active_trips = [];
  Object.assign(view.checkins[0], { availability: 'break', pickup: { ...pickup, reason: 'private', latitude: 45 } });
  assert.deepEqual(fleetOperationsFrom(view, 'driver').checkins[0].pickup, pickup);
  for (const edit of [{ trip_id: null }, { destination: '  ' }, { requested_at: 'yesterday' },
    { acknowledged_at: '2026-12-11T04:00:00Z' }, { requested_at: '2026-12-11T04:00:00Z' }]) {
    view.checkins[0].pickup = { ...pickup, ...edit };
    assert.throws(() => fleetOperationsFrom(view, 'driver'));
  }
  view.checkins[0].pickup = pickup;
  view.checkins[0].availability = 'available';
  assert.throws(() => fleetOperationsFrom(view, 'driver'));
});

test('pickup commands bind manager or driver, check-in, and the delivered trip through the receipt', async () => {
  const trip_id = operationIds.trip;
  for (const command of [operationCommand('end_trip', { trip_id, needs_pickup: true }),
    operationCommand('acknowledge_pickup', { mode: 'manager', trip_id }),
    operationCommand('confirm_pickup', { trip_id }), operationCommand('cancel_pickup', { trip_id })]) {
    const f = fixture();
    f.respond = () => operationSuccess(command, { entity_id: trip_id });
    assert.equal((await f.api.writeFleetOperation(command, f.api.getFleetAccountVersion())).status, 'ready');
    assert.deepEqual(JSON.parse(operationCalls(f)[0].init.body), command);
    assert.throws(() => fleetOperationCommandFrom({ ...command, mode: command.mode === 'manager' ? 'driver' : 'manager' }));
    assert.throws(() => fleetOperationCommandFrom({ ...command, latitude: 37 }));
    assert.throws(() => fleetOperationCommandFrom({ ...command, checkin_id: undefined }));
    assert.throws(() => fleetOperationReceiptFrom({ request_id: command.request_id, action: command.action,
      entity_id: operationIds.other, replayed: true }, command));
  }
  assert.throws(() => fleetOperationCommandFrom(operationCommand('end_trip', { trip_id, needs_pickup: 'yes' })));
});

test('relief belongs only to the matching check-in and active trip, with no reason or tracking fields', async () => {
  const earlier = '2026-12-11T04:59:00Z', later = '2026-12-11T05:01:00Z';
  const relief = { trip_id: operationIds.trip, requested_at: operationTime, acknowledged_at: null };
  for (const mode of ['driver', 'manager']) {
    const f = fixture(), board = operationsSnapshot(mode);
    const shift = board.checkins[0];
    assert.deepEqual(fleetOperationsFrom(board, mode), board, 'legacy server has no relief fields');
    Object.assign(shift, { availability: 'on_trip', relief_revision: 0, relief: null });
    assert.deepEqual(fleetOperationsFrom(board, mode), board);
    Object.assign(shift, { availability: 'break', relief_revision: 1, relief });
    for (const acknowledged_at of [null, operationTime]) {
      const expected = structuredClone(board);
      expected.checkins[0].relief.acknowledged_at = acknowledged_at;
      const payload = structuredClone(expected);
      Object.assign(payload.checkins[0].relief, { reason: 'private', latitude: 37, notes: 'private', parked_confirmed: true });
      payload.active_trips[0].relief = relief;
      f.respond = () => Response.json({ ok: true, operations: payload });
      assert.deepEqual(structuredClone(await f.api.getFleetOperations(mode)), { status: 'ready', data: expected });
    }
    for (const edit of [
      row => { delete row.relief_revision; }, row => { delete row.relief; },
      row => { row.relief_revision = -1; }, row => { row.relief_revision = 1.5; },
      row => { row.availability = 'available'; }, row => { row.availability = 'on_trip'; },
      row => { row.pickup = { ...relief, destination: 'Warehouse' }; },
      row => { row.relief.trip_id = operationIds.other; }, row => { row.relief.requested_at = earlier; },
      row => { row.relief.requested_at = later; }, row => { row.relief.acknowledged_at = 'today'; },
      row => { row.relief.acknowledged_at = earlier; }, row => { row.relief.acknowledged_at = later; },
      (row, data) => { data.active_trips = []; },
      (row, data) => { data.active_trips[0].driver_id = operationIds.other; },
      (row, data) => { data.active_trips[0].started_at = earlier; },
      (row, data) => { data.active_trips[0].started_at = later; },
    ]) {
      const payload = structuredClone(board);
      edit(payload.checkins[0], payload);
      f.respond = () => Response.json({ ok: true, operations: payload });
      assert.equal((await f.api.getFleetOperations(mode)).status, 'unavailable', String(edit));
    }
    assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
  }
});

test('relief writes require explicit parked confirmation to open and bind role, shift, revision and trip receipts', async () => {
  const trip_id = operationIds.trip;
  for (const command of [
    operationCommand('request_relief', { trip_id, relief_revision: 0, parked_confirmed: true }),
    operationCommand('acknowledge_relief', { mode: 'manager', trip_id, relief_revision: 1 }),
    operationCommand('close_relief', { trip_id, relief_revision: 1 }),
  ]) {
    const f = fixture(), write = value => f.api.writeFleetOperation(value, f.api.getFleetAccountVersion());
    for (const invalid of [
      { mode: command.mode === 'manager' ? 'driver' : 'manager' }, { checkin_id: undefined }, { trip_id: undefined },
      { reason: 'private' }, { latitude: 37 }, { notes: 'private' }, { driver_id: operationIds.other },
      ...[undefined, null, -1, 1.5, '1', 2_147_483_648].map(relief_revision => ({ relief_revision })),
      ...(command.action === 'request_relief' ? [undefined, false, 1, 'true'] : [true]).map(parked_confirmed => ({ parked_confirmed })),
    ]) {
      assert.deepEqual(structuredClone(await write({ ...command, ...invalid })), { status: 'rejected', reason: 'invalid_request' });
    }
    assert.equal(f.calls.length, 0);
    f.respond = () => operationSuccess(command, { entity_id: trip_id, replayed: true });
    assert.deepEqual(structuredClone(await write(command)), { status: 'ready', data: {
      request_id: command.request_id, action: command.action, entity_id: trip_id, replayed: true,
    } });
    assert.deepEqual(JSON.parse(operationCalls(f)[0].init.body), command);
    f.respond = () => operationSuccess(command, { entity_id: operationIds.other });
    assert.equal((await write(command)).status, 'uncertain');
    assert.equal(operationCalls(f).length, 2, 'no automatic retry for a mismatched receipt');
    assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
  }
});

function handoffSnapshot(role) {
  const ids = operationIds;
  const data = operationsSnapshot(role === 'manager' ? 'manager' : 'driver');
  const from = data.checkins[0];
  Object.assign(from, { availability: 'break', relief_revision: 2,
    relief: { trip_id: ids.trip, requested_at: operationTime, acknowledged_at: operationTime } });
  const to = { id: ids.replacement, driver_id: ids.other, checked_in_at: operationTime, availability: 'available',
    location_sharing: false, location_revision: 0, location: null, relief_revision: 0, relief: null };
  if (role === 'replacement') {
    data.viewer.driver_id = ids.other;
    data.checkins = []; data.drivers = []; data.fuel_entries = [];
  }
  if (role !== 'original') {
    data.drivers.push({ id: ids.other, name: 'Replacement', active: true });
    data.checkins.push(to);
  }
  data.handoffs = [{ id: ids.handoff, trip_id: ids.trip, truck_id: ids.truck, from_driver_id: ids.driver,
    to_driver_id: ids.other, from_name: 'Original', to_name: 'Replacement', assigned_at: operationTime,
    accepted_at: null, completed_at: null }];
  return data;
}

test('handoffs are limited to the manager and the two participants, without exposing the other shift or extra fields', async () => {
  for (const role of ['manager', 'original', 'replacement']) {
    const f = fixture(), expected = handoffSnapshot(role), mode = expected.viewer.role;
    for (const accepted_at of [null, operationTime]) {
      expected.handoffs[0].accepted_at = accepted_at;
      const data = structuredClone(expected);
      Object.assign(data.handoffs[0], { latitude: 37, checkin_id: operationIds.checkin, reason: 'private', parked_confirmed: true });
      f.respond = () => Response.json({ ok: true, operations: data });
      assert.deepEqual(structuredClone(await f.api.getFleetOperations(mode)), { status: 'ready', data: expected });
    }
    expected.checkins = []; expected.active_trips = [];
    expected.handoffs[0].completed_at = operationTime;
    expected.drivers = [];
    assert.deepEqual(fleetOperationsFrom(expected, mode), expected, 'completion survives checkout and the visible trip window');
    if (role !== 'manager') {
      expected.handoffs[0][role === 'original' ? 'from_driver_id' : 'to_driver_id'] = operationIds.fuel;
      assert.throws(() => fleetOperationsFrom(expected, mode));
    }
    assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
  }
});

test('a continuing trip can predate a replacement shift but a new relief request must follow both', () => {
  const board = handoffSnapshot('original');
  board.active_trips[0].started_at = '2026-12-11T04:30:00Z';
  board.handoffs = []; // The last transfer may already be outside the history window.
  assert.deepEqual(fleetOperationsFrom(board, 'driver'), board);
  board.checkins[0].relief.requested_at = '2026-12-11T04:59:00Z';
  assert.throws(() => fleetOperationsFrom(board, 'driver'));
});

test('conflicting assignments, unacknowledged requests and inconsistent handoff histories fail closed', () => {
  const earlier = '2026-12-11T04:59:00Z', later = '2026-12-11T05:01:00Z';
  for (const edit of [
    (h, b) => { b.handoffs = null; }, (h, b) => { b.handoffs.push({ ...h, id: operationIds.request }); },
    (h, b) => { b.checkins.push({ ...b.checkins[0], id: operationIds.request }); },
    (h, b) => { b.checkins[0].relief.acknowledged_at = null; }, (h, b) => { b.checkins[1].availability = 'break'; },
    (h, b) => { b.drivers[1].active = false; }, (h, b) => { b.active_trips = []; },
    h => { h.to_driver_id = h.from_driver_id; }, h => { h.from_name = 'x'.repeat(501); },
    h => { h.trip_id = operationIds.request; }, h => { h.truck_id = operationIds.other; },
    h => { h.assigned_at = earlier; }, h => { h.assigned_at = later; }, h => { h.accepted_at = earlier; },
    h => { h.completed_at = operationTime; }, h => { h.accepted_at = operationTime; h.completed_at = earlier; },
    h => { h.accepted_at = operationTime; h.completed_at = later; },
  ]) {
    const board = handoffSnapshot('manager');
    edit(board.handoffs[0], board);
    assert.throws(() => fleetOperationsFrom(board, 'manager'), String(edit));
  }
  const board = handoffSnapshot('manager');
  board.handoffs = Array.from({ length: 50 }, (_, index) => ({ ...board.handoffs[0],
    id: index.toString(16).padStart(8, '0') + '-1234-4123-8123-123456789abc',
    accepted_at: operationTime, completed_at: operationTime }));
  assert.equal(fleetOperationsFrom(board, 'manager').handoffs.length, 50);
  board.handoffs.push({ ...board.handoffs[0], id: '000000ff-1234-4123-8123-123456789abc' });
  assert.throws(() => fleetOperationsFrom(board, 'manager'));
});

test('handoff writes require the exact role, shift, trip, request and applicable parked confirmations', async () => {
  const trip_id = operationIds.trip, handoff_id = operationIds.handoff, replacement_checkin_id = operationIds.replacement;
  for (const command of [
    operationCommand('assign_relief', { mode: 'manager', trip_id, relief_revision: 1, replacement_checkin_id }),
    operationCommand('withdraw_handoff', { mode: 'manager', trip_id, handoff_id }),
    operationCommand('accept_handoff', { checkin_id: replacement_checkin_id, trip_id, handoff_id, parked_confirmed: true }),
    operationCommand('decline_handoff', { checkin_id: replacement_checkin_id, trip_id, handoff_id }),
    operationCommand('complete_handoff', { trip_id, handoff_id, parked_confirmed: true }),
  ]) {
    const f = fixture(), write = value => f.api.writeFleetOperation(value, f.api.getFleetAccountVersion());
    for (const invalid of [
      { mode: command.mode === 'manager' ? 'driver' : 'manager' }, { checkin_id: undefined }, { trip_id: undefined },
      { reason: 'private' }, { latitude: 37 }, { to_driver_id: operationIds.other },
      ...(command.action === 'assign_relief' ? [{ relief_revision: 1.5 }, { relief_revision: undefined },
        { replacement_checkin_id: undefined }, { replacement_checkin_id: operationIds.checkin.toUpperCase() }, { handoff_id }]
        : [{ handoff_id: undefined }, { handoff_id: 'bad' }, { replacement_checkin_id }]),
      ...(command.parked_confirmed ? [false, undefined, 1, 'true'] : [true]).map(parked_confirmed => ({ parked_confirmed })),
    ]) {
      assert.deepEqual(structuredClone(await write({ ...command, ...invalid })), { status: 'rejected', reason: 'invalid_request' });
    }
    assert.equal(f.calls.length, 0);
    f.respond = () => operationSuccess(command, { entity_id: trip_id, replayed: true });
    assert.deepEqual(structuredClone(await write(command)), { status: 'ready', data: {
      request_id: command.request_id, action: command.action, entity_id: trip_id, replayed: true,
    } });
    assert.deepEqual(JSON.parse(operationCalls(f)[0].init.body), command);
    f.respond = () => operationSuccess(command, { entity_id: handoff_id });
    assert.equal((await write(command)).status, 'uncertain');
    assert.equal(operationCalls(f).length, 2);
    assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
  }
});

test('arrival on a continuing trip carries the current relief revision and requires a matching trip receipt', async () => {
  const trip_id = operationIds.trip;
  for (const relief_revision of [0, 4]) {
    const f = fixture(), write = value => f.api.writeFleetOperation(value, f.api.getFleetAccountVersion());
    const command = operationCommand('end_trip', { trip_id, relief_revision, odometer_end: 100 });
    for (const invalid of [null, undefined, -1, 0.5, '2', 2_147_483_648]) {
      assert.deepEqual(structuredClone(await write({ ...command, relief_revision: invalid })),
        { status: 'rejected', reason: 'invalid_request' });
    }
    assert.equal(f.calls.length, 0);
    f.respond = () => operationSuccess(command, { entity_id: trip_id });
    assert.equal((await write(command)).status, 'ready');
    assert.deepEqual(JSON.parse(operationCalls(f)[0].init.body), command);
    f.respond = () => operationSuccess(command, { entity_id: operationIds.other, replayed: true });
    assert.equal((await write(command)).status, 'uncertain');
    assert.equal(operationCalls(f).length, 2);
  }
});

test('every operation sends one exact action with a stable request UUID and scope preconditions', async () => {
  const commands = [
    operationCommand('register_truck', { unit_number: 'Unit 2', description: 'Box truck' }),
    operationCommand('check_in'), operationCommand('check_out'),
    operationCommand('set_availability', { availability: 'break' }), operationCommand('set_location_sharing', { enabled: false }),
    operationCommand('update_location', { latitude: 37, longitude: -122, accuracy_m: 5, observed_at: operationTime }),
    operationCommand('start_trip', { truck_id: operationIds.truck, origin: 'Depot', destination: 'Warehouse', odometer_start: 0, notes: '' }),
    operationCommand('end_trip', { trip_id: operationIds.trip, odometer_end: 12, notes: 'Returned' }),
    operationCommand('add_fuel', { truck_id: operationIds.truck, notes: 'Fuel added' }),
    operationCommand('add_fuel', { truck_id: operationIds.truck, trip_id: operationIds.trip, quantity: 10 }),
    operationCommand('add_fuel', { truck_id: operationIds.truck, trip_id: null, quantity: null, unit: 'liters', total_cost: 0, odometer: null, notes: '' }),
  ];
  for (const command of commands) {
    const entity_id = { register_truck: operationIds.truck, start_trip: operationIds.trip,
      end_trip: operationIds.trip, add_fuel: operationIds.fuel }[command.action] ?? operationIds.checkin;
    const f = fixture(); f.respond = () => operationSuccess(command, { entity_id, private: 'not retained' });
    assert.deepEqual(structuredClone(await f.api.writeFleetOperation(command, f.api.getFleetAccountVersion())), {
      status: 'ready', data: { request_id: command.request_id, action: command.action, entity_id, replayed: false },
    });
    const [{ url, init }] = operationCalls(f);
    assert.equal(url, 'https://www.occulert.com/api/fleet-operations');
    assert.equal(init.method, 'POST'); assert.deepEqual(JSON.parse(init.body), command);
    assert.deepEqual({ ...init.headers }, { Accept: 'application/json', Authorization: 'Bearer first', 'Content-Type': 'application/json' });
    assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
  }
});

test('invalid operation authority fields, scope fences and action data are rejected before dispatch', async () => {
  const invalid = [
    { ...operationCommand(), owner_id: operationIds.driver }, { ...operationCommand(), fleet_id: operationIds.fleet },
    { ...operationCommand(), latitude: 37 }, { ...operationCommand(), request_id: 'bad' },
    { ...operationCommand(), expected_fleet_id: undefined }, { ...operationCommand(), expected_fleet_id: 'bad' },
    { ...operationCommand(), location_sharing: 'yes' }, { ...operationCommand(), mode: 'manager' },
    operationCommand('register_truck', { unit_number: '' }), operationCommand('register_truck', { unit_number: 'a'.repeat(41) }),
    operationCommand('set_availability', { availability: 'on_trip' }),
    { ...operationCommand('check_out'), checkin_id: undefined },
    operationCommand('set_location_sharing', { enabled: false, location_revision: undefined }),
    operationCommand('set_location_sharing', { enabled: false, location_revision: 0.5 }),
    operationCommand('set_location_sharing', { enabled: false, location_revision: 2_147_483_648 }),
    operationCommand('update_location', { latitude: 91, longitude: 0, accuracy_m: 5, observed_at: operationTime }),
    operationCommand('update_location', { latitude: 0, longitude: 0, accuracy_m: null, observed_at: operationTime }),
    operationCommand('start_trip', { truck_id: operationIds.truck, origin: 'Depot', destination: ' ', notes: '' }),
    operationCommand('end_trip', { trip_id: operationIds.trip, odometer_end: -1 }),
    operationCommand('add_fuel', { truck_id: operationIds.truck, quantity: 0 }),
    operationCommand('add_fuel', { truck_id: operationIds.truck, quantity: 1, unit: 'unknown' }),
  ];
  const f = fixture();
  for (const command of invalid) assert.deepEqual(structuredClone(await f.api.writeFleetOperation(command, f.api.getFleetAccountVersion())),
    { status: 'rejected', reason: 'invalid_request' });
  assert.deepEqual(structuredClone(await f.api.getFleetOperations('manager&fleet=other')), { status: 'rejected', reason: 'invalid_mode' });
  assert.equal(f.calls.length, 0); assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
});

test('operations report disabled, account and business errors without retrying a dispatched mutation', async () => {
  for (const [httpStatus, error, expected] of [
    [501, 'operations_disabled', { status: 'disabled' }], [501, 'backend_not_configured', { status: 'unavailable' }],
    [401, 'unauthorized', { status: 'expired' }], [403, 'email_not_verified', { status: 'email_unverified' }],
    [403, 'fleet_not_found', { status: 'not_owner' }], [403, 'driver_not_in_active_fleet', { status: 'not_in_fleet' }],
    [409, 'fleet_changed', { status: 'rejected', reason: 'fleet_changed' }],
    [409, 'checkin_changed', { status: 'rejected', reason: 'checkin_changed' }],
    [409, 'location_changed', { status: 'rejected', reason: 'location_changed' }],
    [409, 'pickup_changed', { status: 'rejected', reason: 'pickup_changed' }],
    [409, 'pickup_pending', { status: 'rejected', reason: 'pickup_pending' }],
    [409, 'relief_changed', { status: 'rejected', reason: 'relief_changed' }],
    [409, 'relief_pending', { status: 'rejected', reason: 'relief_pending' }],
    [409, 'handoff_changed', { status: 'rejected', reason: 'handoff_changed' }],
    [409, 'replacement_unavailable', { status: 'rejected', reason: 'replacement_unavailable' }],
    [409, 'request_conflict', { status: 'rejected', reason: 'request_conflict' }],
    [403, 'location_sharing_off', { status: 'rejected', reason: 'location_sharing_off' }],
    [409, 'stale_location', { status: 'rejected', reason: 'stale_location' }],
    [429, 'operations_rate_limited', { status: 'rejected', reason: 'operations_rate_limited' }],
    [503, 'operations_not_ready', { status: 'rejected', reason: 'operations_not_ready' }],
    [503, 'fleet_too_large', { status: 'rejected', reason: 'fleet_too_large' }],
  ]) {
    const f = fixture(); f.respond = () => Response.json({ ok: false, error, message: 'not retained' }, { status: httpStatus });
    assert.deepEqual(structuredClone(await f.api.writeFleetOperation(operationCommand(), f.api.getFleetAccountVersion())), expected);
    assert.equal(operationCalls(f).length, 1);
    assert.equal(f.calls.filter(call => call.url.includes('grant_type=refresh_token')).length, 0);
    assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
    assert.deepEqual(structuredClone(await f.api.getFleetOperations('driver')), expected);
  }
});

test('a receipt for a different shift or arrival leaves the write uncertain without resending it', async () => {
  for (const command of [
    operationCommand('check_out'),
    operationCommand('set_availability', { availability: 'available' }),
    operationCommand('set_location_sharing', { enabled: false }),
    operationCommand('update_location', { latitude: 0, longitude: 0, accuracy_m: 5, observed_at: operationTime }),
    operationCommand('end_trip', { trip_id: operationIds.trip }),
    operationCommand('end_trip', { trip_id: operationIds.trip, needs_pickup: false }),
  ]) {
    for (const replayed of [false, true]) {
      const f = fixture();
      const entity_id = command.action === 'end_trip' ? operationIds.checkin : operationIds.other;
      f.respond = () => operationSuccess(command, { entity_id, replayed });
      assert.deepEqual(structuredClone(await f.api.writeFleetOperation(command, f.api.getFleetAccountVersion())), { status: 'uncertain' });
      assert.equal(operationCalls(f).length, 1);
    }
  }
});

test('operation receipts match the exact action/request and retain explicit replay evidence', async () => {
  for (const change of [{ request_id: operationIds.other }, { action: 'check_out' }, { entity_id: null }, { entity_id: 'bad' }, { replayed: 'yes' }]) {
    const f = fixture(), command = operationCommand();
    f.respond = () => operationSuccess(command, change);
    assert.deepEqual(structuredClone(await f.api.writeFleetOperation(command, f.api.getFleetAccountVersion())), { status: 'uncertain' });
    assert.equal(operationCalls(f).length, 1);
  }
  const f = fixture(), command = operationCommand();
  f.respond = () => operationSuccess(command, { replayed: true });
  assert.deepEqual(structuredClone(await f.api.writeFleetOperation(command, f.api.getFleetAccountVersion())), {
    status: 'ready', data: { request_id: command.request_id, action: command.action, entity_id: operationIds.checkin, replayed: true },
  });
  assert.equal(operationCalls(f).length, 1); assert.deepEqual(f.storage, []);
  assert.equal(f.api.createFleetOperationRequestId(), invitationId);
});

test('operation transport loss preserves uncertainty and never creates or resends a new request UUID', async () => {
  for (const mode of ['network', 'timeout', 'server', 'malformed']) {
    const f = fixture(), command = operationCommand(), started = Promise.withResolvers(), pending = Promise.withResolvers();
    f.respond = () => {
      started.resolve();
      if (mode === 'network') throw Error('offline');
      if (mode === 'timeout') return pending.promise;
      if (mode === 'server') return Response.json({ error: 'operations_unavailable' }, { status: 503 });
      return new Response('not-json');
    };
    const result = f.api.writeFleetOperation(command, f.api.getFleetAccountVersion());
    await started.promise;
    if (mode === 'timeout') for (const { fn } of f.timers.values()) fn();
    assert.deepEqual(structuredClone(await result), { status: 'uncertain' });
    pending.resolve(operationSuccess(command));
    assert.equal(operationCalls(f).length, 1);
    assert.equal(JSON.parse(operationCalls(f)[0].init.body).request_id, operationIds.request);
    assert.deepEqual(f.storage, []); assert.deepEqual(f.keyWrites, []);
  }
});

test('operation writes are fenced across refresh/account replacement and discard late read or write results', async () => {
  const f = fixture({ expiresAt: 1 }), refreshing = Promise.withResolvers(), refresh = Promise.withResolvers();
  f.refreshRespond = () => { refreshing.resolve(); return refresh.promise; };
  const write = f.api.writeFleetOperation(operationCommand(), f.api.getFleetAccountVersion());
  await refreshing.promise;
  assert.equal((await f.api.signInToCloud('other@example.com', 'fixture')).ok, true);
  refresh.resolve(Response.json({ access_token: 'old-refresh', refresh_token: 'old-refresh-token',
    user: { id: 'owner', email: 'owner@example.com' }, expires_in: 3600 }));
  assert.deepEqual(structuredClone(await write), { status: 'account_changed' });
  assert.equal(operationCalls(f).length, 0);
  for (const read of [true, false]) {
    const current = fixture(), start = Promise.withResolvers(), response = Promise.withResolvers();
    current.respond = () => { start.resolve(); return response.promise; };
    const result = read ? current.api.getFleetOperations('manager')
      : current.api.writeFleetOperation(operationCommand(), current.api.getFleetAccountVersion());
    await start.promise;
    await current.api.signOutOfCloud();
    response.resolve(read ? Response.json({ ok: true, operations: operationsSnapshot() }) : operationSuccess(operationCommand()));
    assert.deepEqual(structuredClone(await result), { status: 'account_changed' });
  }
});

test('dispatch scope is captured before registration and only projected fields cross the API', async () => {
  const f = fixture();
  const fleetId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const call = (command, account = 0, current = () => true) =>
    f.api.dispatchPreference(fleetId, 'sandbox', command, account, current);
  const expires_at = new Date(Date.now() + 8 * 3600000).toISOString();
  const token = 'a0'.repeat(32), valid = { action: 'enable', revision: 0, token };
  const data = { enabled: true, revision: 1, expires_at, available: true };
  f.respond = () => Response.json({ ok: true, preference: { ...data, token, phone: 'private' } });
  await call({ ...valid, token: 'not-a-device' });
  await call({ ...valid, revision: 0.5 });
  await call(valid, 1);
  let current = 0;
  await call(valid, 0, () => ++current === 1);
  assert.equal(f.calls.length, 0);
  const result = await call({ ...valid, owner: 'wrong', location: 'never', user_id: 'ignored' });
  assert.deepEqual(structuredClone(result), { status: 'ready', data });
  assert.equal(f.calls.length, 1);
  const { url, init } = f.calls[0];
  assert.equal(url, 'https://www.occulert.com/api/fleet-dispatch-push');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer first');
  assert.deepEqual(JSON.parse(init.body), { ...valid, environment: 'sandbox', expected_fleet_id: fleetId });
  assert.deepEqual([f.storage,f.keyWrites], [[],[]]);
  for (const command of [{ action: 'status', token }, { action: 'disable', revision: 1, token }]) {
    await call(command);
    assert.ok(!Object.hasOwn(JSON.parse(f.calls.at(-1).init.body), 'token'));
  }
  for (const preference of [{ ...data, revision: 0 }, { ...data, expires_at: null }, { ...data, enabled: false }, { ...data, available: 1 }]) {
    f.respond = () => Response.json({ ok: true, preference });
    assert.equal((await call(valid)).status, 'uncertain');
  }
  for (const [error, status] of [['push_changed', 'changed'], ['push_conflict', 'conflict']]) {
    f.respond = () => Response.json({ error }, { status: 409 });
    assert.equal((await call(valid)).status, status);
  }
  const count = f.calls.length;
  f.respond = () => { throw Error('connection lost'); };
  assert.equal((await call(valid)).status, 'uncertain');
  assert.equal(f.calls.length, count + 1);
  assert.deepEqual([f.storage,f.keyWrites], [[],[]]);
});

const insightFleet = '11111111-1111-4111-8111-111111111111';
const insight = { ok: true, ai_generated: true, days: 7, summary: 'Four sessions were recorded.', model: 'claude-test',
  window_start: '2026-11-01T00:00:00+00:00', window_end: '2026-11-08T00:00:00+00:00', generated_at: '2026-11-08T00:00:05.000Z' };
const verified = { 'X-Occulert-Fleet-Verified': '1' };
const requestInsight = (f, days = 7, current = () => true) =>
  f.api.requestFleetInsight(insightFleet, days, f.api.getFleetAccountVersion(), current);

test('AI reports are explicit, use one scoped request and retain only display fields', async () => {
  for (const days of [7, 30]) {
    const f = fixture();
    const start = days === 7 ? insight.window_start : '2026-10-09T00:00:00.000Z';
    f.respond = () => Response.json({ ...insight, days, window_start: start, drivers: ['private'] }, { headers: verified });
    assert.deepEqual(structuredClone(await requestInsight(f, days)), { status: 'ready', summary: insight.summary,
      model: insight.model, start, end: insight.window_end, generated: insight.generated_at });
    assert.equal(f.calls.length, 1);
    const [{ url, init }] = f.calls;
    assert.equal(url, 'https://www.occulert.com/api/fleet-insights?days=' + days);
    assert.equal(init.method, 'GET');
    assert.equal(init.body, undefined);
    assert.equal(init.cache, 'no-store');
    assert.deepEqual(structuredClone(init.headers), { Accept: 'application/json', Authorization: 'Bearer first',
      'X-Occulert-Expected-Fleet': insightFleet });
    assert.deepEqual([f.storage, f.keyWrites], [[], []]);
  }
});

test('AI errors, missing fleet verification and malformed summaries never expose server text or trigger retries', async () => {
  for (const [status, body, expected, headers = verified] of [
    [401, { error: 'unauthorized' }, 'changed'], [409, { error: 'fleet_changed' }, 'changed'],
    [403, { error: 'fleet_not_found' }, 'changed'], [403, { error: 'paid_plan_required' }, 'paid'],
    [202, { error: 'insights_pending' }, 'pending'], [501, { error: 'insights_not_configured' }, 'unavailable'],
    [200, insight, 'unavailable', {}], [200, { ...insight, days: 30 }, 'unavailable'],
    [200, { ...insight, ai_generated: false }, 'unavailable'], [200, { ...insight, summary: ' ' }, 'unavailable'],
    [200, { ...insight, summary: 'x'.repeat(1201) }, 'unavailable'], [200, { ...insight, model: null }, 'unavailable'],
    [200, { ...insight, generated_at: 'bad' }, 'unavailable'], [200, { ...insight, window_start: insight.window_end }, 'unavailable'],
  ]) {
    const f = fixture();
    f.respond = () => Response.json({ debug: 'private', ...body }, { status, headers });
    assert.deepEqual(structuredClone(await requestInsight(f)), { status: expected });
    assert.equal(f.calls.length, 1);
    assert.deepEqual([f.storage, f.keyWrites], [[], []]);
  }
  const f = fixture();
  f.respond = () => Response.json({ error: 'insights_unavailable', retry_after: insight.generated_at }, { status: 502, headers: verified });
  assert.deepEqual(structuredClone(await requestInsight(f)), { status: 'unavailable', retryAt: insight.generated_at });
});

test('AI refuses invalid input, changed accounts, inactive screens and simulator data before requesting a summary', async () => {
  for (const options of [{ signedIn: false }, { locked: true }, { trace: true }]) {
    const f = fixture(options);
    assert.notEqual((await requestInsight(f)).status, 'ready');
    assert.deepEqual(f.calls, []);
  }
  const f = fixture();
  await requestInsight(f, 14);
  await requestInsight(f, 7, () => false);
  await f.api.requestFleetInsight('wrong', 7, 0, () => true);
  await f.api.requestFleetInsight(insightFleet, 7, 1, () => true);
  assert.deepEqual(f.calls, []);
  const refreshing = fixture({ expiresAt: 0 });
  const paused = Promise.withResolvers(), release = Promise.withResolvers();
  const refresh = refreshing.refreshRespond;
  refreshing.refreshRespond = async () => { paused.resolve(); await release.promise; return refresh(); };
  let visible = true;
  const result = requestInsight(refreshing, 7, () => visible);
  await paused.promise;
  visible = false;
  release.resolve();
  assert.notEqual((await result).status, 'ready');
  assert.ok(!refreshing.calls.some(call => call.url.includes('fleet-insights')));
});

test('AI deadlines allow the 12-second server budget and discard stale or late answers', async () => {
  for (const action of ['timeout', 'account', 'hidden']) {
    const f = fixture(), started = Promise.withResolvers(), response = Promise.withResolvers();
    let visible = true;
    f.respond = () => { started.resolve(); return response.promise; };
    const result = requestInsight(f, 7, () => visible);
    await started.promise;
    if (action === 'timeout') {
      assert.equal(f.timers.size, 1);
      for (const { delay, fn } of f.timers.values()) { assert.equal(delay, 15000); fn(); }
      assert.equal(f.calls[0].init.signal.aborted, true);
    } else if (action === 'account') await f.api.signOutOfCloud();
    else visible = false;
    response.resolve(Response.json(insight, { headers: verified }));
    assert.notEqual((await result).status, 'ready');
    assert.equal(f.calls.filter(c => c.url.includes('fleet-insights')).length, 1);
  }
});
