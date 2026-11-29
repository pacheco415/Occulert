import { assetByStem } from './lib/current-assets.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { parse } from 'acorn';
import {
  confirmedEyeStateForAlert,
  deriveAlertLevel,
  SENSOR_LOSS_GRACE_MS,
  shouldDeliverAlert,
} from '../native-app/lib/alertPolicy.ts';
import {
  CRITICAL_CLOSED_ALERT_MS,
  EARLY_CLOSED_ALERT_MS,
} from '../native-app/constants/thresholds.ts';
import {
  clearPreDriveSafetyConfirmation,
  confirmPreDriveSafety,
  consumePreDriveSafety,
  PRE_DRIVE_CONFIRMATION_TTL_MS,
} from '../native-app/lib/preDriveGate.ts';

const noFace = { ear: 0.3, perclos: 0, fatigueScore: 0, closedDurationMs: 0, state: 'noFace' };
const open = { ear: 0.3, perclos: 0, fatigueScore: 0, closedDurationMs: 0, state: 'open' };
const watch = { ear: 0.2, perclos: 0.1, fatigueScore: 35, closedDurationMs: 0, state: 'watch' };
const closed = { ear: 0.1, perclos: 0.5, fatigueScore: 90, closedDurationMs: 1_200, state: 'closed' };
const earlyClosed = { ...closed, perclos: 0.1, closedDurationMs: 600 };
const criticalPerclosThreshold = 0.15;

test('sustained tracking loss becomes an explicit warning without startup noise', () => {
  assert.equal(deriveAlertLevel({
    isRunning: false,
    metrics: noFace,
    sessionTime: 0,
    trackingLostForMs: SENSOR_LOSS_GRACE_MS,
    criticalPerclosThreshold,
    criticalClosedDurationMs: CRITICAL_CLOSED_ALERT_MS,
  }), 'none');
  assert.equal(deriveAlertLevel({
    isRunning: true,
    metrics: noFace,
    sessionTime: 3,
    trackingLostForMs: SENSOR_LOSS_GRACE_MS - 1,
    criticalPerclosThreshold,
    criticalClosedDurationMs: CRITICAL_CLOSED_ALERT_MS,
  }), 'none');
  assert.equal(deriveAlertLevel({
    isRunning: true,
    metrics: noFace,
    sessionTime: 3,
    trackingLostForMs: SENSOR_LOSS_GRACE_MS,
    criticalPerclosThreshold,
    criticalClosedDurationMs: CRITICAL_CLOSED_ALERT_MS,
  }), 'tracking');
  assert.equal(deriveAlertLevel({
    isRunning: true,
    metrics: open,
    sessionTime: 3,
    trackingLostForMs: 0,
    criticalPerclosThreshold,
    criticalClosedDurationMs: CRITICAL_CLOSED_ALERT_MS,
  }), 'none');
});

test('upward severity escalation and tracking loss bypass the shared cooldown', () => {
  assert.equal(shouldDeliverAlert('watch', 1_000, 'watch', 1_001, 8_000), false);
  assert.equal(shouldDeliverAlert('watch', 1_000, 'alert', 1_001, 8_000), true);
  assert.equal(shouldDeliverAlert('alert', 1_000, 'critical', 1_001, 8_000), true);
  assert.equal(shouldDeliverAlert('critical', 1_000, 'tracking', 1_001, 8_000), true);
  assert.equal(shouldDeliverAlert('tracking', 1_000, 'alert', 1_001, 8_000), true);
  assert.equal(shouldDeliverAlert('tracking', 1_000, 'critical', 1_001, 8_000), true);
  assert.equal(shouldDeliverAlert('tracking', 1_000, 'tracking', 1_001, 8_000), false);
  assert.equal(shouldDeliverAlert('alert', 1_000, 'watch', 1_001, 8_000), false);
  assert.equal(shouldDeliverAlert('critical', 1_000, 'critical', 9_000, 8_000), true);
});

test('normal eye-state severity behavior remains intact', () => {
  assert.equal(EARLY_CLOSED_ALERT_MS, 600);
  assert.equal(CRITICAL_CLOSED_ALERT_MS, 1_200);
  assert.equal(deriveAlertLevel({
    isRunning: true,
    metrics: watch,
    sessionTime: 3,
    trackingLostForMs: 0,
    criticalPerclosThreshold,
    criticalClosedDurationMs: CRITICAL_CLOSED_ALERT_MS,
  }), 'watch');
  assert.equal(deriveAlertLevel({
    isRunning: true,
    metrics: closed,
    sessionTime: 3,
    trackingLostForMs: 0,
    criticalPerclosThreshold,
    criticalClosedDurationMs: CRITICAL_CLOSED_ALERT_MS,
  }), 'alert');
  assert.equal(deriveAlertLevel({
    isRunning: true,
    metrics: earlyClosed,
    sessionTime: 12,
    trackingLostForMs: 0,
    criticalPerclosThreshold,
    criticalClosedDurationMs: CRITICAL_CLOSED_ALERT_MS,
  }), 'alert', 'the first prominent alert must not wait for the critical closure duration');
  assert.equal(deriveAlertLevel({
    isRunning: true,
    metrics: closed,
    sessionTime: 12,
    trackingLostForMs: 0,
    criticalPerclosThreshold,
    criticalClosedDurationMs: CRITICAL_CLOSED_ALERT_MS,
  }), 'critical');
});

test('a prolonged blink crosses into the prominent alert at 600 ms', () => {
  assert.equal(confirmedEyeStateForAlert('closed', 0, EARLY_CLOSED_ALERT_MS), 'watch');
  assert.equal(confirmedEyeStateForAlert('closed', 599, EARLY_CLOSED_ALERT_MS), 'watch');
  assert.equal(confirmedEyeStateForAlert('closed', 600, EARLY_CLOSED_ALERT_MS), 'closed');
  assert.equal(confirmedEyeStateForAlert('watch', 5_000, EARLY_CLOSED_ALERT_MS), 'watch');
  assert.equal(confirmedEyeStateForAlert('open', 5_000, EARLY_CLOSED_ALERT_MS), 'open');
});

test('repeated closures can escalate through PERCLOS before one long closure', () => {
  assert.equal(deriveAlertLevel({
    isRunning: true,
    metrics: { ...earlyClosed, perclos: criticalPerclosThreshold },
    sessionTime: 12,
    trackingLostForMs: 0,
    criticalPerclosThreshold,
    criticalClosedDurationMs: CRITICAL_CLOSED_ALERT_MS,
  }), 'critical');
});

test('web copy and runtime disclose and enforce foreground-only monitoring', async () => {
  const howItWorks = readFileSync(new URL('../how-it-works.html', import.meta.url), 'utf8');
  const appPage = readFileSync(new URL('../app.html', import.meta.url), 'utf8');
  const app = readFileSync(new URL(`../${assetByStem('driver-app.js')}`, import.meta.url), 'utf8');
  assert.doesNotMatch(howItWorks, /runs silently in the background/i);
  assert.match(howItWorks, /open in the foreground/i);
  assert.match(app, /async function handleVisibilityChange/);
  assert.match(app, /Monitoring stopped because Occulert left the foreground/);
  assert.match(app, /const pendingStop\s*=\s*stop\(\)/);
  assert.match(app, /Do not interact with the app while driving/);
  assert.match(appPage, /Supplemental prototype only/);

  const handlerStart = app.indexOf('async function handleVisibilityChange');
  const handlerEnd = app.indexOf("document.addEventListener('visibilitychange'", handlerStart);
  const handlerSource = handlerStart >= 0 && handlerEnd > handlerStart
    ? app.slice(handlerStart, handlerEnd)
    : '';
  assert.ok(handlerSource, 'foreground-loss handler must remain directly testable');
  const pauseUi = parse(app,{ecmaVersion:2022,sourceType:'script'}).body.filter(node => node.type==='FunctionDeclaration' && node.id.name==='pauseUi');
  assert.equal(pauseUi.length,1,'Execute the real pause-overlay dependency of the foreground handler');
  const pauseUiSource = app.slice(pauseUi[0].start,pauseUi[0].end);
  const logs = [], stoppedReasons = [], overlays = [];
  let stopCount = 0;
  const context = {
    document: { visibilityState: 'hidden' },
    running: true,
    starting: false,
    startCancelled: false,
    stream: null,
    video: { srcObject: null },
    hiddenAt: 0,
    Date,
    log: (message) => logs.push(message),
    showStoppedReason: message => stoppedReasons.push(message),
    setOverlay: (...args) => overlays.push(args),
    stop: async () => {
      stopCount += 1;
      context.running = false;
    },
  };
  runInNewContext(`${pauseUiSource}\n${handlerSource}; globalThis.testHandler = handleVisibilityChange;`, context);
  assert.equal(await context.testHandler(true), true);
  assert.equal(stopCount, 1);
  assert.equal(context.running, false);
  assert.deepEqual(logs, ['Monitoring stopped because Occulert left the foreground']);
  assert.match(stoppedReasons[0], /Restart only while safely parked/);
  assert.equal(await context.testHandler(true), false);
  assert.equal(stopCount, 1);
  context.running = true;
  assert.equal(await context.testHandler(false), false);
  assert.equal(stopCount, 1);

  let stoppedTracks = 0;
  context.running = false;
  context.starting = true;
  context.stream = { getTracks: () => [{ stop: () => { stoppedTracks += 1; } }] };
  context.video.srcObject = context.stream;
  assert.equal(await context.testHandler(true), true);
  assert.equal(context.startCancelled, true);
  assert.equal(context.stream, null);
  assert.equal(context.video.srcObject, null);
  assert.equal(stoppedTracks, 1, 'foreground loss must stop a camera stream acquired during startup');
  assert.deepEqual(overlays,[['Monitoring Paused','Monitoring did not start because Occulert left the foreground.','Return to Occulert and press Start Monitoring again only when safely parked.',false]]);
});

test('the left-foreground notice follows an actual stop and stays until Start', () => {
  const app = readFileSync(new URL(`../${assetByStem('driver-app.js')}`, import.meta.url), 'utf8');
  const guard = parse(app, { ecmaVersion: 2022, sourceType: 'script' }).body.find(node =>
    node.type === 'ExpressionStatement' && node.expression.type === 'CallExpression' &&
    node.expression.callee.type === 'FunctionExpression' && node.expression.callee.id?.name === 'initVisibilityGuard');
  assert.ok(guard, 'the foreground notice must remain directly testable');
  let clock = 1_000;
  const listeners = {}, clicks = [], banner = { style: { display: 'none' } };
  const context = {
    hiddenAt: 0,
    Date: { now: () => clock },
    document: { hidden: false, getElementById: id => (id === 'screenWarning' ? banner : null),
      addEventListener: (type, listener) => { listeners[type] = listener; } },
    window: { addEventListener: type => assert.fail('a ' + type + ' event must not change the foreground notice') },
    startBtn: { addEventListener: (type, listener) => { assert.equal(type, 'click'); clicks.push(listener); } },
  };
  context.set_hiddenAt = value => { context.hiddenAt = value; return value; };
  runInNewContext(app.slice(guard.start, guard.end), context);
  const visibility = hidden => { context.document.hidden = hidden; listeners.visibilitychange(); };

  // Not monitoring: handleVisibilityChange records nothing, so no stop notice.
  visibility(true); clock += 10_000; visibility(false);
  assert.equal(banner.style.display, 'none');
  // Monitoring: handleVisibilityChange records hiddenAt first, even for a brief exit.
  context.hiddenAt = clock; visibility(true); clock += 500; visibility(false);
  assert.equal(banner.style.display, 'block');
  assert.equal(context.hiddenAt, 0);
  // A later exit that stopped nothing keeps the notice until the driver chooses Start.
  visibility(true); visibility(false);
  assert.equal(banner.style.display, 'block');
  assert.equal(clicks.length, 1);
  clicks[0]();
  assert.equal(banner.style.display, 'none');
});

test('native monitoring requires a fresh one-time pre-drive safety confirmation', () => {
  clearPreDriveSafetyConfirmation();
  assert.equal(consumePreDriveSafety(1_000), false);

  confirmPreDriveSafety(1_000);
  assert.equal(consumePreDriveSafety(1_001), true);
  assert.equal(consumePreDriveSafety(1_002), false);

  confirmPreDriveSafety(1_000);
  assert.equal(consumePreDriveSafety(1_000 + PRE_DRIVE_CONFIRMATION_TTL_MS + 1), false);

  const home = readFileSync(new URL('../native-app/app/index.tsx', import.meta.url), 'utf8');
  const preDrive = readFileSync(new URL('../native-app/app/pre-drive.tsx', import.meta.url), 'utf8');
  const monitor = readFileSync(new URL('../native-app/app/monitor.tsx', import.meta.url), 'utf8');
  assert.match(home, /router\.push\('\/pre-drive'\)/);
  assert.match(preDrive, /checked\.every\(Boolean\)/);
  assert.match(preDrive, /confirmPreDriveSafety\(\)/);
  const safetyGuard = monitor.match(/if \(([^\n]*consumePreDriveSafety\(\)[^\n]*)\) \{\s*router\.replace\('\/pre-drive'\);\s*return;/)?.[1];
  assert.ok(safetyGuard, 'the actual Start guard must redirect and return before monitoring');
  for (const simulator of [false, true]) for (const confirmed of [false, true]) {
    let consumes = 0;
    const redirects = runInNewContext(safetyGuard, { SIMULATOR_TRACE: simulator, consumePreDriveSafety: () => { consumes++; return confirmed; } });
    assert.equal(redirects, !simulator && !confirmed);
    assert.equal(consumes, simulator ? 0 : 1, 'ordinary Start must always consume its fresh one-time confirmation');
  }
});
