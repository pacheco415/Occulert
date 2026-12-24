#if OCCULERT_ROAD_PROTOTYPE
import AVFoundation
import UIKit

enum LabError: Error { case configuration }

// All graph mutations, including rollback and destruction, use this queue.
// JS only requests a run, consumes scalar snapshots and may veto rear capture.
final class OcculertCameraLab {
  typealias Device = OcculertDeviceConditionModule
  let queue = DispatchQueue(label: "com.occulert.lab.owner", qos: .userInitiated)
  private var graph: Graph?
  private var finished: [String: Any] = [:]
  private var tokens = [NSObjectProtocol]()
  private var timer: DispatchSourceTimer?

  private final class Graph {
    let session = AVCaptureMultiCamSession()
    let run: OcculertRoadRun
    let front: OcculertLabOutput
    let back: AVCaptureDevice
    let directions: OcculertCameraDirections
    let sequence: Int
    var rear: OcculertLabOutput?
    var start = 0.0
    var admitted = 0.0
    var offeredLens: String?

    init(_ owner: String, _ directions: OcculertCameraDirections, _ sequence: Int,
         front: AVCaptureDevice, back: AVCaptureDevice, reduced: Bool) throws {
      run = OcculertRoadRun(owner)
      self.front = try OcculertLabOutput(front, run: run, driver: true)
      self.front.reduced = { reduced }
      self.back = back
      self.directions = directions
      self.sequence = sequence
      session.automaticallyConfiguresApplicationAudioSession = false
    }

    var pressure: String {
      Device.pressureLabel(Device.highestPressureLevel(
        front.input.device.systemPressureState.level, back.systemPressureState.level))
    }

    var thermal: String { Device.thermalStateLabel(ProcessInfo.processInfo.thermalState) }

    var withinBudget: Bool {
      (0...1).contains(session.hardwareCost) && (0...1).contains(session.systemPressureCost)
    }

    func rejection() -> String? {
      guard directions.snapshot().sequence == sequence, back.isConnected,
            let lens = front.lens(), lens == offeredLens else { return "direction" }
      guard thermal == "nominal" || thermal == "fair" else { return "heat" }
      guard pressure == "nominal" || pressure == "fair" else { return "pressure" }
      guard withinBudget, front.input.device.activeFormat.isMultiCamSupported,
            back.activeFormat.isMultiCamSupported else { return "budget" }
      let value = run.read()
      guard value.active, !value.lensChanged, let last = value.lastDriver, labNow() - last <= 500,
            value.lens == lens, session.isRunning, !session.isInterrupted else { return "gap" }
      return nil
    }

    // Roll back partial attachments inside the same transaction. Only the
    // newly supplied lane is touched, even if a cost check fails.
    func attach(_ lane: OcculertLabOutput) throws {
      session.beginConfiguration()
      var committed = false
      defer {
        if !committed { detach(lane) }
        session.commitConfiguration()
      }
      let device = lane.input.device
      guard device.activeFormat.isMultiCamSupported, session.canAddInput(lane.input) else {
        throw LabError.configuration
      }
      session.addInputWithNoConnections(lane.input)
      guard let port = lane.input.ports(for: .video, sourceDeviceType: device.deviceType,
                                      sourceDevicePosition: device.position).first,
            session.canAddOutput(lane.output) else { throw LabError.configuration }
      session.addOutputWithNoConnections(lane.output)
      let link = AVCaptureConnection(inputPorts: [port], output: lane.output)
      guard session.canAddConnection(link) else { throw LabError.configuration }
      session.addConnection(link)
      if link.isVideoMirroringSupported {
        link.automaticallyAdjustsVideoMirroring = false
        link.isVideoMirrored = false
      }
      if #available(iOS 17, *), link.isVideoRotationAngleSupported(0) { link.videoRotationAngle = 0 }
      lane.session = session
      guard withinBudget, run.read().active else { throw LabError.configuration }
      if !lane.driver {
        guard rejection() == nil else { throw LabError.configuration }
        admitted = labNow()
        guard run.enable(at: admitted) else { throw LabError.configuration }
        rear = lane
      }
      committed = true
    }

    func detach(_ lane: OcculertLabOutput) {
      lane.output.setSampleBufferDelegate(nil, queue: nil)
      if let connection = lane.output.connection(with: .video) {
        connection.isEnabled = false
        session.removeConnection(connection)
      }
      if session.outputs.contains(lane.output) { session.removeOutput(lane.output) }
      if session.inputs.contains(lane.input) { session.removeInput(lane.input) }
    }

    func shed(_ reason: String) {
      if let road = rear {
        session.beginConfiguration()
        detach(road)
        session.commitConfiguration()
        rear = nil
      }
      run.remove(reason, at: labNow())
    }
  }

  func start(_ owner: String, _ sequence: Int, _ directions: OcculertCameraDirections, _ reduced: Bool) -> Bool {
    guard #available(iOS 27.1, *), graph == nil, !owner.isEmpty, owner.utf8.count <= 128,
          Bundle.main.bundleIdentifier == "com.occulert.app.cameralab",
          Bundle.main.object(forInfoDictionaryKey: "OcculertCameraLab") as? Bool == true,
          AVCaptureMultiCamSession.isMultiCamSupported,
          AVCaptureDevice.authorizationStatus(for: .video) == .authorized,
          ProcessInfo.processInfo.thermalState != .critical else { return false }
    let map = directions.snapshot()
    guard map.known, map.sequence == sequence,
          let pair = Device.preferredFrontBackPair(from: Device.cameraDiscoverySession().supportedMultiCamDeviceSets,
                                                   directions: map),
          let g = try? Graph(owner, directions, sequence, front: pair.front, back: pair.back,
                             reduced: reduced) else { return false }
    finished = [:]
    graph = g
    for name in [UIApplication.willResignActiveNotification, UIApplication.didEnterBackgroundNotification,
                 AVCaptureSession.wasInterruptedNotification, AVCaptureSession.runtimeErrorNotification] {
      let object: AnyObject? = name == AVCaptureSession.wasInterruptedNotification
        || name == AVCaptureSession.runtimeErrorNotification ? g.session : nil
      tokens.append(NotificationCenter.default.addObserver(forName: name, object: object, queue: nil) {
        [weak self, weak g] _ in
        guard let g else { return }
        g.run.stop("interrupted")
        self?.queue.async { [weak self] in self?.stop(g.run.owner) }
      })
    }
    do {
      try g.attach(g.front)
      guard directions.snapshot().sequence == sequence, g.run.read().active,
            DispatchQueue.main.sync(execute: { UIApplication.shared.applicationState == .active }) else {
        throw LabError.configuration
      }
      g.start = labNow()
      g.session.startRunning()
      guard g.session.isRunning, g.run.read().active else { throw LabError.configuration }
      let timer = DispatchSource.makeTimerSource(queue: queue)
      timer.schedule(deadline: .now(), repeating: .milliseconds(50))
      timer.setEventHandler { [weak self, weak g] in
        guard let self, let g, self.graph === g else { return }
        self.tick(g)
      }
      self.timer = timer
      timer.resume()
      return true
    } catch {
      stop(owner)
      return false
    }
  }

  private func tick(_ g: Graph) {
    let now = labNow()
    let state = g.run.read()
    if !state.active || !g.session.isRunning || g.session.isInterrupted || !g.front.input.device.isConnected
      || g.thermal == "critical" || AVCaptureDevice.authorizationStatus(for: .video) != .authorized {
      g.run.stop("unavailable")
      stop(g.run.owner)
    } else if now - g.start >= 5000 {
      let current = !state.lensChanged && g.directions.snapshot().sequence == g.sequence
        && state.lens == g.front.lens() && (state.road != "planned" || state.lens == g.offeredLens)
      let timely = (0...500).contains(now - (state.lastDriver ?? -.infinity)) && state.maxGap <= 500
      g.run.stop(!current ? "direction" : (timely ? "finished" : "driverGap"))
      stop(g.run.owner)
    } else if g.directions.snapshot().sequence != g.sequence {
      g.shed("direction")
    } else if !["fair", "nominal"].contains(g.thermal) || !["fair", "nominal"].contains(g.pressure) {
      g.shed("load")
    } else if g.rear != nil {
      if let reason = g.rejection() { g.shed(reason) }
      else if now - (state.lastRear ?? g.admitted) > 600 { g.shed("rearGap") }
      // Exercise road-only teardown every run, even if the phone stays cool.
      else if now - g.start >= 3000 { g.shed("planned") }
    } else if now - g.start >= 2500 { g.shed("timeout") }
  }

  func decide(_ owner: String, _ permit: Bool) {
    guard let g = graph, g.run.owner == owner else { return }
    if !permit { g.shed("policy"); return }
    guard g.run.read().road == "waiting" else { return }
    guard labNow() - g.start < 2500, g.rejection() == nil else { g.shed("unavailable"); return }
    do {
      try g.attach(OcculertLabOutput(g.back, run: g.run, driver: false))
    } catch { g.shed("configuration") }
  }

  func read(_ owner: String) -> [String: Any] {
    guard let g = graph, g.run.owner == owner else {
      return finished["owner"] as? String == owner ? finished : [:]
    }
    let value = g.run.read()
    var result = summary(g, value)
    if value.active, value.road == "waiting", value.drivers > 0, value.lens == g.front.lens() {
      if g.offeredLens == nil { g.offeredLens = value.lens }
      guard g.offeredLens == value.lens else { g.shed("direction"); return result }
      result["identity"] = OcculertFrontCameraIdentity.identity(g.front.input.device.uniqueID)
      result["front"] = g.front.input.device.uniqueID
      result["rear"] = g.back.uniqueID
      result["pressureLevel"] = g.pressure
      result["thermalState"] = g.thermal
    }
    if value.active, value.lens == g.front.lens(), labNow() - (value.lastDriver ?? -.infinity) <= 500 {
      result["sample"] = value.scalar
    }
    return result
  }

  private func summary(_ g: Graph, _ value: OcculertRoadRun.Snapshot) -> [String: Any] {
    ["owner": g.run.owner, "sequence": g.sequence, "active": value.active, "end": value.stopped,
     "drivers": value.drivers, "rearFrames": value.rear, "road": value.road, "after": value.afterRemoval,
     "overlapped": value.overlapped, "withFace": value.withFace, "withBothEyes": value.withBothEyes,
     "ageMs": value.maxAge, "inferenceMs": value.maxInference, "gapMs": value.maxGap]
  }

  func stop(_ owner: String?) {
    guard let g = graph, owner == nil || owner == g.run.owner else { return }
    timer?.cancel()
    timer = nil
    tokens.forEach(NotificationCenter.default.removeObserver)
    tokens.removeAll()
    g.run.stop("cancelled")
    g.shed("stopped")
    g.session.stopRunning()
    g.front.output.setSampleBufferDelegate(nil, queue: nil)
    g.front.queue.sync {} // Drain bounded in-flight inference before allowing another owner.
    finished = summary(g, g.run.read())
    graph = nil
  }
}
#endif
