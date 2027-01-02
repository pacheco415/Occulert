import ExpoModulesCore
import Foundation
import AVFoundation

private final class OcculertFrameCounter: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
  private let window: OcculertFrameWindow
  private let driver: Bool

  init(window: OcculertFrameWindow, driver: Bool) {
    self.window = window
    self.driver = driver
    super.init()
  }

  func captureOutput(
    _ output: AVCaptureOutput,
    didOutput sampleBuffer: CMSampleBuffer,
    from connection: AVCaptureConnection
  ) {
    window.record(driver: driver)
  }
}

private struct OcculertMultiCamGraph {
  let session: AVCaptureMultiCamSession
  let directionSequence: Int
  let frontDevice: AVCaptureDevice
  let backDevice: AVCaptureDevice
  let frontConnection: AVCaptureConnection
  let backConnection: AVCaptureConnection
  let window: OcculertFrameWindow
  // Video outputs keep weak references to their delegates.
  let frontCounter: OcculertFrameCounter
  let backCounter: OcculertFrameCounter
}

private enum OcculertMultiCamGraphError: Error {
  case unsupported
  case permissionRequired
  case configurationFailed

  var state: String {
    switch self {
    case .unsupported: return "unsupported"
    case .permissionRequired: return "permissionRequired"
    case .configurationFailed: return "configurationFailed"
    }
  }
}

/**
 Exposes current device conditions and bounded camera checks. Camera frames
 stay inside AVFoundation and are never stored or sent across the JS bridge.
 */
public final class OcculertDeviceConditionModule: Module {
  private let frontCameraIdentity = OcculertFrontCameraIdentity()
  private let directions = OcculertCameraDirections()
  #if OCCULERT_ROAD_PROTOTYPE
  private let lab = OcculertCameraLab()
  #endif
  private let cameraInterruptions = OcculertCameraInterruptions()
  private let audioRoute = OcculertAudioRoute()
  private let stabilityQueue = DispatchQueue(
    label: "com.occulert.camera-stability",
    qos: .userInitiated
  )

  public func definition() -> ModuleDefinition {
    Name("OcculertDeviceCondition")

    Events("frontCameraChanged", "cameraInterrupted", "cameraDirectionChanged", "audioRouteChanged")
    AsyncFunction("getAudioOutput") { () -> String in OcculertAudioRoute.current() }
    OnStartObserving("audioRouteChanged") { [weak self] in
      self?.audioRoute.start { [weak self] in self?.sendEvent("audioRouteChanged") }
    }
    OnStopObserving("audioRouteChanged") { [weak self] in self?.audioRoute.stop() }
    OnCreate { [weak self] in
      self?.frontCameraIdentity.onChange = { [weak self] event in
        self?.sendEvent("frontCameraChanged", event)
      }
      self?.cameraInterruptions.onChange = { [weak self] event in
        self?.sendEvent("cameraInterrupted", event)
      }
      self?.cameraInterruptions.start()
    }
    OnDestroy { self.shutdownObservers() }
    OnAppContextDestroys { self.shutdownObservers() }
    OnAppEntersBackground { self.frontCameraIdentity.pause() }
    OnAppEntersForeground { self.frontCameraIdentity.resume() }

    AsyncFunction("getCameraInterruptionState") { (deviceId: String) -> [String: Any] in
      self.cameraInterruptions.snapshot(deviceId: deviceId)
    }
    AsyncFunction("isMultitaskingCameraAccessSupported") { () -> Bool in
      OcculertCameraInterruptions.multitaskingSupported()
    }

    AsyncFunction("getFrontCameraIdentity") { (deviceId: String) -> [String: Any] in
      OcculertFrontCameraIdentity.identity(deviceId)
    }.runOnQueue(frontCameraIdentity.queue)

    AsyncFunction("getFrontPhysicalCameras") { () -> [[String: Any]] in
      OcculertFrontCameraIdentity.physicalCameras()
    }.runOnQueue(frontCameraIdentity.queue)

    AsyncFunction("startObservingFrontCamera") { (deviceId: String, observationId: String) -> [String: Any] in
      self.frontCameraIdentity.start(deviceId: deviceId, owner: observationId)
    }.runOnQueue(frontCameraIdentity.queue)

    AsyncFunction("stopObservingFrontCamera") { (observationId: String) in
      self.frontCameraIdentity.stop(owner: observationId)
    }.runOnQueue(frontCameraIdentity.queue)

    AsyncFunction("startObservingCameraDirection") { [weak self] (owner: String) in
      guard let self else { return }
      MainActor.assumeIsolated {
        self.directions.start(owner: owner) { [weak self] event in
          self?.sendEvent("cameraDirectionChanged", event)
        }
      }
    }.runOnQueue(.main)
    AsyncFunction("stopObservingCameraDirection") { (owner: String) in
      MainActor.assumeIsolated { self.directions.stop(owner: owner) }
    }.runOnQueue(.main)

    AsyncFunction("getSupportedMultiCamDeviceSets") { () -> [[[String: String]]] in
      Self.cameraDiscoverySession().supportedMultiCamDeviceSets.map { devices in
        devices.sorted { $0.uniqueID < $1.uniqueID }.map {
          ["uniqueID": $0.uniqueID, "deviceType": $0.deviceType.rawValue]
        }
      }
    }
    AsyncFunction("getCondition") { () -> [String: Any] in
      return [
        "thermalState": Self.thermalStateLabel(ProcessInfo.processInfo.thermalState),
        "lowPowerMode": ProcessInfo.processInfo.isLowPowerModeEnabled,
        "multiCamSupported": AVCaptureMultiCamSession.isMultiCamSupported,
        "frontBackMultiCamSupported": Self.frontBackMultiCamSupported(directions: self.directions.snapshot())
      ]
    }

    AsyncFunction("probeMultiCamConfiguration") { () -> [String: Any] in
      return Self.probeMultiCamConfiguration(directions: self.directions)
    }.runOnQueue(stabilityQueue)

    AsyncFunction("runMultiCamStabilityTest") { (requestedDurationMs: Int) -> [String: Any] in
      return Self.runMultiCamStabilityTest(requestedDurationMs: requestedDurationMs, directions: self.directions)
    }.runOnQueue(stabilityQueue)

    #if OCCULERT_ROAD_PROTOTYPE
    AsyncFunction("startCameraLab") { (owner: String, sequence: Int, reduced: Bool) -> Bool in
      self.lab.start(owner, sequence, self.directions, reduced)
    }.runOnQueue(lab.queue)
    AsyncFunction("readCameraLab") { (owner: String) -> [String: Any] in
      self.lab.read(owner)
    }.runOnQueue(lab.queue)
    AsyncFunction("decideCameraLab") { (owner: String, permit: Bool) in
      self.lab.decide(owner, permit)
    }.runOnQueue(lab.queue)
    AsyncFunction("stopCameraLab") { (owner: String) in
      self.lab.stop(owner)
    }.runOnQueue(lab.queue)
    #endif
  }

  private func shutdownObservers() {
    audioRoute.stop()
    frontCameraIdentity.shutdown()
    cameraInterruptions.shutdown()
    DispatchQueue.main.async { [directions] in directions.shutdown() }
    #if OCCULERT_ROAD_PROTOTYPE
    lab.queue.async { [lab] in lab.stop(nil) }
    #endif
  }

  static func thermalStateLabel(_ state: ProcessInfo.ThermalState) -> String {
    switch state {
    case .nominal: return "nominal"
    case .fair: return "fair"
    case .serious: return "serious"
    case .critical: return "critical"
    @unknown default: return "unknown"
    }
  }

  private static var legacyPairing: Bool {
    if #available(iOS 27.1, *) { return false }
    return true
  }

  private static func frontBackMultiCamSupported(directions: OcculertCameraPair.Directions) -> Any {
    guard AVCaptureMultiCamSession.isMultiCamSupported else { return false }
    guard legacyPairing || directions.known else { return NSNull() }
    let sets = cameraDiscoverySession().supportedMultiCamDeviceSets
    if preferredFrontBackPair(from: sets, directions: directions) != nil { return true }
    // A temporarily ineligible direction map says nothing about hardware capability.
    if !legacyPairing { return NSNull() }
    return false
  }

  /**
   Builds a front-and-rear video graph long enough to read Apple's resource
   budgets. It never starts the session, so this check delivers no frames.
   */
  private static func probeMultiCamConfiguration(directions: OcculertCameraDirections) -> [String: Any] {
    do {
      let graph = try buildMultiCamGraph(directions: directions)
      let hardwareCost = graph.session.hardwareCost
      guard directions.snapshot().sequence == graph.directionSequence else { return probeResult(state: "notAvailable") }
      let pressureCost = graph.session.systemPressureCost
      return probeResult(
        state: hardwareCost <= 1 && pressureCost <= 1 ? "withinBudget" : "overBudget",
        hardwareCost: hardwareCost,
        systemPressureCost: pressureCost,
        front: graph.frontDevice,
        back: graph.backDevice
      )
    } catch let error as OcculertMultiCamGraphError {
      return probeResult(state: error.state)
    } catch {
      return probeResult(state: "configurationFailed")
    }
  }

  /**
   Runs both video streams for a short parked test. Only counts, scalar
   gap measurements and resource labels leave this function. If resource pressure rises,
   the rear connection is disabled while the front stream keeps running.
   */
  private static func runMultiCamStabilityTest(requestedDurationMs: Int, directions: OcculertCameraDirections) -> [String: Any] {
    let durationMs = min(max(requestedDurationMs, 3_000), 10_000)
    do {
      let graph = try buildMultiCamGraph(directions: directions)
      let hardwareCost = graph.session.hardwareCost
      let configuredPressureCost = graph.session.systemPressureCost
      guard hardwareCost <= 1, configuredPressureCost <= 1 else {
        return stabilityResult(
          state: "overBudget",
          hardwareCost: hardwareCost,
          configuredPressureCost: configuredPressureCost,
          maxPressureLevel: "unknown",
          thermalState: thermalStateLabel(ProcessInfo.processInfo.thermalState),
          roadStreamStayedEnabled: false
        )
      }

      var rearDisabledForProtection = false
      var maxPressureLevel = "nominal"
      var maxPressureRank = 0
      var maxThermalState = ProcessInfo.processInfo.thermalState
      var maxThermalRank = thermalRank(maxThermalState)

      guard directions.snapshot().sequence == graph.directionSequence else { return stabilityResult(state: "notAvailable") }
      // Retain both weakly held sample delegates for the entire test.
      defer { withExtendedLifetime((graph.frontCounter, graph.backCounter)) {} }
      graph.window.begin()
      graph.session.startRunning()
      guard graph.session.isRunning else {
        return stabilityResult(
          state: "sessionFailed",
          summary: graph.window.finish(),
          hardwareCost: hardwareCost,
          configuredPressureCost: configuredPressureCost,
          maxPressureLevel: "unknown",
          thermalState: thermalStateLabel(maxThermalState),
          roadStreamStayedEnabled: false
        )
      }
      defer {
        if graph.session.isRunning { graph.session.stopRunning() }
      }

      while graph.window.elapsedMs < durationMs {
        let pressure = highestPressureLevel(
          graph.frontDevice.systemPressureState.level,
          graph.backDevice.systemPressureState.level
        )
        let pressureRankValue = pressureRank(pressure)
        if pressureRankValue > maxPressureRank {
          maxPressureRank = pressureRankValue
          maxPressureLevel = pressureLabel(pressure)
        }

        let thermalState = ProcessInfo.processInfo.thermalState
        let thermalRankValue = thermalRank(thermalState)
        if thermalRankValue > maxThermalRank {
          maxThermalRank = thermalRankValue
          maxThermalState = thermalState
        }

        let resourceLimitReached = directions.snapshot().sequence != graph.directionSequence
          || graph.session.hardwareCost > 1
          || graph.session.systemPressureCost > 1
          || pressureRankValue >= 2
          || thermalRankValue >= 2
        if resourceLimitReached && !rearDisabledForProtection {
          graph.backConnection.isEnabled = false
          rearDisabledForProtection = true
        }

        if !graph.session.isRunning || graph.session.isInterrupted {
          return stabilityResult(state: "sessionFailed", summary: graph.window.finish())
        }
        Thread.sleep(forTimeInterval: 0.1)
      }

      guard directions.snapshot().sequence == graph.directionSequence,
            let summary = graph.window.finish() else { return stabilityResult(state: "notAvailable") }
      let state: String
      if !graph.session.isRunning || graph.session.isInterrupted {
        state = "sessionFailed"
      } else if summary.frontFrames == 0 {
        state = "driverStreamFailed"
      } else if rearDisabledForProtection || summary.roadFrames == 0 {
        state = "driverOnlyFallback"
      } else {
        state = "passed"
      }
      return stabilityResult(
        state: state,
        summary: summary,
        hardwareCost: hardwareCost,
        configuredPressureCost: configuredPressureCost,
        maxPressureLevel: maxPressureLevel,
        thermalState: thermalStateLabel(maxThermalState),
        roadStreamStayedEnabled: state == "passed"
      )
    } catch let error as OcculertMultiCamGraphError {
      return stabilityResult(state: error.state)
    } catch {
      return stabilityResult(state: "configurationFailed")
    }
  }

  private static func buildMultiCamGraph(directions: OcculertCameraDirections) throws -> OcculertMultiCamGraph {
    guard AVCaptureMultiCamSession.isMultiCamSupported else {
      throw OcculertMultiCamGraphError.unsupported
    }
    guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
      throw OcculertMultiCamGraphError.permissionRequired
    }
    let discovery = cameraDiscoverySession()
    let map = directions.snapshot()
    guard let pair = preferredFrontBackPair(from: discovery.supportedMultiCamDeviceSets, directions: map) else {
      throw OcculertMultiCamGraphError.unsupported
    }

    let session = AVCaptureMultiCamSession()
    let frontInput: AVCaptureDeviceInput
    let backInput: AVCaptureDeviceInput
    do {
      frontInput = try AVCaptureDeviceInput(device: pair.front)
      backInput = try AVCaptureDeviceInput(device: pair.back)
    } catch {
      throw OcculertMultiCamGraphError.configurationFailed
    }

    let frontOutput = AVCaptureVideoDataOutput()
    let backOutput = AVCaptureVideoDataOutput()
    frontOutput.alwaysDiscardsLateVideoFrames = true
    backOutput.alwaysDiscardsLateVideoFrames = true
    let window = OcculertFrameWindow()
    let frontCounter = OcculertFrameCounter(window: window, driver: true)
    let backCounter = OcculertFrameCounter(window: window, driver: false)
    frontOutput.setSampleBufferDelegate(
      frontCounter,
      queue: DispatchQueue(label: "com.occulert.camera-stability.front")
    )
    backOutput.setSampleBufferDelegate(
      backCounter,
      queue: DispatchQueue(label: "com.occulert.camera-stability.road")
    )

    session.beginConfiguration()
    defer { session.commitConfiguration() }
    guard session.canAddInput(frontInput) else {
      throw OcculertMultiCamGraphError.configurationFailed
    }
    session.addInputWithNoConnections(frontInput)
    guard session.canAddInput(backInput) else {
      throw OcculertMultiCamGraphError.configurationFailed
    }
    session.addInputWithNoConnections(backInput)
    guard session.canAddOutput(frontOutput), session.canAddOutput(backOutput) else {
      throw OcculertMultiCamGraphError.configurationFailed
    }
    session.addOutputWithNoConnections(frontOutput)
    session.addOutputWithNoConnections(backOutput)

    guard
      let frontPort = frontInput.ports(
        for: .video,
        sourceDeviceType: pair.front.deviceType,
        sourceDevicePosition: .front
      ).first,
      let backPort = backInput.ports(
        for: .video,
        sourceDeviceType: pair.back.deviceType,
        sourceDevicePosition: pair.back.position
      ).first
    else {
      throw OcculertMultiCamGraphError.configurationFailed
    }

    let frontConnection = AVCaptureConnection(inputPorts: [frontPort], output: frontOutput)
    let backConnection = AVCaptureConnection(inputPorts: [backPort], output: backOutput)
    guard session.canAddConnection(frontConnection) else {
      throw OcculertMultiCamGraphError.configurationFailed
    }
    session.addConnection(frontConnection)
    guard session.canAddConnection(backConnection) else {
      throw OcculertMultiCamGraphError.configurationFailed
    }
    session.addConnection(backConnection)

    return OcculertMultiCamGraph(
      session: session,
      directionSequence: map.sequence,
      frontDevice: pair.front,
      backDevice: pair.back,
      frontConnection: frontConnection,
      backConnection: backConnection,
      window: window,
      frontCounter: frontCounter,
      backCounter: backCounter
    )
  }

  static func cameraDiscoverySession() -> AVCaptureDevice.DiscoverySession {
    AVCaptureDevice.DiscoverySession(
      deviceTypes: [
        .builtInWideAngleCamera,
        .builtInUltraWideCamera,
        .builtInTelephotoCamera,
        .builtInTrueDepthCamera,
        .builtInDualCamera,
        .builtInDualWideCamera,
        .builtInTripleCamera
      ],
      mediaType: .video,
      position: .unspecified
    )
  }

  static func preferredFrontBackPair(
    from sets: [Set<AVCaptureDevice>], directions: OcculertCameraPair.Directions
  ) -> (front: AVCaptureDevice, back: AVCaptureDevice)? {
    func rank(_ type: AVCaptureDevice.DeviceType) -> Int {
      switch type {
      case .builtInWideAngleCamera: return 0
      case .builtInTrueDepthCamera: return 1
      case .builtInUltraWideCamera: return 2
      case .builtInDualWideCamera: return 3
      default: return 4
      }
    }
    var lookup: [String: AVCaptureDevice] = [:]
    let groups = sets.map { devices in
      devices.filter { $0.isConnected }.map { device -> OcculertCameraPair.Camera in
        lookup[device.uniqueID] = device
        let physical = device.constituentDevices.filter { $0.isConnected }
        return OcculertCameraPair.Camera(
          id: device.uniqueID, type: device.deviceType.rawValue,
          front: device.position == .front, back: legacyPairing && device.position == .back,
          rank: rank(device.deviceType),
          constituents: Dictionary(uniqueKeysWithValues: physical.map { ($0.uniqueID, $0.deviceType.rawValue) })
        )
      }
    }
    guard let selected = OcculertCameraPair.select(from: groups, directions: directions, legacy: legacyPairing),
          let front = lookup[selected.front], let back = lookup[selected.back] else { return nil }
    return (front, back)
  }

  static func highestPressureLevel(
    _ first: AVCaptureDevice.SystemPressureState.Level,
    _ second: AVCaptureDevice.SystemPressureState.Level
  ) -> AVCaptureDevice.SystemPressureState.Level {
    pressureRank(first) >= pressureRank(second) ? first : second
  }

  private static func pressureRank(_ level: AVCaptureDevice.SystemPressureState.Level) -> Int {
    switch level {
    case .nominal: return 0
    case .fair: return 1
    case .serious: return 2
    case .critical: return 3
    case .shutdown: return 4
    default: return 5
    }
  }

  static func pressureLabel(_ level: AVCaptureDevice.SystemPressureState.Level) -> String {
    switch level {
    case .nominal: return "nominal"
    case .fair: return "fair"
    case .serious: return "serious"
    case .critical: return "critical"
    case .shutdown: return "shutdown"
    default: return "unknown"
    }
  }

  private static func thermalRank(_ state: ProcessInfo.ThermalState) -> Int {
    switch state {
    case .nominal: return 0
    case .fair: return 1
    case .serious: return 2
    case .critical: return 3
    @unknown default: return 4
    }
  }

  private static func probeResult(
    state: String,
    hardwareCost: Float? = nil,
    systemPressureCost: Float? = nil,
    front: AVCaptureDevice? = nil,
    back: AVCaptureDevice? = nil
  ) -> [String: Any] {
    [
      "state": state,
      "hardwareCost": hardwareCost.map { $0 as Any } ?? NSNull(),
      "systemPressureCost": systemPressureCost.map { $0 as Any } ?? NSNull(),
      "frontDeviceType": front.map { $0.deviceType.rawValue as Any } ?? NSNull(),
      "backDeviceType": back.map { $0.deviceType.rawValue as Any } ?? NSNull()
    ]
  }

  private static func stabilityResult(
    state: String,
    summary: OcculertFrameWindow.Summary? = nil,
    hardwareCost: Float? = nil,
    configuredPressureCost: Float? = nil,
    maxPressureLevel: String = "unknown",
    thermalState: String? = nil,
    roadStreamStayedEnabled: Bool = false
  ) -> [String: Any] {
    [
      "state": state,
      "elapsedMs": summary?.elapsedMs ?? 0,
      "frontFrames": summary?.frontFrames ?? 0,
      "roadFrames": summary?.roadFrames ?? 0,
      "frontMaxSilenceMs": (summary?.frontMaxSilenceMs).map { $0 as Any } ?? NSNull(),
      "frontEndSilenceMs": (summary?.frontEndSilenceMs).map { $0 as Any } ?? NSNull(),
      "hardwareCost": hardwareCost.map { $0 as Any } ?? NSNull(),
      "configuredPressureCost": configuredPressureCost.map { $0 as Any } ?? NSNull(),
      "maxPressureLevel": maxPressureLevel,
      "thermalState": thermalState ?? thermalStateLabel(ProcessInfo.processInfo.thermalState),
      "roadStreamStayedEnabled": roadStreamStayedEnabled
    ]
  }
}
