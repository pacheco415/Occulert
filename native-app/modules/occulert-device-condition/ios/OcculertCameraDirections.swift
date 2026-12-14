import Foundation
import UIKit

// The coordinator and view live on the main actor. Parked AVFoundation probes
// read a synchronized value copy without dispatching back to the main queue.
final class OcculertCameraDirections: NSObject {
  typealias Directions = OcculertCameraPair.Directions
  private let lock = NSLock()
  private var value = Directions(sequence: 0, forward: [], backward: [])
  @MainActor private var owner: String?
  @MainActor private var revision = 0
  @MainActor private var coordinator: NSObject?
  @MainActor private var emit: (([String: Any]) -> Void)?
  @MainActor private var destroyed = false

  func snapshot() -> Directions {
    lock.lock()
    defer { lock.unlock() }
    return value
  }

  @MainActor func start(owner: String, emit: @escaping ([String: Any]) -> Void) {
    guard !destroyed, !owner.isEmpty, owner.utf8.count <= 128 else { return }
    if self.owner == nil {
      for name in [UIWindow.didBecomeKeyNotification, UIWindow.didResignKeyNotification,
                   UIScene.didActivateNotification, UIScene.willDeactivateNotification,
                   UIApplication.didBecomeActiveNotification, UIApplication.willResignActiveNotification] {
        NotificationCenter.default.addObserver(self, selector: #selector(contextChanged(_:)), name: name, object: nil)
      }
    }
    self.owner = owner
    self.emit = emit
    bind()
  }

  @MainActor func stop(owner: String) {
    guard self.owner == owner else { return }
    NotificationCenter.default.removeObserver(self)
    self.owner = nil
    emit = nil
    invalidate()
  }

  @MainActor func shutdown() {
    destroyed = true
    if let owner { stop(owner: owner) }
  }

  @MainActor @objc private func contextChanged(_ note: Notification) {
    guard owner != nil else { return }
    if note.name == UIApplication.willResignActiveNotification || note.name == UIScene.willDeactivateNotification
      || note.name == UIWindow.didResignKeyNotification {
      invalidate()
    } else {
      bind()
    }
  }

  // Pre-drive has no mounted VisionCamera preview. Never guess between scenes.
  @MainActor private func referenceView() -> UIView? {
    guard UIApplication.shared.applicationState == .active else { return nil }
    let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
      .filter { $0.activationState == .foregroundActive && $0.session.role == .windowApplication }
      .flatMap { $0.windows }.filter { $0.isKeyWindow && !$0.isHidden }
    guard windows.count == 1, let view = windows[0].rootViewController?.viewIfLoaded,
          view.window === windows[0] else { return nil }
    return view
  }

  @MainActor private func invalidate() {
    revision += 1
    coordinator = nil
    publish([], [])
  }

  @MainActor private func bind() {
    invalidate()
    guard #available(iOS 27.1, *), !destroyed, let owner, let view = referenceView() else { return }
    let boundRevision = revision
    coordinator = OcculertDirectionCoordinator.observe(view: view) { [weak self, weak view] forward, backward in
      guard let self, !self.destroyed, self.owner == owner, self.revision == boundRevision else { return }
      guard let view, self.referenceView() === view else { self.invalidate(); return }
      self.publish(forward, backward)
    }
  }

  @MainActor private func publish(_ forward: [[String: String]], _ backward: [[String: String]]) {
    lock.lock()
    let next = Directions(sequence: value.sequence + 1, forward: forward, backward: backward)
    value = next
    lock.unlock()
    guard let owner else { return }
    emit?(["observationId": owner, "revision": revision, "sequence": next.sequence,
           "state": next.known ? "available" : "unknown", "forward": forward, "backward": backward])
  }
}
