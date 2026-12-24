import { readNativeMonitorSourceOwners } from '../native-app/scripts/lib/monitor-source-owners.mjs';
import { readHistorySourceOwners } from './lib/history-source-owners.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { strings } from '../native-app/lib/strings.ts';
import {
  assessCameraSetup,
  initialCameraSetupAssessment,
} from '../native-app/lib/cameraSetup.ts';
import {
  ActiveSessionCheckpointUnreadableError,
  hasConflictingActiveSessionCheckpoint,
  parseActiveSessionCheckpoint,
  prependRecoveredSession,
  SESSION_RECOVERY_MAX_AGE_MS,
  recoveredSessionFromCheckpoint,
} from '../native-app/lib/sessionRecoveryModel.ts';
import {
  groupIndexedSessionsByDate,
  normalizeHistoryFilter,
  sortIndexedSessionsNewest,
} from '../native-app/lib/historyPreferences.ts';
import {
  modalAnimationType,
  shouldUseGlassEffect,
} from '../native-app/lib/accessibilityPreferencesModel.ts';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// Require the actual source binding and the released value, not text that only
// happens to exist elsewhere in a catalog or a comment.
function assertCatalogCopy(source, key, expected, message = key) {
  const file = ts.createSourceFile('native-copy.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const imported = file.statements.some(node => ts.isImportDeclaration(node)
    && /(?:^|\/)strings(?:\.ts)?$/.test(node.moduleSpecifier.text)
    && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)
    && node.importClause.namedBindings.elements.some(item => !item.isTypeOnly && item.name.text === 'strings' && !item.propertyName));
  let bound = false;
  function visit(node) {
    if (ts.isPropertyAccessExpression(node) && node.getText(file) === `strings.${key}`) bound = true;
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.ok(imported && bound, `${message}: use the actual catalog binding`);
  assert.equal(key.split('.').reduce((value, part) => value?.[part], strings), expected, `${message}: preserve released English`);
}

const READY_SAMPLE = {
  faceFound: true,
  faceX: 350,
  faceY: 280,
  faceWidth: 300,
  faceHeight: 400,
  frameWidth: 1_000,
  frameHeight: 1_000,
  leftEyeOpenProbability: 0.8,
  rightEyeOpenProbability: 0.82,
  pitchAngle: 2,
  yawAngle: -3,
  rollAngle: 1,
};

const PERFORMANCE = {
  samples: 120,
  uiUpdates: 30,
  averageInferenceMs: 12,
  p95InferenceMs: 18,
  averageSampleIntervalMs: 100,
  timeToFirstSampleMs: 450,
  uiUpdatesPerSecond: 4,
  cameraStalls: 0,
};

const CHECKPOINT = {
  sessionId: 'session-1000',
  startedAt: 1_000,
  checkpointedAt: 31_000,
  durationSec: 30,
  alertCount: 1,
  avgFatigue: 22,
  maxFatigue: 48,
  headNodObservations: 2,
  cameraHeadNodObservations: 2,
  headphoneHeadNodObservations: 0,
  headphoneMotionSamples: 0,
  headphoneMotionStatus: 'unavailable',
  monitorPerformance: PERFORMANCE,
  sensitivity: 'medium',
  appVersion: '1.0.0',
  appBuildNumber: '34',
};

test('camera setup starts in a parked, non-ready state', () => {
  const assessment = initialCameraSetupAssessment();
  assert.equal(assessment.state, 'waiting');
  assert.equal(assessment.ready, false);
  assert.match(assessment.detail, /parked/i);
});

test('camera setup gives specific positioning and visibility guidance', () => {
  assert.equal(assessCameraSetup({ ...READY_SAMPLE, faceFound: false }).state, 'no-face');
  assert.match(
    assessCameraSetup({ ...READY_SAMPLE, faceX: 850 }).title,
    /Reposition/,
  );
  assert.match(
    assessCameraSetup({ ...READY_SAMPLE, faceWidth: 80, faceHeight: 90 }).title,
    /closer/,
  );
  assert.equal(
    assessCameraSetup({ ...READY_SAMPLE, leftEyeOpenProbability: -1 }).state,
    'visibility',
  );
});

test('camera setup reports ready only when framing, pose, and eye visibility pass', () => {
  const assessment = assessCameraSetup(READY_SAMPLE);
  assert.equal(assessment.state, 'ready');
  assert.equal(assessment.ready, true);
  assert.equal(assessment.faceCentered, true);
  assert.equal(assessment.faceSized, true);
  assert.equal(assessment.facingCamera, true);
  assert.equal(assessment.eyesVisible, true);
});

test('a recent checkpoint becomes a clearly marked partial local session', () => {
  const recovered = recoveredSessionFromCheckpoint(CHECKPOINT, CHECKPOINT.checkpointedAt + 1_000);
  assert.ok(recovered);
  assert.equal(recovered.sessionId, CHECKPOINT.sessionId);
  assert.equal(recovered.recoveredFromInterruption, true);
  assert.equal(recovered.durationSec, 30);
  assert.match(recovered.recoveryNote, /local checkpoint/i);
  assert.equal(recovered.savedAt, new Date(CHECKPOINT.checkpointedAt).toISOString());
});

test('empty, future, and expired checkpoints are not presented as recovered drives', () => {
  assert.equal(recoveredSessionFromCheckpoint({ ...CHECKPOINT, durationSec: 0 }, 32_000), null);
  assert.equal(recoveredSessionFromCheckpoint(CHECKPOINT, CHECKPOINT.checkpointedAt - 1), null);
  assert.equal(
    recoveredSessionFromCheckpoint(
      CHECKPOINT,
      CHECKPOINT.checkpointedAt + SESSION_RECOVERY_MAX_AGE_MS + 1,
    ),
    null,
  );
});

test('recovery never replaces a complete record with an older partial copy', () => {
  const recovered = recoveredSessionFromCheckpoint(CHECKPOINT, CHECKPOINT.checkpointedAt + 1_000);
  assert.ok(recovered);
  const complete = { sessionId: CHECKPOINT.sessionId, savedAt: 'complete', cloudSynced: true };
  const duplicate = prependRecoveredSession([complete], recovered);
  assert.equal(duplicate.inserted, false);
  assert.equal(duplicate.sessions[0], complete);

  const inserted = prependRecoveredSession([{ sessionId: 'another-session' }], recovered);
  assert.equal(inserted.inserted, true);
  assert.equal(inserted.sessions[0].sessionId, CHECKPOINT.sessionId);
  assert.equal(inserted.sessions[0].recoveredFromInterruption, true);
});

test('checkpoint storage recognizes another unresolved session but permits same-session updates', () => {
  assert.equal(hasConflictingActiveSessionCheckpoint(CHECKPOINT, CHECKPOINT.sessionId), false);
  assert.equal(hasConflictingActiveSessionCheckpoint(CHECKPOINT, 'session-new'), true);
  assert.equal(hasConflictingActiveSessionCheckpoint({ ...CHECKPOINT, durationSec: -1 }, 'session-new'), false);
  assert.equal(hasConflictingActiveSessionCheckpoint(null, 'session-new'), false);
});

test('checkpoint parser distinguishes no checkpoint from unreadable stored data', () => {
  assert.equal(parseActiveSessionCheckpoint(null), null);
  assert.deepEqual(parseActiveSessionCheckpoint(JSON.stringify(CHECKPOINT)), CHECKPOINT);
  for (const raw of ['', '{', '{}', 'null', '"missing"', JSON.stringify({ ...CHECKPOINT, durationSec: -1 })]) {
    assert.throws(() => parseActiveSessionCheckpoint(raw), ActiveSessionCheckpointUnreadableError);
  }
});

test('checkpoint parser preserves malformed numerical and nested records as unreadable', () => {
  const invalid = [
    { startedAt: 1e20 }, { checkpointedAt: 500 }, { durationSec: Infinity },
    { alertCount: 0.5 }, { avgFatigue: -1 }, { maxFatigue: 101 },
    { headNodObservations: 0.5 }, { monitorPerformance: [] },
    { monitorPerformance: { samples: -1 } },
    { monitorPerformance: { samples: "invalid" } },
    { monitorPerformance: { averageInferenceMs: true } },
    { sensorFusion: { camera: { samples: Infinity } } },
  ];
  for (const overrides of invalid) {
    assert.throws(() => parseActiveSessionCheckpoint(JSON.stringify({ ...CHECKPOINT, ...overrides })), ActiveSessionCheckpointUnreadableError);
  }
  const overflowing = JSON.stringify(CHECKPOINT).replace('"durationSec":30', '"durationSec":1e309');
  assert.throws(() => parseActiveSessionCheckpoint(overflowing), ActiveSessionCheckpointUnreadableError);
});

test('checkpoint reads, writes, and scoped cleanup preserve unreadable data', () => {
  const storage = read('native-app/lib/sessionRecovery.ts');
  const home = read('native-app/app/index.tsx');
  const settings = read('native-app/app/settings.tsx');
  assert.match(storage, /const stored = parseActiveSessionCheckpoint\(raw\)/);
  assert.match(storage, /return parseActiveSessionCheckpoint\(await AsyncStorage\.getItem\(ACTIVE_SESSION_KEY\)\)/);
  assert.match(storage, /if \(stored\?\.sessionId === sessionId\)/);
  assert.match(storage, /export function discardUnreadableActiveSessionCheckpoint\(\)/);
  assert.match(storage, /if \(error instanceof ActiveSessionCheckpointUnreadableError\)/);
  assert.match(home, /setRecoveryUnreadable\(error instanceof ActiveSessionCheckpointUnreadableError\)/);
  assert.match(settings, /checkpointResult\.reason instanceof ActiveSessionCheckpointUnreadableError/);
  assertCatalogCopy(settings, "settings.localData.recovery.discardTitle", "Discard unreadable recovery data?");
  assert.match(settings, /discardUnreadableActiveSessionCheckpoint\(\)/);
  assert.match(settings, /clearActiveSessionCheckpoint\(recoverySessionId\)/);
});

test('session history restores only known filters and sorts newest without losing storage indexes', () => {
  assert.equal(normalizeHistoryFilter('reviewed'), 'reviewed');
  assert.equal(normalizeHistoryFilter('unexpected'), 'all');
  assert.equal(normalizeHistoryFilter(null), 'all');

  const original = [
    { sessionId: 'older', savedAt: '2026-01-01T12:00:00.000Z' },
    { sessionId: 'invalid', savedAt: 'not-a-date' },
    { sessionId: 'newer', savedAt: '2026-02-01T12:00:00.000Z' },
    { sessionId: 'updated', updatedAt: '2026-01-15T12:00:00.000Z' },
  ];
  const sorted = sortIndexedSessionsNewest(original);
  assert.deepEqual(sorted.map(entry => entry.item.sessionId), ['newer', 'updated', 'older', 'invalid']);
  assert.deepEqual(sorted.map(entry => entry.index), [2, 3, 0, 1]);
});

test('session history groups sorted records by local calendar day without losing storage indexes', () => {
  const now = new Date(2026, 8, 21, 12, 0, 0).getTime();
  const sorted = sortIndexedSessionsNewest([
    { sessionId: 'earlier', savedAt: new Date(2026, 8, 18, 16, 0, 0).toISOString() },
    { sessionId: 'today', savedAt: new Date(2026, 8, 21, 8, 0, 0).toISOString() },
    { sessionId: 'yesterday', savedAt: new Date(2026, 8, 20, 22, 0, 0).toISOString() },
    { sessionId: 'future', savedAt: new Date(2026, 8, 22, 8, 0, 0).toISOString() },
    { sessionId: 'invalid', savedAt: 'not-a-date' },
  ]);
  const groups = groupIndexedSessionsByDate(sorted, now);

  assert.deepEqual(groups.map(group => group.label), ['Today', 'Yesterday', 'Earlier']);
  assert.deepEqual(groups.map(group => group.sessions.map(session => session.item.sessionId)), [
    ['today'],
    ['yesterday'],
    ['future', 'earlier', 'invalid'],
  ]);
  assert.deepEqual(groups.flatMap(group => group.sessions.map(session => session.index)), [1, 2, 3, 0, 4]);
});

test('native screens wire setup preview and recovery without changing detection inputs', () => {
  const monitorOwners = readNativeMonitorSourceOwners();
  const monitor = monitorOwners.screen;
  const home = read('native-app/app/index.tsx');
  // Home copy lives in the native string catalog (Vision Task 6.1).
  const homeCopy = read('native-app/lib/strings.ts');
  const historyOwners = readHistorySourceOwners(read);
  const history = historyOwners.screen;
  const historyPreferences = read('native-app/lib/historyPreferences.ts');
  const recovery = read('native-app/lib/sessionRecoveryModel.ts');
  const recoveryStorage = read('native-app/lib/sessionRecovery.ts');

  assert.match(monitorOwners.view, /isActive=\{isRunning \|\| setupPreviewActive\}/);
  assert.match(monitorOwners.analysis, /setupPreviewActiveRef\.current && !isRunningRef\.current/);
  assert.match(monitorOwners.analysis, /return;\s*}\s*\/\/ A frame already crossing/);
  assert.match(monitorOwners.checkpoint, /SESSION_CHECKPOINT_INTERVAL_MS = 15_000/);
  assert.match(monitor, /clearCheckpoint: clearActiveSessionCheckpoint/);
  const completion = readFileSync(new URL('../native-app/lib/sessionCompletion.ts', import.meta.url), 'utf8');
  assert.match(completion, /services\.clearCheckpoint\(snapshot\.activeSessionId\)/);
  assert.match(monitor, /await saveActiveSessionCheckpoint\(\{/,
    'monitoring must reserve recovery storage before camera startup');
  assert.match(monitor, /ActiveSessionCheckpointConflictError/);
  assertCatalogCopy(monitorOwners.view, 'monitor.status.recoveryRequired', 'RECOVERY REQUIRED');
  assertCatalogCopy(monitorOwners.view, 'monitor.controls.recoveryHomeAccessibilityLabel', 'Return Home to recover the previous drive');
  assert.match(monitor, /router\.replace\('\/'\)/,
    'blocked direct navigation must provide a clear route back through recovery');
  assert.match(monitor, /reservedSessionId && !monitoringStarted/,
    'an interrupted startup must release only its own reservation');
  assert.match(recoveryStorage, /hasConflictingActiveSessionCheckpoint\(stored, checkpoint\.sessionId\)/);
  assert.match(recoveryStorage, /throw new ActiveSessionCheckpointConflictError\(\)/);
  assert.match(home, /recoveredSessionFromCheckpoint/);
  assert.match(home, /\{copy\.recoveryRecovered\.title\}/);
  assert.match(homeCopy, /title: 'Previous drive recovered'/);
  assert.match(home, /prependRecoveredSession\(sessions, recovered\)/);
  assert.match(home, /must never replace the complete record with an older partial copy/);
  assert.match(home, /setRecoveryState\('error'\)/, 'a failed recovery check must become visible');
  assert.match(home, /accessibilityLabel=\{copy\.recoveryError\.retryAccessibilityLabel\}/, 'failed recovery must provide an accessible retry');
  assert.match(homeCopy, /retryAccessibilityLabel: 'Retry previous drive recovery'/);
  assert.match(home, /recoveryState === 'checking' \|\| recoveryState === 'error'/, 'unresolved recovery must block a new session');
  assert.match(home, /disabled=\{recoveryBlocksStart\}/, 'the pre-drive action must stay disabled until recovery resolves');
  assert.match(home, /busy: recoveryState === 'checking'/, 'the recovery check must expose its pending state');
  assert.match(home, /\{copy\.recoveryChecking\.title\}/);
  assert.match(homeCopy, /title: 'Checking the previous drive'/);
  assert.match(home, /copy\.start\.errorHint/);
  assert.match(homeCopy, /errorHint: 'Retry previous drive recovery before starting another session'/);
  assert.doesNotMatch(home, /recoverInterruptedDrive\(\)\.catch\(\(\) => \{\}\)/, 'recovery failures must not be silently swallowed');
  assertCatalogCopy(historyOwners.card, "history.card.recoveredTitle", "Recovered local checkpoint");
  assert.match(historyOwners.viewModel, /sessions\.filter\(item => !item\.recoveredFromInterruption\)/);
  assertCatalogCopy(historyOwners.pilot, "history.pilot.checkpointNote", "Only complete reviewed sessions recorded on Medium count here. Recovered partial sessions are excluded. Ratings stay on this iPhone.");
  assert.match(historyPreferences, /type HistoryFilter = 'all' \| 'needs-review' \| 'reviewed' \| 'recovered'/);
  assert.match(historyOwners.filters, /accessibilityState=\{\{ selected \}\}/, 'history filters must expose their selected state');
  assert.match(history, /group\.sessions\.map\(\(\{ item, index: i \}\)/, 'grouped filtered edits must retain their original stored index');
  assert.match(history, /accessibilityLabel=\{formatString\(strings\.history\.screen\.groupAccessibilityLabel, \{ group: group\.label, count: group\.sessions\.length, sessions: group\.sessions\.length === 1 \? strings\.history\.common\.session : strings\.history\.common\.sessions \}\)\}/, 'date groups must announce their label and session count');
  assertCatalogCopy(history, 'history.screen.groupAccessibilityLabel', '{group}, {count} {sessions}');
  assertCatalogCopy(history, 'history.common.session', 'session');
  assertCatalogCopy(history, 'history.common.sessions', 'sessions');
  assert.match(historyOwners.card, /cardNeedsReview/);
  assert.match(historyOwners.card, /cardRecovered/);
  assert.match(historyOwners.viewModel, /const visibleReviewQueue = historyReviewQueue\(filteredSessions\)/);
  assert.match(historyOwners.viewModel, /const nextReviewSession = visibleReviewQueue\[0\]/);
  assert.match(history, /chooseHistoryFilter\('needs-review'\)/);
  assert.match(history, /setExpandedSessions\(current => \(\{ \.\.\.current, \[key\]: true \}\)\)/);
  assertCatalogCopy(historyOwners.filters, "history.filters.continueAccessibilityLabel", "Continue reviewing the next shown unfinished session from {date}");
  assert.match(historyOwners.viewModel, /item\.sensitivity === 'medium' && hasCompleteHistoryReview\(item\)/, 'pilot progress must count only complete Medium reviews');
  assert.match(historyOwners.card, /getSessionReviewProgress\(historyReviewInput\(item\)\)/, 'each session must calculate guided review progress');
  assertCatalogCopy(historyOwners.card, "history.card.finishReview", "Finish this review");
  assert.match(historyOwners.card, /reviewProgress\.missingSummary/);
  assert.match(historyOwners.card, /accessibilityLiveRegion="polite"/, 'review progress changes must be announced');
  assert.match(historyOwners.reviewModel, /const unfinished = incompleteSessionReviewQueue\(/);
  assert.match(history, /const queue = currentReviewQueue\(index\)/);
  assert.match(history, /text: strings\.history\.alerts\.reviewNext/);
  assertCatalogCopy(history, 'history.alerts.reviewNext', 'Review Next');
  assert.match(history, /chooseHistoryFilter\('needs-review'\)/);
  assert.match(history, /pendingReviewScrollRef\.current = key/);
  assert.match(historyOwners.card, /accessibilityRole="alert" style=\{s\.reviewQueueMessage\}/);
  assert.match(history, /commitSucceeded = await commitSessionHistoryEdit/);
  assert.match(history, /operationCompleted && commitSucceeded && completesReview/);
  assert.match(historyOwners.viewModel, /summarizePilotCoverage\(reviewedMedium\)/);
  assert.match(historyOwners.pilot, /formatString\(strings\.history\.progress\.stillNeeded, \{ items: pilotCoverage\.missingLabels\.join\(', '\) \}\)/);
  assertCatalogCopy(historyOwners.pilot, 'history.progress.stillNeeded', 'Still needed: {items}');
  assertCatalogCopy(historyOwners.pilot, "history.pilot.coverageCaution", "Coverage prevents obvious gaps; one session in a condition is not enough to establish accuracy.");
  assert.match(historyOwners.share, /buildPilotProgressExport\(sessions\.map\(historyReviewInput\), CHECKPOINT_TARGET\)/);
  assertCatalogCopy(historyOwners.pilot, "history.pilot.shareTitle", "Share pilot progress");
  assertCatalogCopy(historyOwners.pilot, "history.pilot.shareDetail", "All history · aggregate counts only · no session or driver identifiers");
  assert.match(historyOwners.filters, /formatString\(strings\.history\.filters\.results, \{ scope: selectedScope, shown: filteredSessions\.length, period: periodSessions\.length, recovered: shownRecoveredCount, saved: sessionCount \}\)/);
  assertCatalogCopy(historyOwners.filters, 'history.filters.results', '{scope} · Showing {shown} of {period} sessions in this period · {recovered} shown recovered partial sessions · {saved} saved overall');
  assertCatalogCopy(history, "history.screen.emptyFiltersTitle", "No sessions match these filters");
  assert.match(history, /AsyncStorage\.setItem\(HISTORY_FILTER_KEY, filter\)/);
  assert.match(historyOwners.viewModel, /sortIndexedSessions\(sessions, historyView\.sort\)/);
  assert.match(history, /filterRevisionRef\.current === filterRevision/, 'a late preference load must not replace a newer filter choice');
  assert.match(historyOwners.styles, /filterButton: \{ minHeight: 44/);
  assert.doesNotMatch(recovery, /cameraFrame|video|audio|location|gps/i);
});

test('pre-drive and Settings explain required versus optional setup', () => {
  const preDrive = read('native-app/app/pre-drive.tsx');
  const settings = read('native-app/app/settings.tsx');
  assertCatalogCopy(preDrive, "preDrive.confirmations.eyebrow", "FINAL SAFETY CONFIRMATION");
  assert.match(preDrive, /checked\.filter\(Boolean\)\.length/);
  assertCatalogCopy(preDrive, "preDrive.health.description", "Optional context from recent sleep and heart rate variability. Only a small summary is kept in this iPhone's protected storage; it never decides whether you are safe to drive.");
  assert.match(preDrive, /accessibilityLabel=\{healthSnapshot \?/);
  assert.match(preDrive, /accessibilityLabel=\{strings\.preDrive\.continueAction\.accessibility\}/);
  assertCatalogCopy(preDrive, 'preDrive.continueAction.accessibility', 'Continue to monitoring');
  assert.match(preDrive, /accessibilityHint=\{ready \?/);
  assert.match(preDrive, /healthMetrics: \{ flexDirection: 'row', flexWrap: 'wrap'/);
  assertCatalogCopy(settings, "settings.screen.priorityDetail", "The iPhone camera and at least one phone alert are the primary setup. Watch, headphones, Health, and cloud sync are optional additions.");
  assertCatalogCopy(settings, "settings.screen.priorityDetail", "The iPhone camera and at least one phone alert are the primary setup. Watch, headphones, Health, and cloud sync are optional additions.");
});

test('Settings exposes scoped local-data controls without implying cloud deletion', () => {
  const settings = read('native-app/app/settings.tsx');
  const historyStorage = read('native-app/lib/sessionHistory.ts');
  const recoveryStorage = read('native-app/lib/sessionRecovery.ts');

  assertCatalogCopy(settings, "settings.localData.title", "PRIVACY & LOCAL DATA");
  assertCatalogCopy(settings, "settings.localData.cloudDetail", "Cloud session summaries are separate and sync only when you enable cloud sync while signed in. Deleting local data here does not delete cloud records.");
  assertCatalogCopy(settings, "settings.localData.delete.accessibility", "Delete all local session history");
  assertCatalogCopy(settings, "settings.localData.review.title", "Review or export local history");
  assertCatalogCopy(settings, "settings.localData.review.detail", "Open saved summaries and share a privacy-limited text copy before deleting anything.");
  assert.match(settings, /\{ text: strings\.settings\.localData\.delete\.reviewFirst, onPress: \(\) => router\.push\('\/history'\) \}/);
  assertCatalogCopy(settings, 'settings.localData.delete.reviewFirst', 'Review First');
  assertCatalogCopy(settings, "settings.localData.recovery.accessibility", "Clear interrupted-drive recovery data");
  assertCatalogCopy(settings, "settings.localData.delete.confirmDetail", "This permanently removes every local session summary, review, and diagnostic from this iPhone. You can review or share a privacy-limited text copy first. Cloud records are not changed. This cannot be undone.");
  assert.match(settings, /clearSessionHistory\(\)/);
  assert.match(settings, /clearActiveSessionCheckpoint\(recoverySessionId\)/);
  assert.doesNotMatch(settings, /AsyncStorage\.clear/);
  assert.match(historyStorage, /historyQueue\.then\(\(\) => AsyncStorage\.removeItem\(HISTORY_KEY\)\)/);
  assert.match(recoveryStorage, /AsyncStorage\.removeItem\(ACTIVE_SESSION_KEY\)/);
});

test('Settings fails closed when local-data status is unavailable and offers retry', () => {
  const settings = read('native-app/app/settings.tsx');
  assert.match(settings, /localDataStatusRunnerRef\.current\.run/);
  assert.match(settings, /setLocalSessionCount\(null\)/);
  assert.match(settings, /setRecoveryDataPresent\(null\)/);
  assert.match(settings, /localSessionCount === null/);
  assert.match(settings, /recoverySessionId === null && !recoveryDataUnreadable/);
  assertCatalogCopy(settings, "settings.localData.unconfirmedDetail", "Destructive controls stay unavailable until Occulert confirms what is stored on this iPhone.");
  assert.match(settings, /accessibilityLabel=\{strings\.settings\.localData\.retryAccessibility\}/);
  assertCatalogCopy(settings, 'settings.localData.retryAccessibility', 'Retry local data status check');
  assert.match(settings, /disabled=\{localHistoryDeleteDisabled\}/);
  assert.match(settings, /disabled=\{recoveryDeleteDisabled\}/);
});

test('Home and Settings allow key rows to grow with larger text', () => {
  const home = read('native-app/app/index.tsx');
  const settings = read('native-app/app/settings.tsx');
  assert.match(home, /topRow: \{ flexDirection: 'row', flexWrap: 'wrap'/);
  assert.match(home, /linkButton: \{ minHeight: 70[^\n]+paddingVertical: 12/);
  assert.match(settings, /rowL:\{minWidth:0/);
  assert.match(settings, /rowCopy:\{minWidth:0,flex:1\}/);
  assert.match(settings, /localDataAction:\{minHeight:64/);
});

test('system accessibility preferences disable decorative glass and motion only', () => {
  assert.equal(shouldUseGlassEffect(true, false), true);
  assert.equal(shouldUseGlassEffect(true, true), false);
  assert.equal(shouldUseGlassEffect(false, false), false);
  assert.equal(modalAnimationType(false), 'fade');
  assert.equal(modalAnimationType(true), 'none');

  const hook = read('native-app/hooks/useAccessibilityPreferences.ts');
  const glass = read('native-app/components/GlassSurface.tsx');
  const alerts = read('native-app/components/AlertSystem.tsx');
  const monitorOwners = readNativeMonitorSourceOwners();
  const monitor = monitorOwners.screen;
  assert.match(hook, /isReduceMotionEnabled\(\)/);
  assert.match(hook, /isReduceTransparencyEnabled\(\)/);
  assert.match(hook, /motionRevision === initialMotionRevision/);
  assert.match(hook, /transparencyRevision === initialTransparencyRevision/);
  assert.match(hook, /motionSubscription\.remove\(\)/);
  assert.match(hook, /transparencySubscription\.remove\(\)/);
  assert.match(glass, /shouldUseGlassEffect/);
  assert.match(glass, /reduceTransparency && styles\.opaqueFallback/);
  assert.match(glass, /!reduceTransparency && <View style=\{\[styles\.orb/);
  assert.match(alerts, /if \(reduceMotion\) \{\s*pulse\.stopAnimation\(\);\s*pulse\.setValue\(1\)/);
  assert.match(alerts, /const deliveryPlan = alertDeliveryPlan\(lv\)/);
  assert.match(alerts, /preferences\.hapticEnabled/);
  assert.match(alerts, /preferences\.audioEnabled/);
  assert.match(monitorOwners.view, /animationType=\{modalAnimationType\(reduceMotion\)\}/);
});

test('reusable setup controls expose labels, states, hints, and large-text layouts', () => {
  const sensitivity = read('native-app/components/SensitivitySlider.tsx');
  const cloud = read('native-app/components/CloudSyncCard.tsx');
  const readiness = read('native-app/components/ParkedReadinessCard.tsx');
  const cameraSetup = read('native-app/components/CameraSetupGuide.tsx');

  assert.match(sensitivity, /accessibilityRole="radiogroup"/);
  assert.match(sensitivity, /accessibilityRole="radio"/);
  assert.match(sensitivity, /accessibilityHint=\{SENSITIVITY_PRESETS\[l\]\.description\}/);
  assert.match(sensitivity, /row:\s+\{ flexDirection:'row', flexWrap:'wrap'/);
  assert.match(sensitivity, /minHeight:48/);

  assert.match(cloud, /accessibilityLabel=\{strings\.settings\.cloud\.checkingAccessibility\}/);
  assertCatalogCopy(cloud, 'settings.cloud.checkingAccessibility', 'Checking cloud sync status');
  assert.match(cloud, /accessibilityLabel=\{busy \? strings\.settings\.cloud\.signIn\.busyAccessibility/);
  assertCatalogCopy(cloud, 'settings.cloud.signIn.busyAccessibility', 'Signing in to cloud account');
  assert.match(cloud, /accessibilityState=\{\{ disabled: busy \|\| !state\.available, busy \}\}/);
  assert.match(cloud, /accessibilityHint=\{strings\.settings\.cloud\.signOut\.hint\}/);
  assertCatalogCopy(cloud, 'settings.cloud.signOut.hint', 'Signs out on this device without deleting local history');
  assert.match(cloud, /accessibilityHint=\{strings\.settings\.cloud\.sharing\.hint\}/);
  assertCatalogCopy(cloud, 'settings.cloud.sharing.hint', 'Controls protected cloud syncing; local history remains available when off');
  assert.doesNotMatch(cloud, /numberOfLines=\{1\}/);
  assert.match(cloud, /titleRow: \{ minHeight: 48[^\n]+flexWrap: 'wrap'/);
  assert.match(cloud, /linkBtn: \{ minHeight: 44/);

  assert.match(readiness, /accessibilityLabel=\{stabilityBusy \? strings\.preDrive\.readiness\.stability\.busyAccessibility/);
  assertCatalogCopy(readiness, 'preDrive.readiness.stability.busyAccessibility', 'Testing both camera streams');
  assert.match(readiness, /accessibilityLabel=\{busy \? strings\.preDrive\.readiness\.refreshBusyAccessibility/);
  assertCatalogCopy(readiness, 'preDrive.readiness.refreshBusyAccessibility', 'Checking connected devices');
  assert.match(readiness, /accessibilityLabel=\{strings\.preDrive\.readiness\.alertCheckAccessibility\}/);
  assertCatalogCopy(readiness, 'preDrive.readiness.alertCheckAccessibility', 'Check phone and Watch alerts while parked');
  assert.match(cameraSetup, /accessibilityRole="summary"/);
  assert.match(cameraSetup, /accessibilityLabel=\{active \? strings\.monitor\.cameraCheck\.pauseAccessibilityLabel/);
  assertCatalogCopy(cameraSetup, 'monitor.cameraCheck.pauseAccessibilityLabel', 'Pause parked camera check');
  assert.match(cameraSetup, /copy: \{ minWidth: 0, flex: 1 \}/);
  assert.match(cameraSetup, /buttonText:[^\n]+textAlign: 'center'/);
});

test('safe-stop choices remain readable and accessible at larger text sizes', () => {
  const monitorOwners = readNativeMonitorSourceOwners();
  const monitor = monitorOwners.screen;
  assert.match(monitorOwners.view, /accessibilityLabel=\{strings\.monitor\.safeStop\.accessibilityLabel\}/);
  assertCatalogCopy(monitorOwners.view, 'monitor.safeStop.accessibilityLabel', 'Safe stop options');
  assert.match(monitorOwners.view, /accessibilityViewIsModal/);
  assert.match(monitorOwners.view, /accessibilityHint=\{formatString\(strings\.monitor\.safeStop\.optionHint, \{ detail: option\.detail \}\)\}/);
  assertCatalogCopy(monitorOwners.view, 'monitor.safeStop.optionHint', '{detail}. Ends monitoring, saves this drive, then opens Maps.');
  assert.match(monitorOwners.styles, /safeStopOption: \{\s*minHeight: 64/);
  assert.match(monitorOwners.styles, /safeStopCancel: \{ minHeight: 44/);
});

test('connected-device readiness refresh remains single-flight', () => {
  const settings = read('native-app/app/settings.tsx');
  assert.match(settings, /deviceRefreshRunnerRef\.current\.run/);
  assertCatalogCopy(settings, "settings.connections.refreshAction", "REFRESH CONNECTIONS");
  assert.match(settings, /Promise\.all\(\[\s*getWatchStatus\(\),\s*getWatchAlertsEnabled\(true\),\s*getHeadphoneMotionStatus\(\)/);
});

test('parked dual-camera probe measures an Apple capture graph without starting capture', () => {
  const nativeProbe = read(
    'native-app/modules/occulert-device-condition/ios/OcculertDeviceConditionModule.swift',
  );
  const sources = read('native-app/lib/deviceReadinessSources.ts');
  const probeStart = nativeProbe.indexOf('private static func probeMultiCamConfiguration');
  const probeEnd = nativeProbe.indexOf('private static func runMultiCamStabilityTest', probeStart);
  const probeFunction = nativeProbe.slice(probeStart, probeEnd);

  assert.ok(probeStart >= 0 && probeEnd > probeStart, 'configuration probe must be present');
  assert.match(probeFunction, /buildMultiCamGraph\(directions: directions\)/);
  assert.match(probeFunction, /session\.hardwareCost/);
  assert.match(probeFunction, /session\.systemPressureCost/);
  assert.doesNotMatch(probeFunction, /startRunning\(\)/);
  assert.match(sources, /Camera\.getCameraPermissionStatus\(\) === 'granted'/);
  assert.match(sources, /await probeMultiCamConfiguration\(\)/);
});

test('live parked test is bounded, counts both streams, and protects the driver camera', () => {
  const nativeProbe = read(
    'native-app/modules/occulert-device-condition/ios/OcculertDeviceConditionModule.swift',
  );
  const readinessCard = read('native-app/components/ParkedReadinessCard.tsx');
  const start = nativeProbe.indexOf('private static func runMultiCamStabilityTest');
  const end = nativeProbe.indexOf('private static func buildMultiCamGraph', start);
  const stabilityFunction = nativeProbe.slice(start, end);

  assert.ok(start >= 0 && end > start, 'stability test must be present');
  assert.match(stabilityFunction, /min\(max\(requestedDurationMs, 3_000\), 10_000\)/);
  assert.match(stabilityFunction, /session\.startRunning\(\)/);
  assert.match(stabilityFunction, /session\.stopRunning\(\)/);
  assert.match(stabilityFunction, /backConnection\.isEnabled = false/);
  assert.match(stabilityFunction, /withExtendedLifetime\(\(graph\.frontCounter, graph\.backCounter\)\)/);
  assert.match(stabilityFunction, /graph\.window\.begin\(\)\s+graph\.session\.startRunning\(\)/);
  assert.match(stabilityFunction, /while graph\.window\.elapsedMs < durationMs/);
  assert.match(stabilityFunction, /isInterrupted \{\s+return stabilityResult\(state: "sessionFailed"/);
  assert.match(stabilityFunction, /let summary = graph\.window\.finish\(\)/);
  assert.match(stabilityFunction, /summary\.frontFrames == 0/);
  assert.match(stabilityFunction, /summary\.roadFrames == 0/);
  assert.match(nativeProbe, /frontCounter = OcculertFrameCounter\(window: window, driver: true\)/);
  assert.match(nativeProbe, /backCounter = OcculertFrameCounter\(window: window, driver: false\)/);
  assert.match(readinessCard, /result\.frontMaxSilenceMs != null && result\.frontEndSilenceMs != null/);
  assert.match(stabilityFunction, /roadStreamStayedEnabled/);
  assert.match(nativeProbe, /OcculertFrameCounter/);
  assertCatalogCopy(readinessCard, "preDrive.readiness.stability.action", "Run parked camera test");
  assertCatalogCopy(readinessCard, "preDrive.readiness.stability.detail", "Runs both cameras for five seconds, counts frames, then stops. No images or video are saved.");
  assertCatalogCopy(readinessCard, "preDrive.readiness.stability.busyAction", "Testing for 5 seconds…");
});
