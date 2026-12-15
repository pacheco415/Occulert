import ExpoModulesCore
import UIKit
import QuartzCore

public final class OcculertAlertnessModule: Module {
  public func definition() -> ModuleDefinition {
    Name("OcculertAlertness")
    View(AlertnessView.self) {
      Events("onComplete", "onCancel")
    }
  }
}

final class AlertnessView: ExpoView {
  let onComplete = EventDispatcher()
  let onCancel = EventDispatcher()
  private let bar = UIProgressView(progressViewStyle: .default)
  private let target = UIView()
  private var link: CADisplayLink?
  private var trial: AlertnessTrial?
  private var finished = false

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    target.backgroundColor = UIColor(red: 0.33, green: 0.73, blue: 1, alpha: 1)
    target.isHidden = true
    target.isUserInteractionEnabled = false
    bar.isUserInteractionEnabled = false
    bar.progressTintColor = target.backgroundColor
    bar.trackTintColor = .darkGray
    addSubview(bar)
    addSubview(target)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    bar.frame = CGRect(x: 24, y: 24, width: max(0, bounds.width - 48), height: 4)
    let diameter = min(128, min(bounds.width, bounds.height) / 2)
    target.bounds.size = CGSize(width: diameter, height: diameter)
    target.layer.cornerRadius = diameter / 2
    target.center = CGPoint(x: bounds.midX, y: bounds.midY)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard !finished else { return }
    guard window != nil else {
      if link != nil { cancel() }
      return
    }
    guard link == nil else { return }
    NotificationCenter.default.addObserver(self, selector: #selector(resignedActive(_:)),
      name: UIApplication.willResignActiveNotification, object: nil)
    let display = CADisplayLink(target: self, selector: #selector(drawFrame(_:)))
    link = display
    display.add(to: .main, forMode: .common)
  }

  @objc private func drawFrame(_ display: CADisplayLink) {
    guard !finished else { return }
    guard window?.windowScene?.activationState == .foregroundActive else { cancel(); return }
    guard !bounds.isEmpty else { return }
    // The frame presenting the unanimated target, never the timer deadline
    // or JS callback arrival. UITouch.timestamp shares this uptime clock.
    let frame = display.targetTimestamp
    if trial == nil { trial = AlertnessTrial(start: frame, wait: .random(in: 1...4)) }
    trial?.frame(at: frame)
    guard let trial else { return }
    bar.progress = Float(trial.progress)
    target.isHidden = trial.onset == nil
    if trial.ended {
      stop()
      onComplete(["taps": trial.taps, "unansweredMs": trial.unansweredMs])
    }
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
    guard let touch = touches.first, !finished else { return }
    trial?.tap(at: touch.timestamp, wait: .random(in: 1...4))
    target.isHidden = true
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
    cancel()
  }

  @objc private func resignedActive(_ note: Notification) { cancel() }

  private func cancel() {
    guard !finished else { return }
    stop()
    onCancel()
  }

  private func stop() {
    finished = true
    link?.invalidate()
    link = nil
    NotificationCenter.default.removeObserver(self)
    trial = nil
    target.isHidden = true
  }
}
