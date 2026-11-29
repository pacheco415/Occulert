/* global module, MutationObserver */
(function (root) {
  'use strict';
  const WEEK = 7 * 24 * 60 * 60 * 1000;
  const time = value => typeof value === 'string' ? Date.parse(value) : NaN;
  const count = value => Number.isSafeInteger(value) && value >= 0;
  function summarize(rows, driverId, now) {
    const owned = rows.filter(row => row.driverId === driverId && !row.experiment && !String(row.detectorVersion || '').includes(':parked:'));
    const dated = owned.filter(row => Number.isFinite(time(row.startedAt)));
    const recent = dated.filter(row => time(row.startedAt) >= now - WEEK && time(row.startedAt) <= now)
      .sort((a, b) => time(b.startedAt) - time(a.startedAt));
    const duration = row => {
      const start = time(row.startedAt), end = time(row.endedAt);
      return Number.isFinite(end) && end >= start && end <= now ? (end - start) / 60000 : null;
    };
    const minutes = recent.map(duration);
    return {
      sessions: recent.length,
      minutes: minutes.every(value => value !== null) ? Math.round(minutes.reduce((sum, value) => sum + value, 0)) : null,
      alerts: recent.every(row => count(row.alerts)) ? recent.reduce((sum, row) => sum + row.alerts, 0) : null,
      missingDates: owned.length - dated.length,
      latest: recent[0] || null,
    };
  }
  if (typeof module === 'object' && module.exports) module.exports = { summarize };
  if (!root.document) return;
  const byId = id => document.getElementById(id);
  const panel = byId('driverOverview');
  const parked = byId('parkedControls');
  if (!panel || !parked) return;
  function put(id, text, key, params) {
    const element = byId(id);
    element.textContent = text;
    if (key) element.dataset.driverText = JSON.stringify([key, params]);
    else {
      delete element.dataset.driverText;
      element.lang = 'en';
      element.dir = 'ltr';
    }
  }
  function metric(id, value) {
    put(id, value ?? 'Unavailable', value == null ? 'overview.unavailable' : null);
  }
  function refresh() {
    if (parked.hidden) return;
    try {
      const id = localStorage.getItem('occulert-driver-id');
      if (!id || !root.OcculertLocalHistory) throw Error('History unavailable');
      // Read-only: the overview never migrates, rewrites, or uploads history.
      const summary = summarize(root.OcculertLocalHistory.parse(localStorage.getItem('occulert-session-history')), id, Date.now());
      metric('overviewSessions', summary.sessions);
      metric('overviewMinutes', summary.minutes);
      metric('overviewAlerts', summary.alerts);
      const startedAt = summary.latest ? new Date(summary.latest.startedAt).toLocaleString() : '';
      put('overviewLastSession', summary.latest ? 'Latest saved session · ' + startedAt : 'No saved sessions in the last 7 days', summary.latest ? 'overview.latest' : 'overview.empty', {startedAt});
      const alerts = summary.latest?.alerts;
      let guidance = 'While parked, mount your phone, center your face, and check sound and vibration.';
      if (summary.latest) {
        if (summary.latest.safetyScore === null) guidance = 'Your latest session was not assessed because eyes were not tracked.';
        else if (!count(alerts)) guidance = 'Your latest session has no recorded alert total. Open History to review what was saved.';
        else if (alerts === 0) guidance = 'Your latest session recorded zero alerts. This is not a readiness check. Review your session while parked.';
        else guidance = 'Your latest session recorded ' + alerts + ' alert' + (alerts === 1 ? '' : 's') + '. Review it in History while parked.';
      }
      put('overviewNextStep', guidance);
      put('overviewCoverage', summary.missingDates
        ? 'Some saved records have missing dates and are excluded. Totals cover only dated sessions for this browser profile.'
        : summary.minutes === null || summary.alerts === null
          ? 'Some saved sessions have missing totals. Unavailable values are not counted as zero.'
          : 'Last 7 days · up to 50 saved local records · this browser profile only. Parked detection experiments are excluded.');
    } catch (_) {
      for (const id of ['overviewSessions', 'overviewMinutes', 'overviewAlerts']) metric(id, null);
      put('overviewLastSession', 'Local history unavailable', 'overview.readUnavailable');
      put('overviewNextStep', 'Your saved history could not be read on this device. You can still complete a parked setup check.');
      put('overviewCoverage', 'Saved records have not been changed. Check browser storage access before reviewing history.');
    }
  }
  byId('overviewRefresh').addEventListener('click', refresh);
  byId('overviewAlertCheck').addEventListener('click', () => {
    if (!parked.hidden && !document.body.classList.contains('monitoring-active')) {
      const result = byId('alertCheckResult');
      const diagnostics = result.closest('details');
      if (diagnostics) diagnostics.open = true;
      byId('demoBtn').click();
      result.scrollIntoView({ block: 'nearest' });
    }
  });
  new MutationObserver(() => { if (!parked.hidden) refresh(); }).observe(parked, { attributes: true, attributeFilter: ['hidden'] });
  root.addEventListener('storage', event => {
    if (event.key === null || ['occulert-driver-id', 'occulert-session-history'].includes(event.key)) refresh();
  });
  refresh();
})(globalThis);
