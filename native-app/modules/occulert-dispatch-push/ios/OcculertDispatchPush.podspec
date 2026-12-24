require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))
enabled = %w[sandbox production].include?(ENV['OCCULERT_DISPATCH_PUSH_BUILD']) &&
          ENV['OCCULERT_SIMULATOR_TRACE'] != '1'

Pod::Spec.new do |s|
  s.name             = 'OcculertDispatchPush'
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
  s.frameworks = 'UIKit', 'UserNotifications'
  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_ACTIVE_COMPILATION_CONDITIONS' => enabled ? '$(inherited) OCCULERT_DISPATCH_PUSH' : '$(inherited)',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
