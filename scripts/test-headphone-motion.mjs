import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import ts from 'typescript';
import { strings } from '../native-app/lib/strings.ts';
import { readHistorySourceOwners } from './lib/history-source-owners.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

// Bind the real source to its catalog entry and pin the released English contract.
function assertCatalogCopy(source, key, expected) {
  const file = ts.createSourceFile('native-copy.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const imported = file.statements.some(node => ts.isImportDeclaration(node)
    && /(?:^|\/)strings(?:\.ts)?$/.test(node.moduleSpecifier.text)
    && !node.importClause?.isTypeOnly
    && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)
    && node.importClause.namedBindings.elements.some(item => !item.isTypeOnly && item.name.text === 'strings' && !item.propertyName));
  let bound = false;
  function visit(node) {
    if (ts.isPropertyAccessExpression(node) && node.getText(file) === `strings.${key}`) bound = true;
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.ok(imported && bound, `${key}: use the actual catalog binding`);
  assert.equal(key.split('.').reduce((value, part) => value?.[part], strings), expected, `${key}: preserve released English`);
}

test('the iOS module uses the read-only headphone motion API with bounded updates', () => {
  const swift = read('native-app/modules/occulert-headphone-motion/ios/OcculertHeadphoneMotionModule.swift');
  assert.match(swift, /CMHeadphoneMotionManager\(\)/);
  assert.match(swift, /isDeviceMotionAvailable/);
  assert.match(swift, /authorizationStatus\(\)/);
  assert.match(swift, /startDeviceMotionUpdates/);
  assert.match(swift, /stopDeviceMotionUpdates\(\)/);
  assert.match(swift, /minimumEmissionInterval = 0\.08/);
  assert.doesNotMatch(swift, /AsyncStorage|UserDefaults|FileManager|URLSession/);
});

test('the native module is Apple-only and declares the required motion purpose string', () => {
  const config = JSON.parse(read('native-app/modules/occulert-headphone-motion/expo-module.config.json'));
  const app = JSON.parse(read('native-app/app.json'));
  assert.deepEqual(config.platforms, ['apple']);
  assert.deepEqual(config.apple.modules, ['OcculertHeadphoneMotionModule']);
  assert.match(app.expo.ios.infoPlist.NSMotionUsageDescription, /local-only/);
  assert.match(app.expo.ios.infoPlist.NSMotionUsageDescription, /do not change fatigue scores or alerts/);
});

test('headphone candidates remain separate, local aggregates and never enter alert delivery', () => {
  const monitor = read('native-app/app/monitor.tsx');
  const historyOwners = readHistorySourceOwners(read);
  const history = historyOwners.screen;
  const cloud = read('native-app/lib/cloudSync.ts');
  const alerts = read('native-app/components/AlertSystem.tsx');

  assert.match(monitor, /headphoneHeadNodDetectorRef/);
  assert.match(monitor, /headphoneHeadNodObservations/);
  assert.match(monitor, /headphoneMotionSamples/);
  assert.match(monitor, /headphoneMotionStatus/);
  assert.match(monitor, /headphone motion never changes the fatigue score or alerts/);
  assertCatalogCopy(historyOwners.diagnostics, "history.diagnostics.headMotionTitle", "EXPERIMENTAL HEAD-MOTION DIAGNOSTICS");
  assertCatalogCopy(historyOwners.diagnostics, "history.diagnostics.headMotionCaution", "Saved locally as aggregate observations only and included only if you choose Send session feedback. Does not trigger alerts or change scores.");
  assertCatalogCopy(historyOwners.diagnostics, "history.diagnostics.headMotionCaution", "Saved locally as aggregate observations only and included only if you choose Send session feedback. Does not trigger alerts or change scores.");
  assert.doesNotMatch(cloud, /headphoneHeadNodObservations|headphoneMotionSamples|headphoneMotionStatus/);
  assert.doesNotMatch(alerts, /headphoneMotion|headphoneHeadNod/);
});

test('the optional adapter keeps camera monitoring available without a native module', () => {
  const adapter = read('native-app/lib/headphoneMotion.ts');
  assert.match(adapter, /requireOptionalNativeModule/);
  assert.match(adapter, /state: 'not-built'/);
  assert.match(adapter, /if \(!nativeModule\) return NOT_BUILT_STATUS/);
  assert.match(adapter, /Monitoring teardown must continue/);
});

test('optional headphone startup never delays core camera monitoring', () => {
  const monitor = read('native-app/app/monitor.tsx');
  assert.match(monitor, /const headphoneStart = startHeadphoneMotion\(\)/);
  assert.doesNotMatch(monitor, /await startHeadphoneMotion\(\)/);
  const monitoringStartIndex = monitor.indexOf('setIsRunning(true);');
  const headphoneResultIndex = monitor.indexOf('void headphoneStart.then');
  assert.ok(monitoringStartIndex >= 0);
  assert.ok(headphoneResultIndex > monitoringStartIndex);
  assert.match(monitor, /startAttempt !== startAttemptRef\.current/);
  assert.match(monitor, /if \(!monitoringActiveRef\.current\) await stopHeadphoneMotion\(\)/);
});

// Keep the production bridge intact, replacing only SDK interfaces. The mock
// retains old handlers so cancellation cannot hide a late sample or error.
test('headphone motion rejects old callbacks after stop, restart, background and teardown', t => {
  const source = read('native-app/modules/occulert-headphone-motion/ios/OcculertHeadphoneMotionModule.swift')
    .replace(/^import (CoreMotion|ExpoModulesCore|UIKit)$/gm, '');
  const fixture = String.raw`
import Foundation
typealias Payload = [String: Any]
public typealias ModuleDefinition = Void
public protocol Module {}
extension Module {
  func sendEvent(_ name: String, _ payload: Payload) {
    events.append(payload["state"] as? String ?? name)
  }
}
var events = [String]()
var calls = [String: () -> Payload]()
var background = {}, destroy = {}, destroyContext = {}
func Name(_ name: String) {}
func Events(_ names: String...) {}
func OnAppEntersBackground(_ action: @escaping () -> Void) { background = action }
func OnDestroy(_ action: @escaping () -> Void) { destroy = action }
func OnAppContextDestroys(_ action: @escaping () -> Void) { destroyContext = action }
struct Function {
  func runOnQueue(_ queue: DispatchQueue) { check(queue.label == DispatchQueue.main.label, "bridge queue") }
}
@discardableResult func AsyncFunction(_ name: String, _ action: @escaping () -> Payload) -> Function {
  calls[name] = action
  return Function()
}
class UIApplication {
  static let shared = UIApplication()
  enum State { case active, background }
  var applicationState = State.active
}
enum CMAuthorizationStatus { case authorized, denied, restricted, notDetermined }
struct Sample {
  let timestamp: Double
  let attitude = (pitch: 0.5, yaw: 0.0, roll: 0.0)
  let userAcceleration = (x: 0.0, y: 0.0, z: 0.0)
}
typealias Handler = (Sample?, Error?) -> Void
var handlers = [Handler]()
var usesMainQueue = true
final class CMHeadphoneMotionManager {
  static func authorizationStatus() -> CMAuthorizationStatus { .authorized }
  var isDeviceMotionAvailable = true
  var isDeviceMotionActive = false
  func startDeviceMotionUpdates(to queue: OperationQueue, withHandler handler: @escaping Handler) {
    usesMainQueue = usesMainQueue && queue === OperationQueue.main
    check(!isDeviceMotionActive, "new handler installed before old one stopped")
    handlers.append(handler)
    isDeviceMotionActive = true
  }
  func stopDeviceMotionUpdates() { isDeviceMotionActive = false }
}
${source}
func check(_ condition: Bool, _ reason: String) {
  if !condition { print("FAIL: " + reason); exit(1) }
}
let bridge = OcculertHeadphoneMotionModule()
bridge.definition()
let start = calls["start"]!, stop = calls["stop"]!, status = calls["getStatus"]!
let failure = NSError(domain: "headphone-fixture", code: 1)
func offMain(_ work: @escaping () -> Void) {
  let done = DispatchSemaphore(value: 0)
  DispatchQueue.global().async { work(); done.signal() }
  check(done.wait(timeout: .now() + 1) == .success, "teardown blocked on the main queue")
}
_ = start()
let old = handlers[0]
_ = stop()
_ = start()
let current = handlers[1]
events.removeAll()
old(Sample(timestamp: 100), nil)
old(nil, failure)
check(status()["isActive"] as? Bool == true, "late error stopped replacement")
check(usesMainQueue, "Core Motion delivery queue")
current(Sample(timestamp: 1), nil)
current(Sample(timestamp: 1.01), nil)
current(Sample(timestamp: 1.10), nil)
check(events == ["active", "onMotionSample", "onMotionSample"], "wrong sample owner or throttle")
current(nil, failure)
current(Sample(timestamp: 2), nil)
check(events.count == 4 && events.last == "error", "failed stream emitted a sample")
_ = start()
let pending = handlers[2]
UIApplication.shared.applicationState = .background
background()
check(start()["state"] as? String == "stopped" && handlers.count == 3, "background restart")
UIApplication.shared.applicationState = .active
_ = start()
events.removeAll()
pending(Sample(timestamp: 3), nil)
pending(nil, failure)
check(events.isEmpty && status()["isActive"] as? Bool == true, "background stream resumed")
let live = handlers[3]
_ = stop()
live(Sample(timestamp: 4), nil)
live(nil, failure)
check(events.isEmpty, "post-stop emission")
_ = start()
let finalStream = handlers[4]
events.removeAll()
offMain(background)
finalStream(Sample(timestamp: 5), nil)
check(events.isEmpty, "off-main background retained its stream")
_ = start()
let resumed = handlers[5]
RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.02))
check(status()["isActive"] as? Bool == true, "delayed stop killed a replacement stream")
events.removeAll()
offMain(destroyContext)
resumed(Sample(timestamp: 6), nil)
finalStream(Sample(timestamp: 5), nil)
destroy()
check(events.isEmpty && start()["state"] as? String == "stopped" && handlers.count == 6, "destroyed bridge restarted")
print("PASS")
`;
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'occulert-headphones-'));
  try {
    const input = path.join(dir, 'main.swift'), output = path.join(dir, 'test');
    fs.writeFileSync(input, fixture);
    // A cold Swift module cache can take more than 30 s on hosted Linux.
    // Match the motion activity fixture's preparation budget there. Keep
    // the executable's deadline and the one-second teardown check separate.
    const compileLimitMs = process.platform === 'linux' ? 90_000 : 30_000;
    const compile = spawnSync('swiftc', ['-swift-version', '5', '-module-cache-path', path.join(dir, 'cache'),
      input, '-o', output], { encoding: 'utf8', timeout: compileLimitMs });
    if (compile.error?.code === 'ENOENT' && process.platform !== 'darwin') return t.skip('Swift compiler unavailable');
    assert.equal(compile.status, 0,
      `Headphone Swift compilation (limit ${compileLimitMs} ms): ${compile.error?.message ?? compile.signal ?? ''}\n${compile.stderr ?? ''}`);
    const run = spawnSync(output, [], { encoding: 'utf8', timeout: 5_000 });
    assert.equal(run.status, 0,
      `Headphone fixture execution (limit 5000 ms): ${run.error?.message ?? run.signal ?? ''}\n${run.stdout ?? ''}${run.stderr ?? ''}`);
    assert.equal(run.stdout.trim(), 'PASS');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
