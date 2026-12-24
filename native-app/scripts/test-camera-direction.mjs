import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDirectionObservation, normalizeDeviceSets, roadEligible } from '../lib/cameraDirection.ts';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const ios = 'modules/occulert-device-condition/ios/';
const device = (uniqueID, role) => ({ uniqueID, role, deviceType: role + '-type' });
const outer = device('outer-id','outer'), inner = device('inner-id','inner'), rear = device('rear-id','wide');
const ultra = device('ultra-id','ultraWide'), standard = device('selfie','wide');
const version = { observationId: 'parked', revision: 2, sequence: 4 };
const map = (forward, backward) => ({ ...version, state: 'available', forward, backward });
const folded = map([outer], [rear, ultra]);
const driver = (lens = outer) => ({
  state: 'available', deviceId: lens === standard ? lens.uniqueID : 'logical',
  isVirtual: lens !== standard, deviceType: lens === standard ? lens.deviceType : 'virtual-front',
  constituentDeviceTypes: lens === standard ? [] : [outer.deviceType, inner.deviceType],
  streamingUniqueId: lens.uniqueID, streamingDeviceType: lens.deviceType,
  streamingType: lens === standard ? 'standard' : lens.role,
});

test('folded Duo requires the exact active outer lens and chosen rear, never just a virtual ID', () => {
  assert.equal(roadEligible(folded, driver(), version), true);
  assert.equal(roadEligible(folded, driver(), version, rear.uniqueID), true);
  assert.equal(roadEligible(folded, driver(), version, 'unlisted'), false);
  for (const change of [{ streamingUniqueId: 'logical' }, { streamingDeviceType: 'different' },
    { streamingType: 'unknown' }, { streamingUniqueId: null }, { state: 'notAvailable' }]) {
    assert.equal(roadEligible(folded, { ...driver(), ...change }, version), false);
  }
});

test('unfold, turn-around and ambiguous descriptors all disable road admission', () => {
  const unfolded = map([inner], [outer, rear]);
  assert.equal(roadEligible(unfolded, driver(inner), version), false);
  for (const value of [unfolded, map([outer, rear, ultra], [inner]), map([outer, rear], []),
    map([outer], [inner, rear]), map([outer], [outer, rear]), map([], [rear]),
    map([outer], [{ ...rear, role: 'unknown' }]), { ...folded, state: 'unknown' }, null]) {
    assert.equal(roadEligible(value, driver(), version), false);
  }
});

test('single-screen iPhone requires the same forward and backward evidence', () => {
  const front = driver(standard);
  assert.equal(roadEligible(map([standard], [rear]), front, version), true);
  assert.equal(roadEligible(map([rear], [standard]), front, version), false);
  assert.equal(roadEligible(map([standard], []), front, version), false);
  assert.equal(roadEligible(map([standard], [rear]), { ...front, deviceId: 'other' }, version), false);
});

test('old sequence, replaced view, stale owner and missing current map fail closed', () => {
  for (const actual of [null, { ...version, sequence: 5 }, { ...version, revision: 3 }, { ...version, observationId: 'new' }]) {
    assert.equal(roadEligible(folded, driver(), actual), false);
  }
});

function transport() {
  const listeners = new Set(), starts = [], stops = [];
  return {
    starts, stops, listeners,
    addListener(event, fn) {
      assert.equal(event, 'cameraDirectionChanged');
      listeners.add(fn);
      return { remove: () => listeners.delete(fn) };
    },
    async startObservingCameraDirection(owner) { starts.push(owner); },
    async stopObservingCameraDirection(owner) { stops.push(owner); },
    emit(owner, data) { for (const fn of listeners) fn({ ...data, observationId: owner }); },
  };
}

test('a late callback cannot restore a prior fold, a paused map or a replaced owner', async () => {
  const bridge = transport(), seen = [];
  const first = createDirectionObservation(bridge, event => seen.push(event));
  const [owner] = bridge.starts;
  bridge.emit(owner, folded);
  const good = first.current();
  assert.equal(roadEligible(good, driver(), first.current()), true);
  bridge.emit(owner, { ...folded, sequence: 5, revision: 3, state: 'unknown', forward: [], backward: [] });
  bridge.emit(owner, folded);
  bridge.emit(owner, { ...folded, sequence: 6 }); // newer sequence, retired revision
  assert.equal(seen.length, 2);
  assert.equal(roadEligible(good, driver(), first.current()), false);
  bridge.emit(owner, { ...folded, sequence: 7, revision: 3, backward: [outer] });
  assert.equal(first.current().state, 'unknown');
  const second = createDirectionObservation(bridge, event => seen.push(event));
  assert.equal(first.current(), null);
  bridge.emit(owner, { ...folded, sequence: 8, revision: 4 });
  assert.equal(second.current(), null);
  bridge.emit(bridge.starts[1], folded);
  first.remove();
  assert.equal(second.current().state, 'available');
  second.remove();
  assert.equal(second.current(), null);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(bridge.stops.includes(owner));
  assert.equal(bridge.listeners.size, 0);
});

test('pre-27.1 unknown event, absent bridge, failed startup and malformed current update never grant access', async () => {
  for (const bridge of [null, {}, transport(), { ...transport(), async startObservingCameraDirection() { throw Error('missing'); } }]) {
    const observation = createDirectionObservation(bridge, () => {});
    await new Promise(resolve => setImmediate(resolve));
    if (bridge?.starts?.length) bridge.emit(bridge.starts[0], { ...version, state: 'unknown', forward: [], backward: [] });
    assert.equal(roadEligible(observation.current(), driver(), observation.current()), false);
    observation.remove();
  }
  const bridge = transport(), observation = createDirectionObservation(bridge, () => {});
  bridge.emit(bridge.starts[0], folded);
  bridge.emit(bridge.starts[0], { ...folded, sequence: NaN });
  assert.equal(observation.current(), null);
});

test('diagnostics preserve the actual group boundaries and discard extra fields', () => {
  const sets = normalizeDeviceSets([[outer, rear], [outer, ultra]]);
  assert.deepEqual(sets.map(group => group.map(d => d.uniqueID)), [['outer-id','rear-id'],['outer-id','ultra-id']]);
  assert.deepEqual(Object.keys(sets[0][0]), ['uniqueID', 'deviceType']);
  for (const malformed of [null, [null], [[outer, outer]], [[rear, {}]]]) assert.equal(normalizeDeviceSets(malformed), null);
  assert.deepEqual(normalizeDeviceSets([]), []);
});

test('native policy ranks wide across supported sets, binds exact constituents and confines position fallback to legacy probes', t => {
  if (spawnSync('swiftc', ['--version']).error?.code === 'ENOENT') return t.skip('Swift compiler unavailable');
  const dir = mkdtempSync(join(tmpdir(), 'occulert-pairs-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const main = join(dir, 'main.swift'), executable = join(dir, 'check');
  writeFileSync(main, read(ios + 'OcculertCameraPair.swift') + '\n' + [
    'typealias Pair = OcculertCameraPair',
    'let driver = Pair.Camera(id:"logical",type:"virtual",front:true,back:false,rank:0,constituents:["a":"outer","b":"inner"])',
    'let wide = Pair.Camera(id:"wide",type:"wide",front:false,back:true,rank:0,constituents:[:])',
    'let ultra = Pair.Camera(id:"ultra",type:"ultra",front:false,back:true,rank:2,constituents:[:])',
    'let front = Pair.Camera(id:"selfie",type:"wide",front:true,back:false,rank:0,constituents:[:])',
    'let outer = ["uniqueID":"a","deviceType":"outer","role":"outer"]',
    'let inner = ["uniqueID":"b","deviceType":"inner","role":"inner"]',
    'let w = ["uniqueID":"wide","deviceType":"wide","role":"wide"]',
    'let u = ["uniqueID":"ultra","deviceType":"ultra","role":"ultraWide"]',
    'let s = ["uniqueID":"selfie","deviceType":"wide","role":"wide"]',
    'func pick(_ f:[[String:String]],_ b:[[String:String]],_ sets:[[Pair.Camera]] = [[driver,ultra],[driver,wide]],_ legacy:Bool = false) -> String? {',
    '  Pair.select(from:sets,directions:.init(sequence:1,forward:f,backward:b),legacy:legacy)?.back',
    '}',
    'precondition(pick([outer],[u,w]) == "wide")',
    'precondition(pick([outer],[u]) == "ultra")',
    'precondition(pick([inner],[w,outer]) == nil)',
    'precondition(pick([outer,w,u],[inner]) == nil)',
    'precondition(pick([outer],[inner,w]) == nil)',
    'precondition(pick([outer],[w],[[driver,ultra],[front,wide]]) == nil)',
    'precondition(pick([s],[w],[[front,wide]]) == "wide")',
    'precondition(pick([],[]) == nil)',
    'precondition(pick([],[],[[front,wide]],true) == "wide")',
  ].join('\n'));
  execFileSync('swiftc', ['-module-cache-path', join(dir, 'cache'), main, '-o', executable], { timeout: 60000 });
  execFileSync(executable, [], { timeout: 5000 });
});

test('older SDK guard, main-actor observer and parked diagnostics remain metadata-only', () => {
  const bridge = read(ios + 'OcculertDirectionCoordinator.m');
  const guard = read(ios + 'OcculertCameraDirections.swift');
  const module = read(ios + 'OcculertDeviceConditionModule.swift');
  const before = execFileSync(process.env.CC || 'cc', ['-E','-P','-x','c','-D__IPHONE_OS_VERSION_MAX_ALLOWED=260600','-'],
    { input: bridge.replace(/^#import[^\n]*\n/gm, ''), encoding: 'utf8' });
  assert.doesNotMatch(before, /AVCaptureDeviceDirectionCoordinator|AVCaptureDeviceTypeBuiltIn/);
  for (const type of ['OuterUltraWide','InnerUltraWide','WideAngle','UltraWide','DualWide']) {
    assert.ok(bridge.includes('AVCaptureDeviceTypeBuiltIn' + type + 'Camera'));
  }
  assert.match(guard, /@MainActor private var coordinator/);
  assert.match(guard, /#available\(iOS 27\.1, \*\)/);
  assert.match(guard, /self\.revision == boundRevision/);
  assert.match(guard, /guard self.owner == owner/);
  assert.doesNotMatch(guard + bridge, /AVCaptureSession|AVCaptureDeviceInput|startRunning|requestAccess|CMSampleBuffer|DiscoverySession/);
  assert.match(module, /if #available\(iOS 27\.1, \*\) \{ return false \}/);
  assert.match(module, /directions\.snapshot\(\)\.sequence != graph.directionSequence/);
  assert.match(module, /getSupportedMultiCamDeviceSets/);
  assert.match(read('components/ParkedReadinessCard.tsx'), /<CameraDirectionDiagnostics map=\{direction\}/);
});

test('the parked capture window counts both streams and measures driver silence through the final instant', t => {
  if (spawnSync('swiftc', ['--version']).error?.code === 'ENOENT') return t.skip('Swift compiler unavailable');
  const dir = mkdtempSync(join(tmpdir(), 'occulert-frame-window-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const main = join(dir, 'main.swift'), executable = join(dir, 'check');
  writeFileSync(main, read(ios + 'OcculertFrameWindow.swift') + `
var ms: UInt64 = 100
let window = OcculertFrameWindow { ms * 1_000_000 }
window.record(driver: true)
precondition(window.finish() == nil)
window.begin()
window.record(driver: false)
ms = 500
let empty = window.finish()!
precondition(empty.frontFrames == 0 && empty.roadFrames == 1)
precondition(empty.frontMaxSilenceMs == nil && empty.frontEndSilenceMs == nil)
window.begin()
ms = 560
window.record(driver: true)
ms = 950
window.record(driver: false)
ms = 1000
let stalled = window.finish()!
precondition(stalled.frontFrames == 1 && stalled.roadFrames == 1)
precondition(stalled.frontMaxSilenceMs == 440 && stalled.frontEndSilenceMs == 440)
window.record(driver: true)
precondition(window.finish() == nil)
window.begin()
ms = 1050
window.record(driver: true)
ms = 1230
window.record(driver: true)
ms = 1240
precondition(window.elapsedMs == 240)
let middle = window.finish()!
precondition(middle.frontFrames == 2 && middle.roadFrames == 0)
precondition(middle.frontMaxSilenceMs == 180 && middle.frontEndSilenceMs == 10)
window.begin()
ms = 1500
window.record(driver: true)
let startup = window.finish()!
precondition(startup.frontMaxSilenceMs == 260 && startup.frontEndSilenceMs == 0)
`);
  execFileSync('swiftc', ['-module-cache-path', join(dir, 'cache'), main, '-o', executable], { timeout: 60000 });
  execFileSync(executable, [], { timeout: 5000 });
});
