import CoreMotion
import ExpoModulesCore
import UIKit

private let motionSampleEvent = "onMotionSample"
private let motionStatusEvent = "onStatusChange"
private let radiansToDegrees = 180.0 / Double.pi
private let minimumEmissionInterval = 0.08

/**
 Read-only bridge to Apple's processed compatible-headphone motion stream.

 The module emits transient samples only while foreground monitoring is active.
 It does not persist samples, calculate a safety score, or trigger alerts.
 */
public final class OcculertHeadphoneMotionModule: Module {
  private let manager = CMHeadphoneMotionManager()
  // Lifecycle hooks can invalidate a stream from any thread. Core Motion
  // operations, event delivery and the throttle stay on the main queue.
  private let lifecycle = NSLock()
  private var owner: UUID?
  private var destroyed = false
  private var currentStream: UUID? { lifecycle.withLock { owner } }
  private var lastEmittedTimestamp = -Double.infinity
  private var hasEmittedSample = false

  public func definition() -> ModuleDefinition {
    Name("OcculertHeadphoneMotion")
    Events(motionSampleEvent, motionStatusEvent)

    AsyncFunction("getStatus") { () -> [String: Any] in
      return self.statusPayload()
    }.runOnQueue(.main)

    AsyncFunction("start") { [self] () -> [String: Any] in
      guard UIApplication.shared.applicationState == .active,
            self.lifecycle.withLock({ !self.destroyed }) else {
        self.stopUpdates()
        return self.statusPayload(state: "stopped")
      }
      let authorization = CMHeadphoneMotionManager.authorizationStatus()
      if authorization == .denied || authorization == .restricted {
        self.stopUpdates()
        let status = self.statusPayload(state: "denied")
        self.sendEvent(motionStatusEvent, status)
        return status
      }
      guard self.manager.isDeviceMotionAvailable else {
        self.stopUpdates()
        let status = self.statusPayload(state: "unavailable")
        self.sendEvent(motionStatusEvent, status)
        return status
      }
      if self.currentStream != nil && self.manager.isDeviceMotionActive {
        return self.statusPayload(state: "active")
      }

      // An off-main stop can still be queued. Retire its handler before
      // asking the manager to install the new one.
      if self.manager.isDeviceMotionActive { self.stopUpdates() }
      let stream = UUID()
      guard self.claim(stream) else { return self.statusPayload(state: "stopped") }
      self.lastEmittedTimestamp = -Double.infinity
      self.hasEmittedSample = false
      let starting = self.statusPayload(state: "starting")
      self.sendEvent(motionStatusEvent, starting)
      self.manager.startDeviceMotionUpdates(to: OperationQueue.main) { [weak self] motion, error in
        guard let self, self.currentStream == stream else { return }
        guard UIApplication.shared.applicationState == .active else {
          self.stopUpdates()
          return
        }
        if let error {
          self.stopUpdates()
          self.sendEvent(motionStatusEvent, self.statusPayload(state: "error", error: error.localizedDescription))
          return
        }
        guard let motion else { return }
        if motion.timestamp - self.lastEmittedTimestamp < minimumEmissionInterval { return }
        self.lastEmittedTimestamp = motion.timestamp

        if !self.hasEmittedSample {
          self.hasEmittedSample = true
          self.sendEvent(motionStatusEvent, self.statusPayload(state: "active"))
        }
        let attitude = motion.attitude
        self.sendEvent(motionSampleEvent, [
          "timestampMs": motion.timestamp * 1_000,
          "pitchAngle": attitude.pitch * radiansToDegrees,
          "yawAngle": attitude.yaw * radiansToDegrees,
          "rollAngle": attitude.roll * radiansToDegrees,
          "userAccelerationX": motion.userAcceleration.x,
          "userAccelerationY": motion.userAcceleration.y,
          "userAccelerationZ": motion.userAcceleration.z
        ])
      }
      return starting
    }.runOnQueue(.main)

    AsyncFunction("stop") { () -> [String: Any] in
      self.stopUpdates()
      return self.statusPayload(state: "stopped")
    }.runOnQueue(.main)

    OnAppEntersBackground { self.invalidateFromLifecycle(destroying: false) }
    OnDestroy { self.invalidateFromLifecycle(destroying: true) }
    OnAppContextDestroys { self.invalidateFromLifecycle(destroying: true) }
  }

  private func claim(_ stream: UUID) -> Bool {
    lifecycle.withLock {
      guard !destroyed else { return false }
      owner = stream
      return true
    }
  }

  private func invalidateFromLifecycle(destroying: Bool) {
    lifecycle.withLock {
      if destroying { destroyed = true }
      owner = nil
    }
    // Never wait on the main thread during runtime destruction. A later
    // foreground start may own the manager by the time this work runs.
    let work = {
      if self.currentStream == nil { self.stopUpdates() }
    }
    if Thread.isMainThread { work() } else { DispatchQueue.main.async(execute: work) }
  }

  private func stopUpdates() {
    lifecycle.withLock { owner = nil }
    manager.stopDeviceMotionUpdates()
    hasEmittedSample = false
  }

  private func statusPayload(state override: String? = nil, error: String? = nil) -> [String: Any] {
    let authorization = Self.authorizationLabel(CMHeadphoneMotionManager.authorizationStatus())
    let active = currentStream != nil && manager.isDeviceMotionActive
    let state: String
    if let override {
      state = override
    } else if authorization == "denied" || authorization == "restricted" {
      state = "denied"
    } else if active {
      state = "active"
    } else if manager.isDeviceMotionAvailable {
      state = "stopped"
    } else {
      state = "unavailable"
    }
    var payload: [String: Any] = [
      "state": state,
      "authorization": authorization,
      "isAvailable": manager.isDeviceMotionAvailable,
      "isActive": active
    ]
    if let error { payload["error"] = error }
    return payload
  }

  private static func authorizationLabel(_ status: CMAuthorizationStatus) -> String {
    switch status {
    case .notDetermined: return "notDetermined"
    case .restricted: return "restricted"
    case .denied: return "denied"
    case .authorized: return "authorized"
    @unknown default: return "unknown"
    }
  }
}
