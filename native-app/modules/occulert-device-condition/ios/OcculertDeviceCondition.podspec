require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name             = 'OcculertDeviceCondition'
  s.version          = package['version']
  s.summary          = package['description']
  s.description      = package['description']
  s.license          = { :type => 'Proprietary' }
  s.author           = 'Occulert'
  s.homepage         = 'https://occulert.com'
  s.platforms        = { :ios => '16.4' }
  s.swift_version    = '5.9'
  s.source           = { :git => 'https://github.com/pacheco415/Occulert.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  lab = ENV['OCCULERT_ROAD_PROFILE'] == 'road-multicam-prototype' &&
        ENV.fetch('EAS_BUILD_PROFILE', 'road-multicam-prototype') == 'road-multicam-prototype'
  s.dependency 'GoogleMLKit/FaceDetection', '8.0.0' if lab
  s.frameworks = 'AVFoundation', 'AVKit'
  s.source_files = '**/*.{h,m,mm,swift}'
  s.public_header_files = 'OcculertFrontCameraTypes.h', 'OcculertDirectionCoordinator.h'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_ACTIVE_COMPILATION_CONDITIONS[config=Debug]' => lab ? '$(inherited) OCCULERT_ROAD_PROTOTYPE' : '$(inherited)',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
