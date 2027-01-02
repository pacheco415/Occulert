import Foundation
import UserNotifications
import WatchConnectivity
import WatchKit

@MainActor
final class AlertReceiver: NSObject, ObservableObject, WCSessionDelegate {
  @Published private(set) var connectionText = "Connecting to iPhone…"
  @Published private(set) var lastLevel = "none"
  @Published private(set) var lastMessage = "Start monitoring on your iPhone"
  @Published private(set) var lastAlertAt: Double = 0
  @Published private(set) var isMonitoring = false
  @Published private(set) var monitoringState = "stopped"
  @Published private(set) var fatigueScore = 0
  @Published private(set) var perclosPercent = 0
  @Published private(set) var sessionSeconds = 0
  @Published private(set) var lastStatusAt: Double = 0
  @Published private(set) var backgroundAlertsAuthorized = false
  @Published private(set) var canRequestBackgroundAlerts = false
  @Published private(set) var backgroundAlertsText = "Checking background alerts…"

  private let statusFreshnessMilliseconds = 12_000.0
  private let backgroundAlertFeedbackFreshnessMilliseconds = 2_000.0
  private var statusTimeoutTask: Task<Void, Never>?
  private var hapticSequenceTask: Task<Void, Never>?
  private var lastStoppedStatusAt = 0.0
  // The live and latest-state channels can reorder duplicates. Bound the
  // rejection history separately from the last accepted time, so a skewed
  // phone cannot lock out valid messages or grow the history indefinitely.
  private struct FutureTimes {
    private var times: [Double] = []

    func contains(_ time: Double) -> Bool { times.contains(time) }

    mutating func reject(_ time: Double) {
      if times.count == 32 { times.removeFirst() }
      times.append(time)
    }

    mutating func accepted(through time: Double) {
      times.removeAll { $0 <= time }
    }
  }
  private var rejectedStatuses = FutureTimes()
  private var rejectedAlerts = FutureTimes()
  private var pendingBackgroundAt: Double?
  private let criticalRepeatInterval = 4.0
  private let criticalEpisodeLimit = 60.0
  private var criticalEpisodeStartedAt: Double?
  private var criticalLastPatternStartedAt: Double?
  private var criticalEpisodeCanceled = false
  private var criticalEpisodeResetStatusAt = 0.0
  private var criticalRepeatTask: Task<Void, Never>?
  private var hapticGeneration: UInt64 = 0
  private var isForegroundActive = WKApplication.shared().applicationState == .active

  deinit {
    statusTimeoutTask?.cancel()
    hapticSequenceTask?.cancel()
    criticalRepeatTask?.cancel()
  }

  func setForegroundActive(_ active: Bool) {
    isForegroundActive = active
    if !active { cancelForegroundFeedback() }
    // Returning to the foreground never resumes a canceled episode.
  }

  func cancelForegroundFeedback() {
    cancelHapticTasks()
    if criticalEpisodeStartedAt != nil { criticalEpisodeCanceled = true }
  }

  private func cancelHapticTasks() {
    hapticGeneration &+= 1
    hapticSequenceTask?.cancel()
    hapticSequenceTask = nil
    criticalRepeatTask?.cancel()
    criticalRepeatTask = nil
  }

  private func cancelCriticalFeedback() {
    if lastLevel == "critical" { cancelHapticTasks() }
    if criticalEpisodeStartedAt != nil { criticalEpisodeCanceled = true }
  }

  private func resetCriticalEpisode() {
    cancelCriticalFeedback()
    criticalEpisodeStartedAt = nil
    criticalLastPatternStartedAt = nil
    criticalEpisodeCanceled = false
    criticalEpisodeResetStatusAt = lastStatusAt
  }

  private func hasFreshClosedStatus() -> Bool {
    let ageMilliseconds = Date().timeIntervalSince1970 * 1_000 - lastStatusAt
    return isForegroundActive && WKApplication.shared().applicationState == .active
      && isMonitoring && monitoringState == "closed"
      && lastStatusAt > lastStoppedStatusAt && lastAlertAt > lastStoppedStatusAt
      && lastAlertAt > criticalEpisodeResetStatusAt
      && ageMilliseconds >= 0 && ageMilliseconds < statusFreshnessMilliseconds
  }

  private func criticalFeedbackIsEligible() -> Bool {
    guard let startedAt = criticalEpisodeStartedAt else { return false }
    let elapsed = ProcessInfo.processInfo.systemUptime - startedAt
    return !criticalEpisodeCanceled && lastLevel == "critical"
      && elapsed >= 0 && elapsed < criticalEpisodeLimit && hasFreshClosedStatus()
  }

  private func finishCriticalEpisode() {
    cancelCriticalFeedback()
    if lastLevel == "critical" { lastMessage = "Pull over safely and rest now." }
  }

  override init() {
    super.init()
    refreshNotificationAuthorization()
    guard WCSession.isSupported() else {
      connectionText = "Watch connection unavailable"
      return
    }
    WCSession.default.delegate = self
    WCSession.default.activate()
  }

  nonisolated func session(
    _ session: WCSession,
    activationDidCompleteWith activationState: WCSessionActivationState,
    error: Error?
  ) {
    Task { @MainActor in
      if let error {
        self.connectionText = "Connection error: \(error.localizedDescription)"
      } else if activationState == .activated {
        self.connectionText = session.isReachable ? "iPhone connected" : "Ready — open Occulert on iPhone"
        let latestContext = session.receivedApplicationContext
        if !latestContext.isEmpty {
          // Restore the latest state immediately when the Watch app opens.
          // Context replay must never repeat an alert haptic or notification.
          self.handle(latestContext, shouldDeliverFeedback: false)
        }
      } else {
        self.connectionText = "Connecting to iPhone…"
      }
    }
  }

  nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
    Task { @MainActor in
      self.connectionText = session.isReachable ? "iPhone connected" : "Ready — open Occulert on iPhone"
    }
  }

  nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
    Task { @MainActor in
      let sentAt = self.numberValue(message["at"])
      let ageMilliseconds = Date().timeIntervalSince1970 * 1_000 - sentAt
      self.handle(
        message,
        shouldDeliverFeedback: ageMilliseconds >= 0
          && ageMilliseconds < self.backgroundAlertFeedbackFreshnessMilliseconds
      )
    }
  }

  nonisolated func session(
    _ session: WCSession,
    didReceiveMessage message: [String: Any],
    replyHandler: @escaping ([String: Any]) -> Void
  ) {
    Task { @MainActor in
      let sentAt = self.numberValue(message["at"])
      let ageMilliseconds = Date().timeIntervalSince1970 * 1_000 - sentAt
      self.handle(
        message,
        shouldDeliverFeedback: ageMilliseconds >= 0
          && ageMilliseconds < self.backgroundAlertFeedbackFreshnessMilliseconds
      )
    }
    replyHandler([
      "received": true,
      "receivedAt": Date().timeIntervalSince1970 * 1_000,
    ])
  }

  nonisolated func session(
    _ session: WCSession,
    didReceiveApplicationContext applicationContext: [String: Any]
  ) {
    Task { @MainActor in
      let sentAt = self.numberValue(applicationContext["at"])
      let ageMilliseconds = Date().timeIntervalSince1970 * 1_000 - sentAt
      self.handle(
        applicationContext,
        shouldDeliverFeedback: ageMilliseconds >= 0
          && ageMilliseconds < self.backgroundAlertFeedbackFreshnessMilliseconds
      )
    }
  }

  nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any]) {
    Task { @MainActor in
      let sentAt = self.numberValue(userInfo["at"])
      let ageMilliseconds = Date().timeIntervalSince1970 * 1_000 - sentAt
      self.handle(
        userInfo,
        shouldDeliverFeedback: ageMilliseconds >= 0
          && ageMilliseconds < self.backgroundAlertFeedbackFreshnessMilliseconds
      )
    }
  }

  func refreshNotificationAuthorization() {
    UNUserNotificationCenter.current().getNotificationSettings { [weak self] settings in
      Task { @MainActor in
        self?.updateNotificationAuthorization(settings.authorizationStatus)
      }
    }
  }

  func requestBackgroundAlertAuthorization() {
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { [weak self] _, _ in
      Task { @MainActor in
        self?.refreshNotificationAuthorization()
      }
    }
  }

  private func updateNotificationAuthorization(_ status: UNAuthorizationStatus) {
    switch status {
    case .authorized:
      backgroundAlertsAuthorized = true
      canRequestBackgroundAlerts = false
      backgroundAlertsText = "Background wrist alerts enabled"
    case .notDetermined:
      backgroundAlertsAuthorized = false
      canRequestBackgroundAlerts = true
      backgroundAlertsText = "Enable notifications for background wrist alerts"
    case .denied:
      backgroundAlertsAuthorized = false
      canRequestBackgroundAlerts = false
      backgroundAlertsText = "Allow Occulert notifications in Watch Settings"
    case .provisional:
      backgroundAlertsAuthorized = false
      canRequestBackgroundAlerts = false
      backgroundAlertsText = "Allow full notifications in Watch Settings"
    @unknown default:
      backgroundAlertsAuthorized = false
      canRequestBackgroundAlerts = false
      backgroundAlertsText = "Background wrist alerts unavailable"
    }
  }

  private func handle(_ message: [String: Any], shouldDeliverFeedback: Bool) {
    switch message["type"] as? String {
    case "occulert-alert":
      handleAlert(message, shouldDeliverFeedback: shouldDeliverFeedback)
    case "occulert-status":
      handleStatus(message)
    default:
      return
    }
  }

  private func handleAlert(_ message: [String: Any], shouldDeliverFeedback: Bool) {
    let sentAt = numberValue(message["at"])
    guard sentAt > lastAlertAt, !rejectedAlerts.contains(sentAt) else { return }
    guard sentAt <= Date().timeIntervalSince1970 * 1_000 else {
      rejectedAlerts.reject(sentAt)
      pendingBackgroundAt = nil
      cancelForegroundFeedback()
      return
    }

    rejectedAlerts.accepted(through: sentAt)
    let level = message["level"] as? String ?? "alert"
    // A replacement owns all future feedback. Only an already-live critical
    // episode may retain its original deadline and next pattern time.
    let continuingCritical = level == "critical" && shouldDeliverFeedback
      && criticalFeedbackIsEligible()
    cancelHapticTasks()
    if criticalEpisodeStartedAt != nil && !continuingCritical {
      criticalEpisodeCanceled = true
    }
    lastAlertAt = sentAt
    lastLevel = level
    lastMessage = switch level {
    case "critical": "High fatigue detected. Pull over safely and rest now."
    case "alert": "Drowsiness detected. Pull over at the next safe place."
    case "tracking": "Tracking lost — check iPhone safely"
    case "watch": "Drowsiness may be starting. Plan a safe stop."
    default: "Monitoring"
    }

    guard shouldDeliverFeedback else { return }
    // A delayed live message can still update the latest-alert display,
    // but a stop at or after the decision silences every feedback channel.
    guard sentAt > lastStoppedStatusAt else { return }
    guard WKApplication.shared().applicationState == .active else {
      scheduleBackgroundAlert(level: level, message: lastMessage, sentAt: sentAt)
      return
    }
    playHaptic(level: level)
  }

  private func playHaptic(level: String) {
    cancelHapticTasks()

    switch level {
    case "critical":
      startCriticalFeedback()
    case "alert":
      playStandardAlertHapticSequence()
    case "tracking":
      WKInterfaceDevice.current().play(.retry)
    default:
      WKInterfaceDevice.current().play(.notification)
    }
  }

  private func startCriticalFeedback() {
    // A delayed pre-reset alert cannot turn a newer open/stop into fresh
    // foreground feedback, even when it is still inside the ingress window.
    guard lastAlertAt > lastStoppedStatusAt,
      lastAlertAt > criticalEpisodeResetStatusAt
    else { return }
    if criticalEpisodeStartedAt != nil {
      guard criticalFeedbackIsEligible() else {
        finishCriticalEpisode()
        return
      }
      // A replacement critical message does not add a pattern, move its next
      // due time, or renew the continuous closed-eye episode's cap.
    } else if hasFreshClosedStatus() {
      criticalEpisodeStartedAt = ProcessInfo.processInfo.systemUptime
      criticalLastPatternStartedAt = criticalEpisodeStartedAt
      playCriticalHapticSequence(requiresClosedStatus: true)
    } else {
      // Preserve the existing one-shot critical alert without arming repeats.
      // A later status message alone cannot start or resume this timer.
      playCriticalHapticSequence(requiresClosedStatus: false)
      return
    }

    let generation = hapticGeneration
    criticalRepeatTask = Task { @MainActor [weak self] in
      while !Task.isCancelled {
        guard let delay = self?.criticalTimerDelay(generation: generation) else { return }
        do {
          try await Task.sleep(nanoseconds: UInt64(max(0.000_001, delay) * 1_000_000_000))
        } catch {
          return
        }
        guard !Task.isCancelled else { return }
        guard self?.criticalTimerFired(generation: generation) == true else { return }
      }
    }
  }

  private func criticalTimerDelay(generation: UInt64) -> Double? {
    guard generation == hapticGeneration else { return nil }
    guard criticalFeedbackIsEligible(), let startedAt = criticalEpisodeStartedAt,
      let lastPatternAt = criticalLastPatternStartedAt
    else {
      finishCriticalEpisode()
      return nil
    }
    return min(lastPatternAt + criticalRepeatInterval, startedAt + criticalEpisodeLimit)
      - ProcessInfo.processInfo.systemUptime
  }

  private func criticalTimerFired(generation: UInt64) -> Bool {
    guard generation == hapticGeneration else { return false }
    guard criticalFeedbackIsEligible(), let lastPatternAt = criticalLastPatternStartedAt else {
      finishCriticalEpisode()
      return false
    }
    let now = ProcessInfo.processInfo.systemUptime
    if now >= lastPatternAt + criticalRepeatInterval {
      // Record the actual start, so a delayed timer never catches up in bursts.
      criticalLastPatternStartedAt = now
      playCriticalHapticSequence(requiresClosedStatus: true)
    }
    return true
  }

  private func playCriticalHapticSequence(requiresClosedStatus: Bool) {
    hapticSequenceTask?.cancel()
    let generation = hapticGeneration
    guard playCriticalPulse(generation: generation, requiresClosedStatus: requiresClosedStatus) else { return }
    hapticSequenceTask = Task { @MainActor [weak self] in
      for _ in 0..<2 {
        do {
          try await Task.sleep(nanoseconds: 400_000_000)
        } catch {
          return
        }
        guard !Task.isCancelled else { return }
        guard self?.playCriticalPulse(generation: generation, requiresClosedStatus: requiresClosedStatus) == true
        else { return }
      }
    }
  }

  private func playCriticalPulse(generation: UInt64, requiresClosedStatus: Bool) -> Bool {
    guard generation == hapticGeneration && isForegroundActive,
      WKApplication.shared().applicationState == .active
    else { return false }
    if requiresClosedStatus && !criticalFeedbackIsEligible() {
      finishCriticalEpisode()
      return false
    }
    WKInterfaceDevice.current().play(.failure)
    return true
  }

  private func playStandardAlertHapticSequence() {
    let device = WKInterfaceDevice.current()
    device.play(.notification)
    let generation = hapticGeneration
    hapticSequenceTask = Task { @MainActor [weak self] in
      do {
        try await Task.sleep(nanoseconds: 450_000_000)
      } catch {
        return
      }
      guard !Task.isCancelled else { return }
      guard let self, self.hapticGeneration == generation,
        self.isForegroundActive, WKApplication.shared().applicationState == .active
      else { return }
      device.play(.notification)
    }
  }

  private func scheduleBackgroundAlert(level: String, message: String, sentAt: Double) {
    pendingBackgroundAt = sentAt
    UNUserNotificationCenter.current().getNotificationSettings { [weak self] settings in
      let authorized = settings.authorizationStatus == .authorized
      Task { @MainActor [weak self] in
        self?.deliverIfCurrent(authorized: authorized, level: level, message: message, sentAt: sentAt)
      }
    }
  }

  // Check and submit in the same main-actor turn. A stop or a newer alert
  // may have arrived while we waited for notification settings.
  private func deliverIfCurrent(authorized: Bool, level: String, message: String, sentAt: Double) {
    guard pendingBackgroundAt == sentAt else { return }
    pendingBackgroundAt = nil
    guard authorized else { return }
    let ageMilliseconds = Date().timeIntervalSince1970 * 1_000 - sentAt
    guard ageMilliseconds >= 0,
      ageMilliseconds < backgroundAlertFeedbackFreshnessMilliseconds,
      lastAlertAt == sentAt,
      lastStoppedStatusAt < sentAt
    else { return }

    let content = UNMutableNotificationContent()
    content.title = switch level {
    case "critical": "PULL OVER NOW"
    case "tracking": "Tracking lost"
    case "watch": "Eyes drooping"
    default: "Drowsiness detected"
    }
    content.body = message
    content.sound = .default
    content.interruptionLevel = .timeSensitive
    content.relevanceScore = level == "critical" ? 1.0 : 0.8
    content.userInfo = ["level": level, "at": sentAt]

    let identifier = "occulert-alert-\(Int64(sentAt))"
    let request = UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
    UNUserNotificationCenter.current().add(request)
  }

  private func handleStatus(_ message: [String: Any]) {
    let sentAt = numberValue(message["at"])
    guard sentAt > lastStatusAt, !rejectedStatuses.contains(sentAt) else { return }
    statusTimeoutTask?.cancel()
    statusTimeoutTask = nil

    let running = message["running"] as? Bool ?? false
    let ageMilliseconds = Date().timeIntervalSince1970 * 1_000 - sentAt
    // The standard alert's second tap is independent of critical repeats.
    // Like pending notifications, silence it even on a clock-skewed stop.
    if !running && lastLevel == "alert" && sentAt >= lastAlertAt {
      cancelHapticTasks()
    }
    // A future status is neither live nor an authoritative stop. Cancel
    // affected feedback without blocking subsequent, correctly dated data.
    guard ageMilliseconds >= 0 else {
      rejectedStatuses.reject(sentAt)
      if !running { pendingBackgroundAt = nil }
      cancelCriticalFeedback()
      isMonitoring = false
      monitoringState = "stale"
      return
    }
    rejectedStatuses.accepted(through: sentAt)
    lastStatusAt = sentAt
    let fatigue = min(100, max(0, numberValue(message["fatigueScore"])))
    fatigueScore = Int(fatigue.rounded())
    let perclos = min(1, max(0, numberValue(message["perclos"])))
    perclosPercent = Int((perclos * 100).rounded())
    let duration = min(86_400, max(0, numberValue(message["sessionTime"])))
    sessionSeconds = Int(duration)

    let isFreshStatus = ageMilliseconds < statusFreshnessMilliseconds
    guard running else {
      if isFreshStatus && sentAt >= lastAlertAt {
        resetCriticalEpisode()
      } else {
        cancelCriticalFeedback()
      }
      lastStoppedStatusAt = sentAt
      isMonitoring = false
      monitoringState = "stopped"
      return
    }

    let state = message["state"] as? String ?? "noFace"
    let acceptedState = switch state {
    case "open", "watch", "closed", "noFace": state
    default: "noFace"
    }
    guard isFreshStatus else {
      cancelCriticalFeedback()
      isMonitoring = false
      monitoringState = "stale"
      return
    }

    isMonitoring = true
    monitoringState = acceptedState
    if acceptedState == "open" && sentAt >= lastAlertAt {
      resetCriticalEpisode()
    } else if acceptedState != "closed" {
      cancelCriticalFeedback()
    }
    let remainingMilliseconds = max(1, statusFreshnessMilliseconds - ageMilliseconds)
    let timeoutAt = sentAt
    statusTimeoutTask = Task { [weak self] in
      try? await Task.sleep(nanoseconds: UInt64(remainingMilliseconds * 1_000_000))
      guard !Task.isCancelled, let self, self.lastStatusAt == timeoutAt else { return }
      self.cancelCriticalFeedback()
      self.isMonitoring = false
      self.monitoringState = "stale"
    }
  }

  private func numberValue(_ value: Any?) -> Double {
    let result: Double
    if let number = value as? NSNumber {
      result = number.doubleValue
    } else if let number = value as? Double {
      result = number
    } else if let number = value as? Int {
      result = Double(number)
    } else {
      return 0
    }
    return result.isFinite ? result : 0
  }
}
