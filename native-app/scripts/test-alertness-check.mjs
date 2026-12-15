import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import React, { act } from 'react';
import ts from 'typescript';
import * as model from '../lib/alertnessCheck.ts';
import { createAsyncMutationQueue } from '../lib/asyncMutationQueue.ts';
import { alertnessStrings as copy, formatString } from '../lib/strings.ts';

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const result = (medianMs = 200, lapses = 1, date = 1) => ({ date, medianMs, lapses, falseStarts: 0 });
const history = n => Array.from({ length: n }, () => result());

function load(file, imports, env = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(source(file), { fileName: file, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true,
  } }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports, process: { env }, require(name) {
    assert.ok(Object.hasOwn(imports, name), 'Unexpected dependency ' + name);
    return imports[name];
  } }, { filename: file, timeout: 2000 });
  return module.exports;
}

test('the experiment requires exactly 1, an iPhone build and native timing support', () => {
  for (const flag of [undefined, 'true', '0', '1']) {
    const enabled = load('lib/alertnessCheck.ts', {}, { EXPO_PUBLIC_ALERTNESS_CHECK: flag });
    for (const OS of ['ios', 'android']) for (const built of [false, true]) {
      let probes = 0;
      const available = load('lib/alertnessAvailability.ts', {
        './alertnessCheck': enabled, 'react-native': { Platform: { OS } },
        'expo-modules-core': { requireOptionalNativeModule(name) {
          probes++;
          assert.equal(name, 'OcculertAlertness');
          return built ? {} : null;
        } },
      });
      assert.equal(available.alertnessAvailable, flag === '1' && OS === 'ios' && built);
      assert.equal(probes, Number(flag === '1' && OS === 'ios'));
    }
  }
  assert.match(source('app/pre-drive.tsx'), /alertnessAvailable && \([\s\S]*?router\.push\('\/alertness-check'\)/);
  assert.match(source('app/_layout.tsx'), /Stack\.Protected guard=\{alertnessAvailable\}>\s*<Stack.Screen name="alertness-check"/);
  assert.doesNotMatch(source('app/monitor.tsx') + source('lib/preDriveGate.ts') + source('lib/cloudSync.ts'), /alertnessCheck|alertness-check/i);
});

test('only the pre-drive stack may offer a check, including deep links over a monitor', () => {
  const stack = (...names) => model.isParkedStack(names.map(name => ({ name })), names.length - 1);
  assert.equal(stack('index', 'pre-drive', 'alertness-check'), true);
  assert.equal(stack('monitor', 'pre-drive', 'alertness-check'), false);
  assert.equal(stack('index', 'alertness-check'), false);
  assert.equal(stack('alertness-check'), false);
});

test('English copy cannot offer clearance or imply a pass or fail', () => {
  const text = Object.values(copy).join('\n');
  assert.doesNotMatch(text, /safe to drive|fit to drive|ok(?:ay)? to drive|you['’]re fine|guarantee|\b(?:pass|fail)\b/i);
  assert.match(copy.slower, /rest/i);
  assert.match(copy.usual, /pull over/i);
  assert.match(copy.start, /parked/i);
});

test('99/100 and 354/355 ms, early taps, odd and even medians, no fabricated score', () => {
  const taps = [-1, 99, 100, 354, 355, 420];
  assert.deepEqual(model.scoreAlertnessCheck(taps, 80), { date: 80, medianMs: 354.5, lapses: 2, falseStarts: 2 });
  assert.equal(model.scoreAlertnessCheck([100, 200, 150], 80).medianMs, 150);
  assert.equal(model.scoreAlertnessCheck([200], 80, 355), null);
  assert.equal(model.scoreAlertnessCheck([200], 80, 354).medianMs, 200);
  for (const invalid of [[], [-1, 99], [NaN, 200], [Infinity], [180001], null]) {
    assert.equal(model.scoreAlertnessCheck(invalid, 80), null);
  }
});

test('requires five prior checks, uses the ten newest and tests both inclusive cutoffs', () => {
  const compare = (ms, lapses, previous = history(5)) => model.compareAlertness(result(ms, lapses), previous);
  assert.deepEqual(compare(900, 9, history(4)), { kind: 'learning', remaining: 1 });
  assert.equal(compare(229.99, 3).kind, 'usual');
  assert.equal(compare(230, 3).kind, 'slower');
  assert.equal(compare(200, 4).kind, 'slower');
  const older = Array.from({ length: 10 }, () => result(500, 11));
  assert.equal(compare(230, 1, [...history(10), ...older]).kind, 'slower');
  assert.equal(compare(230, 1, [...history(3), ...older.slice(0, 3)]).kind, 'usual');
  assert.equal(compare(230, 1, [...history(4), result(1000, 3)]).kind, 'slower');
});

const ios = 'modules/occulert-alertness/ios/';
test('the real Swift trial uses a controlled display clock and stops at exactly three minutes', t => {
  const view = source(ios + 'OcculertAlertnessModule.swift');
  assert.match(view, /display\.targetTimestamp/);
  assert.match(view, /tap\(at: touch\.timestamp/);
  assert.match(view, /random\(in: 1\.\.\.4\)/);
  assert.match(view, /willResignActiveNotification/);
  assert.match(view, /link\?\.invalidate\(\)/);
  assert.doesNotMatch(view, /UserDefaults|URLSession|print\(|Timer\(|Date\(/);
  if (spawnSync('swiftc', ['--version']).error?.code === 'ENOENT') {
    t.skip('Swift compiler unavailable');
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'occulert-check-'));
  try {
    const main = join(dir, 'main.swift'), executable = join(dir, 'trial');
    writeFileSync(main, source(ios + 'AlertnessTrial.swift') + `
var trial = AlertnessTrial(start: 10000, wait: 1)
trial.frame(at: 10000.999)
precondition(trial.onset == nil && !trial.ended)
trial.tap(at: 10000.999, wait: 4)
trial.frame(at: 10004.998)
precondition(trial.onset == nil)
var frame = 10005.015
for delay in [0.099, 0.100, 0.354, 0.355] {
  trial.frame(at: frame)
  precondition(trial.onset == frame)
  trial.frame(at: frame + 0.05)
  trial.tap(at: frame + delay, wait: 1)
  precondition(trial.onset == nil)
  frame += 2
}
trial.frame(at: 10090)
precondition(trial.progress == 0.5 && !trial.ended)
trial.frame(at: 10179.999)
precondition(!trial.ended)
trial.tap(at: 10180, wait: 1)
trial.frame(at: 10180)
trial.tap(at: 10181, wait: 1)
precondition(trial.ended && trial.progress == 1 && trial.onset == nil)
precondition(trial.unansweredMs == 90000)
precondition(trial.taps == [-1, 99, 100, 354, 355])
`);
    execFileSync('swiftc', ['-module-cache-path', join(dir, 'cache'), main, '-o', executable,
      ...(process.platform === 'linux' ? ['-lm'] : [])], { timeout: 60000 });
    execFileSync(executable, [], { timeout: 5000 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function storage() {
  const state = { raw: null, writes: 0, reads: 0 };
  function verify(key, options) {
    assert.equal(key, 'occulert.alertness.v1');
    assert.equal(options.keychainAccessible, 42);
    assert.ok(options.keychainService.endsWith('.alertness'));
  }
  const store = load('lib/alertnessStore.ts', {
    './asyncMutationQueue': { createAsyncMutationQueue }, './alertnessCheck': model,
    'expo-secure-store': {
      WHEN_UNLOCKED_THIS_DEVICE_ONLY: 42,
      async getItemAsync(key, options) {
        verify(key, options); state.reads++;
        const saved = state.raw;
        if (state.read) await state.read();
        return saved;
      },
      async setItemAsync(key, value, options) {
        verify(key, options); state.writes++;
        if (state.write) await state.write();
        state.raw = value;
      },
      async deleteItemAsync(key, options) { verify(key, options); state.raw = null; },
    },
  });
  return { state, ...store };
}

test('serial writes retain only the 20 newest summaries and compare before appending', async () => {
  const f = storage();
  const comparisons = await Promise.all(Array.from({ length: 24 }, (_, index) =>
    f.beginAlertnessCheck().finish(result(200, 1, index + 1))));
  assert.equal(comparisons[4].kind, 'learning');
  assert.equal(comparisons[5].kind, 'usual');
  assert.deepEqual(JSON.parse(f.state.raw), Array.from({ length: 20 }, (_, index) => result(200, 1, 24 - index)));
});

test('cancel, duplicate callbacks and a revision change cannot append a stale result', async () => {
  const f = storage();
  const canceled = f.beginAlertnessCheck();
  canceled.cancel();
  assert.equal(await canceled.finish(result()), null);
  const obsolete = f.beginAlertnessCheck();
  await f.clearAlertnessResults();
  assert.equal(await obsolete.finish(result()), null);
  assert.equal(f.state.reads, 0);
  const live = f.beginAlertnessCheck();
  await live.finish(result());
  assert.equal(await live.finish(result()), null);
  assert.equal(f.state.writes, 1);
});

test('clearing during a delayed read or write wins, and the next check starts fresh', async () => {
  for (const phase of ['read', 'write']) {
    const f = storage(), started = deferred(), resume = deferred();
    f.state[phase] = () => { started.resolve(); return resume.promise; };
    const pending = f.beginAlertnessCheck().finish(result());
    await started.promise;
    const clear = f.clearAlertnessResults();
    resume.resolve();
    assert.equal(await pending, null);
    await clear;
    assert.equal(f.state.raw, null);
    assert.equal(f.state.writes, phase === 'read' ? 0 : 1);
    assert.equal((await f.beginAlertnessCheck().finish(result())).remaining, 5);
  }
});

test('interruption during the native write restores exactly the previous checks', async () => {
  for (const raw of [null, JSON.stringify(history(5))]) {
    const f = storage(), writing = deferred(), resume = deferred();
    f.state.raw = raw;
    f.state.write = () => { writing.resolve(); return resume.promise; };
    const run = f.beginAlertnessCheck();
    const pending = run.finish(result());
    await writing.promise;
    run.cancel();
    resume.resolve();
    assert.equal(await pending, null);
    assert.equal(f.state.raw, raw);
  }
});

test('a malformed previous result is preserved without silently resetting the baseline', async () => {
  const f = storage();
  f.state.raw = JSON.stringify([{ ...result(), unexpected: 7 }]);
  await assert.rejects(f.beginAlertnessCheck().finish(result()));
  assert.equal(f.state.writes, 0);
  await f.clearAlertnessResults();
  assert.equal((await f.beginAlertnessCheck().finish(result())).kind, 'learning');
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
async function mount({ enabled = true, routes = ['pre-drive', 'alertness-check'] } = {}) {
  const { createRoot } = await import('test-renderer');
  const store = storage(), renderer = createRoot();
  const events = [], app = { currentState: 'active', addEventListener(name, fn) {
    assert.equal(name, 'change');
    this.change = fn;
    return { remove: () => { this.change = undefined; } };
  } };
  const navigation = {
    isFocused: () => true,
    getState: () => ({ index: routes.length - 1, routes: routes.map(name => ({ name })) }),
  };
  const router = { canGoBack: () => routes.length > 1, back: () => events.push('back'), replace: path => events.push(path) };
  const Screen = load('app/alertness-check.tsx', {
    react: React,
    'react-native': { View: 'View', Text: 'Text', ScrollView: 'ScrollView', TouchableOpacity: 'Button',
      StyleSheet: { create: style => style }, Alert: { alert: (_, __, actions) => events.push(actions) }, AppState: app },
    'expo-router': { useFocusEffect: fn => React.useEffect(fn, [fn]), useNavigation: () => navigation, useRouter: () => router },
    'expo-keep-awake': { useKeepAwake() {} },
    'expo-modules-core': { requireNativeViewManager: () => { assert.ok(enabled); return 'TrialView'; } },
    '../components/GlassSurface': { GlassSurface: 'Glass', AmbientBackground: 'Background' },
    '../constants/theme': { colors: {}, radii: {} },
    '../lib/strings.ts': { alertnessStrings: copy, formatString },
    '../lib/alertnessCheck': model, '../lib/alertnessAvailability': { alertnessAvailable: enabled },
    '../lib/alertnessStore': store,
  }).default;
  await act(async () => renderer.render(React.createElement(Screen)));
  const nodes = type => renderer.container.queryAll(node => node.type === type);
  return {
    store, events, app,
    text: () => nodes('Text').map(node => node.children.join('')),
    press: index => act(async () => { nodes('Button')[index].props.onPress(); }),
    trial: () => nodes('TrialView')[0]?.props,
    close: () => act(async () => renderer.unmount()),
  };
}

test('a disabled check, a direct launch and a monitor stack never mount the timing view', async () => {
  for (const options of [{ enabled: false }, { routes: ['alertness-check'] },
    { routes: ['monitor', 'pre-drive', 'alertness-check'] }]) {
    const f = await mount(options);
    try {
      assert.equal(f.trial(), undefined);
      assert.deepEqual(f.text(), []);
      assert.equal(f.events.length, 1);
      assert.equal(f.store.state.reads, 0);
    } finally { await f.close(); }
  }
});

test('inactive, background, native interruption and unmount discard the run and ignore a late completion', async () => {
  for (const reason of ['inactive', 'background', 'native', 'unmount']) {
    const f = await mount();
    await f.press(0);
    const running = f.trial();
    assert.ok(running);
    assert.deepEqual(f.text(), []);
    if (reason === 'unmount') await f.close();
    else {
      await act(async () => { if (reason === 'native') running.onCancel(); else f.app.change(reason); });
      assert.ok(f.text().includes(copy.cancelled));
      await f.press(0);
    }
    await act(async () => running.onComplete({ nativeEvent: { taps: [222] } }));
    assert.equal(f.store.state.reads, 0);
    assert.equal(f.store.state.writes, 0);
    if (reason !== 'unmount') {
      assert.ok(f.trial());
      await f.close();
    }
    assert.equal(f.app.change, undefined);
  }
});

test('a completed screen shows only a personal comparison, then clears summaries on confirmation', async () => {
  const f = await mount();
  try {
    f.store.state.raw = JSON.stringify(history(5));
    assert.ok(f.text().includes(copy.start));
    await f.press(0);
    await act(async () => f.trial().onComplete({ nativeEvent: { taps: [-1, 230] } }));
    assert.ok(f.text().includes(copy.slower));
    assert.ok(f.text().includes('230 ms'));
    assert.equal(JSON.parse(f.store.state.raw)[0].falseStarts, 1);
    await f.press(1);
    assert.equal(JSON.parse(f.store.state.raw).length, 6);
    await act(async () => f.events[0][1].onPress());
    assert.equal(f.store.state.raw, null);
    assert.ok(f.text().includes(copy.cleared));
    await f.press(0);
    await act(async () => f.trial().onComplete({ nativeEvent: { taps: [-1, 99] } }));
    assert.ok(f.text().includes(copy.empty));
    assert.equal(f.store.state.raw, null);
  } finally { await f.close(); }
});
