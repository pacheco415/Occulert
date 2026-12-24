import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import ts from 'typescript';
import { formatString, strings } from '../lib/strings.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const copy = strings.operations;
const require = createRequire(import.meta.url);
const fleetId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const token = 'af'.repeat(32);

function load(file, deps, timers = {}) {
  const url = new URL(file, import.meta.url);
  const code = ts.transpileModule(readFileSync(url, 'utf8'), { fileName: url.pathname,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: key => {
    assert.ok(Object.hasOwn(deps, key), key); return deps[key];
  }, ...timers });
  return exports;
}

test('ordinary and simulator builds stay inert while each reviewed iPhone profile requests its own entitlement', () => {
  const config = require('../app.config.js');
  const base = require('../app.json').expo;
  const before = process.env;
  try {
    for (const [flag, entitlement] of [['', null], ['1', null], ['sandbox', 'development'], ['production', 'production']]) {
      process.env = { OCCULERT_DISPATCH_PUSH_BUILD: flag };
      const result = config({ config: base });
      if (!entitlement) { assert.equal(result, base); continue; }
      assert.equal(result.ios.entitlements['aps-environment'], entitlement);
      assert.equal(result.ios.infoPlist.OcculertDispatchPushEnvironment, flag);
      assert.deepEqual(result.ios.infoPlist.UIBackgroundModes, ['audio']);
      assert.deepEqual(result.android, base.android);
      assert.ok(result.ios.privacyManifests.NSPrivacyCollectedDataTypes.some(v =>
        v.NSPrivacyCollectedDataType === 'NSPrivacyCollectedDataTypeDeviceID' && !v.NSPrivacyCollectedDataTypeTracking));
      Object.assign(process.env, { OCCULERT_SIMULATOR_TRACE: '1', OCCULERT_SIMULATOR_PROFILE: 'simulator-trace', OCCULERT_SIMULATOR_PLATFORM: 'ios' });
      const simulator = config({ config: base });
      assert.equal(simulator.ios.entitlements?.['aps-environment'], undefined);
      assert.equal(simulator.ios.infoPlist.OcculertDispatchPushEnvironment, undefined);
    }
  } finally { process.env = before; }
});

test('no token request on startup and local cleanup only on supported iPhones', async () => {
  for (const [os, trace, environment, supported] of [['ios', false, 'off', false], ['android', false, 'production', false],
    ['ios', true, 'production', false], ['ios', false, 'sandbox', true], ['ios', false, 'production', true]]) {
    let stops = 0;
    const bridge = { environment, unregister: async () => { stops++; } };
    const device = load('../lib/dispatchPushDevice.ts', {
      'react-native': { Platform: { OS: os } }, './simulatorTrace': { SIMULATOR_TRACE: trace },
      'expo-modules-core': { requireOptionalNativeModule: () => bridge },
    });
    assert.equal(!!device.dispatchDevice, supported);
    assert.equal(stops, 0);
    device.stopLocalDispatch();
    assert.equal(stops, Number(supported));
  }
});

async function mount({ device = true, permission = 'undetermined', enabled = false, available = true, register, change } = {}) {
  const operations = [], native = [], timers = new Map(), accounts = new Set(), listeners = new Set();
  const app = { currentState: 'active', addEventListener(_event, cb) {
    listeners.add(cb); return { remove: () => listeners.delete(cb) };
  } };
  let revision = 0, account = 0;
  const bridge = { environment: 'sandbox', authorization: async () => permission,
    authorize: async () => { native.push('permission'); permission = 'allowed'; return permission; },
    unregister: async () => { native.push('unregister'); },
    register: async () => { native.push('register'); return register ? register() : token; } };
  const deps = {
    react: React, 'expo-router': { useFocusEffect: cb => React.useEffect(cb, [cb]) },
    'react-native': { AppState: app, StyleSheet: { create: v => v }, View: 'View', Text: 'Text', TouchableOpacity: 'TouchableOpacity', ActivityIndicator: 'ActivityIndicator' },
    '../lib/strings': { strings, formatString }, '../constants/theme': { colors: {} },
    '../lib/dispatchPushDevice': load('../lib/dispatchPushDevice.ts', {
      'react-native': { Platform: { OS: 'ios' } }, './simulatorTrace': { SIMULATOR_TRACE: false },
      'expo-modules-core': { requireOptionalNativeModule: () => device ? bridge : null },
    }),
    '../lib/cloudSync': {
      getFleetAccountVersion: () => account,
      subscribeFleetAccount(cb) { accounts.add(cb); return () => accounts.delete(cb); },
      async dispatchPreference(fleet, env, command, epoch, current) {
        assert.equal(fleet, fleetId); assert.equal(env, 'sandbox'); assert.equal(epoch, account); assert.ok(current());
        operations.push(structuredClone(command));
        if (command.action !== 'status') {
          if (change) return change(command);
          assert.equal(command.revision, revision++);
          enabled = command.action === 'enable';
        }
        return { status: 'ready', data: { revision, enabled, available,
          expires_at: enabled ? new Date(Date.now() + 8 * 3600000).toISOString() : null } };
      },
    },
  };
  const { ManagerDispatchPush } = load('../components/ManagerDispatchPush.tsx', deps, {
    setTimeout(fn,ms) { const id = {}; timers.set(id,{ fn,ms }); return id; }, clearTimeout(id) { timers.delete(id); },
  });
  const root = createRoot();
  await act(async () => { root.render(React.createElement(ManagerDispatchPush,{ fleetId })); });
  const buttons = label => root.container.queryAll(x => x.type === 'TouchableOpacity' && x.props.accessibilityLabel === label);
  function click(label) {
    const matches = buttons(label); assert.equal(matches.length, 1, label);
    return matches[0].props.onPress;
  }
  return { operations, native, timers, click, has: label => buttons(label).length === 1,
    press: label => act(async () => click(label)()),
    text: () => root.container.queryAll(x => x.type === 'Text').map(x => x.children.join('')).join(' '),
    switchAccount: () => act(async () => { account++; accounts.forEach(cb => cb()); }),
    state: value => act(async () => { app.currentState = value; listeners.forEach(cb => cb(value)); }),
    close: () => act(async () => root.unmount()),
  };
}

test('Apple permission alone never enrolls a fleet, and a confirmed opt-out unregisters locally', async t => {
  const f = await mount(); t.after(f.close);
  assert.deepEqual(f.operations, [{ action: 'status' }]); assert.deepEqual(f.native, []);
  assert.equal(f.has(copy.pushEnable), false);
  await f.press(copy.pushPermission);
  assert.deepEqual(f.native, ['permission']); assert.equal(f.operations.length, 1);
  const old = f.click(copy.pushEnable);
  await act(async () => { old(); old(); });
  assert.deepEqual(f.operations[1], { action: 'enable', token, revision: 0 });
  assert.equal(f.operations.length, 2); assert.equal(f.timers.size, 1);
  assert.ok(!f.text().includes(token)); assert.ok(f.has(copy.pushDisable));
  await f.press(copy.pushDisable);
  assert.deepEqual(f.operations[2], { action: 'disable', revision: 1 });
  assert.deepEqual(f.native, ['permission','register','unregister']);
  assert.equal(f.timers.size, 0);
  await act(async () => old()); assert.equal(f.operations.length, 3);
});
test('unsupported builds, disabled rollout and denied permission never enroll, but the owner can still revoke', async t => {
  const inert = await mount({ device: false }); t.after(inert.close);
  assert.deepEqual(inert.operations, []); assert.equal(inert.text(), '');
  const off = await mount({ available:false }); t.after(off.close);
  assert.equal(off.text(), ''); assert.deepEqual(off.native, []);
  const denied = await mount({ permission:'denied' }); t.after(denied.close);
  assert.ok(denied.text().includes(copy.pushPermissionDenied)); assert.equal(denied.has(copy.pushEnable), false);
  const enrolled = await mount({ enabled:true, available:false, permission:'denied' }); t.after(enrolled.close);
  await enrolled.press(copy.pushDisable);
  assert.equal(enrolled.operations.at(-1).action, 'disable');
  assert.deepEqual(enrolled.native, ['unregister']);
});
test('an interrupted registration cannot submit its token after account change or backgrounding', async () => {
  for (const action of ['switch','background']) {
    const late = Promise.withResolvers();
    const f = await mount({ permission:'allowed', register: () => late.promise });
    try {
      await f.press(copy.pushEnable);
      if (action === 'switch') await f.switchAccount();
      else { await f.state('background'); await f.state('active'); }
      await act(async () => late.resolve(token));
      assert.deepEqual(f.operations.map(x => x.action), ['status','status']);
      assert.deepEqual(f.native, ['register','unregister']);
      assert.ok(!f.text().includes(token));
    } finally { await f.close(); }
  }
});
test('lost enrollment response or stale preference requires fresh status, never an automatic resubmission', async () => {
  for (const [status, message] of [['uncertain',copy.pushUnconfirmed],['changed',copy.pushChanged],['conflict',copy.pushConflict]]) {
    const f = await mount({ permission:'allowed', change: async () => ({ status }) });
    try {
      await f.press(copy.pushEnable);
      assert.ok(f.text().includes(message)); assert.equal(f.has(copy.pushEnable), false);
      await f.press(copy.pushReload);
      assert.deepEqual(f.operations.map(x => x.action), ['status','enable','status']);
      assert.deepEqual(f.native, ['register','unregister']);
    } finally { await f.close(); }
  }
});

test('local opt-out precedes the network request even if remote revocation cannot be confirmed', async t => {
  const late = Promise.withResolvers();
  const f = await mount({ enabled:true, permission:'allowed', change: () => late.promise });
  t.after(f.close);
  await f.press(copy.pushDisable);
  assert.deepEqual(f.native, ['unregister']);
  assert.equal(f.operations.at(-1).action, 'disable');
  await act(async () => late.resolve({ status:'uncertain' }));
  assert.ok(f.text().includes(copy.pushUnconfirmed));
  assert.deepEqual(f.native, ['unregister']);
});
test('a superseded registration cannot unregister a newer successful enrollment', async t => {
  const late = Promise.withResolvers();
  let attempts = 0;
  const f = await mount({ permission:'allowed', change: async () => ++attempts === 1 ? late.promise : {
    status: 'ready', data: { available:true, enabled:true, revision:1, expires_at:new Date(Date.now() + 3600000).toISOString() },
  } });
  t.after(f.close);
  await f.press(copy.pushEnable);
  await f.state('background'); await f.state('active');
  await f.press(copy.pushEnable);
  assert.ok(f.has(copy.pushDisable));
  await act(async () => late.resolve({ status:'conflict' }));
  assert.deepEqual(f.native, ['register','register']);
  assert.ok(f.has(copy.pushDisable));
});
