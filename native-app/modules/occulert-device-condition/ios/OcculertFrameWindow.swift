import Foundation

/// One parked trial. Count delegate calls, never images or camera timestamps.
/// A single lock closes both streams at one monotonic instant, before shutdown.
final class OcculertFrameWindow {
  struct Summary {
    let elapsedMs: Int
    let frontFrames: Int
    let roadFrames: Int
    let frontMaxSilenceMs: Int?
    let frontEndSilenceMs: Int?
  }

  private let lock = NSLock()
  private let now: () -> UInt64
  private var startNs: UInt64?
  private var lastFrontNs: UInt64?
  private var largestGapNs: UInt64 = 0
  private var frontFrames = 0
  private var roadFrames = 0

  init(now: @escaping () -> UInt64 = { DispatchTime.now().uptimeNanoseconds }) {
    self.now = now
  }

  func begin() {
    lock.lock()
    defer { lock.unlock() }
    startNs = now()
    lastFrontNs = nil
    largestGapNs = 0
    frontFrames = 0
    roadFrames = 0
  }

  func record(driver: Bool) {
    lock.lock()
    defer { lock.unlock() }
    guard let startNs else { return }
    guard driver else { roadFrames += 1; return }
    let tick = now()
    largestGapNs = max(largestGapNs, tick - (lastFrontNs ?? startNs))
    lastFrontNs = tick
    frontFrames += 1
  }

  var elapsedMs: Int {
    lock.lock()
    defer { lock.unlock() }
    guard let startNs else { return 0 }
    return Self.milliseconds(now() - startNs)
  }

  func finish() -> Summary? {
    lock.lock()
    defer { lock.unlock() }
    guard let startNs else { return nil }
    self.startNs = nil
    let end = now()
    let tail = lastFrontNs.map { end - $0 }
    return Summary(
      elapsedMs: Self.milliseconds(end - startNs),
      frontFrames: frontFrames,
      roadFrames: roadFrames,
      frontMaxSilenceMs: tail.map { Self.milliseconds(max(largestGapNs, $0)) },
      frontEndSilenceMs: tail.map(Self.milliseconds)
    )
  }

  private static func milliseconds(_ ns: UInt64) -> Int {
    Int(ns / 1_000_000)
  }
}
