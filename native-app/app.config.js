const { BUNDLE_ID, simulatorTraceProfile } = require('./scripts/lib/simulator-trace-profile.cjs');

module.exports = ({ config: base }) => {
  const trace = simulatorTraceProfile();
  const profile = 'road-multicam-prototype';
  const selected = process.env.OCCULERT_ROAD_PROFILE;
  const { EAS_BUILD_PROFILE, EAS_BUILD_PLATFORM } = process.env;
  if (selected || EAS_BUILD_PROFILE === profile) {
    if (trace || selected !== profile || (EAS_BUILD_PROFILE && EAS_BUILD_PROFILE !== profile)
      || (EAS_BUILD_PLATFORM && EAS_BUILD_PLATFORM !== 'ios')) {
      throw new Error('Road prototype requires the isolated iOS development profile.');
    }
    return {
      ...base,
      name: 'Occulert Camera Lab',
      scheme: 'occulert-camera-lab',
      updates: { enabled: false },
      ios: {
        ...base.ios,
        bundleIdentifier: 'com.occulert.app.cameralab',
        infoPlist: { ...base.ios.infoPlist, UIBackgroundModes: [], OcculertCameraLab: true },
      },
      plugins: base.plugins.filter(plugin => !['@bacons/apple-targets', './plugins/with-watch-privacy'].includes(plugin)),
    };
  }
  if (!trace) return base;
  return {
    ...base,
    name: 'Occulert Simulator Trace',
    scheme: 'occulert-simulator-trace',
    ios: {
      ...base.ios,
      bundleIdentifier: BUNDLE_ID,
      infoPlist: { ...base.ios.infoPlist, OcculertSimulatorTrace: true },
    },
    extra: { ...base.extra, simulatorTrace: true },
    // A layout/scoring simulator does not embed the production Watch target.
    plugins: [...base.plugins.filter(plugin => !['@bacons/apple-targets', './plugins/with-watch-privacy'].includes(plugin)), './plugins/with-simulator-trace'],
  };
};
