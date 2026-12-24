import AVFoundation
import Foundation

/// A passive, coarse output snapshot. Never activate or reroute the audio
/// session, inspect device names, or forward notification metadata.
final class OcculertAudioRoute {
  static func current() -> String {
    let ports = AVAudioSession.sharedInstance().currentRoute.outputs.map(\.portType)
    return classify(ports)
  }

  static func classify(_ ports: [AVAudioSession.Port]) -> String {
    guard let port = ports.first else { return "unknown" }
    guard ports.count == 1 else { return "multiple" }
    switch port {
    case .builtInSpeaker: return "speaker"
    case .builtInReceiver: return "receiver"
    case .bluetoothA2DP, .bluetoothHFP, .bluetoothLE: return "bluetooth"
    case .carAudio: return "car"
    case .headphones, .lineOut, .usbAudio, .HDMI: return "wired"
    case .airPlay: return "airPlay"
    default: return "other"
    }
  }

  private let lock = NSLock()
  private var observer: NSObjectProtocol?

  func start(_ changed: @escaping () -> Void) {
    lock.lock()
    defer { lock.unlock() }
    guard observer == nil else { return }
    observer = NotificationCenter.default.addObserver(
      forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
    ) { _ in changed() }
  }

  func stop() {
    lock.lock()
    let token = observer
    observer = nil
    lock.unlock()
    if let token { NotificationCenter.default.removeObserver(token) }
  }

  deinit { stop() }
}
