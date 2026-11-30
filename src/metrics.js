import "./camera.js";
import { signalDetectionResult, DETECTION_RESULT_TIMEOUT_MS } from "./detector.js";
import { updateCalibration } from "./calibration.js";
import { scoringSmooth, scoringNodHistory, scoringNodDetected, scoringResetContinuity, scoringNoFace, scoringCalibrationFrame, scoringConfidence, scoringEyeMetrics, scoringTrackedFrame, scoringYawn, scoringDistractionSeconds, scoringAlertCandidate, scoringDistractionMatured } from "./scoring-core.js";
import { alerts, escalationLevel, tone, trigger, speak, triggerBreakCheck, playRestoredCue, clearRestoredCue } from "./alerts.js";
import "./storage-history.js";
import { queueBackendEvent } from "./cloud-sync.js";
import { uiText, set_eyeLoss, calibrationMinimumSamples, calibrationUntil } from "./ui.js";
import { WEB_APP_VERSION, experimentFlags, experimentController, experimentSessionSummary, video, canvas, ctx, faceStateEl, nodsEl, gpsEl, locationEl, perclosEl, microsleepsEl, distractionEl, gpsConsent, cloudConsent, running, fatigue, confidence, earHistory, maxFatigue, fatigueSampleSum, fatigueSampleCount, noseYHistory, headNods, lastNod, driverId, gpsWatch, lastPosition, routePoints, distanceMeters, perclosWindow, eyesClosedSince, microsleeps, lastMicro, turnedSince, totalDistractionMs, calibrating, calibrated, eyeClosedThreshold, eyeWatchThreshold, noFaceSince, lastFaceSeen, LEFT, RIGHT, log, render, drawEyes, yawnCount, lastYawn, _marHist, _mouthOpenSince, MAR_YAWN_THRESH, YAWN_HOLD_MS, YAWN_COOLDOWN_MS, _lastLightCheck, _trackLostSince, _lastTrackingWarning, TRACKING_WARNING_DELAY_MS, TRACKING_WARNING_COOLDOWN_MS, set_fatigue, set_confidence, set_earHistory, set_maxFatigue, set_fatigueSampleSum, set_fatigueSampleCount, set_noseYHistory, set_headNods, set_lastNod, set_gpsWatch, set_lastPosition, set_routePoints, set_distanceMeters, set_perclosWindow, set_eyesClosedSince, set_microsleeps, set_lastMicro, set_turnedSince, set_totalDistractionMs, set_noFaceSince, set_lastFaceSeen, set_yawnCount, set_lastYawn, set__marHist, set__mouthOpenSince, set__lastLightCheck, set__trackLostSince, set__lastTrackingWarning } from "./ui.js";
// Local elapsed-time accounting, independent of scoring and delayed badge text.
// A detected sample expires at the detector's existing result timeout.
export function createEyeCoverageTracker(startedAt, freshnessMs) {
    const validTime = value => Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
    if (!validTime(startedAt) || !validTime(freshnessMs) || !freshnessMs)
        throw new RangeError('Invalid eye coverage clock');
    let active = true, last = startedAt, calibration = true, detectedUntil = null, detectedMs = 0, monitoredMs = 0;
    function advance(at) {
        if (!active || !validTime(at) || at < last)
            return false;
        if (!calibration) {
            monitoredMs += at - last;
            if (detectedUntil !== null)
                detectedMs += Math.max(0, Math.min(at, detectedUntil) - last);
        }
        last = at;
        return true;
    }
    function setCalibration(at, value) {
        if (!advance(at))
            return false;
        if (calibration !== !!value) {
            calibration = !!value;
            detectedUntil = null;
        }
        return true;
    }
    function snapshot() {
        return { detectedMs, monitoredMs, percent: monitoredMs > 0 ? Math.round(detectedMs / monitoredMs * 100) : null };
    }
    return {
        calibration: setCalibration,
        observe(at, detected, isCalibrating) {
            if (setCalibration(at, isCalibrating))
                detectedUntil = detected === true && !calibration ? Math.min(Number.MAX_SAFE_INTEGER, at + freshnessMs) : null;
        },
        stop(at) { advance(at); active = false; return snapshot(); },
        snapshot,
    };
}
let sessionEyeCoverage = null;
export function beginEyeCoverage() {
    sessionEyeCoverage = createEyeCoverageTracker(performance.now(), DETECTION_RESULT_TIMEOUT_MS);
}
export function setEyeCoverageCalibration(value) {
    sessionEyeCoverage?.calibration(performance.now(), value);
}
export function stopEyeCoverage() {
    return sessionEyeCoverage?.stop(performance.now()) ?? null;
}
export function observeEyeCoverage(hasFace, hasGoodEAR) {
    if (running && !document.hidden)
        sessionEyeCoverage?.observe(performance.now(), !!(hasFace && hasGoodEAR), calibrating);
}
export function eyeCoveragePercentage(summary) {
    if (!summary || typeof summary !== 'object' || Array.isArray(summary))
        return null;
    const raw = summary.percent;
    if (!(typeof raw === 'number' || typeof raw === 'string' && raw.trim()))
        return null;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 && value <= 100 ? Math.round(value) : null;
}
export function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
export function calcEAR(lm, idx) {
    if (experimentFlags.pixels)
        return window.OcculertDetectionExperiments.eyeEAR(lm, idx, video.videoWidth, video.videoHeight);
    let p1 = lm[idx[0]], p2 = lm[idx[1]], p3 = lm[idx[2]], p4 = lm[idx[3]], p5 = lm[idx[4]], p6 = lm[idx[5]], h = dist(p1, p4);
    return h < .001 ? .28 : (dist(p2, p6) + dist(p3, p5)) / (2 * h);
}
export function smooth(v) {
    const result = scoringSmooth(earHistory, v);
    set_earHistory(result.samples);
    return result.ear;
}
export function headTurn(lm) { let n = lm[4], l = lm[234], r = lm[454], w = Math.abs(r.x - l.x); return w < .05 ? true : Math.abs((n.x - (l.x + r.x) / 2) / w) > .34; }
export function detectHeadNod(lm) {
    let y = lm[4].y;
    set_noseYHistory(scoringNodHistory(noseYHistory, y, scoringReadWallClock('nodSample')));
    if (noseYHistory.length < 6)
        return false;
    let now = scoringReadWallClock('nodDecision');
    if (scoringNodDetected(noseYHistory, lastNod, now)) {
        set_lastNod(now);
        (set_headNods(headNods + 1) - 1);
        nodsEl.textContent = headNods;
        log('Head nod detected');
        queueBackendEvent('head_nod');
        return true;
    }
    return false;
}
export function miles(m) { return (m / 1609.344).toFixed(2); }
export function hav(a, b) { let R = 6371000, toRad = x => x * Math.PI / 180, dLat = toRad(b.lat - a.lat), dLon = toRad(b.lng - a.lng), s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); }
let gpsGeneration = 0;
export function startGPS() {
    stopGPS();
    const generation = gpsGeneration;
    const current = () => generation === gpsGeneration && running && gpsConsent.checked && !document.hidden;
    if (!current()) {
        gpsEl.textContent = 'OFF';
        locationEl.textContent = '--';
        return;
    }
    if (!navigator.geolocation) {
        gpsEl.textContent = 'NO';
        gpsEl.className = 'value gps warn';
        return;
    }
    gpsEl.textContent = 'ASK';
    gpsEl.className = 'value gps warn';
    try {
        set_gpsWatch(navigator.geolocation.watchPosition(pos => {
            if (!current()) return;
            let p = { lat: +pos.coords.latitude.toFixed(6), lng: +pos.coords.longitude.toFixed(6), accuracy: Math.round(pos.coords.accuracy || 0), speed: pos.coords.speed ? Math.round(pos.coords.speed * 2.23694) : 0, ts: new Date().toISOString() };
            if (lastPosition) {
                let d = hav(lastPosition, p);
                if (d > 2 && d < 1000)
                    set_distanceMeters(distanceMeters + (d));
            }
            set_lastPosition(p);
            routePoints.push(p);
            set_routePoints(routePoints.slice(-80));
            gpsEl.textContent = 'ON';
            gpsEl.className = 'value gps on';
            locationEl.textContent = p.lat.toFixed(2) + ',' + p.lng.toFixed(2);
        }, err => { if (!current()) return; gpsEl.textContent = 'OFF'; gpsEl.className = 'value gps warn'; log('GPS unavailable: ' + err.message); }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 }));
    } catch (_) {
        gpsEl.textContent = 'OFF';
        log('GPS unavailable. Camera monitoring continues.');
    }
}
export function stopGPS() {
    gpsGeneration += 1;
    const watch = gpsWatch;
    set_gpsWatch(null);
    try { if (watch !== null) navigator.geolocation.clearWatch(watch); } catch (_) { }
    gpsEl.textContent = lastPosition ? 'SAVED' : 'OFF';
    gpsEl.className = 'value gps ' + (lastPosition ? 'on' : 'warn');
}
export function scoringMetricState() {
    return { fatigue, confidence, maxFatigue, fatigueSampleSum, fatigueSampleCount,
        perclosWindow, eyesClosedSince, microsleeps, lastMicro, turnedSince,
        totalDistractionMs, noFaceSince, lastFaceSeen, calibrating, calibrated,
        eyeClosedThreshold, eyeWatchThreshold, earHistory, noseYHistory, lastNod, headNods };
}
export function scoringReadWallClock(phase) {
    const value = Date.now();
    experimentController?.recordScoringClock?.(phase, value);
    return value;
}
export function scoringApplyMetricState(next) {
    set_fatigue(next.fatigue); set_confidence(next.confidence); set_maxFatigue(next.maxFatigue);
    set_fatigueSampleSum(next.fatigueSampleSum); set_fatigueSampleCount(next.fatigueSampleCount);
    set_perclosWindow(next.perclosWindow); set_eyesClosedSince(next.eyesClosedSince);
    set_microsleeps(next.microsleeps); set_lastMicro(next.lastMicro);
    set_turnedSince(next.turnedSince); set_totalDistractionMs(next.totalDistractionMs);
    set_noFaceSince(next.noFaceSince); set_lastFaceSeen(next.lastFaceSeen);
}
export function resetContinuousObservations() {
    const next = scoringResetContinuity(scoringMetricState());
    set_totalDistractionMs(next.totalDistractionMs);
    set_turnedSince(next.turnedSince);
    set_eyesClosedSince(next.eyesClosedSince);
    set_earHistory([]);
    set_noseYHistory([]);
    set__mouthOpenSince(0);
    set__marHist([]);
    distractionEl.textContent = Math.round(totalDistractionMs / 1000) + 's';
}
export function updateEyeMetrics(ear, turned) {
    const result = scoringEyeMetrics(scoringMetricState(), ear, turned, scoringReadWallClock('eye'), experimentFlags.perclosTurn);
    scoringApplyMetricState(result.state);
    perclosEl.textContent = result.perclos + '%';
    if (result.microsleep) {
        microsleepsEl.textContent = microsleeps;
        log('Microsleep pattern detected');
    }
    // Retain the original second wall-clock sample after eye/turn updates.
    distractionEl.textContent = scoringDistractionSeconds(scoringMetricState(), turnedSince ? scoringReadWallClock('distraction') : 0) + 's';
    return result.perclos;
}
export function updateScore(ear, turned, nod, hasFace, rawEar = ear, noseY = null) {
    if (experimentFlags.primary)
        return experimentController.score(ear, turned, nod, hasFace);
    const now = scoringReadWallClock('score');
    experimentController?.recordScoringInput?.({ ear, rawEar, turned, nod, hasFace, noseY, wall: now, faceMissing: !hasFace });
    if (!hasFace) {
        if (calibrating && calibrationMinimumSamples === 12 && calibrationUntil && now >= calibrationUntil)
            updateCalibration(null, now);
        resetContinuousObservations();
        scoringApplyMetricState(scoringNoFace(scoringMetricState(), now));
        faceStateEl.textContent = 'NO';
        return;
    }
    set_noFaceSince(0);
    set_lastFaceSeen(now);
    faceStateEl.textContent = 'OK';
    if (calibrating) {
        updateCalibration(ear);
        scoringApplyMetricState(scoringCalibrationFrame(scoringMetricState()));
        return;
    }
    set_confidence(scoringConfidence(scoringMetricState(), turned, experimentFlags.distractionConfidence));
    const perclos = updateEyeMetrics(ear, turned);
    scoringApplyMetricState(scoringTrackedFrame(scoringMetricState(), { ear, turned, nod, perclos }, now, experimentFlags.turnFatigue));
}
export function riskText() {
    if (running && noFaceSince && Date.now() - noFaceSince > 2500)
        return ['NO FACE', 'noface'];
    if (calibrating)
        return ['CALIBRATING', 'watch'];
    if (fatigue >= 80 && confidence >= 45)
        return ['ALERT', 'danger'];
    if (fatigue >= 60)
        return ['HIGH', 'danger'];
    if (fatigue >= 35)
        return ['WATCH', 'warn'];
    return ['SAFE', 'safe'];
}
export function fleetPayload() {
    const scored = fatigueSampleCount > 0;
    const experiment = experimentFlags.any ? (experimentSessionSummary || experimentController?.summary()) : null;
    const gps = gpsConsent.checked;
    return {
        ...(experimentFlags.any ? { detectorVersion: WEB_APP_VERSION + ':parked:' + experimentFlags.names.join('+'), experiment } : {}),
        driverId, name: 'Local Driver', status: scored ? riskText()[0] : 'NO DATA',
        fatigue: Math.round(fatigue), confidence: Math.round(confidence), alerts, headNods, microsleeps,
        perclos: experimentFlags.timePerclos ? (experiment?.timePerclos?.perclos ?? null) : Number(perclosEl.textContent.replace('%', '')) || 0,
        distractionSeconds: Math.round((totalDistractionMs + (turnedSince ? Date.now() - turnedSince : 0)) / 1000),
        escalationLevel, maxFatigue: scored ? Math.round(maxFatigue) : null,
        avgFatigue: scored ? Math.round(fatigueSampleSum / fatigueSampleCount) : null,
        safetyScore: scored ? Math.max(0, 100 - Math.round(maxFatigue * .65) - alerts * 8 - headNods * 3 - microsleeps * 5 - Math.round(totalDistractionMs / 20000)) : null,
        lastUpdate: new Date().toISOString(), location: gps ? lastPosition : null, route: gps ? routePoints : [],
        distanceMiles: gps ? Number(miles(distanceMeters)) : 0,
        speedMph: lastPosition && gps ? lastPosition.speed : 0, gpsEnabled: gps && !!lastPosition, cloudConsent: cloudConsent.checked,
    };
}
export function onResults(res) {
    signalDetectionResult();
    if (!running)
        return;
    if (experimentController)
        experimentController.legacyResult();
    if (experimentFlags.primary)
        return experimentController.results(res);
    let has = !!(res.multiFaceLandmarks && res.multiFaceLandmarks.length);
    if (!has) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        updateScore(0, false, false, false);
        if (typeof updateTrackingState === 'function')
            updateTrackingState(false, false, 'no-face');
        ;
        render();
        experimentController?.recordResults(res, null, null, false);
        return;
    }
    let lm = res.multiFaceLandmarks[0], raw = (calcEAR(lm, LEFT) + calcEAR(lm, RIGHT)) / 2, ear = smooth(raw), turned = headTurn(lm), nod = calibrating ? false : detectHeadNod(lm);
    updateScore(ear, turned, nod, true, raw, lm[4].y);
    // ── New: MAR/Yawn, Light, Tracking ──
    if (!calibrating && typeof detectYawn === 'function')
        detectYawn(lm);
    const videoEl = document.getElementById('video') || document.querySelector('video');
    if (typeof checkLightLevel === 'function' && videoEl)
        checkLightLevel(videoEl);
    if (typeof updateTrackingState === 'function') {
        const earOk = ear > .05 && ear < .65;
        updateTrackingState(true, earOk, earOk ? null : 'eyes-not-visible');
    }
    drawEyes(lm, fatigue >= 60 ? '#ff3344' : fatigue >= 35 ? '#ffaa00' : '#00ff88');
    render(ear);
    const candidate = scoringAlertCandidate({ calibrating, confidence, fatigue, turnedSince });
    if (candidate === 'Fatigue')
        trigger('Fatigue');
    else if (candidate === 'Distraction'
        && scoringDistractionMatured({ turnedSince }, scoringReadWallClock('eligibility')))
        trigger('Distraction');
    experimentController?.recordResults(res, raw, ear, turned);
}
export function calcMAR(lm) {
    try {
        const top = lm[13], bot = lm[14], left = lm[61], right = lm[291];
        if (!top || !bot || !left || !right)
            return 0;
        const vert = Math.sqrt((bot.x - top.x) ** 2 + (bot.y - top.y) ** 2 + (bot.z - top.z) ** 2);
        const horiz = Math.sqrt((right.x - left.x) ** 2 + (right.y - left.y) ** 2 + (right.z - left.z) ** 2);
        return horiz < 0.001 ? 0 : vert / horiz;
    }
    catch (e) {
        return 0;
    }
}
export function smoothMAR(v) {
    _marHist.push(v);
    if (_marHist.length > 5)
        _marHist.shift();
    return _marHist.reduce((a, b) => a + b, 0) / _marHist.length;
}
export function detectYawn(lm) {
    const mar = smoothMAR(calcMAR(lm));
    const now = Date.now();
    if (mar > MAR_YAWN_THRESH) {
        if (!_mouthOpenSince)
            set__mouthOpenSince(now);
        if (now - _mouthOpenSince > YAWN_HOLD_MS && now - lastYawn > YAWN_COOLDOWN_MS) {
            (set_yawnCount(yawnCount + 1) - 1);
            set_lastYawn(now);
            const yEl = document.getElementById('yawnCountEl');
            if (yEl)
                yEl.textContent = yawnCount;
            log('Yawn detected (MAR=' + mar.toFixed(2) + ')');
            queueBackendEvent('yawn');
            triggerBreakCheck('yawn');
            scoringApplyMetricState(scoringYawn(scoringMetricState()));
            experimentController?.recordScoringYawn?.();
        }
    }
    else {
        set__mouthOpenSince(0);
    }
    const mEl = document.getElementById('marEl');
    if (mEl)
        mEl.textContent = mar.toFixed(2);
}
let lightContext;
export function checkLightLevel(videoEl) {
    const now = Date.now();
    if (now - _lastLightCheck < 5000)
        return;
    set__lastLightCheck(now);
    try {
        if (typeof lightContext === 'undefined') {
            const sample = document.createElement('canvas');
            sample.width = 64;
            sample.height = 48;
            lightContext = sample.getContext('2d', { willReadFrequently: true });
        }
        if (!lightContext) return;
        lightContext.drawImage(videoEl, 0, 0, 64, 48);
        const d = lightContext.getImageData(0, 0, 64, 48).data;
        let lum = 0;
        for (let i = 0; i < d.length; i += 16)
            lum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        lum /= (d.length / 16);
        const b = document.getElementById('lightBadge');
        if (!b) return;
        if (lum < 28) {
            const dark = lum < 18;
            b.textContent = dark ? '🌑 Too Dark to Track' : '⚠️ Low Light';
            b.style.color = dark ? '#ff4444' : '#ffaa00';
            b.style.display = 'inline-flex';
        }
        else b.style.display = 'none';
    }
    catch (e) { }
}
let warnedLoss = 0, trackingEpoch = 0;
export function resetTrackingCue() {
    warnedLoss = 0;
    trackingEpoch++;
    clearRestoredCue();
}
export function warnTrackingLoss(now) {
    if (!running || !_trackLostSince || now - _trackLostSince < TRACKING_WARNING_DELAY_MS || now - _lastTrackingWarning < TRACKING_WARNING_COOLDOWN_MS)
        return;
    set__lastTrackingWarning(now);
    const epoch = ++trackingEpoch;
    warnedLoss = _trackLostSince;
    tone(660, 260, .2);
    setTimeout(() => {
        if (running && epoch === trackingEpoch && _trackLostSince === warnedLoss)
            tone(440, 320, .2);
    }, 320);
    speak('Camera view lost. Pull over safely before repositioning the phone.');
    log('Tracking lost - pull over safely before adjusting the camera');
}
export function updateTrackingState(hasFace, hasGoodEAR, reason = hasFace ? 'eyes-not-visible' : 'no-face') {
    const detected = hasFace && hasGoodEAR;
    set_eyeLoss(detected ? null : reason);
    observeEyeCoverage(hasFace, hasGoodEAR);
    const b = document.getElementById('trackingBadge');
    if (!b)
        return;
    const now = Date.now();
    if (!detected) {
        if (!_trackLostSince) {
            clearRestoredCue();
            set__trackLostSince(now);
        }
        if (now - _trackLostSince <= 3000) return;
    } else if (_trackLostSince) {
        const warned = warnedLoss === _trackLostSince;
        resetTrackingCue();
        set__trackLostSince(0);
        if (warned) playRestoredCue();
    }
    const [key, label] = detected ? ['eyesDetected', '✓ Eyes detected'] : reason === 'no-face' ? ['noFace', '⚠️ No face in view'] : ['eyesNotVisible', "⚠️ Can't see your eyes"];
    uiText(b, 'badge.' + key, label);
    b.style.color = detected ? '#00ff88' : '#ffaa00';
    b.style.display = 'inline-flex';
    if (!detected)
        warnTrackingLoss(now);
}
