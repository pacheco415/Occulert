import { setCameraControlsDisabled, refreshCameraChoices, openSelectedCamera, clearCameraTrackGuards, attachCameraTrackGuards, cameraRecoveryGuidance, beginCameraViewportObservation, endCameraViewportObservation } from "./camera.js";
import { detectorFailureStopping, discardFaceMesh, initModel, verifyFirstInference, loop, framePerformanceSnapshot, set_processingFrame, set_detectorFailureStopping, set_consecutiveInferenceFailures, set_lastDetectionResultAt } from "./detector.js";
import "./calibration.js";
import { startGPS, stopGPS, riskText, fleetPayload, resetTrackingCue, beginEyeCoverage, setEyeCoverageCalibration, stopEyeCoverage, eyeCoveragePercentage } from "./metrics.js";
import { alerts, escalationLevel, _alertTestOwner, beginAlertAudioScope, releaseAlertAudioScope, clearParkedAlertTest, resetBreakReminder, dismissBreak, triggerBreakCheck, set_alerts, set_lastAlert, set_escalationLevel } from "./alerts.js";
import { createLocalDriverId, migrateLocalDriverIdentity, saveLocalSessionHistory, setMonitoringUi } from "./storage-history.js";
import { beginBackendSession, detachBackendSession, finishBackendSession, pushFleet, initCloud, clearParkedAlertConfirmation } from "./cloud-sync.js";
export const start = startMonitoring;
export const stop = stopMonitoring;
// Generated from the final driver asset mapping by the release tool.
export const WEB_APP_VERSION = 'web-v154';
export const EXPERIMENT_HELPER_INTEGRITY = "sha256-ebQdgtjnNYbflnc+K4yuZ8VPWZMByZjze4y37uag3/o=";
/** @type {Readonly<DriverExperimentFlags>} */
export const experimentFlags = (() => {
    try {
        const q = new URLSearchParams(window.location?.search || ''), yes = (k, v) => q.getAll(k).length === 1 && q.get(k) === v;
        const f = { elapsed: yes('fatigue-timing', 'elapsed'), pixels: yes('ear-units', 'pixels'), tasks: yes('detector', 'tasks'), noface: yes('noface-escalation', '1'), timePerclos: yes('perclos', 'time'), pitch: yes('pitch-gate', '1'), distractionConfidence: yes('distraction-confidence', 'stable'), observer: yes('observer', '1'), calibrationMin: yes('calibration-min', '12'), eyeVisibility: yes('eye-visibility', '1'), turnFatigue: yes('turn-fatigue', 'hold'), perclosTurn: yes('perclos-turn', 'exclude') };
        const names = Object.keys(f).filter(k => f[k]).sort();
        return Object.freeze({ ...f, names: Object.freeze(names), any: names.length > 0, primary: names.some(k => !['tasks', 'distractionConfidence', 'observer', 'calibrationMin', 'eyeVisibility', 'turnFatigue', 'perclosTurn'].includes(k)), delegate: yes('tasks-delegate', 'cpu') ? 'CPU' : 'GPU' });
    }
    catch (_) {
        return Object.freeze({ any: false, primary: false, names: Object.freeze([]) });
    }
})();
// Parked legacy-calibration sample minimum; no detector/controller mode switch.
export const calibrationMinimumSamples = experimentFlags.calibrationMin ? 12 : 1;
export let experimentController = /** @type {MountedExperimentController|null} */ (null), experimentGeneration = 0, experimentSessionSummary = null, experimentStopping = false;
export function startupAllowsMonitoring() { return typeof window.OcculertStartup?.isReady === 'function' && window.OcculertStartup.isReady() === true; }
let preferenceStorageNoticeShown = false;
function showPreferenceStorageNotice() {
    try {
        if (preferenceStorageNoticeShown)
            return;
        const controls = document.getElementById('parkedControls');
        if (!controls)
            return;
        const note = document.createElement('p');
        note.id = 'preferenceStorageNotice';
        note.className = 'small';
        note.setAttribute('role', 'status');
        note.textContent = "Settings won't be saved on this device.";
        controls.prepend(note);
        preferenceStorageNoticeShown = true;
    }
    catch (_) { }
}
/** @param {string} key @returns {string|null} */
export function getPreference(key) {
    try { return localStorage.getItem(key); }
    catch (_) { showPreferenceStorageNotice(); return null; }
}
/** @param {string} key @param {string} value @returns {boolean} */
export function setPreference(key, value) {
    try { localStorage.setItem(key, value); return true; }
    catch (_) { showPreferenceStorageNotice(); return false; }
}
export const INTENSITIES = ['dim', 'standard', 'bright'];
export const INTENSITY_ICONS = { dim: '🔅', standard: '🔆', bright: '☀️' };
export const INTENSITY_LABELS = { dim: 'Dim', standard: 'Standard', bright: 'Bright' };
export function applyIntensity(val) {
    val = INTENSITIES.includes(val) ? val : 'standard';
    document.documentElement.setAttribute('data-intensity', val);
    const btn = document.getElementById('intensityToggle');
    const icon = document.getElementById('intensityIcon');
    const label = document.getElementById('intensityLabel');
    if (btn)
        btn.title = 'Display: ' + INTENSITY_LABELS[val] + ' — click to cycle';
    if (icon)
        icon.textContent = INTENSITY_ICONS[val];
    if (label)
        label.textContent = INTENSITY_LABELS[val];
    document.querySelectorAll('.preset-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.intensity === val);
    });
    setPreference('occulert-intensity', val);
    // Update meta theme-color so mobile chrome matches
    const mc = { dim: '#020508', standard: '#050a0f', bright: '#0d1f30' };
    let meta = document.querySelector('meta[name="theme-color"]');
    if (meta)
        meta.content = mc[val];
}
document.getElementById('intensityToggle').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-intensity') || 'standard';
    const next = INTENSITIES[(INTENSITIES.indexOf(cur) + 1) % INTENSITIES.length];
    applyIntensity(next);
});
document.querySelectorAll('.preset-btn').forEach(btn => {
    btn.addEventListener('click', () => applyIntensity(btn.dataset.intensity));
});
(function () {
    const saved = getPreference('occulert-intensity');
    applyIntensity(saved || 'standard');
})();
export const $ = id => document.getElementById(id), video = /** @type {HTMLVideoElement} */ ($('video')), canvas = /** @type {HTMLCanvasElement} */ ($('canvas')), ctx = canvas.getContext('2d'), statusEl = $('status'), startBtn = /** @type {HTMLButtonElement} */ ($('startBtn')), demoBtn = $('demoBtn'), overlay = $('overlay'), overlayTitle = $('overlayTitle'), overlayText = $('overlayText'), overlayHint = $('overlayHint'), stateCard = $('stateCard'), driveStateEl = $('driveState'), driveHintEl = $('driveHint'), fatigueEl = $('fatigue'), confidenceEl = $('confidence'), calibrationEl = $('calibration'), calibrationFill = $('calibrationFill'), faceStateEl = $('faceState'), earEl = $('ear'), alertsEl = /** @type {CoercingTextElement} */ ($('alerts')), riskEl = $('risk'), riskDetailEl = $('riskDetail'), fatigueFill = $('fatigueFill'), confidenceFill = $('confidenceFill'), alertScreen = /** @type {HTMLElement} */ ($('alertScreen')), alertTitle = /** @type {HTMLElement} */ ($('alertTitle')), alertSub = /** @type {HTMLElement} */ ($('alertSub')), logEl = $('log'), reportEl = $('report'), nodsEl = $('nods'), syncEl = $('sync'), gpsEl = $('gps'), locationEl = $('location'), perclosEl = $('perclos'), microsleepsEl = $('microsleeps'), distractionEl = $('distraction'), escalationEl = $('escalation'), gpsConsent = $('gpsConsent'), cloudConsent = $('cloudConsent'), sessionTimerEl = $('sessionTimer'), nightOpacity = /** @type {HTMLInputElement} */ ($('nightOpacity')), nightVal = $('nightVal'), phoneGuide = $('phoneGuide'), calHint = $('calHint'), cameraSourceRow = $('cameraSourceRow'), cameraSourceSelect = $('cameraSourceSelect'), cameraSourceHint = $('cameraSourceHint'), cameraRefreshBtn = $('cameraRefreshBtn');
export let timerInterval = null;
export function startTimer() {
    resetBreakReminder();
    let lastBreakCheck = Date.now();
    if (timerInterval)
        clearInterval(timerInterval);
    timerInterval = setInterval(() => {
        if (!sessionStart) {
            sessionTimerEl.textContent = '00:00';
            return;
        }
        const now = Date.now();
        const elapsed = Math.floor((now - sessionStart) / 1000);
        const m = Math.floor(elapsed / 60).toString().padStart(2, '0');
        const s = (elapsed % 60).toString().padStart(2, '0');
        sessionTimerEl.textContent = m + ':' + s;
        if (running && now - lastBreakCheck >= 60_000) {
            lastBreakCheck = now;
            triggerBreakCheck();
        }
    }, 1000);
}
export function stopTimer() {
    dismissBreak();
    if (timerInterval)
        clearInterval(timerInterval);
    timerInterval = null;
    sessionTimerEl.textContent = '00:00';
}
export const CAMERA_DEVICE_STORAGE_KEY = 'occulert-camera-device-id';
export let availableCameraDevices = [], cameraLabelsRevealed = false, unavailableCameraDeviceId = '', guardedCameraTrack = null, cameraMuteTimer = null, cameraFailureStopping = false;
nightOpacity.addEventListener('input', () => {
    const v = nightOpacity.value;
    nightVal.textContent = v + '%';
    alertScreen.style.background = 'rgba(255,51,68,' + v / 100 + ')';
});
alertScreen.style.background = 'rgba(255,51,68,' + nightOpacity.value / 100 + ')';
export let wakeLock = null, running = false, starting = false, startCancelled = false, stream = /** @type {MediaStream|null} */ (null), detectionResultGeneration = 0, raf = null, lastRender = 0, fatigue = 0, confidence = 0, earHistory = [], sessionStart = 0, maxFatigue = 0, fatigueSampleSum = 0, fatigueSampleCount = 0, noseYHistory = [], headNods = 0, lastNod = 0, lastFleetPush = 0, cloudReady = false, backendSessionId = null, backendSessionPromise = null, backendEventQueue = Promise.resolve(), backendSessionGeneration = 0, backendSessionScope = null, cloudConsentRevision = 0, cloudSummaryOutbox = null, cloudSummaryClearPending = false, driverId = migrateLocalDriverIdentity(getPreference('occulert-driver-id')), gpsWatch = null, lastPosition = null, routePoints = [], distanceMeters = 0, perclosWindow = [], eyesClosedSince = 0, microsleeps = 0, lastMicro = 0, turnedSince = 0, totalDistractionMs = 0, calibrating = false, calibrated = false, calibrationUntil = 0, calibrationSamples = [], baselineEAR = .28, baseClosedThreshold = .18, baseWatchThreshold = .22, eyeClosedThreshold = .18, eyeWatchThreshold = .22, noFaceSince = 0, lastFaceSeen = 0, hiddenAt = 0, performanceSamples = [], processedFrames = 0, performanceSessionStart = 0;
export const LEFT = [362, 385, 387, 263, 373, 380], RIGHT = [33, 160, 158, 133, 153, 144], PROCESS_INTERVAL = 135, RENDER_INTERVAL = 180, FLEET_PUSH_INTERVAL = 5000, CALIBRATION_MS = 3200, DETECTION_INFERENCE_TIMEOUT_MS = 3000, DETECTION_CLOSE_TIMEOUT_MS = 750;
window.OcculertPerformance = Object.freeze({ snapshot: framePerformanceSnapshot });
export function log(msg) {
    const d = document.createElement('div');
    d.className = 'event';
    d.textContent = new Date().toLocaleTimeString() + ': ' + msg;
    logEl.prepend(d);
    while (logEl.children.length > 14)
        logEl.lastChild.remove();
}
export function setOverlay(title, text, hint, showGuide) {
    overlayTitle.textContent = title;
    overlayText.innerHTML = text;
    overlayHint.innerHTML = hint || '';
    if (phoneGuide)
        phoneGuide.style.display = showGuide === false ? 'none' : '';
    overlay.classList.remove('hide');
}
/** @param {HTMLElement|null} el @param {string|null|undefined} k @param {string} en @param {object} [p] */
export function uiText(el, k, en, p) {
    if (el) {
        if (k) {
            try {
                const value = window.OcculertDriverI18n?.get(k, p);
                if (typeof value === 'string' && value) en = value;
            } catch (_) { }
            const binding = JSON.stringify([k, p]);
            if (el.dataset.driverText !== binding) el.dataset.driverText = binding;
        } else {
            delete el.dataset.driverText;
            el.lang = 'en';
            el.dir = 'ltr';
        }
        if (el.textContent !== en) el.textContent = en;
    }
}
export function appendEyeCoverageSummary(summary) {
    const line = document.createElement('div'), percent = eyeCoveragePercentage(summary);
    line.id = 'eyeCoverageSummary';
    line.style.marginTop = '1em';
    if (percent === null)
        uiText(line, 'report.eyeCoverageUnknown', 'Eyes detected: Unknown');
    else
        uiText(line, 'report.eyeCoverage', 'Eyes detected: ' + percent + '% of session', { percent });
    reportEl.appendChild(line);
}
export function uiState(l, h, key) {
    uiText(driveStateEl, key, l);
    uiText(statusEl, key, l);
    uiText(driveHintEl, null, h);
}
export function pauseUi() {
    setOverlay('Monitoring Paused', 'Monitoring did not start because Occulert left the foreground.', 'Return to Occulert and press Start Monitoring again only when safely parked.', false);
}
export function render(ear) {
    if (!startupAllowsMonitoring()) {
        window.OcculertStartup?.refresh?.();
        return;
    }
    const now = Date.now();
    if (!ear && now - lastRender < RENDER_INTERVAL)
        return;
    lastRender = now;
    fatigueEl.textContent = Math.round(fatigue);
    fatigueFill.style.width = fatigue + '%';
    confidenceEl.textContent = Math.round(confidence) + '%';
    confidenceFill.style.width = confidence + '%';
    if (ear)
        earEl.textContent = ear.toFixed(3);
    // Face presence is a live camera reading; never keep showing it once the
    // camera is off, whether or not the last session was calibrated.
    if (!running)
        faceStateEl.textContent = '--';
    if (!running && !calibrated) {
        calibrationEl.textContent = 'READY';
        calibrationFill.style.width = '0%';
    }
    const [risk, riskClass] = riskText();
    riskEl.textContent = risk;
    riskDetailEl.textContent = risk;
    syncEl.textContent = cloudConsent.checked ? (cloudReady ? 'ON' : 'LOCAL') : 'LOCAL';
    escalationEl.textContent = escalationLevel;
    if (!running) {
        uiState('NOT MONITORING', 'Press Start Monitoring only when safely parked.');
        statusEl.className = 'status off';
        stateCard.className = 'card state-card idle';
        riskEl.textContent = '--';
        riskDetailEl.textContent = '--';
        if (!calibrated)
            calibrationEl.textContent = 'NOT STARTED';
    }
    else {
        const lost = noFaceSince > 0 ? 'no-face' : eyeLoss, observer = experimentFlags.observer;
        const urgent = risk === 'ALERT' || risk === 'HIGH';
        const [label, key] = lost
            ? lost === 'no-face' ? ['NO FACE', 'state.noFace'] : ['EYES NOT VISIBLE', 'state.eyesNotVisible']
            : observer ? ['PARKED OBSERVER SESSION'] : risk === 'SAFE' ? ['EYES DETECTED', 'state.eyesDetected'] : [risk];
        const hint = lost
            ? 'Camera tracking is unavailable. Alerts may be missed. Pull over safely before adjusting the phone.'
            : observer
                ? 'Independent labeling. Detector feedback is hidden. Remain safely parked.'
            : risk === 'CALIBRATING'
                ? 'Camera is starting. Keep your face centered while parked.'
                : urgent
                    ? 'Pull over safely and rest. Do not keep driving tired.'
                    : risk === 'WATCH'
                        ? 'Fatigue signs are building. Prepare to stop if needed.'
                        : 'Camera tracking is active. Stay alert; this does not mean it is safe to drive.';
        uiState(label, hint, key);
        stateCard.className = 'card state-card ' + (lost ? 'noface' : observer ? 'observer' : riskClass);
        statusEl.className = 'status ' + (lost || !observer && urgent ? 'alert' : 'on');
    }
    pushFleet();
}
/** Render now, bypassing the throttle, without inventing an EAR reading. */
export function forceRender() {
    lastRender = 0;
    render();
}
export function showStoppedReason(message) {
    uiState('MONITORING STOPPED', message);
    statusEl.className = 'status alert';
    stateCard.className = 'card state-card danger';
    stateCard.focus?.({ preventScroll: true });
    stateCard.scrollIntoView?.({ block: 'nearest' });
}
export function drawEyes(lm, color) { ctx.clearRect(0, 0, canvas.width, canvas.height); if (experimentFlags.observer) return; [LEFT, RIGHT].forEach(idx => { ctx.beginPath(); idx.forEach((i, k) => { let p = lm[i], x = p.x * canvas.width, y = p.y * canvas.height; k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath(); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke(); }); }
export function requireForegroundStart() {
    if (!startCancelled && !document.hidden)
        return;
    const error = new Error('Monitoring start cancelled because Occulert left the foreground.');
    error.name = 'AbortError';
    throw error;
}
export let localSessionId = '';
export function requestSessionWakeLock(expectedSessionId) {
    if (!navigator.wakeLock) return;
    const active = () => running && !document.hidden && localSessionId === expectedSessionId;
    let attempts = 0;
    function retry() {
        if (!active() || attempts >= 3) return;
        if (!attempts) log('Wake lock unavailable - keep screen unlocked');
        setTimeout(acquire, 500 * 2 ** attempts++);
    }
    async function acquire() {
        if (!active()) return;
        try {
            const held = await navigator.wakeLock.request('screen');
            if (!active()) { await held.release(); return; }
            wakeLock = held;
            const released = () => {
                if (wakeLock !== held) return;
                wakeLock = null;
                retry();
            };
            if (held.released) released();
            else {
                held.addEventListener?.('release', released, { once: true });
                if (!attempts) log('Screen wake lock active');
            }
        }
        catch { retry(); }
    }
    return acquire();
}
export function createLocalLifecycleOperations() {
    async function start() {
        if (!startupAllowsMonitoring())
            return;
        if (starting || detectorFailureStopping || cameraFailureStopping || experimentFlags.any && experimentStopping)
            return;
        resetTrackingCue();
        clearParkedAlertTest(_alertTestOwner);
        clearParkedAlertConfirmation();
        const audioOwner = beginAlertAudioScope();
        starting = true;
        setMonitoringUi(true);
        startCancelled = false;
        startBtn.disabled = true;
        uiText(startBtn, 'start.starting', 'STARTING...');
        uiText(driveStateEl, null, 'PREPARING MONITORING');
        uiText(driveHintEl, null, 'Stay parked while the camera and on-device model are prepared. Monitoring has not started.');
        uiText(statusEl, null, 'PREPARING');
        statusEl.className = 'status';
        setCameraControlsDisabled(true);
        setOverlay('Preparing Monitoring', 'Occulert is preparing the on-device model before opening the camera.', 'Stay parked until camera monitoring has started. GPS and cloud sync use the choices you made before starting.', false);
        try {
            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia)
                throw new Error('Camera is not supported in this browser. Try Safari or Chrome on HTTPS.');
            if (experimentFlags.any) {
                set_processingFrame(false);
                experimentGeneration++;
                await discardFaceMesh();
            }
            await initModel();
            requireForegroundStart();
            stream = await openSelectedCamera();
            requireForegroundStart();
            video.srcObject = stream;
            await video.play();
            requireForegroundStart();
            await verifyFirstInference();
            requireForegroundStart();
            await initCloud();
            requireForegroundStart();
            running = true;
            attachCameraTrackGuards(stream);
            sessionStart = Date.now();
            localSessionId = createLocalDriverId();
            startTimer();
            void requestSessionWakeLock(localSessionId);
            fatigue = 0;
            confidence = 0;
            set_alerts(0);
            set_lastAlert(0);
            headNods = 0;
            lastNod = 0;
            microsleeps = 0;
            lastMicro = 0;
            yawnCount = 0;
            lastYawn = 0;
            _mouthOpenSince = 0;
            _marHist = [];
            _sessionLog = [];
            maxFatigue = 0;
            {
                fatigueSampleSum = 0;
                fatigueSampleCount = 0;
            }
            noseYHistory = [];
            earHistory = [];
            perclosWindow = [];
            eyesClosedSince = 0;
            turnedSince = 0;
            totalDistractionMs = 0;
            set_escalationLevel(0);
            distanceMeters = 0;
            routePoints = [];
            lastPosition = null;
            noFaceSince = 0;
            lastFaceSeen = 0;
            lastRender = 0;
            set_consecutiveInferenceFailures(0);
            set_lastDetectionResultAt(Date.now());
            set_detectorFailureStopping(false);
            _trackLostSince = 0;
            _lastTrackingWarning = 0;
            eyeLoss = null;
            calibrating = true;
            resetCalibrationWindow();
            beginEyeCoverage();
            beginCameraViewportObservation();
            // Live readings and the per-session chart also start empty instead
            // of showing the previous session until the first new sample.
            clearSessionDisplays();
            locationEl.textContent = '--';
            faceStateEl.textContent = '--';
            calibrationEl.textContent = '0%';
            calibrationFill.style.width = '0%';
            reportEl.style.display = 'none';
            const feedbackCard = document.getElementById('feedbackCard');
            if (feedbackCard)
                feedbackCard.hidden = true;
            const feedbackForm = document.getElementById('feedbackForm');
            if (feedbackForm)
                feedbackForm.reset();
            const feedbackStatus = document.getElementById('feedbackStatus');
            if (feedbackStatus)
                feedbackStatus.textContent = '';
            overlay.classList.add('hide');
            startBtn.disabled = false;
            uiText(startBtn, 'start.stop', 'STOP MONITORING');
            startBtn.className = 'btn stop';
            if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
                Notification.requestPermission().then(p => {
                    if (p === 'granted')
                        log('Notifications enabled. Watch delivery depends on iPhone notification mirroring or the verified native companion setup.');
                }).catch(() => { });
            }
            experimentSessionSummary = null;
            experimentController?.begin();
            log('Monitoring started - calibrating');
            startGPS();
            raf = requestAnimationFrame(loop);
        }
        catch (e) {
            if (experimentFlags.any) {
                experimentGeneration++;
                experimentController?.stop();
                await discardFaceMesh();
            }
            releaseAlertAudioScope(audioOwner);
            if (stream) {
                stream.getTracks().forEach(t => t.stop());
                stream = null;
            }
            video.srcObject = null;
            if (e && e.name === 'AbortError') {
                pauseUi();
                log('Monitoring start cancelled after foreground loss');
            }
            else {
                const recovery = cameraRecoveryGuidance(e);
                setOverlay(recovery.title, recovery.text, recovery.hint, false);
                if (e && e.name === 'DetectionRuntimeError')
                    await discardFaceMesh();
                log((e && e.name === 'DetectionRuntimeError' ? 'Detector' : 'Camera') + ' error: ' + (e.message || e.name || e));
            }
            uiText(startBtn, 'start.start', 'START MONITORING');
            startBtn.className = 'btn primary';
            setMonitoringUi(false);
        }
        finally {
            starting = false;
            startBtn.disabled = false;
            setCameraControlsDisabled(running || cameraFailureStopping);
            render();
        }
    }
    async function stop(options = {}) {
        const preserveOverlay = !!options.preserveOverlay;
        if (experimentFlags.any && experimentStopping)
            return;
        const stoppedEyeCoverage = stopEyeCoverage();
        running = false;
        resetTrackingCue();
        let experimentalClose = null;
        if (experimentFlags.any) {
            experimentStopping = true;
            set_processingFrame(false);
            experimentGeneration++;
            experimentSessionSummary = experimentController?.stop();
            experimentalClose = discardFaceMesh().finally(() => { experimentStopping = false; });
        }
        clearParkedAlertTest(_alertTestOwner);
        releaseAlertAudioScope();
        setMonitoringUi(false);
        calibrating = false;
        stopTimer();
        clearCameraTrackGuards();
        endCameraViewportObservation();
        const rb3 = document.getElementById('recalBtn');
        if (rb3)
            rb3.style.display = 'none';
        if (wakeLock) {
            const heldWakeLock = wakeLock;
            wakeLock = null;
            Promise.resolve().then(() => heldWakeLock.release()).catch(() => { });
        }
        if (raf)
            cancelAnimationFrame(raf);
        if (stream)
            stream.getTracks().forEach(t => t.stop());
        stream = null;
        stopGPS();
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (!preserveOverlay)
            setOverlay('AI Fatigue Monitoring', 'Supplemental prototype only. Keep your attention on the road, never rely on alerts alone, and never drive tired.<br>Press Start Monitoring only when safely parked.', '<strong>Foreground required:</strong> monitoring stops if this tab is hidden or the screen locks. Pull over safely before restarting.', true);
        uiText(startBtn, 'start.start', 'START MONITORING');
        startBtn.className = 'btn primary';
        setCameraControlsDisabled(false);
        void refreshCameraChoices();
        let p = { ...fleetPayload(), eyeCoverage: stoppedEyeCoverage };
        p = saveLocalSessionHistory(p) || p;
        let mins = sessionStart ? ((Date.now() - sessionStart) / 60000).toFixed(1) : '0.0';
        // A placeholder EAR used to bypass the throttle was shown as 0.001.
        forceRender();
        const { eyeCoverage, ...sharedReport } = p;
        pushFleet(true, sharedReport);
        reportEl.style.display = 'block';
        const feedbackCard = document.getElementById('feedbackCard');
        if (feedbackCard)
            feedbackCard.hidden = !p.savedAt;
        const calibrationFrames = p.experiment?.calibration?.samples ?? calibrationSamples.length;
        const calibrationLabel = calibrated ? `Personalized from ${calibrationFrames} frame${calibrationFrames === 1 ? '' : 's'}` : 'Default';
        const formatFatigue = value => value === null ? 'No data' : value + '/100';
        reportEl.textContent = `OCCULERT SESSION REPORT

Status: ${p.status}
Duration: ${mins} min
Safety Score: ${p.safetyScore === null ? 'Not assessed because eyes were not tracked.' : p.safetyScore + '/100'}

Calibration: ${calibrationLabel}
Open-eye EAR: ${baselineEAR.toFixed(3)}
Closed-eye threshold: ${eyeClosedThreshold.toFixed(3)}

Alerts Triggered: ${alerts}
Escalation Level: ${escalationLevel}
Head Nods Detected: ${headNods}
Microsleeps Detected: ${microsleeps}
PERCLOS: ${p.perclos === null ? 'Unavailable' : p.perclos + '%'}
Distraction Time: ${p.distractionSeconds}s
Average Fatigue: ${formatFatigue(p.avgFatigue)}
Max Fatigue: ${formatFatigue(p.maxFatigue)}

GPS Enabled: ${p.gpsEnabled ? 'Yes' : 'No'}
Distance: ${p.distanceMiles} mi
Last Location: ${p.location ? p.location.lat + ', ' + p.location.lng : 'Not available'}

Sync Mode: ${cloudConsent.checked && cloudReady ? 'Cloud + Local' : 'Local only'}
Local history: ${p.savedAt ? 'Saved' : 'Not saved — copy this report before leaving'}
Report generated: ${new Date().toLocaleString()}

Safety and liability: Occulert is a supplemental prototype only. It may miss drowsiness, may trigger false alerts, and is not a certified safety, medical, emergency, legal, employment, fleet compliance, or transportation compliance device. Do not interact with the app while driving. If tired or unsafe, pull over and rest.`;
        appendEyeCoverageSummary(eyeCoverage);
        log('Session ended');
        if (experimentalClose)
            await experimentalClose;
    }
    const startLocalSession = start;
    const stopLocalSession = stop;
    return { startLocalSession, stopLocalSession };
}
export let localLifecycle = null;
export function initializeLocalLifecycle() { localLifecycle = createLocalLifecycleOperations(); }
export async function startMonitoring() {
    if (!startupAllowsMonitoring())
        return;
    await localLifecycle.startLocalSession();
    if (running)
        backendSessionPromise = beginBackendSession();
}
export async function stopMonitoring(options = {}) { const payload = fleetPayload(), backendState = detachBackendSession(); await localLifecycle.stopLocalSession(options); await finishBackendSession(payload, backendState); }
export async function handleVisibilityChange(hidden = document.visibilityState === 'hidden') {
    if (!hidden || (!running && !starting && !stream))
        return false;
    hiddenAt = Date.now();
    log('Monitoring stopped because Occulert left the foreground');
    if (!running) {
        startCancelled = true;
        if (stream)
            stream.getTracks().forEach(track => track.stop());
        stream = null;
        video.srcObject = null;
        pauseUi();
        return true;
    }
    const pendingStop = stop();
    showStoppedReason('Monitoring stopped when Occulert left the foreground. Restart only while safely parked.');
    await pendingStop;
    return true;
}
export let yawnCount = 0, lastYawn = 0, _marHist = [], _mouthOpenSince = 0;
export const MAR_YAWN_THRESH = 0.58, YAWN_HOLD_MS = 1200, YAWN_COOLDOWN_MS = 8000;
export let _lastLightCheck = 0;
export let _trackLostSince = 0, _lastTrackingWarning = 0;
export let eyeLoss = null;
export const TRACKING_WARNING_DELAY_MS = 5000, TRACKING_WARNING_COOLDOWN_MS = 30000;
export let _lastBreakPrompt = 0;
export let _sessionLog = [];
export let _chartData = [], _chartCtx = null;
export function initChart() {
    const cv = document.getElementById('alertnessChart');
    if (!cv)
        return;
    cv.width = cv.offsetWidth || 300;
    cv.height = cv.offsetHeight || 60;
    _chartCtx = cv.getContext('2d');
}
/** Reset the per-session readouts shared by Start and "Clear on-screen
 * diagnostics": counters, live EAR/MAR readings and the alertness chart. */
export function clearSessionDisplays() {
    for (const [el, text] of [[alertsEl, '0'], [nodsEl, '0'], [microsleepsEl, '0'], [$('yawnCountEl'), '0'], [perclosEl, '0%'], [distractionEl, '0s'], [escalationEl, '0'], [earEl, '--'], [$('marEl'), '--']])
        if (el)
            el.textContent = text;
    _chartData = [];
    const cv = $('alertnessChart');
    if (_chartCtx && cv)
        _chartCtx.clearRect(0, 0, cv.width, cv.height);
}
export function updateChart(val) {
    if (!_chartCtx)
        return;
    _chartData.push({ t: Date.now(), v: isNaN(val) ? 0 : Math.min(100, Math.max(0, val)) });
    if (_chartData.length > 120)
        _chartData.shift();
    const cv = document.getElementById('alertnessChart');
    if (!cv)
        return;
    if (cv.offsetWidth > 0 && cv.width !== cv.offsetWidth) {
        cv.width = cv.offsetWidth;
        _chartCtx = cv.getContext('2d');
    }
    const w = cv.width, h = cv.height;
    _chartCtx.clearRect(0, 0, w, h);
    if (_chartData.length < 2)
        return;
    _chartCtx.strokeStyle = 'rgba(255,255,255,0.06)';
    _chartCtx.lineWidth = 1;
    [25, 50, 75].forEach(y => { const py = h - (y / 100) * h; _chartCtx.beginPath(); _chartCtx.moveTo(0, py); _chartCtx.lineTo(w, py); _chartCtx.stroke(); });
    for (let i = 1; i < _chartData.length; i++) {
        const x0 = ((i - 1) / (_chartData.length - 1)) * w, x1 = (i / (_chartData.length - 1)) * w;
        const y0 = h - (_chartData[i - 1].v / 100) * h, y1 = h - (_chartData[i].v / 100) * h;
        _chartCtx.strokeStyle = _chartData[i].v > 70 ? '#ff3344' : _chartData[i].v > 40 ? '#ffaa00' : '#00ff88';
        _chartCtx.lineWidth = 2;
        _chartCtx.beginPath();
        _chartCtx.moveTo(x0, y0);
        _chartCtx.lineTo(x1, y1);
        _chartCtx.stroke();
    }
}
export const _isIOS = (/iphone|ipad|ipod/i).test(navigator.userAgent) && !window.navigator.standalone;
export const _isAndroid = /android/i.test(navigator.userAgent);
export const _isStandalone = window.navigator.standalone === true || window.matchMedia('(display-mode:standalone)').matches;
export function triggerPWAInstall() {
    if (_isIOS && !_isStandalone) {
        // Show iOS instructions modal
        const m = document.getElementById('iosInstallModal');
        if (m) {
            m.style.display = 'flex';
            return;
        }
    }
    if (!window._pwaPrompt)
        return;
    window._pwaPrompt.prompt();
    window._pwaPrompt.userChoice.then(r => {
        if (r.outcome === 'accepted')
            log('PWA installed');
        window._pwaPrompt = null;
        const b = document.getElementById('pwaInstallBtn');
        if (b)
            b.style.display = 'none';
    });
}
export function closeIOSInstallModal() {
    const m = document.getElementById('iosInstallModal');
    if (m)
        m.style.display = 'none';
}
export const SENSITIVITY_PRESETS = {
    low: { offset: -0.03 },
    medium: { offset: 0 },
    high: { offset: 0.03 }
};
export function loadExperimentController() {
    if (window.OcculertDetectionExperiments?.createMountedController) {
        experimentController = window.OcculertDetectionExperiments.createMountedController(experimentFlags);
        return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = '/detection-experiments.v25.js';
        script.integrity = EXPERIMENT_HELPER_INTEGRITY;
        script.crossOrigin = 'anonymous';
        const timer = setTimeout(() => { script.remove(); reject(Error('Parked helper timed out')); }, 7000);
        script.onload = () => {
            clearTimeout(timer);
            try {
                experimentController = window.OcculertDetectionExperiments.createMountedController(experimentFlags);
                resolve();
            }
            catch (error) {
                reject(error);
            }
        };
        script.onerror = () => { clearTimeout(timer); reject(Error('Parked helper integrity or load failure')); };
        document.head.appendChild(script);
    });
}
export function publishDriverReadiness(core) {
    window.OcculertDriverCore = core;
    if (typeof window.OcculertStartup?.ready === 'function')
        window.OcculertStartup.ready(core);
}
export function set_availableCameraDevices(value) { availableCameraDevices = value; return value; }
export function set_cameraLabelsRevealed(value) { cameraLabelsRevealed = value; return value; }
export function set_unavailableCameraDeviceId(value) { unavailableCameraDeviceId = value; return value; }
export function set_guardedCameraTrack(value) { guardedCameraTrack = value; return value; }
export function set_cameraMuteTimer(value) { cameraMuteTimer = value; return value; }
export function set_cameraFailureStopping(value) { cameraFailureStopping = value; return value; }
export function set_running(value) { if (!value) stopEyeCoverage(); running = value; return value; }
/** @param {MediaStream|null} value */
export function set_stream(value) { stream = value; return value; }
export function set_detectionResultGeneration(value) { detectionResultGeneration = value; return value; }
export function set_raf(value) { raf = value; return value; }
export function set_fatigue(value) { fatigue = value; return value; }
export function set_confidence(value) { confidence = value; return value; }
export function set_earHistory(value) { earHistory = value; return value; }
export function set_maxFatigue(value) { maxFatigue = value; return value; }
export function set_fatigueSampleSum(value) { fatigueSampleSum = value; return value; }
export function set_fatigueSampleCount(value) { fatigueSampleCount = value; return value; }
export function set_noseYHistory(value) { noseYHistory = value; return value; }
export function set_headNods(value) { headNods = value; return value; }
export function set_lastNod(value) { lastNod = value; return value; }
export function set_lastFleetPush(value) { lastFleetPush = value; return value; }
export function set_cloudReady(value) { cloudReady = value; return value; }
export function set_backendSessionId(value) { backendSessionId = value; return value; }
export function set_backendSessionPromise(value) { backendSessionPromise = value; return value; }
export function set_backendEventQueue(value) { backendEventQueue = value; return value; }
export function set_backendSessionGeneration(value) { backendSessionGeneration = value; return value; }
export function set_backendSessionScope(value) { backendSessionScope = value; return value; }
export function set_cloudConsentRevision(value) { cloudConsentRevision = value; return value; }
export function set_cloudSummaryOutbox(value) { cloudSummaryOutbox = value; return value; }
export function set_cloudSummaryClearPending(value) { cloudSummaryClearPending = value; return value; }
export function set_gpsWatch(value) { gpsWatch = value; return value; }
export function set_lastPosition(value) { lastPosition = value; return value; }
export function set_routePoints(value) { routePoints = value; return value; }
export function set_distanceMeters(value) { distanceMeters = value; return value; }
export function set_perclosWindow(value) { perclosWindow = value; return value; }
export function set_eyesClosedSince(value) { eyesClosedSince = value; return value; }
export function set_microsleeps(value) { microsleeps = value; return value; }
export function set_lastMicro(value) { lastMicro = value; return value; }
export function set_turnedSince(value) { turnedSince = value; return value; }
export function set_totalDistractionMs(value) { totalDistractionMs = value; return value; }
export function resetCalibrationWindow() {
    calibrated = false;
    calibrationSamples = [];
    calibrationUntil = calibrationMinimumSamples === 12 ? 0 : Date.now() + CALIBRATION_MS;
    baselineEAR = .28;
    baseClosedThreshold = eyeClosedThreshold = .18;
    baseWatchThreshold = eyeWatchThreshold = .22;
}
export function set_calibrating(value) { if (running) setEyeCoverageCalibration(value); calibrating = value; return value; }
export function set_calibrated(value) { calibrated = value; return value; }
export function set_calibrationUntil(value) { calibrationUntil = value; return value; }
export function set_calibrationSamples(value) { calibrationSamples = value; return value; }
export function set_baselineEAR(value) { baselineEAR = value; return value; }
export function set_baseClosedThreshold(value) { baseClosedThreshold = value; return value; }
export function set_baseWatchThreshold(value) { baseWatchThreshold = value; return value; }
export function set_eyeClosedThreshold(value) { eyeClosedThreshold = value; return value; }
export function set_eyeWatchThreshold(value) { eyeWatchThreshold = value; return value; }
export function set_noFaceSince(value) { noFaceSince = value; return value; }
export function set_lastFaceSeen(value) { lastFaceSeen = value; return value; }
export function set_hiddenAt(value) { hiddenAt = value; return value; }
export function set_performanceSamples(value) { performanceSamples = value; return value; }
export function set_processedFrames(value) { processedFrames = value; return value; }
export function set_performanceSessionStart(value) { performanceSessionStart = value; return value; }
export function set_yawnCount(value) { yawnCount = value; return value; }
export function set_lastYawn(value) { lastYawn = value; return value; }
export function set__marHist(value) { _marHist = value; return value; }
export function set__mouthOpenSince(value) { _mouthOpenSince = value; return value; }
export function set__lastLightCheck(value) { _lastLightCheck = value; return value; }
export function set__trackLostSince(value) { _trackLostSince = value; return value; }
export function set__lastTrackingWarning(value) { _lastTrackingWarning = value; return value; }
export function set_eyeLoss(value) { eyeLoss = value; return value; }
export function set__lastBreakPrompt(value) { _lastBreakPrompt = value; return value; }
export function set__sessionLog(value) { _sessionLog = value; return value; }
