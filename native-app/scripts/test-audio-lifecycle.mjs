import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import test from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import ts from 'typescript';
import { strings, formatString, spokenAlertStrings } from '../lib/strings.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

function load(source, names, bindings) {
  const body = source.replace(/^import[\s\S]*?;\s*/gm, '').replace(/^export /gm, '');
  const exports = {};
  vm.runInNewContext(`${stripTypeScriptTypes(body, { mode: 'transform' })}\nObject.assign(exports, {${names.join(',')}});`,
    { exports, ...React, ...bindings, strings, formatString }, { timeout: 1000 });
  return exports;
}

// Run real React and Expo's installed shared-object/useAudioPlayer hooks. Only
// the native AudioPlayer/AVAudioSession bridge is substituted: its inactivity
// check follows expo-audio58's registry-wide guard, not a per-component timer.
function fixture({ seekTo = () => Promise.resolve(), beforePlay = () => {} } = {}) {
  const log = [], players = [], pendingRelease = [];
  let sessionActive = false;
  function requestRelease() {
    pendingRelease.push(() => {
      if (players.some(player => !player.released && player.playing)) return;
      sessionActive = false;
      log.push('session-inactive');
    });
  }
  class Player {
    constructor(source, _interval, keepActive) {
      Object.assign(this, { source, keepActive, playing: false, released: false });
      players.push(this);
    }
    pause() {
      assert.equal(this.released, false, 'pause must run before the SharedObject is released');
      this.playing = false;
      log.push(`pause:${this.source}`);
      if (!this.keepActive) requestRelease();
    }
    play() {
      assert.equal(this.released, false);
      beforePlay(this);
      sessionActive = true;
      this.playing = true;
      log.push(`play:${this.source}`);
    }
    listeners = new Set();
    addListener(name, callback) {
      assert.equal(name, 'playbackStatusUpdate');
      this.listeners.add(callback);
      return { remove: () => this.listeners.delete(callback) };
    }
    finish() {
      this.playing = false;
      for (const fn of this.listeners) fn({ playing: false, didJustFinish: true });
      if (!this.keepActive) requestRelease();
    }
    release() {
      this.released = true;
      this.playing = false;
      log.push(`release:${this.source}`);
      // Expo's SharedObject teardown removes/pauses without deactivating.
    }
    seekTo() { return seekTo(this); }
    setPlaybackRate(rate) { this.playbackRate = rate; }
  }
  const { useReleasingSharedObjectWithLifecycle } = load(
    read('../node_modules/expo-modules-core/src/hooks/useReleasingSharedObjectWithLifecycle.ts'),
    ['useReleasingSharedObjectWithLifecycle'], {},
  );
  const { useReleasingSharedObject } = load(
    read('../node_modules/expo-modules-core/src/hooks/useReleasingSharedObject.ts'),
    ['useReleasingSharedObject'], { useReleasingSharedObjectWithLifecycle },
  );
  const expoSource = read('../node_modules/expo-audio/src/ExpoAudio.ts');
  const start = expoSource.indexOf('export function useAudioPlayer(');
  const end = expoSource.indexOf('\n/**', start);
  assert.ok(start > 0 && end > start, 'load the installed production player hook');
  const { useAudioPlayer } = load(expoSource.slice(start, end), ['useAudioPlayer'], {
    AudioModule: { AudioPlayer: Player }, useReleasingSharedObject,
    resolveSource: source => source,
  });
  const { useAlertAudioPlayer } = load(read('../hooks/useAlertAudioPlayer.ts'),
    ['useAlertAudioPlayer'], { useAudioPlayer });
  return {
    useAlertAudioPlayer, log, players,
    get sessionActive() { return sessionActive; },
    settleNativeRelease() { pendingRelease.splice(0).forEach(finish => finish()); },
  };
}

async function mount(f, sources) {
  const handles = new Map();
  function Cue({ source }) {
    handles.set(source, f.useAlertAudioPlayer(source));
    return null;
  }
  const element = values => React.createElement(React.Fragment, null,
    ...values.map(source => React.createElement(Cue, { key: source, source })));
  const renderer = createRoot();
  await act(async () => { renderer.render(element(sources)); });
  return {
    handles,
    async update(next) { await act(async () => renderer.render(element(next))); },
    async unmount() { await act(async () => renderer.unmount()); },
  };
}

test('layout cleanup pauses all owned alert players before real Expo passive disposal', async () => {
  const f = fixture(), sources = ['balanced', 'left', 'right', 'monitoring-paused', 'parked-test'];
  const view = await mount(f, sources);
  assert.ok(f.players.every(player => player.keepActive === false));
  for (const source of sources) view.handles.get(source).player.play();
  await view.unmount();
  for (const source of sources) {
    const pausedAt = f.log.indexOf(`pause:${source}`), releasedAt = f.log.indexOf(`release:${source}`);
    assert.ok(pausedAt >= 0 && releasedAt >= 0 && pausedAt < releasedAt, source);
    assert.equal(view.handles.get(source).isCurrent(), false);
  }
  f.settleNativeRelease();
  assert.equal(f.sessionActive, false);
});

test('an old screen cleanup cannot release a newer audible cue', async () => {
  const f = fixture(), view = await mount(f, ['old']);
  view.handles.get('old').player.play();
  await view.update(['new']);
  const newest = view.handles.get('new');
  newest.player.play();
  f.settleNativeRelease();
  assert.equal(f.sessionActive, true);
  assert.equal(newest.player.playing, true);
  newest.player.finish();
  f.settleNativeRelease();
  assert.equal(f.sessionActive, false);
  await view.unmount();
});

test('overlapping directional and paused warnings retain audio only while a cue is playing', async () => {
  const f = fixture(), view = await mount(f, ['left', 'right', 'monitoring-paused']);
  const left = view.handles.get('left').player;
  const right = view.handles.get('right').player;
  const paused = view.handles.get('monitoring-paused').player;
  left.play();
  right.play();
  left.pause();
  f.settleNativeRelease();
  assert.equal(f.sessionActive, true);
  paused.play();
  right.finish();
  f.settleNativeRelease();
  assert.equal(paused.playing, true, 'background loss must not cut off its audible warning');
  paused.finish();
  f.settleNativeRelease();
  assert.equal(f.sessionActive, false);
  right.play();
  assert.equal(f.sessionActive, true, 'a later cue must reactivate after idle release');
  await view.unmount();
});

test('a pending monitoring-paused seek cannot play after unmount', async () => {
  const f = fixture(), view = await mount(f, ['monitoring-paused']);
  const { player: monitoringPausedPlayer, isCurrent: monitoringPausedPlayerIsCurrent } = view.handles.get('monitoring-paused');
  let finishSeek;
  monitoringPausedPlayer.seekTo = () => new Promise(resolve => { finishSeek = resolve; });
  const monitor = read('../app/monitor.tsx');
  const start = monitor.indexOf('  const deliverMonitoringPausedCue =');
  const end = monitor.indexOf('\n  const recordAlertTiming', start);
  assert.ok(start > 0 && end > start);
  const { deliverCueIfCurrent } = load(read('../lib/alertDelivery.ts'),
    ['deliverCueIfCurrent'], {});
  let deliver;
  function Callback() {
    const loaded = load(monitor.slice(start, end), ['deliverMonitoringPausedCue'], {
      currentAlertPreferences: () => ({ audioEnabled: true, hapticEnabled: false }),
      monitoringPausedPlayer, monitoringPausedPlayerIsCurrent, deliverCueIfCurrent,
    });
    deliver = loaded.deliverMonitoringPausedCue;
    return null;
  }
  const callbackView = createRoot();
  await act(async () => { callbackView.render(React.createElement(Callback)); });
  deliver();
  assert.equal(typeof finishSeek, 'function');
  await view.unmount();
  finishSeek();
  await act(async () => {});
  assert.equal(f.log.includes('play:monitoring-paused'), false);
  f.settleNativeRelease();
  assert.equal(f.sessionActive, false);
  await act(async () => callbackView.unmount());
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function mountParkedOutput(t, audio) {
  const renderer = createRoot(), changes = new Set();
  const app = {
    currentState: 'active',
    addEventListener(_event, cb) { changes.add(cb); return { remove: () => changes.delete(cb) }; },
  };
  const deps = {
    react: React,
    'react-native': { AppState: app, Platform: { OS: 'ios' }, StyleSheet: { create: value => value }, Text: 'Text', View: 'View' },
    'expo-router': { useFocusEffect: cb => React.useEffect(cb, [cb]) },
    'expo-modules-core': { requireOptionalNativeModule(name) { assert.equal(name, 'OcculertDeviceCondition'); return audio; } },
    '../constants/theme': { colors: {} },
    '../lib/deviceReadiness': await import('../lib/deviceReadiness.ts'),
    '../lib/strings.ts': { strings },
  };
  const code = ts.transpileModule(read('../components/ParkedAudioOutput.tsx'), {
    fileName: 'ParkedAudioOutput.tsx', compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, Date, setTimeout, clearTimeout, require: name => {
    assert.ok(Object.hasOwn(deps, name), name); return deps[name];
  } });
  const render = (refreshKey, testing) => act(async () => {
    renderer.render(React.createElement(exports.ParkedAudioOutput, { refreshKey, testing }));
  });
  t.after(() => act(async () => renderer.unmount()));
  await render(false, false);
  return {
    render,
    state: state => act(async () => { app.currentState = state; for (const change of changes) change(state); }),
    text: () => renderer.container.queryAll(node => node.type === 'Text').map(node => node.children.join('')),
  };
}

test('parked output discards a late Bluetooth result after disconnect or backgrounding', async t => {
  const reads = [], listeners = new Set(), copy = strings.settings.audioRoute;
  const f = await mountParkedOutput(t, {
    getAudioOutput() { const next = deferred(); reads.push(next); return next.promise; },
    addListener(name, cb) {
      assert.equal(name, 'audioRouteChanged'); listeners.add(cb); return { remove: () => listeners.delete(cb) };
    },
  });
  const changed = () => act(async () => { for (const listener of listeners) void listener(); });
  await changed();
  await act(async () => reads[1].resolve('speaker'));
  await act(async () => reads[0].resolve('bluetooth'));
  assert.ok(f.text().includes(copy.speaker));
  assert.ok(!f.text().includes(copy.bluetooth));
  await changed();
  assert.ok(!f.text().includes(copy.speaker));
  await f.state('background');
  assert.equal(listeners.size, 0);
  await f.state('active');
  assert.equal(listeners.size, 1);
  await act(async () => reads[3].resolve('car'));
  await act(async () => reads[2].resolve('bluetooth'));
  assert.ok(f.text().includes(copy.car));
  assert.ok(!f.text().includes(copy.bluetooth));
});

test('parked output expires, times out and refreshes on an audio test during a device refresh', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const pending = deferred(), copy = strings.settings.audioRoute;
  let value = 'wired';
  const f = await mountParkedOutput(t, { getAudioOutput: async () => value });
  assert.ok(f.text().includes(copy.wired));
  await act(async () => t.mock.timers.tick(30_000));
  assert.ok(f.text().includes(strings.preDrive.devices.stale.status));
  value = pending.promise;
  await f.render(true, false);
  await act(async () => t.mock.timers.tick(3_000));
  await act(async () => pending.resolve('bluetooth'));
  assert.ok(f.text().includes(strings.preDrive.devices.status.unconfirmed));
  value = 'airPlay';
  await f.render(true, true);
  assert.ok(f.text().includes(copy.airPlay));
  value = 'speaker';
  await f.render(true, false);
  assert.ok(f.text().includes(copy.speaker));
});

test('unknown route, native errors and private accessory strings never become output labels', async t => {
  let value = 'unknown';
  const f = await mountParkedOutput(t, {
    getAudioOutput() { if (value instanceof Error) throw value; return value; },
  });
  for (const [key, input] of ['unknown', 'My private headphones', '__proto__', 'detail', null, { port: 'car' }, Error('private')].entries()) {
    value = input;
    await f.render(key, false);
    assert.ok(f.text().includes(strings.preDrive.devices.status.unconfirmed));
    assert.doesNotMatch(f.text().join(' '), /private/);
  }
});

test('a build without the output probe still offers parked test guidance', async t => {
  const f = await mountParkedOutput(t, null);
  assert.ok(f.text().includes(strings.preDrive.devices.status.unconfirmed));
  assert.ok(f.text().includes(strings.settings.audioRoute.detail));
});

test('Swift output probe only reads port types and scopes route notifications to the observer',
  { skip: process.platform !== 'darwin' }, t => {
    const dir = mkdtempSync(join(tmpdir(), 'occulert-output-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const source = read('../modules/occulert-device-condition/ios/OcculertAudioRoute.swift');
    const main = join(dir, 'main.swift'), executable = join(dir, 'output-test');
    // The stand-in has no names, identifiers, inputs, volume or session mutators.
    // Exercise the actual mapping and Foundation observer lifecycle on the host.
    writeFileSync(main, source.replace('import AVFoundation', '') + `
struct AVAudioSession {
  enum Port {
    case builtInSpeaker, builtInReceiver, bluetoothA2DP, bluetoothHFP, bluetoothLE, carAudio
    case headphones, lineOut, usbAudio, HDMI, airPlay, future
  }
  struct Output { let portType: Port }
  var outputs: [Output] { Self.ports.map { Output(portType: $0) } }
  var currentRoute: Self { self }
  static var ports: [Port] = []
  static func sharedInstance() -> Self { Self() }
  static let routeChangeNotification = Notification.Name("testRouteChanged")
}
let cases: [([AVAudioSession.Port], String)] = [
  ([], "unknown"), ([.bluetoothA2DP, .builtInSpeaker], "multiple"),
  ([.builtInSpeaker], "speaker"), ([.builtInReceiver], "receiver"),
  ([.bluetoothA2DP], "bluetooth"), ([.bluetoothLE], "bluetooth"), ([.bluetoothHFP], "bluetooth"),
  ([.carAudio], "car"), ([.headphones], "wired"), ([.lineOut], "wired"),
  ([.usbAudio], "wired"), ([.HDMI], "wired"), ([.airPlay], "airPlay"), ([.future], "other")
]
for (ports, expected) in cases {
  AVAudioSession.ports = ports
  precondition(OcculertAudioRoute.current() == expected)
}
let observer = OcculertAudioRoute()
var changes = 0
func emit() { NotificationCenter.default.post(name: AVAudioSession.routeChangeNotification, object: nil) }
observer.start { changes += 1 }
observer.start { changes += 100 }
emit()
precondition(changes == 1)
observer.stop()
emit()
precondition(changes == 1)
observer.start { changes += 1 }
emit()
precondition(changes == 2)
observer.stop()
`);
    execFileSync('swiftc', ['-swift-version', '5', '-module-cache-path', join(dir, 'cache'), main, '-o', executable], { timeout: 60_000 });
    execFileSync(executable, [], { timeout: 5_000 });
  });

// Mount the actual AlertSystem TSX with its real policy, delivery, sound and
// installed Expo player hooks. Only native bridges and the clock are fixtures.
async function alertSystemFixture({
  preferences = {}, notification = () => Promise.resolve(), seekTo,
  beforePlay, voiceFlag = false, watchEnabled = false, onOutput, observe = true, metrics = {},
} = {}) {
  const f = fixture({ seekTo, beforePlay });
  const accepted = [], haptics = [], watchAlerts = [], timings = [];
  const voice = { stops: 0, calls: [] };
  let now = 20_000, timerId = 0;
  const timers = new Map();
  const timeout = (callback, delay, repeat = 0) => {
    const id = ++timerId;
    timers.set(id, { callback, at: now + delay, repeat });
    return id;
  };
  const settings = { audioEnabled: true, hapticEnabled: true,
    inEarPattern: 'balanced', alertSound: 'classic', ...preferences };
  const { deriveAlertLevel, shouldDeliverAlert, SENSOR_LOSS_GRACE_MS } = load(
    read('../lib/alertPolicy.ts'), ['deriveAlertLevel', 'shouldDeliverAlert', 'SENSOR_LOSS_GRACE_MS'], {});
  const { alertDeliveryPlan, deliverCueIfCurrent } = load(
    read('../lib/alertDelivery.ts'), ['alertDeliveryPlan', 'deliverCueIfCurrent'], {});
  const { nextAlertAudioChannel } = load(read('../lib/inEarAlerts.ts'), ['nextAlertAudioChannel'], {});
  const { configureAlertSound } = load(read('../lib/alertSound.ts'),
    ['configureAlertSound'], {});
  const thresholds = load(read('../constants/thresholds.ts'),
    ['ALERT_COOLDOWN_MS', 'CRITICAL_CLOSED_ALERT_MS', 'PERCLOS_ALERT_THRESHOLD'], {});
  class AnimatedValue { stopAnimation() {} setValue() {} }
  const bridges = {
    react: React,
    '../lib/strings.ts': { strings, formatString, spokenAlertStrings },
    'expo-speech': {
      speak(line, options) { voice.calls.push({ line, options, at: now }); },
      async stop() { voice.stops++; },
    },
    'react-native': { View: 'View', Text: 'Text', StyleSheet: { create: value => value },
      Animated: { Value: AnimatedValue, View: 'AnimatedView',
        timing: () => ({}), sequence: () => ({ start() {} }) } },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0 }) },
    'expo-haptics': {
      NotificationFeedbackType: { Error: 'critical', Warning: 'warning' },
      ImpactFeedbackStyle: { Medium: 'medium' },
      notificationAsync: level => { haptics.push({ level, at: now }); return notification(level); },
      impactAsync: level => { haptics.push({ level, at: now }); return Promise.resolve(); },
    },
    '../hooks/useAlertAudioPlayer': { useAlertAudioPlayer: f.useAlertAudioPlayer },
    '../lib/watchBridge': {
      sendAlertToWatch: event => { watchAlerts.push(event); return Promise.resolve({ accepted: true, acknowledged: true, roundTripMs: 1 }); },
      sendMonitoringStatusToWatch: () => Promise.resolve(),
    },
    '../lib/audioSession': { configureAlertAudioMode: () => Promise.resolve() },
    '../lib/watchPreferences': { getWatchAlertsEnabled: () => Promise.resolve(watchEnabled) },
    '../lib/inEarAlerts': { nextAlertAudioChannel },
    '../lib/alertPreferences': { SPOKEN_ALERT_ENABLED: voiceFlag, currentAlertPreferences: () => settings, loadAlertPreferences: () => Promise.resolve() },
    '../lib/alertSound': { configureAlertSound },
    '../constants/thresholds': thresholds,
    '../lib/alertPolicy': { deriveAlertLevel, shouldDeliverAlert, SENSOR_LOSS_GRACE_MS },
    '../lib/alertDelivery': { alertDeliveryPlan, deliverCueIfCurrent },
    '../hooks/useAccessibilityPreferences': { useAccessibilityPreferences: () => ({ reduceMotion: true }) },
    './MonitorLayout': { MonitorAlertPortal: ({ children }) => children, useMonitorAlertDock: () => false },
  };
  const module = { exports: {} };
  const code = ts.transpileModule(read('../components/AlertSystem.tsx'), {
    fileName: 'AlertSystem.tsx', compilerOptions: { module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports, Date: { now: () => now },
    setTimeout: (callback, delay) => timeout(callback, delay), clearTimeout: id => timers.delete(id),
    setInterval: (callback, delay) => timeout(callback, delay, delay), clearInterval: id => timers.delete(id),
    require: name => {
      if (name.startsWith('../assets/')) return name;
      assert.ok(Object.hasOwn(bridges, name), 'Unexpected AlertSystem dependency: ' + name);
      return bridges[name];
    },
  }, { timeout: 1_000 });
  const { AlertSystem } = module.exports;
  let props = { inline: true, metrics: { state: 'closed', perclos: 0.2,
    fatigueScore: 90, closedDurationMs: 1_500, ...metrics }, isRunning: true,
    sessionStartedAt: 1_000, sessionEndedAt: null,
    onTimingEvent: event => timings.push(event),
    ...(observe ? { onCriticalOutputAccepted: event => {
      accepted.push(JSON.parse(JSON.stringify(event)));
      onOutput?.(event);
    } } : {}),
  };
  const renderer = createRoot();
  await act(async () => { renderer.render(React.createElement(AlertSystem, props)); });
  return {
    ...f, accepted, haptics, watchAlerts, timings, voice,
    get sessionActive() { return f.sessionActive; },
    setNow(value) { now = value; },
    async update(next) {
      props = { ...props, ...next, metrics: { ...props.metrics, ...next.metrics } };
      await act(async () => renderer.render(React.createElement(AlertSystem, props)));
    },
    async advance(to) {
      while (true) {
        const next = [...timers.entries()].filter(([, timer]) => timer.at <= to)
          .sort((left, right) => left[1].at - right[1].at || left[0] - right[0])[0];
        if (!next) break;
        const [id, timer] = next; now = timer.at;
        if (timer.repeat) timer.at += timer.repeat; else timers.delete(id);
        await act(async () => { timer.callback(); });
      }
      now = to;
    },
    async unmount() { await act(async () => renderer.unmount()); },
  };
}

test('actual critical phone outputs report successful software acceptance with one decision identity across repeats', async () => {
  const f = await alertSystemFixture();
  try {
    await f.advance(21_800);
    assert.equal(f.accepted.length, 6);
    assert.equal(new Set(f.accepted.map(event => event.decisionId)).size, 1);
    assert.ok(f.accepted[0].decisionId > 0);
    assert.ok(f.accepted.every(event => event.level === 'critical' && event.decisionAt === 20_000));
    assert.deepEqual(f.accepted.filter(event => event.channel === 'phone-haptic').map(event => event.acceptedAt), [20_000, 20_350, 20_700]);
    assert.deepEqual(f.accepted.filter(event => event.channel === 'phone-audio').map(event => event.acceptedAt), [20_000, 20_900, 21_800]);
    assert.equal(f.log.filter(item => item.startsWith('play:')).length, 3);
    assert.equal(f.haptics.length, 3);
  } finally { await f.unmount(); }
});

test('actual lower-level phone cues and Watch-only acceptance never report a critical phone output', async () => {
  for (const metrics of [{ state: 'watch' }, { state: 'closed', perclos: 0, closedDurationMs: 600 }, { state: 'noFace' }]) {
    const f = await alertSystemFixture({ metrics });
    try {
      await f.advance(23_000);
      assert.ok(f.haptics.length > 0);
      assert.equal(f.accepted.length, 0);
    } finally { await f.unmount(); }
  }
  const f = await alertSystemFixture({ preferences: { audioEnabled: false, hapticEnabled: false }, watchEnabled: true });
  try {
    assert.equal(f.watchAlerts.length, 1);
    assert.equal(f.accepted.length, 0);
    assert.equal(f.haptics.length, 0);
    assert.equal(f.log.some(item => item.startsWith('play:')), false);
  } finally { await f.unmount(); }
});

test('failed haptics, seek rejection and throwing play never report accepted output', async () => {
  for (const options of [
    { preferences: { audioEnabled: false }, notification: () => Promise.reject(new Error('native haptic rejected')) },
    { preferences: { hapticEnabled: false }, seekTo: () => Promise.reject(new Error('seek rejected')) },
    { preferences: { hapticEnabled: false }, beforePlay: () => { throw new Error('native play threw'); } },
  ]) {
    const f = await alertSystemFixture(options);
    try { await f.advance(21_800); assert.equal(f.accepted.length, 0); }
    finally { await f.unmount(); }
  }
});

test('pending critical haptic success cannot report after Stop, a new session or unmount', async () => {
  for (const boundary of ['stop', 'session', 'unmount']) {
    const pending = deferred();
    const f = await alertSystemFixture({ preferences: { audioEnabled: false }, notification: () => pending.promise });
    if (boundary === 'stop') await f.update({ isRunning: false });
    else if (boundary === 'session') await f.update({ sessionStartedAt: 2_000 });
    else await f.unmount();
    pending.resolve(); await act(async () => {});
    assert.equal(f.accepted.length, 0, boundary);
    if (boundary !== 'unmount') await f.unmount();
  }
});

test('pending critical audio seek cannot report after Stop, a new session or unmount', async () => {
  for (const boundary of ['stop', 'session', 'unmount']) {
    const pending = deferred();
    const f = await alertSystemFixture({ preferences: { hapticEnabled: false }, seekTo: () => pending.promise });
    if (boundary === 'stop') await f.update({ isRunning: false });
    else if (boundary === 'session') await f.update({ sessionStartedAt: 2_000 });
    else await f.unmount();
    pending.resolve(); await act(async () => {});
    assert.equal(f.accepted.length, 0, boundary);
    if (boundary !== 'session') assert.equal(f.log.some(item => item.startsWith('play:')), false, boundary);
    if (boundary !== 'unmount') await f.unmount();
  }
});

test('a newer actual cue decision rejects older pending haptic and audio success', async () => {
  const haptics = [], seeks = [];
  const f = await alertSystemFixture({
    notification: () => { const pending = deferred(); haptics.push(pending); return pending.promise; },
    seekTo: () => { const pending = deferred(); seeks.push(pending); return pending.promise; },
  });
  try {
    f.setNow(28_001);
    await f.update({ metrics: { perclos: 0.21 } });
    assert.equal(haptics.length, 2); assert.equal(seeks.length, 2);
    haptics[0].resolve(); seeks[0].resolve(); await act(async () => {});
    assert.equal(f.accepted.length, 0);
    haptics[1].resolve(); seeks[1].resolve(); await act(async () => {});
    assert.equal(f.accepted.length, 2);
    assert.ok(f.accepted.every(event => event.decisionAt === 28_001));
    assert.equal(new Set(f.accepted.map(event => event.decisionId)).size, 1);
    assert.equal(f.log.filter(item => item.startsWith('play:')).length, 1);
  } finally { await f.unmount(); }
});

test('an absent or throwing observer cannot change actual critical phone output sequencing', async () => {
  for (const options of [{ observe: false }, { onOutput: () => { throw new Error('observer rejected'); } }]) {
    const f = await alertSystemFixture(options);
    try {
      await f.advance(21_800);
      assert.equal(f.haptics.length, 3);
      assert.equal(f.log.filter(item => item.startsWith('play:')).length, 3);
      assert.equal(f.accepted.length, options.observe === false ? 0 : 6);
    } finally { await f.unmount(); }
  }
});

const voiceOn = { voiceFlag: true, preferences: { voiceEnabled: true } };

test('Voice is opt-in, remains local, and uses only the approved English line', async () => {
  assert.doesNotMatch(Object.values(spokenAlertStrings).join(' '), /safe to drive|fit to drive|ok(?:ay)? to drive|you['’]re fine|guarantee/i);
  assert.equal(spokenAlertStrings.line, "You're showing signs of drowsiness. Pull over safely.");
  const { createAlertPreferenceStore, VOICE_ALERT_PREFERENCE_KEY: key } = await import('../lib/alertPreferenceStore.ts');
  assert.equal(key, 'occulert-voice');
  const values = new Map();
  const storage = { getItem: async k => values.get(k) ?? null, setItem: async (k, v) => { values.set(k, v); } };
  const store = createAlertPreferenceStore(storage, true);
  assert.equal((await store.get()).voiceEnabled, false);
  await store.storage.setItem(key, 'true');
  assert.equal(store.current().voiceEnabled, true);
  assert.equal((await createAlertPreferenceStore(storage, true).get()).voiceEnabled, true);
  assert.ok(!(await createAlertPreferenceStore(storage, false).get()).voiceEnabled);
  assert.match(read('../app/settings.tsx'), /SPOKEN_ALERT_ENABLED && [\s\S]*?saveBooleanSetting\(VOICE_ALERT_PREFERENCE_KEY/);
});

test('Voice waits for actual final completion, speaks once per episode and releases the audio session', async () => {
  const f = await alertSystemFixture(voiceOn);
  try {
    const player = f.players.find(p => p.playing);
    player.finish();
    await f.advance(20_900);
    player.finish();
    await f.advance(22_500);
    assert.equal(f.voice.calls.length, 0);
    player.finish();
    player.finish();
    f.settleNativeRelease();
    assert.equal(f.voice.calls.length, 1);
    assert.equal(f.voice.calls[0].line, spokenAlertStrings.line);
    assert.equal(f.voice.calls[0].options.language, 'en-US');
    assert.equal(f.voice.calls[0].options.useApplicationAudioSession, false);
    assert.equal(f.sessionActive, false);
    f.setNow(28_001);
    await f.update({ metrics: { perclos: 0.24 } });
    assert.equal(f.voice.stops, 1);
    await f.advance(29_801);
    player.finish();
    assert.equal(f.voice.calls.length, 1);
    await f.update({ metrics: { state: 'open' } });
    f.setNow(36_005);
    await f.update({ metrics: { state: 'closed', perclos: 0.3 } });
    await f.advance(37_805);
    player.finish();
    assert.equal(f.voice.calls.length, 2);
    f.voice.calls[1].options.onDone();
  } finally { await f.unmount(); }
  assert.equal(f.voice.stops, 1);
});

test('Voice never runs for a noncritical level, disabled setting, muted audio or disabled build', async () => {
  for (const config of [{ ...voiceOn, voiceFlag: false }, { voiceFlag: true },
    { voiceFlag: true, preferences: { voiceEnabled: true, audioEnabled: false } },
    { ...voiceOn, metrics: { closedDurationMs: 600, perclos: 0 } },
    { ...voiceOn, metrics: { state: 'watch' } }, { ...voiceOn, metrics: { state: 'noFace' } }]) {
    const f = await alertSystemFixture(config);
    try {
      await f.advance(24_000);
      for (const player of f.players) player.finish();
      assert.equal(f.voice.calls.length, 0);
    } finally { await f.unmount(); }
    assert.equal(f.voice.stops, 0);
  }
});

test('recovery, stop and unmount cancel both armed and speaking cues, including late callbacks', async () => {
  for (const boundary of ['open', 'stop', 'unmount']) for (const started of [false, true]) {
    const f = await alertSystemFixture(voiceOn);
    await f.advance(21_800);
    const player = f.players.find(p => p.listeners.size);
    const [late] = player.listeners;
    if (started) player.finish();
    if (boundary === 'open') await f.update({ metrics: { state: 'open' } });
    else if (boundary === 'stop') await f.update({ isRunning: false });
    else await f.unmount();
    late({ didJustFinish: true, playing: false });
    assert.equal(player.listeners.size, 0);
    assert.equal(f.voice.calls.length, Number(started));
    assert.equal(f.voice.stops, Number(started));
    if (boundary !== 'unmount') await f.unmount();
  }
});
