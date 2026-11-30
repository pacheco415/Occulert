import "./camera.js";
import "./detector.js";
import { scoringReadWallClock } from "./metrics.js";
import "./alerts.js";
import "./storage-history.js";
import "./cloud-sync.js";
import { scoringCalibrationSamples, scoringCalibrationThresholds, scoringSensitivityThresholds } from "./scoring-core.js";
import { setPreference, set_calibrationUntil, calibrationMinimumSamples, experimentFlags, calibrationEl, calibrationFill, calHint, calibrating, calibrationUntil, calibrationSamples, baselineEAR, baseClosedThreshold, baseWatchThreshold, eyeClosedThreshold, CALIBRATION_MS, log, SENSITIVITY_PRESETS, set_calibrationSamples, set_calibrating, set_calibrated, set_baselineEAR, set_baseClosedThreshold, set_baseWatchThreshold, set_eyeClosedThreshold, set_eyeWatchThreshold } from "./ui.js";
// Keep the selected setting for this page even when persistence is unavailable.
export let sensitivityLevel = 'medium';
export function finishCalibration() {
    const thresholds = scoringCalibrationThresholds(calibrationSamples, calibrationMinimumSamples);
    if (thresholds) {
        calibrationSamples.sort((a, b) => a - b);
        set_baselineEAR(thresholds.baselineEAR);
        set_baseClosedThreshold(thresholds.baseClosedThreshold);
        set_baseWatchThreshold(thresholds.baseWatchThreshold);
    }
    applySensitivity(sensitivityLevel);
    set_calibrated(Boolean(thresholds));
    set_calibrating(false);
    calibrationEl.textContent = thresholds ? 'DONE' : 'DEFAULT';
    calibrationFill.style.width = '100%';
    if (calHint)
        calHint.textContent = thresholds ? 'Personalized to your eyes. EAR baseline: ' + baselineEAR.toFixed(3) : 'Using default thresholds.';
    log(thresholds ? 'Calibration complete' : 'Calibration used default thresholds');
    const rb = document.getElementById('recalBtn');
    if (rb)
        rb.style.display = 'block';
}
export function updateCalibration(ear, observedAt) {
    if (!calibrating)
        return;
    const now = observedAt ?? scoringReadWallClock('calibration');
    if (calibrationMinimumSamples === 12 && !calibrationUntil) {
        if (ear === null) return;
        set_calibrationUntil(now + CALIBRATION_MS);
    }
    if (ear !== null && (calibrationMinimumSamples !== 12 || now <= calibrationUntil))
        set_calibrationSamples(scoringCalibrationSamples(calibrationSamples, ear));
    let left = Math.max(0, calibrationUntil - now), pct = Math.min(100, Math.round((1 - left / CALIBRATION_MS) * 100));
    calibrationEl.textContent = pct + '%';
    calibrationFill.style.width = pct + '%';
    if (calHint)
        calHint.textContent = 'Keep eyes open and face centered… ' + pct + '%';
    if (left <= 0)
        finishCalibration();
}
export function applySensitivity(level) {
    level = Object.prototype.hasOwnProperty.call(SENSITIVITY_PRESETS, level) ? level : 'medium';
    sensitivityLevel = level;
    const preset = SENSITIVITY_PRESETS[level];
    const factor = experimentFlags.pixels ? 4 / 3 : 1;
    const thresholds = scoringSensitivityThresholds(baseClosedThreshold, baseWatchThreshold, preset.offset, factor);
    set_eyeClosedThreshold(thresholds.eyeClosedThreshold);
    set_eyeWatchThreshold(thresholds.eyeWatchThreshold);
    setPreference('occulert-sensitivity', level);
    document.querySelectorAll('[data-sensitivity]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.sensitivity === level);
    });
}
