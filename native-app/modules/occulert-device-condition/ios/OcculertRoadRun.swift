#if OCCULERT_ROAD_PROTOTYPE
import Foundation

// One instance per run, never recycled. The only shared state between the
// session queue and the two independent, serial sample delegates.
final class OcculertRoadRun {
  struct Snapshot {
    var active = true
    var stopped = ""
    var road = "waiting"
    var lastDriver: Double?
    var lastRear: Double?
    var lens = ""
    var lensChanged = false
    var rearGap = false
    var elapsed = 0.0
    var drivers = 0
    var withFace = 0
    var withBothEyes = 0
    var rear = 0
    var overlapped = false
    var afterRemoval = 0
    var maxGap = 0.0
    var maxAge = 0.0
    var maxInference = 0.0
    var scalar: [String: Any] = [:]
  }

  let owner: String
  private let lock = NSLock()
  private var value = Snapshot()
  private var startedAt: Double?
  private var lastStart: Double?
  private var busy = false
  private var removedAt: Double?
  private var admittedAt: Double?
  private var firstRear: Double?
  private var driverInside: Double?

  init(_ owner: String) { self.owner = owner }

  private func locked<T>(_ body: () -> T) -> T {
    lock.lock()
    defer { lock.unlock() }
    return body()
  }

  func read() -> Snapshot { locked { value } }

  func begin(at time: Double) {
    locked {
      if value.active, startedAt == nil, time.isFinite { startedAt = time }
    }
  }

  // Use the same lock as the sample callbacks for the final decision. Only
  // the host clock is read here. Resolve camera properties before entering.
  func finish(lens: String?, now: () -> Double) {
    locked {
      guard value.active else { return }
      let end = now()
      value.active = false
      value.scalar.removeAll()
      value.stopped = "driverGap"
      guard let startedAt, let last = value.lastDriver, end.isFinite, end >= last else { return }
      value.elapsed = end - startedAt
      value.maxGap = max(value.maxGap, end - last)
      if value.lensChanged || lens != value.lens {
        value.stopped = "direction"
      } else if value.elapsed >= 5000 && value.maxGap <= 500 {
        value.stopped = "finished"
      }
    }
  }

  func stop(_ reason: String) {
    locked {
      guard value.active else { return }
      value.active = false
      value.stopped = reason
      value.scalar.removeAll()
    }
  }

  func enable(at now: Double) -> Bool {
    locked {
      guard value.active, !value.lensChanged, value.maxGap <= 500,
            value.road == "waiting", let last = value.lastDriver,
            (0...500).contains(now - last) else { return false }
      admittedAt = now
      value.road = "running"
      return true
    }
  }

  func remove(_ reason: String, at now: Double) {
    locked {
      guard removedAt == nil else { return }
      removedAt = now
      if reason == "planned", let admittedAt {
        value.rearGap = value.rearGap || !(0...600).contains(now - (value.lastRear ?? admittedAt))
      }
      value.road = value.rearGap ? "rearGap" : reason
      // No writes to driver timestamps, throttle or recovery state.
    }
  }

  // AVFoundation lends the delegate its buffer. Balance exactly one temporary
  // ownership claim, including all early exits. Never release the borrowed +0.
  static func withFrame<Frame: AnyObject, T>(_ frame: Frame, _ body: (Frame) throws -> T) rethrows -> T {
    let lease = Unmanaged.passRetained(frame)
    defer { lease.release() }
    return try body(lease.takeUnretainedValue())
  }

  // Both streams use host-clock presentation times. One driver capture must
  // fall strictly between two valid rear captures. Inference can finish after
  // the second rear callback. Retain only scalar bounds for this one run.
  private func checkOverlap() {
    guard !value.overlapped, let firstRear, let lastRear = value.lastRear else { return }
    if driverInside == nil, let driver = value.lastDriver, driver > firstRear {
      driverInside = driver
    }
    if let driverInside, driverInside < lastRear { value.overlapped = true }
  }

  func countRear(capture: Double, now: Double) {
    locked {
      guard value.active, value.road == "running", let admittedAt,
            capture >= admittedAt, capture > (value.lastRear ?? -.infinity),
            (0...500).contains(now - capture) else { return }
      // A resumed callback can arrive before the next timer tick.
      if capture - (value.lastRear ?? admittedAt) > 600 { value.rearGap = true }
      value.rear += 1
      if firstRear == nil { firstRear = capture }
      value.lastRear = capture
      checkOverlap()
    }
  }

  // Use the source clock for health. The 500 ms bound is a parked-test sample
  // rejection rule only, never a change to a released watchdog or alert.
  func analyze(owner: String, capture: Double, interval: Double, now: () -> Double,
               lens: () -> String?, infer: () throws -> [String: Any]) rethrows {
    let start = now()
    guard owner == self.owner, capture.isFinite,
          (0...500).contains(start - capture), interval == 100 || interval == 200 else { return }
    let observed = lens()
    let accepted = locked {
      guard value.active, let startedAt, capture >= startedAt else { return false }
      // A change seen even on a throttled frame invalidates this run.
      if !value.lens.isEmpty && value.lens != observed { value.lensChanged = true }
      guard let observed, !observed.isEmpty, !busy, start - (lastStart ?? -.infinity) >= interval,
            capture > (value.lastDriver ?? -.infinity) else { return false }
      busy = true
      lastStart = start
      return true
    }
    guard accepted, let id = observed else { return }
    defer { locked { busy = false } }
    let result = try infer()
    let end = now()
    let finalLens = lens()
    locked {
      guard value.active, let startedAt else { return }
      guard finalLens == id else { value.lensChanged = true; return }
      guard end >= start, end - capture <= 500 else { return }
      value.maxGap = max(value.maxGap, capture - (value.lastDriver ?? startedAt))
      value.lastDriver = capture
      value.lens = id
      value.drivers += 1
      if result["faceFound"] as? Bool == true {
        value.withFace += 1
        if Self.eye(result["leftEyeOpenProbability"] as? Double) >= 0,
           Self.eye(result["rightEyeOpenProbability"] as? Double) >= 0 {
          value.withBothEyes += 1
        }
      }
      checkOverlap()
      if let removedAt, capture > removedAt { value.afterRemoval += 1 }
      value.maxAge = max(value.maxAge, end - capture)
      value.maxInference = max(value.maxInference, end - start)
      value.scalar = result
      value.scalar["inferenceMs"] = end - start
      value.scalar["ageMs"] = end - capture
    }
  }

  static func eye(_ probability: Double?) -> Double {
    guard let probability, (0...1).contains(probability) else { return -1 }
    return probability
  }
}
#endif
