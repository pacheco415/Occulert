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

precondition(!run.enable())
try sample("expired")
try sample(offset: 501)
try sample(offset: -1)
precondition(calls == 0 && disposals == delivered)
sample(during: { t += 12 })
precondition(run.read().lastDriver == 1000 && run.read().maxAge == 12 && run.read().maxInference == 12)
precondition(run.read().scalar["faceFound"] as? Bool == false)
precondition(run.enable())
frame { run.countRear(at: t) }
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
frame { run.countRear(at: t) }
precondition(run.read().rear == 1 && !run.enable())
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
next.analyze(owner: "one", capture: t, interval: normal, now: { t }, lens: { lens }) {
  fatalError("stale owner")
}
precondition(next.read().lastDriver == nil)
precondition(Run.eye(nil) == -1 && Run.eye(.nan) == -1 && Run.eye(-0.2) == -1)
precondition(Run.eye(0) == 0 && Run.eye(1) == 1 && Run.eye(0.5) == 0.5)
