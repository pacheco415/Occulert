#if OCCULERT_ROAD_PROTOTYPE
import AVFoundation
import MLKitFaceDetection
import MLKitVision
import UIKit

func labNow() -> Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds * 1000 }

final class OcculertLabOutput: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
  let output = AVCaptureVideoDataOutput()
  let input: AVCaptureDeviceInput
  let run: OcculertRoadRun
  let driver: Bool
  let queue: DispatchQueue
  weak var session: AVCaptureMultiCamSession?
  var reduced: () -> Bool = { false }
  private lazy var detector: FaceDetector = {
    let options = FaceDetectorOptions()
    options.performanceMode = .fast
    options.classificationMode = .all
    options.contourMode = .none
    options.landmarkMode = .none
    options.minFaceSize = 0.15
    options.isTrackingEnabled = false
    return FaceDetector.faceDetector(options: options)
  }()

  init(_ device: AVCaptureDevice, run: OcculertRoadRun, driver: Bool) throws {
    input = try AVCaptureDeviceInput(device: device)
    self.run = run
    self.driver = driver
    queue = DispatchQueue(label: driver ? "com.occulert.lab.driver" : "com.occulert.lab.rear",
                          qos: driver ? .userInitiated : .utility)
    super.init()
    output.alwaysDiscardsLateVideoFrames = true
    output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange]
    output.setSampleBufferDelegate(self, queue: queue)
  }

  func lens() -> String? {
    let device = input.device
    guard device.isConnected else { return nil }
    return (device.isVirtualDevice ? device.activePrimaryConstituent : device)?.uniqueID
  }

  func captureOutput(_ output: AVCaptureOutput, didOutput buffer: CMSampleBuffer, from connection: AVCaptureConnection) {
    autoreleasepool {
      OcculertRoadRun.withFrame(buffer) { frame in
        guard connection.isEnabled, CMSampleBufferDataIsReady(frame) else { return }
        guard CMSampleBufferGetImageBuffer(frame) != nil,
              let clock = session?.synchronizationClock else { return }
        let pts = CMSampleBufferGetPresentationTimeStamp(frame)
        let capture = CMSyncConvertTime(pts, from: clock, to: CMClockGetHostTimeClock()).seconds * 1000
        guard driver else { run.countRear(capture: capture, now: labNow()); return }
        let process = ProcessInfo.processInfo
        guard process.thermalState != .critical else { run.stop("critical"); return }
        let slow = process.thermalState == .serious || process.isLowPowerModeEnabled || reduced()
        do {
          try run.analyze(owner: run.owner, capture: capture, interval: slow ? 200 : 100,
                          now: labNow, lens: lens) { try classify(frame) }
        } catch {
          // A detector failure is not a healthy no-face result.
          run.stop("detector")
        }
      }
    }
  }

  private func classify(_ frame: CMSampleBuffer) throws -> [String: Any] {
    guard let pixel = CMSampleBufferGetImageBuffer(frame) else { throw LabError.configuration }
    let image = VisionImage(buffer: frame)
    // Upright portrait fixture only. Raw sensor buffer, no connection mirroring.
    image.orientation = .leftMirrored
    let faces = try detector.results(in: image)
    let face = faces.max { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }
    let bounds = face?.frame ?? .zero
    func eye(_ value: CGFloat?) -> Double { OcculertRoadRun.eye(value.map { Double($0) }) }
    return [
      "faceFound": face != nil,
      "leftEyeOpenProbability": eye(face?.hasLeftEyeOpenProbability == true ? face?.leftEyeOpenProbability : nil),
      "rightEyeOpenProbability": eye(face?.hasRightEyeOpenProbability == true ? face?.rightEyeOpenProbability : nil),
      "pitchAngle": face?.headEulerAngleX ?? 0, "yawAngle": face?.headEulerAngleY ?? 0,
      "rollAngle": face?.headEulerAngleZ ?? 0,
      "faceX": bounds.origin.x, "faceY": bounds.origin.y,
      "faceWidth": bounds.width, "faceHeight": bounds.height,
      "frameWidth": CVPixelBufferGetWidth(pixel), "frameHeight": CVPixelBufferGetHeight(pixel)
    ]
  }
}
#endif
