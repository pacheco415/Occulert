import ExpoModulesCore
import UIKit
import UserNotifications

#if OCCULERT_DISPATCH_PUSH && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
private let dispatchEnvironment: String = {
  let bundle = Bundle.main
  guard bundle.bundleIdentifier == "com.occulert.app",
        bundle.object(forInfoDictionaryKey: "OcculertSimulatorTrace") as? Bool != true,
        let value = bundle.object(forInfoDictionaryKey: "OcculertDispatchPushEnvironment") as? String,
        value == "sandbox" || value == "production" else { return "off" }
  return value
}()

// Only an explicit registration attempt can receive an APNs token. Unsolicited
// callbacks, including token rotation on launch, are never saved or forwarded.
@MainActor
private final class DispatchRegistration {
  static let shared = DispatchRegistration()
  enum Action { case authorization, authorize, register }
  private struct Attempt {
    let id = UUID()
    let owner: UUID
    let action: Action
    let promise: Promise
    var waitingForToken = false
  }
  private var pending: Attempt?
  private let center = UNUserNotificationCenter.current()

  func begin(_ action: Action, owner: UUID, promise: Promise) {
    guard dispatchEnvironment != "off", UIApplication.shared.applicationState == .active else {
      fail(action, promise, "ERR_DISPATCH_UNAVAILABLE")
      return
    }
    guard pending == nil else {
      fail(action, promise, "ERR_DISPATCH_BUSY")
      return
    }
    let attempt = Attempt(owner: owner, action: action, promise: promise)
    pending = attempt
    let id = attempt.id
    let timeout = action == .authorize ? 90 : action == .register ? 20 : 5
    DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(timeout)) {
      guard self.pending?.id == id else { return }
      self.cancel(owner: owner)
    }
    check(id, mayPrompt: action == .authorize)
  }

  private func check(_ id: UUID, mayPrompt: Bool) {
    center.getNotificationSettings { settings in
      let status: String
      switch settings.authorizationStatus {
      case .authorized: status = settings.alertSetting == .enabled ? "allowed" : "denied"
      case .notDetermined: status = "undetermined"
      case .denied, .provisional, .ephemeral: status = "denied"
      @unknown default: status = "unavailable"
      }
      DispatchQueue.main.async {
        guard let attempt = self.pending, attempt.id == id else { return }
        if mayPrompt && status == "undetermined" && UIApplication.shared.applicationState == .active {
          self.center.requestAuthorization(options: [.alert]) { _, error in
            DispatchQueue.main.async {
              guard self.pending?.id == id else { return }
              if error != nil { self.cancel(owner: attempt.owner) }
              else { self.check(id, mayPrompt: false) }
            }
          }
        } else if attempt.action != .register {
          self.pending = nil
          attempt.promise.resolve(status)
        } else if status == "allowed" && UIApplication.shared.applicationState == .active {
          self.pending?.waitingForToken = true
          UIApplication.shared.registerForRemoteNotifications()
        } else {
          self.cancel(owner: attempt.owner)
        }
      }
    }
  }

  func complete(_ token: Data?) {
    guard let attempt = pending, attempt.waitingForToken else { return }
    pending = nil
    guard UIApplication.shared.applicationState == .active, let token, (16...256).contains(token.count) else {
      UIApplication.shared.unregisterForRemoteNotifications()
      fail(attempt.action, attempt.promise, "ERR_DISPATCH_REGISTRATION")
      return
    }
    attempt.promise.resolve(token.map { String(format: "%02x", $0) }.joined())
  }

  private func fail(_ action: Action, _ promise: Promise, _ code: String) {
    if action == .register { promise.reject(code, "Dispatch registration unavailable.") }
    else { promise.resolve("unavailable") }
  }

  func cancel(owner: UUID, unregisterPending: Bool = true) {
    guard let attempt = pending, attempt.owner == owner else { return }
    pending = nil
    if unregisterPending && attempt.waitingForToken { UIApplication.shared.unregisterForRemoteNotifications() }
    fail(attempt.action, attempt.promise, "ERR_DISPATCH_CANCELLED")
  }

  func unregister() {
    if let owner = pending?.owner { cancel(owner: owner, unregisterPending: false) }
    guard dispatchEnvironment != "off" else { return }
    // Dispatch is this app's only APNs user. Explicit opt-out must also
    // unregister an earlier launch's registration without a local token.
    UIApplication.shared.unregisterForRemoteNotifications()
    center.getDeliveredNotifications { notifications in
      let identifiers = notifications.compactMap { notification -> String? in
        let request = notification.request
        guard request.trigger is UNPushNotificationTrigger,
              request.content.body == "Open Occulert to review the work board." else { return nil }
        return request.identifier
      }
      if !identifiers.isEmpty {
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: identifiers)
      }
    }
  }
}
#endif

public final class OcculertDispatchPushSubscriber: ExpoAppDelegateSubscriber {
  #if OCCULERT_DISPATCH_PUSH && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
  public func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
    DispatchRegistration.shared.complete(deviceToken)
  }

  public func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    DispatchRegistration.shared.complete(nil)
  }
  #endif
}

public final class OcculertDispatchPushModule: Module {
  private let owner = UUID()

  public func definition() -> ModuleDefinition {
    Name("OcculertDispatchPush")
    #if OCCULERT_DISPATCH_PUSH && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
    let owner = self.owner
    Constant("environment") { dispatchEnvironment }
    AsyncFunction("authorization") { (promise: Promise) in
      DispatchQueue.main.async { DispatchRegistration.shared.begin(.authorization, owner: owner, promise: promise) }
    }
    AsyncFunction("authorize") { (promise: Promise) in
      DispatchQueue.main.async { DispatchRegistration.shared.begin(.authorize, owner: owner, promise: promise) }
    }
    AsyncFunction("register") { (promise: Promise) in
      DispatchQueue.main.async { DispatchRegistration.shared.begin(.register, owner: owner, promise: promise) }
    }
    AsyncFunction("unregister") { (promise: Promise) in
      DispatchQueue.main.async {
        DispatchRegistration.shared.unregister()
        promise.resolve()
      }
    }
    OnAppEntersBackground { DispatchQueue.main.async { DispatchRegistration.shared.cancel(owner: owner) } }
    OnDestroy { DispatchQueue.main.async { DispatchRegistration.shared.cancel(owner: owner) } }
    OnAppContextDestroys { DispatchQueue.main.async { DispatchRegistration.shared.cancel(owner: owner) } }
    #else
    Constant("environment") { "off" }
    AsyncFunction("authorization") { "unavailable" }
    AsyncFunction("authorize") { "unavailable" }
    AsyncFunction("register") { (promise: Promise) in
      promise.reject("ERR_DISPATCH_UNAVAILABLE", "Dispatch registration unavailable.")
    }
    AsyncFunction("unregister") {}
    #endif
  }
}
