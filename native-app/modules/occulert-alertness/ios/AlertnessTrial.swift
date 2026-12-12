// Both inputs use native monotonic seconds. Randomness and the frame clock
// are supplied by the view so tests can replay a complete check without sleep.
struct AlertnessTrial {
  private static let duration = 180.0
  private let start: Double
  private var due: Double
  private(set) var onset: Double?
  private(set) var taps: [Double] = []
  private(set) var progress = 0.0
  private(set) var ended = false
  private(set) var unansweredMs = 0.0

  init(start: Double, wait: Double) {
    self.start = start
    due = start + wait
  }

  mutating func frame(at time: Double) {
    guard !ended else { return }
    progress = min(1, max(0, (time - start) / Self.duration))
    if progress >= 1 {
      if let onset { unansweredMs = max(0, (start + Self.duration - onset) * 1_000) }
      ended = true
      onset = nil
    } else if onset == nil && time >= due {
      onset = time
    }
  }

  mutating func tap(at time: Double, wait: Double) {
    guard !ended, time >= start, time < start + Self.duration else { return }
    if let onset, time >= onset {
      // Round only sub-microsecond floating-point error at scoring boundaries.
      taps.append(((time - onset) * 1_000_000).rounded() / 1_000)
    } else {
      taps.append(-1)
    }
    onset = nil
    due = time + wait
  }
}
