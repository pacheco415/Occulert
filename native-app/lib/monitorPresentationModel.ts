import { strings } from './strings.ts';
import type { EyeMetrics } from '../hooks/useEyeTracking';
import type { CameraSetupAssessment } from './cameraSetup';

export function deriveMonitorPresentation({ metrics, sensorFault, isStopping, isStarting, cameraRecovering, isRunning, setupPreviewActive, cameraSetup }: {
  metrics: EyeMetrics; sensorFault: string | null; isStopping: boolean; isStarting: boolean; cameraRecovering: boolean; isRunning: boolean; setupPreviewActive: boolean; cameraSetup: CameraSetupAssessment;
}) {
  const { status, faults } = strings.monitor;
  const present = (monitorStatusLabel: string, monitorStatusColor: string, recoveryRequired = false) =>
    ({ recoveryRequired, monitorStatusLabel, monitorStatusColor });
  // Resolve the label and its indicator together. A late camera reading must
  // never paint a stopped or saving drive green.
  if (sensorFault) {
    if (sensorFault.startsWith('Monitoring did not start')) return present(status.recoveryRequired, '#ef4444', true);
    const leftScreen = sensorFault === faults.foregroundEnded || sensorFault === faults.foregroundSaveFailed
      || sensorFault === faults.multitasking;
    return present(leftScreen ? status.stopped : status.checkCamera, '#ef4444');
  }
  if (isStopping) return present(status.saving, '#64d2ff');
  if (isStarting) return present(status.starting, '#64d2ff');
  if (cameraRecovering) return present(status.recovering, '#fbbf24');
  if (isRunning) {
    switch (metrics.state) {
      case 'open': return present(status.tracking, '#00ff88');
      case 'watch': return present(status.checkingEyes, '#fbbf24');
      case 'closed': return present(status.drowsinessAlert, '#ff3344');
      case 'noFace': return present(status.trackingUnavailable, '#fbbf24');
    }
  }
  if (setupPreviewActive) return cameraSetup.ready
    ? present(status.setupReady, '#30d158')
    : present(status.checkingSetup, '#64d2ff');
  return present(status.stopped, '#64d2ff');
}
