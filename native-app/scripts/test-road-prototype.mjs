import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { completedLabRun, createLabRun } from '../lib/roadPrototype.ts';
import { NORMAL_ANALYSIS_INTERVAL_MS, REDUCED_ANALYSIS_INTERVAL_MS } from '../lib/cameraResilience.ts';

const ios = 'modules/occulert-device-condition/ios/';
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const map = {
  observationId: 'view', revision: 2, sequence: 8, state: 'available',
  forward: [{ uniqueID: 'outer', deviceType: 'outerLens', role: 'outer' }],
  backward: [{ uniqueID: 'road', deviceType: 'wide', role: 'wide' }],
};
const identity = {
  deviceId: 'logical', deviceType: 'virtual', isVirtual: true, constituentDeviceTypes: ['outerLens'],
  state: 'available', streamingType: 'outer', streamingUniqueId: 'outer', streamingDeviceType: 'outerLens',
};
const ok = {
  active: true, sequence: 8, drivers: 1, road: 'waiting', front: 'logical', rear: 'road',
  identity, thermalState: 'nominal', pressureLevel: 'fair',
};
function fixture(patch = {}, initial = map) {
  let current = initial;
  const decisions = [];
  const bridge = {
    async startCameraLab() { return true; },
    async decideCameraLab(owner, permit) { decisions.push(permit); },
    async readCameraLab(owner) { return { ...ok, owner, ...patch }; },
    async stopCameraLab() {},
  };
  const run = createLabRun(bridge, initial, () => current);
  return { run, bridge, decisions, update: value => { current = value; } };
}

test('one exact streaming lens and rear with current D1 evidence and an evaluation load decision', async () => {
  for (const [patch, expected] of [
    [{}, true], [{ pressureLevel: 'serious' }, false], [{ thermalState: 'critical' }, false],
    [{ thermalState: 'serious' }, false], [{ thermalState: undefined }, false],
    [{ pressureLevel: 'unknown' }, false], [{ front: 'unrelated' }, false],
    [{ identity: { ...identity, streamingUniqueId: 'inner' } }, false],
    [{ rear: 'wrong' }, false], [{ rear: undefined }, false],
  ]) {
    const f = fixture(patch);
    assert.ok(await f.run.start(false));
    await f.run.read();
    await f.run.read();
    assert.deepEqual(f.decisions, [expected]);
  }
  const open = fixture({}, { ...map, backward: [...map.backward, { role: 'inner', uniqueID: 'i', deviceType: 'inner' }] });
  await open.run.start(false);
  await open.run.read();
  assert.deepEqual(open.decisions, [false]);
});

test('direction change latches road off, driver snapshots keep arriving and an old response is discarded', async () => {
  const f = fixture();
  await f.run.start(false);
  await f.run.read();
  f.update({ ...map, sequence: 9 });
  assert.equal((await f.run.read()).drivers, 1);
  f.update(map);
  await f.run.read();
  assert.deepEqual(f.decisions, [true, false]);
  let deliver;
  f.bridge.readCameraLab = owner => new Promise(resolve => { deliver = () => resolve({ ...ok, owner }); });
  const late = f.run.read();
  f.run.stop();
  const next = fixture();
  await next.run.start(true);
  deliver();
  assert.equal(await late, null);
  assert.deepEqual(next.decisions, []);
  for (const patch of [{ owner: 'retired' }, { sequence: 7 }]) {
    const old = fixture(patch);
    await old.run.start(false);
    assert.equal(await old.run.read(), null);
    assert.deepEqual(old.decisions, []);
  }
});

const finished = {
  active: false, end: 'finished', road: 'planned', drivers: 12, after: 4,
  rearFrames: 8, overlapped: true, gapMs: 500, elapsedMs: 5000, withFace: 0, withBothEyes: 0,
  ageMs: 100, inferenceMs: 50,
};
test('completed camera transport requires actual overlap, timely driver samples and planned removal', () => {
  assert.equal(completedLabRun(finished), true, 'no face is a valid classifier output');
  for (const patch of [
    { active: true }, { end: 'interrupted' }, { road: 'heat' }, { after: 0 }, { drivers: 2 },
    { rearFrames: 1 }, { overlapped: false }, { overlapped: undefined }, { gapMs: 1800 },
    { gapMs: 0 }, { gapMs: NaN }, { withFace: 13 }, { withBothEyes: 1 }, { after: 0.5 },
    { elapsedMs: undefined }, { elapsedMs: 4999 }, { elapsedMs: Infinity },
    { drivers: 3, after: 1 }, { gapMs: 300 }, { ageMs: 501 }, { inferenceMs: 101 },
    { ageMs: NaN }, { inferenceMs: -1 },
  ]) assert.equal(completedLabRun({ ...finished, ...patch }), false);
  assert.match(read('components/CameraLab.tsx'), /const complete = completedLabRun\(value\)/);
});

test('camera coverage counts both boundary gaps and needs a full five seconds', () => {
  const exact = { ...finished, drivers: 9 };
  assert.equal(completedLabRun(exact), true);
  assert.equal(completedLabRun({ ...exact, elapsedMs: 5001 }), false);
  assert.equal(completedLabRun({ ...exact, drivers: 8 }), false);
});

test('a map change after rear removal still invalidates a delayed final report', async () => {
  for (const event of ['same', 'direction', 'invalidated']) {
    const f = fixture(finished);
    await f.run.start(false);
    if (event === 'direction') f.update({ ...map, revision: 3 });
    if (event === 'invalidated') await f.run.invalidateRoad();
    assert.equal(completedLabRun(await f.run.read()), event === 'same');
  }
});

test('profile isolates the development owner, production config and delivery stay unchanged', () => {
  const eas = JSON.parse(read('eas.json'));
  const name = 'road-multicam-prototype';
  const profile = eas.build[name];
  assert.equal(profile.developmentClient, true);
  assert.equal(profile.distribution, 'internal');
  assert.equal(profile.ios.buildConfiguration, 'Debug');
  assert.equal(eas.submit[name], undefined);
  const config = (env = {}) => {
    const clean = { ...process.env };
    for (const key of Object.keys(clean)) if (/^(OCCULERT_|EAS_BUILD_)/.test(key)) delete clean[key];
    return spawnSync(process.execPath, ['-e', 'console.log(JSON.stringify(require("./app.config.js")({config:require("./app.json").expo})))'],
      { cwd: new URL('../', import.meta.url), env: { ...clean, ...env }, encoding: 'utf8' });
  };
  assert.deepEqual(JSON.parse(config().stdout), JSON.parse(read('app.json')).expo);
  const lab = JSON.parse(config(profile.env).stdout);
  const push = { OCCULERT_DISPATCH_PUSH_BUILD: 'sandbox' };
  assert.equal(JSON.parse(config(push).stdout).ios.entitlements['aps-environment'], 'development');
  assert.deepEqual(JSON.parse(config({ ...profile.env, ...push }).stdout), lab);
  assert.equal(lab.ios.bundleIdentifier, 'com.occulert.app.cameralab');
  assert.equal(lab.updates.enabled, false);
  assert.equal(lab.ios.infoPlist.OcculertCameraLab, true);
  assert.equal(config({ ...profile.env, EAS_BUILD_PROFILE: 'production' }).status, 1);
  assert.equal(config({ ...profile.env, EAS_BUILD_PLATFORM: 'android' }).status, 1);
  assert.equal(JSON.parse(read('package.json')).dependencies['react-native-vision-camera'], '4.7.3');
  assert.match(read(ios + 'OcculertDeviceCondition.podspec'), /SWIFT_ACTIVE_COMPILATION_CONDITIONS\[config=Debug\]/);
  const graph = read(ios + 'OcculertCameraLab.swift');
  const lane = read(ios + 'OcculertLabOutput.swift');
  assert.equal(graph.match(/AVCaptureMultiCamSession\(\)/g)?.length, 1);
  assert.match(graph, /removeConnection\(connection\)[\s\S]*removeOutput\(lane.output\)[\s\S]*removeInput\(lane.input\)/);
  assert.match(lane, /alwaysDiscardsLateVideoFrames = true/);
  assert.match(lane, /CMSampleBufferGetImageBuffer\(frame\)[\s\S]*CMSyncConvertTime[\s\S]*run.countRear\(capture: capture, now: labNow\(\)\)/);
  assert.match(lane, /guard driver else \{ run.countRear[\s\S]*run.analyze[\s\S]*try classify\(frame\)/);
  assert.doesNotMatch(graph + lane, /AVAssetWriter|AVCaptureMovieFileOutput|URLSession|UserDefaults|FileManager/);
});

test('real Swift run and borrowed frame adapter release exactly once and preserve driver clocks', t => {
  if (spawnSync('swiftc', ['--version']).error?.code === 'ENOENT') return t.skip('Swift compiler unavailable');
  const dir = mkdtempSync(join(tmpdir(), 'occulert-road-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const binary = join(dir, 'run');
  const paths = [ios + 'OcculertRoadRun.swift', 'scripts/fixtures/camera-lab/main.swift'];
  execFileSync('swiftc', ['-D', 'OCCULERT_ROAD_PROTOTYPE', '-module-cache-path', join(dir, 'cache'),
    ...paths, '-o', binary], { timeout: 90000, cwd: new URL('../', import.meta.url) });
  execFileSync(binary, [String(NORMAL_ANALYSIS_INTERVAL_MS), String(REDUCED_ANALYSIS_INTERVAL_MS)], { timeout: 5000 });
});
