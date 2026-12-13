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
    var drivers = 0
    var rear = 0
    var afterRemoval = 0
    var maxGap = 0.0
    var maxAge = 0.0
    var maxInference = 0.0
    var scalar: [String: Any] = [:]
  }

  let owner: String
  private let lock = NSLock()
  private var value = Snapshot()
  private var lastStart: Double?
  private var busy = false
  private var removedAt: Double?

  init(_ owner: String) { self.owner = owner }

  private func locked<T>(_ body: () -> T) -> T {
    lock.lock()
    defer { lock.unlock() }
    return body()
  }

  func read() -> Snapshot { locked { value } }

  func stop(_ reason: String) {
    locked {
      guard value.active else { return }
      value.active = false
      value.stopped = reason
      value.scalar.removeAll()
    }
  }

  func enable() -> Bool {
    locked {
      guard value.active, value.road == "waiting", value.lastDriver != nil else { return false }
      value.road = "running"
      return true
    }
  }

  func remove(_ reason: String, at now: Double) {
    locked {
      guard removedAt == nil else { return }
      removedAt = now
      value.road = reason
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

  func countRear(at now: Double) {
    locked {
      guard value.active, value.road == "running" else { return }
      value.rear += 1
      value.lastRear = now
    }
  }

  // Use the source clock for health. The 500 ms bound is a parked-test sample
  // rejection rule only, never a change to a released watchdog or alert.
  func analyze(owner: String, capture: Double, interval: Double, now: () -> Double,
               lens: () -> String?, infer: () throws -> [String: Any]) rethrows {
    let start = now()
    guard let id = lens(), !id.isEmpty, owner == self.owner, capture.isFinite,
          (0...500).contains(start - capture), interval == 100 || interval == 200 else { return }
    let accepted = locked {
      guard value.active, !busy, start - (lastStart ?? -.infinity) >= interval,
            capture > (value.lastDriver ?? -.infinity) else { return false }
      busy = true
      lastStart = start
      return true
    }
    guard accepted else { return }
    defer { locked { busy = false } }
    let result = try infer()
    let end = now()
    guard lens() == id, end >= start, end - capture <= 500 else { return }
    locked {
      guard value.active else { return }
      if let last = value.lastDriver { value.maxGap = max(value.maxGap, capture - last) }
      value.lastDriver = capture
      value.lens = id
      value.drivers += 1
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
