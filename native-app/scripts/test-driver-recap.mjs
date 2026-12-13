import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { weeklyCounts } from '../lib/driverRecap.ts';
import { driverRecapStrings as copy } from '../lib/strings.ts';
import { createHistoryFixture } from './lib/history-test-harness.mjs';

const now = new Date(2026, 9, 4, 12).getTime();
const scope = 'local-only';
const drive = (sessionId, durationSec, blocks, offset) => ({
  sessionId, durationSec, savedAt: new Date(now - offset).toISOString(), driverRecap: { scope, blocks },
  alertCount: blocks.reduce((sum,n) => sum + n, 0), privateNote: 'personal', avgFatigue: 32, sensitivity: 'medium',
});
const first = drive('first', 3600, [0,1,0,0,1,0], 7200000);
const second = drive('second', 1800, [1,0,0,0,0,0], 86400000);
const sessions = [first, second];
const expected = { drives: 2, monitoredMinutes: 90, longestMinutes: 60, alerts: 3, alertsPerHour: 2, alertsByBlock: [1,1,0,0,1,0] };

test('counts use actual bins, known owners and a rolling week, without adding any per-drive fields', () => {
  const invalid = [{ savedAt: new Date(now - 604800000).toISOString() }, { savedAt: new Date(now + 1).toISOString() },
    { recoveredFromInterruption: true }, { driverRecap: undefined }, { driverRecap: { ...first.driverRecap, scope: 'other' } },
    { driverRecap: { scope, blocks: [2] } }, { driverRecap: { scope, blocks: [0,1,2,-1,0,0] } },
    { alertCount: null }, { alertCount: 3 }, { durationSec: 0 }, { savedAt: 'unknown' }];
  const records = [...sessions, first, ...invalid.map((change, i) => ({ ...first, sessionId: String(i), ...change }))];
  assert.deepEqual(weeklyCounts(records, scope, now), expected);
  assert.equal(weeklyCounts(records, null, now), null);
  assert.equal(weeklyCounts([first, first], scope, now), null);
  const short = drive('tiny', 1, [0,0,0,0,0,0], 604799999);
  assert.deepEqual(weeklyCounts([first, short], scope, now), { ...expected, monitoredMinutes: 60.02,
    alerts: 2, alertsByBlock: first.driverRecap.blocks });
});

test('English recap copy contains no clearance or guarantees', () => {
  assert.doesNotMatch(JSON.stringify(copy), /safe to drive|fit to drive|ok(?:ay)? to drive|you['’]re fine|guarantee/i);
});

async function mount(t, options = {}) {
  const requests = [], listeners = new Set();
  let version = 0;
  const fixture = createHistoryFixture({ sessions: options.sessions ?? sessions, recapBridge: {
    DRIVER_RECAP_ENABLED: options.enabled ?? true,
    getDriverRecapScope: async () => options.signedOut ? null : scope,
    subscribeFleetAccount: callback => { listeners.add(callback); return () => listeners.delete(callback); },
    getFleetAccountVersion: () => version,
    requestDriverRecap: async (v, counts) => {
      requests.push([v, counts && JSON.parse(JSON.stringify(counts))]);
      if (counts) return options.write();
      return options.eligible === false ? { ok: false, status: 403 } : { ok: true, status: 200, body: { eligible: true } };
    },
  } });
  await fixture.mount();
  t.after(() => fixture.unmount());
  const buttons = () => fixture.root.queryAll(node => node.props.accessibilityLabel === copy.action);
  const switchAccount = async () => act(async () => { version++; listeners.forEach(listener => listener()); });
  return { fixture, requests, buttons, switchAccount };
}

test('History hides the action when disabled, signed out, unpaid or missing two attributable drives', async t => {
  for (const options of [{ enabled: false }, { signedOut: true }, { eligible: false }, { sessions: [first] },
    { sessions: [first, { ...second, driverRecap: undefined }] }]) {
    const { buttons, requests } = await mount(t, options);
    assert.equal(buttons().length, 0);
    assert.equal(requests.length, options.eligible === false ? 1 : 0);
  }
});

test('preflight shares no counts, a double tap posts once, and the recap stays out of storage', async t => {
  const recap = 'Three alerts. All were recorded locally. Consider a rest break.';
  const { fixture, requests, buttons, switchAccount } = await mount(t, { write: async () => ({ ok: true, status: 200, body: { recap } }) });
  assert.deepEqual(requests, [[0, undefined]]);
  assert.ok(fixture.text().includes(copy.blocks));
  const press = fixture.button(copy.action).props.onPress;
  await act(async () => { press(); press(); });
  await fixture.flush();
  assert.deepEqual(requests, [[0, undefined], [0, expected]]);
  assert.equal(buttons().length, 0);
  assert.ok(fixture.text().includes(recap));
  assert.ok(!JSON.stringify([...fixture.stored]).includes(recap));
  await switchAccount();
  assert.ok(!fixture.text().includes(recap));
});

test('501 and 429 hide the action, and a temporary failure permits retry', async t => {
  for (const status of [501, 429, 502, 504]) {
    const { fixture, buttons } = await mount(t, { write: async () => ({ ok: false, status }) });
    await fixture.invoke(fixture.button(copy.action));
    assert.equal(buttons().length, [502,504].includes(status) ? 1 : 0);
    if (status === 429) assert.ok(fixture.text().includes(copy.limited));
    if (status === 501) assert.ok(!fixture.text().includes(copy.disclosure));
  }
});

test('a late private response is discarded across logins', async t => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const { fixture, switchAccount } = await mount(t, { write: () => pending });
  await fixture.invoke(fixture.button(copy.action));
  await switchAccount();
  await act(async () => { finish({ ok: true, status: 200, body: { recap: 'Previous account.' } }); });
  assert.ok(!fixture.text().includes('Previous account.'));
});
