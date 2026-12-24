import Foundation

typealias Run = OcculertRoadRun
let normal = Double(CommandLine.arguments[1])!
let reduced = Double(CommandLine.arguments[2])!
let run = Run("one")
var disposals = 0
var delivered = 0
final class Buffer {
  deinit { disposals += 1 }
}
enum Failure: Error { case detector }

func frame(_ body: () throws -> Void) rethrows {
  delivered += 1
  try Run.withFrame(Buffer()) { _ in try body() }
}

var t = 1000.0
run.begin(at: t)
var lens = "outer"
var calls = 0
func sample(_ owner: String = "one", interval: Double = normal, offset: Double = 0,
            during: () throws -> Void = {}) rethrows {
  try frame {
    try run.analyze(owner: owner, capture: t - offset, interval: interval, now: { t }, lens: { lens }) {
      calls += 1
      try during()
      return ["faceFound": false]
    }
  }
}

precondition(!run.enable(at: t))
try sample("expired")
try sample(offset: 501)
try sample(offset: -1)
precondition(calls == 0 && disposals == delivered)
sample(during: { t += 12 })
precondition(run.read().lastDriver == 1000 && run.read().maxAge == 12 && run.read().maxInference == 12)
precondition(run.read().scalar["faceFound"] as? Bool == false)
precondition(run.enable(at: t))
frame { run.countRear(capture: t, now: t) }
t = 1099
try sample()
precondition(run.read().drivers == 1 && run.read().rear == 1 && calls == 1)
t = 1100
sample(during: {
  t = 1200
  try! sample() // busy, even though throttle has elapsed
  run.remove("pressure", at: 1150)
  precondition(run.read().lastDriver == 1000)
})
precondition(run.read().drivers == 2 && calls == 2 && run.read().afterRemoval == 0)
frame { run.countRear(capture: t, now: t) }
precondition(run.read().rear == 1 && !run.enable(at: t))
run.remove("planned", at: t)
precondition(run.read().road == "pressure")
try sample(interval: reduced)
precondition(calls == 2)
t = 1300
try sample(interval: reduced)
precondition(run.read().drivers == 3 && run.read().lastDriver == t)
precondition(run.read().afterRemoval == 1 && run.read().maxGap == 200)
t = 1400
do { try sample(during: { throw Failure.detector }); fatalError("unexpected inference success") }
catch Failure.detector {}
t = 1500
sample(during: { lens = "inner" })
precondition(run.read().lensChanged)
precondition(run.read().lastDriver == 1300)
t = 1600
sample(during: { t += 501 })
precondition(run.read().lastDriver == 1300)
t = 2200
sample(during: { run.stop("background") })
try sample()
precondition(run.read().scalar.isEmpty && run.read().lastDriver == 1300)
precondition(calls == 7 && disposals == delivered)
let next = Run("two")
next.begin(at: 0)
next.analyze(owner: "one", capture: t, interval: normal, now: { t }, lens: { lens }) {
  fatalError("stale owner")
}
precondition(next.read().lastDriver == nil)
for (index, lensID) in ["outer", "other", "outer"].enumerated() {
  let at = Double(index) * normal
  next.analyze(owner: "two", capture: at, interval: normal, now: { at }, lens: { lensID }) {
    ["faceFound": false]
  }
  precondition(next.read().lensChanged == (index > 0))
}
precondition(Run.eye(nil) == -1 && Run.eye(.nan) == -1 && Run.eye(-0.2) == -1)
precondition(Run.eye(0) == 0 && Run.eye(1) == 1 && Run.eye(0.5) == 0.5)

// Completion time cannot substitute for capture time. Run the same driver
// inference before the first rear callback and after the second one.
func overlapTrial(driver: Double, rearFirst: Bool) -> Run.Snapshot {
  let trial = Run("clock")
  trial.begin(at: 0)
  func analyze(_ at: Double, _ now: Double, face: Bool, right: Double) {
    trial.analyze(owner: "clock", capture: at, interval: normal, now: { now }, lens: { "outer" }) {
      ["faceFound": face, "leftEyeOpenProbability": 0.0, "rightEyeOpenProbability": right]
    }
  }
  analyze(0, 0, face: false, right: 1)
  precondition(trial.enable(at: 100))
  for invalid in [Double.nan, -.infinity, .infinity, 99, 601] {
    trial.countRear(capture: invalid, now: 600)
  }
  trial.countRear(capture: 101, now: 602)
  precondition(trial.read().rear == 0)
  if !rearFirst { analyze(driver, 400, face: true, right: 0) }
  trial.countRear(capture: 200, now: 410)
  trial.countRear(capture: 200, now: 420)
  trial.countRear(capture: 180, now: 425)
  precondition(trial.read().rear == 1 && !trial.read().overlapped)
  trial.countRear(capture: 350, now: 430)
  if rearFirst { analyze(driver, 450, face: true, right: 0) }
  trial.remove("planned", at: 505)
  analyze(600, 600, face: true, right: -1)
  trial.stop("finished")
  return trial.read()
}
for rearFirst in [true, false] {
  for driver in [150.0, 200, 250, 350, 390] {
    let observed = overlapTrial(driver: driver, rearFirst: rearFirst)
    precondition(observed.overlapped == (driver == 250))
    precondition(observed.drivers == 3 && observed.rear == 2 && observed.afterRemoval == 1)
    precondition(observed.withFace == 2 && observed.withBothEyes == 1 && observed.scalar.isEmpty)
  }
}

func submit(_ run: Run, _ t: Double, _ lens: String? = "outer", now: Double? = nil) {
  run.analyze(owner: run.owner, capture: t, interval: normal, now: { now ?? t }, lens: { lens }) {
    ["faceFound": false]
  }
}

func window(first: Double, last: Double, finish: Double, change: Bool = false) -> Run.Snapshot {
  let trial = Run("window")
  trial.begin(at: 0)
  submit(trial, -1, now: 0)
  precondition(trial.read().lastDriver == nil)
  submit(trial, first)
  precondition(trial.enable(at: first) == (first <= 500))
  for t in stride(from: 800.0, through: 4200, by: 200) { submit(trial, t) }
  submit(trial, last)
  if change { submit(trial, last + 1, nil) } // A throttled observation still matters.
  trial.finish(lens: "outer", now: { finish })
  let result = trial.read()
  trial.finish(lens: nil, now: { finish + 600 })
  precondition(trial.read().stopped == result.stopped && result.scalar.isEmpty && !result.active)
  return result
}
let exact = window(first: 500, last: 4500, finish: 5000)
precondition(exact.stopped == "finished" && exact.elapsed == 5000 && exact.maxGap == 500)
precondition(window(first: 501, last: 4500, finish: 5000).stopped == "driverGap")
precondition(window(first: 499, last: 4499, finish: 5000).stopped == "driverGap")
precondition(window(first: 500, last: 4500, finish: 4999).stopped == "driverGap")
precondition(window(first: 500, last: 4500, finish: 5000, change: true).stopped == "direction")

for gap in [600.0, 601] {
  for phase in ["start", "middle", "end"] {
    let trial = Run("rear")
    trial.begin(at: 0)
    submit(trial, 0)
    precondition(trial.enable(at: 100))
    let first = phase == "start" ? 100 + gap : 200
    let second = first + (phase == "middle" ? gap : 100)
    trial.countRear(capture: first, now: first)
    trial.countRear(capture: second, now: second)
    trial.remove("planned", at: second + (phase == "end" ? gap : 100))
    precondition(trial.read().road == (gap > 600 ? "rearGap" : "planned"))
  }
}

let aborted = Run("aborted")
aborted.begin(at: 0)
submit(aborted, 0)
aborted.stop("interrupted")
aborted.finish(lens: "outer", now: { 5000 })
precondition(aborted.read().stopped == "interrupted")
