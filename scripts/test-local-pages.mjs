import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const versions = JSON.parse(readFileSync(new URL('../asset-versions.json', import.meta.url), 'utf8'));
function harness(asset, initial = {}) {
  const storage = new Map(Object.entries(initial));
  const elements = new Map(), alerts = [], timers = new Map(), windowEvents = new Map();
  let timerId = 0;
  const element = id => {
    if (!elements.has(id)) elements.set(id, { value: '', textContent: '', innerHTML: '', hidden: true,
      style: {}, options: [], setAttribute() {}, removeAttribute() {}, addEventListener() {}, focus() {}, select() {} });
    return elements.get(id);
  };
  const localStorage = { getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
  const context = vm.createContext({ document: { getElementById: element, querySelectorAll: () => [],
    querySelector: () => element('selector') }, localStorage, alert: message => alerts.push(message),
    confirm: () => true, crypto: { randomUUID: () => 'unique-id-' + (++timerId) },
    location: { search: '' }, URLSearchParams, AbortController, Date, performance,
    setInterval() {}, setTimeout: callback => { const id = ++timerId; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id), fetch: () => { throw Error('Unexpected network request'); } });
  if (asset === 'pilot-signup-page-2.js') {
    element('plan').value = 'conversation';
    element('plan').form = { elements: { fleet: element('fleet') } };
  }
  if (asset === 'session-history-page-2.js') {
    context.window=context;
    context.navigator={};
    context.addEventListener=(name,callback)=>windowEvents.set(name,callback);
    vm.runInContext(readFileSync(new URL('../'+versions['occulert-backend.js'],import.meta.url),'utf8'),context);
    vm.runInContext(readFileSync(new URL('../'+versions['local-history.js'],import.meta.url),'utf8'),context);
  }
  vm.runInContext(readFileSync(new URL('../' + versions[asset], import.meta.url), 'utf8'), context);
  return { context, storage, elements, element, localStorage, alerts, timers, windowEvents };
}

test('a CSV result cannot restore cleared rows before another tab’s storage event arrives', async () => {
  for (const success of [false, true]) {
    const app = harness('session-history-page-2.js', {
      'occulert-session-history': JSON.stringify([{ id: 'old', name: 'Previous driver' }]),
    });
    const pending = Promise.withResolvers(), commands = [];
    app.context.navigator.clipboard = { writeText: () => pending.promise };
    app.context.document.execCommand = command => { commands.push(command); return true; };
    const copy = app.context.showCSV();
    const box = app.element('csvBox');
    assert.match(box.value, /Previous driver/);
    app.storage.delete('occulert-session-history');
    if (success) pending.resolve();
    else pending.reject(new Error('permission denied'));
    await copy;
    assert.equal(box.value, '');
    assert.equal(box.style.display, 'none');
    assert.deepEqual(app.alerts, []);
    assert.deepEqual(commands, []);
  }
});

test('a late CSV failure cannot copy or hide a newer selection', async () => {
  const app = harness('session-history-page-2.js', {
    'occulert-session-history': JSON.stringify([{ id: 'old', name: 'Previous driver' }]),
  });
  const pending = Promise.withResolvers(), commands = [];
  app.context.navigator.clipboard = { writeText: () => pending.promise };
  app.context.document.execCommand = command => { commands.push(command); return true; };
  const first = app.context.showCSV();
  app.storage.set('occulert-session-history', JSON.stringify([{ id: 'new', name: 'New driver' }]));
  app.context.navigator.clipboard.writeText = async () => {};
  await app.context.showCSV();
  pending.reject(new Error('permission denied'));
  await first;
  assert.equal(app.alerts.length, 1);
  assert.match(app.alerts[0], /^CSV copied/);
  assert.deepEqual(commands, []);
  assert.match(app.element('csvBox').value, /New driver/);
  assert.equal(app.element('csvBox').style.display, 'block');
});

test('driver profiles tolerate malformed saved values and members', () => {
  for (const value of ['"bad"', '{"length":2}', '[null,7,{"id":"bad","name":55}]']) {
    const app = harness('driver-profiles-page-2.js', { 'occulert-drivers': value });
    assert.match(app.element('drivers').innerHTML, /No drivers yet/);
  }
});

test('driver removal follows its stable identifier when another tab changes the order', () => {
  const first = { id: 'a', name: 'First' }, second = { id: 'b', name: 'Second' };
  const app = harness('driver-profiles-page-2.js', { 'occulert-drivers': JSON.stringify([first, second]) });
  app.storage.set('occulert-drivers', JSON.stringify([{ id: 'c', name: 'New' }, first, second]));
  app.context.removeDriver('b');
  assert.deepEqual(JSON.parse(app.storage.get('occulert-drivers')).map(row => row.id), ['c', 'a']);
});

test('failed profile saves keep the entered fields and explain the failure', () => {
  const app = harness('driver-profiles-page-2.js');
  app.element('name').value = 'Keep this name'; app.element('route').value = 'Keep this route';
  app.localStorage.setItem = () => { throw Error('QuotaExceededError'); };
  assert.doesNotThrow(() => app.context.addDriver());
  assert.equal(app.element('name').value, 'Keep this name');
  assert.match(app.alerts.join(' '), /could not|unable|couldn't/i);
});

test('an unreadable profile snapshot cannot overwrite existing data', () => {
  const original = JSON.stringify([{ id: 'a', name: 'Keep me' }]);
  const app = harness('driver-profiles-page-2.js', { 'occulert-drivers': original });
  app.localStorage.getItem = () => { throw Error('Storage temporarily inaccessible'); };
  app.element('name').value = 'New name';
  app.context.addDriver(); app.context.seedDrivers(); app.context.removeDriver('a');
  assert.equal(app.storage.get('occulert-drivers'), original);
  assert.equal(app.element('name').value, 'New name');
  assert.match(app.alerts.join(' '), /could not be read/);
});

test('profile mutations preserve stored rows excluded from display', () => {
  const app = harness('driver-profiles-page-2.js', { 'occulert-drivers': JSON.stringify([{ id: 'a', name: 'Keep me' }, null]) });
  app.element('name').value = 'New name'; app.context.addDriver();
  const saved = JSON.parse(app.storage.get('occulert-drivers'));
  assert.equal(saved.length, 3); assert.equal(saved[2], null);
  app.context.removeDriver('a');
  assert.equal(JSON.parse(app.storage.get('occulert-drivers'))[1], null);
});

test('profile creation remains available without randomUUID', () => {
  const app = harness('driver-profiles-page-2.js'); app.context.crypto = {};
  app.element('name').value = 'First'; app.context.addDriver();
  app.element('name').value = 'Second'; app.context.addDriver();
  const ids = JSON.parse(app.storage.get('occulert-drivers')).map(row => row.id);
  assert.equal(ids.length, 2); assert.notEqual(ids[0], ids[1]);
});

test('successful lead submission preserves fields edited while sending', async () => {
  const app = harness('pilot-signup-page-2.js');
  for (const [id, value] of Object.entries({ name: 'Tester', company: 'Test fleet', email: 'test@example.com' })) app.element(id).value = value;
  let complete;
  app.context.fetch = () => new Promise(resolve => { complete = resolve; });
  const pending = app.context.saveLead({ preventDefault() {} });
  app.element('name').value = 'Edited while sending';
  complete({ ok: true, json: async () => ({ stored: true }) }); await pending;
  assert.equal(app.element('name').value, 'Edited while sending');
  assert.equal(app.element('email').value, '');
  assert.equal(app.element('success').style.display, 'block');
  assert.equal(app.element('saveBtn').disabled, false);
  assert.equal(app.timers.size, 0);
});

test('a corrupt live record does not hide valid saved history', () => {
  const app = harness('session-history-page-2.js', { 'occulert-session-history': JSON.stringify([{ id: 'saved', name: 'Preserved', safetyScore: 80 }]), 'occulert-live-session': '{bad' });
  assert.equal(app.context.getHistory().length, 1);
  assert.match(app.element('table').innerHTML, /Preserved/);
});

test('history totals coerce valid numeric strings and omit missing safety scores from averages', () => {
  const app = harness('session-history-page-2.js', { 'occulert-session-history': JSON.stringify([
    { id: 'a', alerts: '2', headNods: '3', safetyScore: '80' }, { id: 'b', alerts: '4', headNods: '5' }]) });
  assert.equal(String(app.element('alerts').textContent), '6');
  assert.equal(String(app.element('nods').textContent), '8');
  assert.equal(String(app.element('avgScore').textContent), '80');
  assert.doesNotMatch(app.element('table').innerHTML, />SAFE</);
});

test('history CSV neutralizes spreadsheet formulas while preserving commas and quotes', () => {
  const app = harness('session-history-page-2.js', { 'occulert-session-history': JSON.stringify([
    { id: 'a', name: '=1+1', driverId: '\t=1+2' }, { id: 'b', name: 'A, "B"' }]) });
  const csv = app.context.buildCSV();
  assert.ok(csv.includes('"\'=1+1"'));
  assert.ok(csv.includes('"\'\t=1+2"'));
  assert.ok(csv.includes('"A, ""B"""'));
});

for (const stalledPart of ['headers', 'body']) test(`lead submission recovers from stalled ${stalledPart} and ignores late success`, async () => {
  const app = harness('pilot-signup-page-2.js');
  for (const [id, value] of Object.entries({ name: 'Tester', company: 'Test fleet', email: 'test@example.com' })) app.element(id).value = value;
  let finish, signal, calls = 0;
  const stalled = new Promise(resolve => { finish = resolve; });
  app.context.fetch = async (_url, options) => { calls += 1; signal = options.signal;
    return stalledPart === 'headers' ? stalled : { ok: true, json: () => stalled }; };
  const pending = app.context.saveLead({ preventDefault() {} });
  await Promise.resolve(); await Promise.resolve();
  const duplicate = app.context.saveLead({ preventDefault() {} });
  assert.equal(calls, 1, 'a pending submission must not send a duplicate');
  await duplicate;
  assert.equal(app.element('saveBtn').disabled, true);
  for (const callback of [...app.timers.values()]) callback();
  await pending;
  assert.equal(signal.aborted, true);
  assert.equal(app.element('saveBtn').disabled, false);
  assert.match(app.element('error').textContent, /could not confirm/i);
  assert.equal(app.element('name').value, 'Tester');
  finish(stalledPart === 'headers' ? { ok: true, json: async () => ({ stored: true }) } : { stored: true });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(app.element('success').style.display, 'none');
  assert.equal(app.element('name').value, 'Tester');
});


test('history missing and invalid counts stay unknown while genuine zeros remain recorded', () => {
  const app = harness('session-history-page-2.js', { 'occulert-session-history': JSON.stringify([
    {id:'valid-zero',alerts:0,headNods:'0',safetyScore:0,avgFatigue:0,maxFatigue:0,savedAt:'2026-10-03T12:00:00Z'},
    {id:'partial',alerts:2,headNods:1.2,safetyScore:101,avgFatigue:false,maxFatigue:'',savedAt:'2026-02-30T12:00:00Z',recoveredInterrupted:true},
    {id:'unknown',alerts:false,headNods:-1,confidence:'not a measurement'}
  ]) });
  assert.equal(String(app.element('alerts').textContent), '2 (partial)');
  assert.equal(String(app.element('nods').textContent), '0 (partial)');
  assert.equal(String(app.element('avgScore').textContent), '0');
  assert.match(app.element('table').innerHTML, /Partial session/);
  assert.match(app.element('table').innerHTML, /Not recorded/);
  assert.doesNotMatch(app.element('table').innerHTML, /Invalid Date/);
  const csv=app.context.buildCSV();
  assert.doesNotMatch(csv, /2026-02-30|not a measurement|false/);
  assert.equal(app.context.count(1.2),null);
  assert.equal(app.context.score(101),null);
  assert.equal(app.context.dateValue('2026-02-30T12:00:00Z'),null);
  assert.equal(app.context.dateValue('2024-02-29T12:00:00Z'),Date.parse('2024-02-29T12:00:00Z'));
});

test('history summaries do not change unknown or partial saved measurements', () => {
  const initial=[{id:'unknown',unknown:{keep:true},alerts:null,headNods:null,savedAt:'invalid'}];
  const app=harness('session-history-page-2.js',{'occulert-session-history':JSON.stringify(initial)});
  assert.equal(String(app.element('alerts').textContent),'--');
  assert.equal(String(app.element('nods').textContent),'--');
  const row=app.context.getHistory()[0];
  assert.equal(row.alerts,null);assert.equal(row.headNods,null);assert.equal(row.savedAt,'invalid');
  assert.equal(row.unknown.keep,true);
});

const cloudAuth={access_token:'test-token',refresh_token:'test-refresh',expires_at:9999999999,user:{id:'owner-a'}};
const cloudEntry={ownerId:'owner-a',sessionId:'cloud-one',localSessionId:'local-one',endedAt:'2026-10-03T12:00:00.000Z',stats:{average_fatigue:20,max_fatigue:40,safety_score:70,alert_count:1,head_nod_count:0}};
function cloudHistory(){return harness('session-history-page-2.js',{'occulert-auth':JSON.stringify(cloudAuth),'occulert-cloud-outbox':JSON.stringify([cloudEntry]),'occulert-session-history':JSON.stringify([{id:'local-one',localRecordId:'local-one',historyVersion:1,alerts:1,savedAt:'2026-10-03T12:00:00Z'}])})}
test('History reads pending outcomes without sending and retries only after deliberate permission', async () => {
  const app=cloudHistory();let calls=0;
  app.context.fetch=async(url)=>{calls++;if(url==='/api/public-config')return Response.json({ok:true,supabase:{configured:true,url:'https://example.supabase.co',anonKey:'public'}});return Response.json({ok:true,session:{id:'cloud-one',ended_at:cloudEntry.endedAt}})};
  assert.match(app.element('table').innerHTML,/Cloud summary pending/);
  await app.context.retryHistoryCloudSummaries();assert.equal(calls,0);
  app.element('historyCloudConsent').checked=true;
  await app.context.retryHistoryCloudSummaries();
  assert.equal(calls,1);
  assert.match(app.element('table').innerHTML,/Cloud summary confirmed/);
  assert.equal(JSON.parse(app.storage.get('occulert-cloud-outbox')).length,0);
});
test('history shows saved alert reviews and keeps unknown values unreviewed', () => {
  const app = harness('session-history-page-2.js', { 'occulert-session-history': JSON.stringify([
    { id: 'reviewed', name: 'Reviewed driver', savedAt: '2026-10-03T12:00:00Z', alertReview: 'missed', alertReviewNote: 'No alert after an eye closure.', alertReviewedAt: '2026-10-03T12:05:00Z' },
    { id: 'unknown', name: 'Unknown review', savedAt: '2026-10-03T13:00:00Z', alertReview: 'accurate' },
  ]) });
  assert.match(app.element('table').innerHTML, /Missed an alert/);
  assert.match(app.element('table').innerHTML, /No alert after an eye closure/);
  assert.match(app.element('table').innerHTML, /Needs review/);
  assert.doesNotMatch(app.element('table').innerHTML, /accurate/);
  const csv = app.context.buildCSV();
  assert.match(csv, /Alert Review/);
  assert.match(csv, /Missed an alert/);
  assert.doesNotMatch(csv, /accurate/);
});

test('history filters keep all-session totals and only export the shown reviews', () => {
  const app = harness('session-history-page-2.js', { 'occulert-session-history': JSON.stringify([
    { id: 'needs', name: 'Needs driver', alerts: 2, savedAt: '2026-10-03T12:00:00Z' },
    { id: 'done', name: 'Reviewed driver', alerts: 4, savedAt: '2026-10-03T13:00:00Z', alertReview: 'useful' },
  ]) });
  app.element('historyReview').value = 'needs';
  app.context.render();
  assert.equal(String(app.element('sessions').textContent), '2');
  assert.equal(String(app.element('alerts').textContent), '6');
  assert.match(app.element('table').innerHTML, /Needs driver/);
  assert.doesNotMatch(app.element('table').innerHTML, /Reviewed driver/);
  assert.match(app.element('historyFilterStatus').textContent, /1 of 2/);
  const csv = app.context.buildCSV();
  assert.match(csv, /Needs driver/);
  assert.doesNotMatch(csv, /Reviewed driver/);
});

test('saving a parked history review writes only the chosen local observation', () => {
  const initial = [{ id: 'saved', localRecordId: 'saved', historyVersion: 1, name: 'Parked driver', savedAt: '2026-10-03T12:00:00Z', unknown: { keep: true } }];
  const app = harness('session-history-page-2.js', { 'occulert-session-history': JSON.stringify(initial) });
  assert.equal(app.context.saveHistoryReview('saved', 'late', 'Alert arrived after I noticed.'), true);
  const saved = JSON.parse(app.storage.get('occulert-session-history'))[0];
  assert.equal(saved.alertReview, 'late');
  assert.equal(saved.alertReviewNote, 'Alert arrived after I noticed.');
  assert.equal(saved.unknown.keep, true);
  assert.match(app.element('table').innerHTML, /Too late/);
  assert.equal(app.context.saveHistoryReview('saved', 'accurate', 'nope'), false);
  assert.equal(JSON.parse(app.storage.get('occulert-session-history'))[0].alertReview, 'late');
});

test('History consent revocation blocks late acknowledgement and removes only this owner queue', async () => {
  const app=cloudHistory();let complete,ready;
  const started=new Promise(resolve=>{ready=resolve});
  app.context.fetch=async url=>url==='/api/public-config'?Response.json({ok:true,supabase:{configured:true,url:'https://example.supabase.co',anonKey:'public'}}):new Promise(resolve=>{complete=resolve;ready()});
  app.element('historyCloudConsent').checked=true;
  const pending=app.context.retryHistoryCloudSummaries();await started;
  const duplicate=app.context.retryHistoryCloudSummaries();await duplicate;
  app.context.cancelHistoryCloudPermission(true);
  complete(Response.json({ok:true,session:{id:'cloud-one',ended_at:cloudEntry.endedAt}}));await pending;
  assert.equal(app.context.getHistory()[0].cloudSynced,undefined);
  assert.equal(JSON.parse(app.storage.get('occulert-cloud-outbox')).length,0);
});
