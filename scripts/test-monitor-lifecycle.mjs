import ts from 'typescript';
import { strings } from '../native-app/lib/strings.ts';
import { readNativeMonitorSourceOwners } from '../native-app/scripts/lib/monitor-source-owners.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { sourceLocationPolicy } from './lib/testflight-policy.mjs';
import {
  shouldAbortMonitoringStart,
  shouldStopMonitoringForAppState,
  stopBeforeNavigation,
} from '../native-app/lib/monitorLifecycle.ts';

// Exercise the actual site-audit predicate without executing unrelated page audits.
const siteAuditSource = ts.createSourceFile('audit-site.mjs',
  readFileSync(new URL('./audit-site.mjs', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const permissionPredicate = siteAuditSource.statements.find(node => ts.isFunctionDeclaration(node)
  && node.name?.text === 'nativeFleetPermissionsMatchPolicy');
assert.ok(permissionPredicate, 'the site audit must expose its foreground fleet permission predicate');
const nativeFleetPermissionsMatchPolicy = vm.runInNewContext(`(${permissionPredicate.getText(siteAuditSource)})`, { sourceLocationPolicy });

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

test('monitoring stops whenever the app is no longer active', () => {
  assert.equal(shouldStopMonitoringForAppState(false, false, false, 'background'), false);
  assert.equal(shouldStopMonitoringForAppState(true, false, false, 'active'), false);
  for (const state of ['inactive', 'background', 'unknown', 'extension']) {
    assert.equal(shouldStopMonitoringForAppState(true, false, false, state), true, state);
    assert.equal(shouldStopMonitoringForAppState(false, true, false, state), true, state);
  }
});

test('the expected camera permission prompt does not cancel a pending start', () => {
  for (const state of ['inactive', 'background', 'unknown', 'extension']) {
    assert.equal(shouldStopMonitoringForAppState(false, true, true, state), false, state);
  }
  assert.equal(
    shouldStopMonitoringForAppState(true, true, true, 'background'),
    true,
    'an already-running session must still stop',
  );
  assert.equal(
    shouldAbortMonitoringStart(false, 'background'),
    true,
    'the post-permission guard still blocks startup while backgrounded',
  );
});

test('a pending start cannot finish after cancellation or foreground loss', () => {
  assert.equal(shouldAbortMonitoringStart(false, 'active'), false);
  assert.equal(shouldAbortMonitoringStart(true, 'active'), true);
  for (const state of ['inactive', 'background', 'unknown', 'extension']) {
    assert.equal(shouldAbortMonitoringStart(false, state), true, state);
  }
});

test('unset and future native app states keep monitoring unavailable', () => {
  for (const state of [null, undefined, 'future-system-state']) {
    const label = String(state);
    assert.equal(shouldAbortMonitoringStart(false, state), true, label);
    assert.equal(shouldStopMonitoringForAppState(true, false, false, state), true, label);
    assert.equal(shouldStopMonitoringForAppState(false, true, false, state), true, label);
    assert.equal(shouldStopMonitoringForAppState(false, true, true, state), false, label);
  }
});

test('navigation waits for monitoring to stop', async () => {
  const events = [];
  let finishStop = () => {};
  const stopping = new Promise(resolve => { finishStop = resolve; });
  const leaving = stopBeforeNavigation(
    async () => {
      events.push('stop-started');
      await stopping;
      events.push('stop-finished');
    },
    () => events.push('navigated'),
  );

  assert.deepEqual(events, ['stop-started']);
  finishStop();
  await leaving;
  assert.deepEqual(events, ['stop-started', 'stop-finished', 'navigated']);
});

test('a save failure is disclosed without trapping the driver', async () => {
  const events = [];
  await stopBeforeNavigation(
    async () => {
      events.push('stop-started');
      throw new Error('storage unavailable');
    },
    () => events.push('navigated'),
    () => events.push('warned'),
  );
  assert.deepEqual(events, ['stop-started', 'warned', 'navigated']);
});

test('the monitor wires app-state and Settings navigation through the lifecycle guard', () => {
  const owners = readNativeMonitorSourceOwners(), monitor = owners.screen;
  const layout = readFileSync(new URL('../native-app/app/_layout.tsx', import.meta.url), 'utf8');
  assert.match(monitor, /AppState\.addEventListener\('change'/);
  assert.match(
    monitor,
    /shouldStopMonitoringForAppState\(\s*isRunningRef\.current,\s*startingRef\.current,\s*requestingCameraPermissionRef\.current,\s*nextState/,
  );
  assert.match(monitor, /requestingCameraPermissionRef\.current = true/);
  assert.match(monitor, /requestingCameraPermissionRef\.current = false/);
  assert.match(monitor, /startAttempt !== startAttemptRef\.current/);
  assert.match(monitor, /AppState\.currentState/);
  assert.match(monitor, /startAttemptRef\.current \+= 1/);
  assert.match(owners.camera, /handleStopRef\.current\(\)/);
  assert.match(monitor, /isRunningRef\.current = true;\s*setIsRunning\(true\)/);
  assert.match(monitor, /isRunningRef\.current = false;\s*setIsRunning\(false\)/);
  assert.match(monitor, /foregroundEnded,[\s\S]*?handleStopRef\.current\(\{ deferCloudFinalization: true, endedWhenInactive: true \}\)/);
  assert.match(monitor, /if \(options\.endedWhenInactive\) monitorPerformance\.endedWhenInactive = true;/);
  assert.match(monitor, /MONITORING_PAUSED_SOUND/);
  assert.match(monitor, /deliverMonitoringPausedCue\(\)/);
  assertCatalogCopy(monitor, "monitor.faults.foregroundEnded", "Monitoring stopped when Occulert left the foreground. Restart only after you are safely parked.");
  assert.match(monitor, /currentAlertPreferences\(\)/);
  assert.match(monitor, /stopBeforeNavigation/);
  assert.equal(
    [...monitor.slice(monitor.indexOf('  const leaveMonitor'), monitor.indexOf('  const analysis = useMonitorAnalysis'))
      .matchAll(/handleStopRef\.current\(\{ deferCloudFinalization: true(?:, endedWhenInactive: true)? \}\)/g)].length,
    2,
    'navigation and AppState shutdown must not wait for optional cloud finalization',
  );
  assertCatalogCopy(monitor, "monitor.faults.foregroundSaveFailed", "Monitoring stopped when Occulert left the foreground. This drive could not be saved. Restart only after you are safely parked.");
  assert.match(monitor, /leaveMonitor\(\(\) => router\.push\('\/settings'\)\)/);
  assert.match(monitor, /BackHandler\.addEventListener\('hardwareBackPress'/);
  assert.match(monitor, /if \(stoppingRef\.current\) return Promise\.resolve\(\)/);
  assert.match(owners.view, /accessibilityLabel=\{isRunning \? strings\.monitor\.controls\.settingsActive : strings\.monitor\.controls\.settingsStopped\}/);
  assertCatalogCopy(owners.view, 'monitor.controls.settingsActive', 'Open settings and end monitoring');
  assertCatalogCopy(owners.view, 'monitor.controls.settingsStopped', 'Open settings');
  assert.match(layout, /name="monitor"[\s\S]*gestureEnabled: false/);
});

test('foreground loss has a packaged spoken warning and explicit visible limitation', () => {
  const owners = readNativeMonitorSourceOwners(), monitor = owners.screen;
  const pausedAudio = readFileSync(
    new URL('../native-app/assets/monitoring-paused.wav', import.meta.url),
  );
  assert.ok(pausedAudio.length > 10_000, 'the spoken monitoring-paused cue must be packaged');
  assertCatalogCopy(owners.view, "monitor.awake.normal", "Screen kept on · Keep app in foreground");
  assert.match(monitor, /useAlertAudioPlayer\(MONITORING_PAUSED_SOUND\)/);
  assert.match(monitor, /monitoringPausedPlayerIsCurrent/);
  for (const owner of owners.runtimeOwners) assert.doesNotMatch(owner.source, /setIsAudioActiveAsync|keepAudioSessionActive: true/);
});

test('permission text covers camera paths, read-only Health and the reviewed foreground fleet location feature', () => {
  const config = JSON.parse(readFileSync(new URL('../native-app/app.json', import.meta.url), 'utf8')).expo;
  assert.match(config.ios.infoPlist.NSCameraUsageDescription, /front camera.*both cameras/i);
  assert.equal(nativeFleetPermissionsMatchPolicy(config), true);
  const health = config.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === '@kingstinct/react-native-healthkit');
  assert.match(health[1].NSHealthUpdateUsageDescription, /does not write or modify Apple Health data/i);
  const hook = readFileSync(new URL('../native-app/hooks/useAlertAudioPlayer.ts', import.meta.url), 'utf8');
  assert.match(hook, /useLayoutEffect/);
  assert.match(hook, /keepAudioSessionActive: false/);
  const alertSystem = readFileSync(new URL('../native-app/components/AlertSystem.tsx', import.meta.url), 'utf8');
  assert.match(alertSystem, /useLayoutEffect\(\(\) => cancelPendingCues/);
  assert.doesNotMatch(alertSystem, /setIsAudioActiveAsync|keepAudioSessionActive: true/);
});

test('the site permission guard rejects unreviewed collection, missing purposes and weakened privacy disclosures', () => {
  const config = JSON.parse(readFileSync(new URL('../native-app/app.json', import.meta.url), 'utf8')).expo;
  const plugin = (app, name) => app.plugins.find(item => Array.isArray(item) && item[0] === name)[1];
  const changes = [
    app => { delete app.ios.infoPlist.NSLocationWhenInUseUsageDescription; },
    app => { app.ios.infoPlist.NSLocationWhenInUseUsageDescription = 'Continuous tracking'; },
    app => { app.ios.infoPlist.NSLocationAlwaysUsageDescription = 'Always'; },
    app => { app.ios.infoPlist.NSLocationTemporaryUsageDescriptionDictionary = {}; },
    app => { app.ios.infoPlist.NSMicrophoneUsageDescription = 'Record audio'; },
    app => { app.ios.infoPlist.UIBackgroundModes.push('location'); },
    app => { plugin(app, 'expo-location').isIosBackgroundLocationEnabled = true; },
    app => { plugin(app, 'expo-location').isAndroidBackgroundLocationEnabled = true; },
    app => { plugin(app, 'expo-location').isAndroidForegroundServiceEnabled = true; },
    app => { plugin(app, 'expo-location').motionUsagePermission = false; },
    app => { plugin(app, 'react-native-vision-camera').enableLocation = true; },
    app => { plugin(app, 'react-native-vision-camera').enableMicrophonePermission = true; },
    app => { plugin(app, 'expo-audio').microphonePermission = 'Record audio'; },
    app => { plugin(app, 'expo-audio').recordAudioAndroid = true; },
    app => { plugin(app, 'expo-audio').enableBackgroundPlayback = true; },
    app => { app.android.permissions.push('android.permission.ACCESS_BACKGROUND_LOCATION'); },
    app => { app.android.permissions.push('FOREGROUND_SERVICE_LOCATION'); },
    app => { app.android.permissions.push('RECORD_AUDIO'); },
    app => { app.ios.privacyManifests.NSPrivacyCollectedDataTypes = []; },
    app => { app.ios.privacyManifests.NSPrivacyCollectedDataTypes[0].NSPrivacyCollectedDataTypeLinked = false; },
    app => { app.ios.privacyManifests.NSPrivacyCollectedDataTypes[0].NSPrivacyCollectedDataTypePurposes = ['NSPrivacyCollectedDataTypePurposeAnalytics']; },
    app => { app.ios.privacyManifests.NSPrivacyTracking = true; },
    app => {
      app.plugins = app.plugins.filter(item => !Array.isArray(item) || item[0] !== 'expo-location');
      delete app.ios.infoPlist.NSLocationWhenInUseUsageDescription; app.ios.privacyManifests = {};
    },
  ];
  for (const change of changes) {
    const app = structuredClone(config); change(app);
    assert.equal(nativeFleetPermissionsMatchPolicy(app), false, change.toString());
  }
});

test('an immediate background stop uses the running ref before React state commits', () => {
  const owners = readNativeMonitorSourceOwners(), monitor = owners.screen;
  assert.match(monitor, /const wasRunning = isRunningRef\.current;/);
  for (const owner of owners.runtimeOwners) assert.doesNotMatch(owner.source, /const wasRunning = isRunning;/);
  assert.equal(
    shouldStopMonitoringForAppState(true, true, false, 'background'),
    true,
    'a session marked running by the immediate ref must stop and reach finalization',
  );
});

test('monitor performance resources stay scoped and stable during a live session', () => {
  const owners = readNativeMonitorSourceOwners(), monitor = owners.screen;
  assert.match(
    owners.view,
    /function MonitoringWakeLock\(\) \{[\s\S]*useKeepAwake\('occulert-active-monitoring'\);[\s\S]*return null;/,
  );
  assert.match(owners.view, /\{isRunning && <MonitoringWakeLock \/>\}/);
  for (const owner of owners.runtimeOwners) assert.doesNotMatch(
    owner.source,
    /export default function MonitorScreen\(\) \{\s*useKeepAwake\(/,
  );
  assert.match(owners.analysis, /const onEyeStateJS = useRunOnJS\(onEyeState, \[onEyeState\]\);/);
  assert.match(owners.analysis, /const lastSample = useSharedValue\(0\);/);
  for (const owner of owners.runtimeOwners) assert.doesNotMatch(owner.source, /Worklets\.create(?:RunOnJS|SharedValue)/);
});
