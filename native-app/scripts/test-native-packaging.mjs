import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { auditNativeArchive, auditNativeExport, verifyArchiveInputs } from './check-native-archive.mjs';
import { createWatchPrivacyFixture, privacyMembership, parsePlist } from './lib/watch-privacy-fixture.mjs';

const app = resolve(fileURLToPath(new URL('../', import.meta.url))), root = resolve(app, '..');
const require = createRequire(new URL('../package.json', import.meta.url));
const config = require('./metro.config.js');
const baseline = require('expo/metro-config').getDefaultConfig(app);
const shared = join(root, 'lib', 'event-outbox.ts');
const expoConfig = JSON.parse(readFileSync(join(app, 'app.json'), 'utf8')).expo;
const audioOptions = expoConfig.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-audio')[1];
const withAudio = require('expo-audio/app.plugin.js').default;
const cameraOptions = expoConfig.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === 'react-native-vision-camera')?.[1];
const withCamera = require('react-native-vision-camera/app.plugin.js').default;
const withHealthKit = require('@kingstinct/react-native-healthkit/app.plugin.js');
const locationOptions = expoConfig.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-location')?.[1];
const withLocation = require('expo-location/app.plugin.js').default;
const locationPrompt = 'Occulert shares your current location with your fleet manager only when you choose Update shared location during a checked-in shift.';
const expectedLocationDisclosure = {
  NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypePreciseLocation', NSPrivacyCollectedDataTypeLinked: true,
  NSPrivacyCollectedDataTypeTracking: false, NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
};
const playbackService = 'expo.modules.audio.service.AudioControlsService';
const recordingService = 'expo.modules.audio.service.AudioRecordingService';
const unrelatedService = { $: { 'android:name': 'fixture.UnrelatedService', 'android:exported': 'false' } };

// Exercise the installed plugin's real mod chain without generating native files.
async function audioMod(platform, modName, modResults, options = audioOptions) {
  const audioConfig = withAudio(structuredClone(expoConfig), options);
  const result = await audioConfig.mods[platform][modName]({
    ...audioConfig,
    modRequest: { projectRoot: app, platform, modName },
    modResults: structuredClone(modResults),
  });
  return result.modResults;
}

function androidManifest(services = []) {
  return { manifest: {
    $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' },
    application: [{ $: { 'android:name': '.MainApplication' }, service: services }],
  } };
}

const androidPermissions = manifest => manifest.manifest['uses-permission'].map(entry => entry.$['android:name']).sort();
const expectedAudioPermissions = ['CAMERA', 'VIBRATE', 'WAKE_LOCK', 'MODIFY_AUDIO_SETTINGS'].map(name => 'android.permission.' + name).sort();

test('actual Expo config and repeated clean prebuild give phone and Watch exactly one separate privacy resource', () => {
  const fixture = createWatchPrivacyFixture();
  try {
    assert.equal(existsSync(join(fixture.directory, 'ios')), false);
    const config = fixture.introspect();
    assert.equal(existsSync(join(fixture.directory, 'ios')), false, 'preflight introspection must not generate native files');
    assert.equal(config.extra.eas.build.experimental.ios.appExtensions[0].targetName, 'OcculertWatch');
    assert.deepEqual(config._internal.modResults.ios.entitlements, { 'com.apple.developer.healthkit': true });
    assert.equal(config._internal.modResults.ios.infoPlist.NSLocationWhenInUseUsageDescription, locationPrompt);
    assert.deepEqual(Object.keys(config._internal.modResults.ios.infoPlist).filter(key => key.startsWith('NSLocation')),
      ['NSLocationWhenInUseUsageDescription']);
    assert.deepEqual(readFileSync(fixture.watchManifest), fixture.originalWatch, 'config-only reads cannot mutate tracked Watch declarations');
    fixture.prebuild();
    const before = privacyMembership(fixture);
    assert.equal(before.phone.length, 1);
    assert.equal(before.phone[0].path, join(fixture.directory, 'ios/Occulert/PrivacyInfo.xcprivacy'));
    assert.deepEqual(parsePlist(readFileSync(before.phone[0].path, 'utf8')).NSPrivacyCollectedDataTypes,
      [expectedLocationDisclosure], 'the generated phone resource must disclose linked fleet location');
    assert.equal(before.watch.length, 1);
    assert.equal(before.watch[0].path, fixture.watchManifest);
    assert.equal(before.implicitWatchManifest, false, 'the same resource cannot also be copied by folder synchronization');
    assert.deepEqual(before.membership, ['Info.plist', 'PrivacyInfo.xcprivacy', 'expo-target.config.js']);
    assert.deepEqual(parsePlist(readFileSync(fixture.watchManifest, 'utf8')), {
      NSPrivacyTracking: false, NSPrivacyTrackingDomains: [], NSPrivacyCollectedDataTypes: [],
      NSPrivacyAccessedAPITypes: [{ NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime',
        NSPrivacyAccessedAPITypeReasons: ['35F9.1'] }],
    });
    fixture.prebuild();
    const repeated = privacyMembership(fixture);
    assert.deepEqual(repeated.phone.map(file => file.path), before.phone.map(file => file.path),
      'clean Expo generation replaces phone UUIDs but must retain exactly one phone-owned resource');
    assert.deepEqual({ ...repeated, phone: [] }, { ...before, phone: [] },
      'repeat generation must preserve Watch resource identities and one-copy membership');
    assert.deepEqual(readFileSync(fixture.watchManifest), fixture.originalWatch);
  } finally { fixture.cleanup(); }
});

function permissionPlugins(includeCamera, includeLocation = true) {
  const installed = {
    'expo-audio': withAudio,
    '@kingstinct/react-native-healthkit': withHealthKit,
    'react-native-vision-camera': includeCamera ? withCamera : undefined,
    'expo-location': includeLocation ? withLocation : undefined,
  };
  let configuration = { ...structuredClone(expoConfig), _internal: { projectRoot: app } };
  // Preserve the selected plugins' actual app-config order as Expo does.
  for (const entry of expoConfig.plugins) {
    if (Array.isArray(entry) && installed[entry[0]]) configuration = installed[entry[0]](configuration, entry[1]);
  }
  return configuration;
}

async function permissionMod(configuration, platform, modName, modResults, projectRoot = app) {
  return (await configuration.mods[platform][modName]({
    ...configuration,
    modRequest: { projectRoot, platform, modName },
    modResults: structuredClone(modResults),
  })).modResults;
}

test('the installed camera plugin writes its location compile opt-out in generated and stale Podfiles', async () => {
  assert.deepEqual(cameraOptions, { enableLocation: false, enableMicrophonePermission: false });
  const directory = mkdtempSync(join(tmpdir(), 'occulert-camera-location-'));
  const podfile = join(directory, 'ios', 'Podfile');
  // An independent fixture keeps frame-processor setup and unrelated Ruby
  // declarations visible, rather than comparing a copy of the plugin output.
  const retained = '# Synthetic Podfile\n$VCEnableFrameProcessors=true\nplatform :ios, "16.4"\ntarget "Fixture" do\nend\n';
  try {
    mkdirSync(dirname(podfile), { recursive: true });
    for (const stale of ['', '$VCEnableLocation=true\n$VCEnableLocation = true\n']) {
      writeFileSync(podfile, stale + retained);
      await permissionMod(permissionPlugins(true), 'ios', 'dangerous', {}, directory);
      const first = readFileSync(podfile, 'utf8');
      assert.deepEqual(first.split('\n').filter(line => /^\$VCEnableLocation\s*=/.test(line)), ['$VCEnableLocation=false']);
      assert.equal(first.replace(/^\$VCEnableLocation=false\n/, ''), retained,
        'disabling location must preserve frame processors and unrelated Podfile content');
      await permissionMod(permissionPlugins(true), 'ios', 'dangerous', {}, directory);
      assert.equal(readFileSync(podfile, 'utf8'), first, 'reapplying the actual plugin must be byte-identical');
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('the installed camera plugin preserves generated iOS camera, audio and read-only Health declarations', async () => {
  const beforeConfig = permissionPlugins(false), afterConfig = permissionPlugins(true);
  const before = await permissionMod(beforeConfig, 'ios', 'infoPlist', beforeConfig.ios.infoPlist);
  const after = await permissionMod(afterConfig, 'ios', 'infoPlist', afterConfig.ios.infoPlist);
  assert.deepEqual(after, before);
  assert.equal(after.NSCameraUsageDescription, expoConfig.ios.infoPlist.NSCameraUsageDescription);
  assert.deepEqual(after.UIBackgroundModes, ['audio']);
  assert.match(after.NSHealthShareUsageDescription, /reads.*sleep.*heart rate variability/i);
  assert.match(after.NSHealthUpdateUsageDescription, /does not write or modify Apple Health data/i);
  assert.deepEqual(Object.keys(after).filter(key => key.startsWith('NSLocation')), ['NSLocationWhenInUseUsageDescription']);
  assert.equal(after.NSLocationWhenInUseUsageDescription, locationPrompt);
  assert.equal(after.NSMotionUsageDescription, expoConfig.ios.infoPlist.NSMotionUsageDescription,
    'the foreground location plugin must preserve the existing motion purpose');
  assert.equal('NSMicrophoneUsageDescription' in after, false);
  const entitlements = await permissionMod(permissionPlugins(true), 'ios', 'entitlements', {});
  assert.equal(entitlements['com.apple.developer.healthkit'], true);
  assert.notEqual(entitlements['com.apple.developer.healthkit.background-delivery'], true);
});

test('the installed camera, audio and location chain adds only foreground Android location access', async () => {
  const manifest = androidManifest([unrelatedService]);
  manifest.manifest['uses-permission'] = [{ $: { 'android:name': 'android.permission.INTERNET' } }];
  const result = await permissionMod(permissionPlugins(true), 'android', 'manifest', manifest);
  assert.deepEqual(androidPermissions(result), [...expectedAudioPermissions, 'android.permission.INTERNET',
    'android.permission.ACCESS_COARSE_LOCATION', 'android.permission.ACCESS_FINE_LOCATION'].sort());
  assert.deepEqual(result.manifest.application[0].service, [unrelatedService]);
  const cameraOnly = await permissionMod(permissionPlugins(true, false), 'android', 'manifest', manifest);
  assert.deepEqual(androidPermissions(cameraOnly), [...expectedAudioPermissions, 'android.permission.INTERNET'].sort(),
    'the camera/audio chain itself still contributes no location or microphone permission');
});

test('foreground location options suppress Always, temporary precision, Android background/services and new motion prompts', async () => {
  assert.deepEqual(locationOptions, {
    locationAlwaysAndWhenInUsePermission: false, locationAlwaysPermission: false, locationWhenInUsePermission: locationPrompt,
    motionUsagePermission: expoConfig.ios.infoPlist.NSMotionUsageDescription, locationFullAccuracyPermission: false,
    isIosBackgroundLocationEnabled: false, isAndroidBackgroundLocationEnabled: false,
    isAndroidForegroundServiceEnabled: false, isAndroidMotionActivityEnabled: false,
  });
  const unsafe = { ...locationOptions }; delete unsafe.locationAlwaysPermission; delete unsafe.locationAlwaysAndWhenInUsePermission;
  const unsafeConfig = withLocation(structuredClone(expoConfig), unsafe);
  const plist = await permissionMod(unsafeConfig, 'ios', 'infoPlist', expoConfig.ios.infoPlist);
  assert.ok(plist.NSLocationAlwaysUsageDescription && plist.NSLocationAlwaysAndWhenInUseUsageDescription,
    'the installed SDK defaults would widen access without the explicit opt-outs');
  const disabledMotion = withLocation(structuredClone(expoConfig), { ...locationOptions, motionUsagePermission: false });
  const withoutMotion = await permissionMod(disabledMotion, 'ios', 'infoPlist', expoConfig.ios.infoPlist);
  assert.equal(Object.hasOwn(withoutMotion, 'NSMotionUsageDescription'), false,
    'disabling the new SDK motion option would erase the existing app declaration');
});

test('Android app permissions remain camera, vibration and the existing wake-lock declaration', () => {
  assert.deepEqual(expoConfig.android.permissions, ['CAMERA', 'VIBRATE', 'WAKE_LOCK']);
  assert.equal(audioOptions.microphonePermission, false);
  assert.equal(audioOptions.recordAudioAndroid, false);
  assert.equal(audioOptions.enableBackgroundPlayback, false);
});

test('installed audio plugin adds no Android recording or foreground-service capability', async () => {
  const manifest = await audioMod('android', 'manifest', androidManifest([unrelatedService]));
  assert.deepEqual(androidPermissions(manifest), expectedAudioPermissions);
  assert.deepEqual(manifest.manifest.application[0].service, [unrelatedService]);
});

test('installed audio plugin removes stale audio services and preserves unrelated services', async () => {
  const services = [
    { $: { 'android:name': playbackService, 'android:foregroundServiceType': 'mediaPlayback' } },
    unrelatedService,
    { $: { 'android:name': recordingService, 'android:foregroundServiceType': 'microphone' } },
  ];
  const manifest = await audioMod('android', 'manifest', androidManifest(services));
  assert.deepEqual(androidPermissions(manifest), expectedAudioPermissions);
  assert.deepEqual(manifest.manifest.application[0].service, [unrelatedService]);
});

test('default audio playback option would restore the Android foreground-service capability', async () => {
  const options = { ...audioOptions };
  delete options.enableBackgroundPlayback;
  const manifest = await audioMod('android', 'manifest', androidManifest([unrelatedService]), options);
  assert.deepEqual(androidPermissions(manifest), [...expectedAudioPermissions,
    'android.permission.FOREGROUND_SERVICE', 'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK'].sort());
  const services = manifest.manifest.application[0].service;
  assert.deepEqual(services.find(service => service.$['android:name'] === playbackService).$, {
    'android:name': playbackService, 'android:exported': 'false', 'android:foregroundServiceType': 'mediaPlayback',
  });
  assert.deepEqual(services.find(service => service.$['android:name'] === unrelatedService.$['android:name']), unrelatedService);
  assert.equal(services.some(service => service.$['android:name'] === recordingService), false);
});

test('audio plugin preserves the explicit iOS audio background mode and permission configuration', async () => {
  assert.deepEqual(expoConfig.ios.infoPlist.UIBackgroundModes, ['audio']);
  const options = { ...audioOptions };
  delete options.enableBackgroundPlayback;
  for (const configuration of [audioOptions, options]) {
    const plist = await audioMod('ios', 'infoPlist', expoConfig.ios.infoPlist, configuration);
    assert.deepEqual(plist, expoConfig.ios.infoPlist);
  }
});

test('Metro adds only the canonical shared directory and retains Expo resolution defaults', () => {
  assert.equal(config.projectRoot, baseline.projectRoot);
  assert.equal(config.server.unstable_serverRoot, baseline.server.unstable_serverRoot);
  assert.deepEqual(baseline.watchFolders, [], 'an SDK default expansion needs explicit review');
  assert.deepEqual(config.watchFolders, [join(root, 'lib')]);
  for (const [name, value] of Object.entries(baseline.resolver)) {
    if (name === 'blockList') continue;
    if (typeof value === 'function') assert.equal(config.resolver[name].toString(), value.toString(), name);
    else assert.deepEqual(config.resolver[name], value, name);
  }
  assert.equal(lstatSync(shared).isSymbolicLink(), false);
  assert.ok(lstatSync(shared).isFile());
});

test('the shared Metro directory cannot expose another file or drop existing exclusions', () => {
  const blocks = config.resolver.blockList;
  assert.deepEqual(blocks.slice(0, baseline.resolver.blockList.length).map(String), baseline.resolver.blockList.map(String));
  const blocked = file => blocks.some(pattern => pattern.test(file));
  assert.equal(blocked(shared), false);
  for (const name of ['other.ts', 'event-outbox.ts.map', 'event-outbox.ts/child', '.env', 'nested/engine.ts']) {
    assert.equal(blocked(join(root, 'lib', name)), true, name);
  }
  assert.equal(blocked(join(app, 'lib', 'cloudSync.ts')), false);
});

test('the EAS ignore policy retains every Git exclusion and admits only the intended layout', () => {
  const policy = readFileSync(join(root, '.easignore'), 'utf8');
  for (const line of readFileSync(join(root, '.gitignore'), 'utf8').split(/\r?\n/).filter(line => line && !line.startsWith('#'))) {
    assert.ok(policy.split(/\r?\n/).includes(line), 'Missing original exclusion: ' + line);
  }
  assert.ok(policy.split(/\r?\n/).includes('.git'), 'the EAS shallow clone must explicitly exclude Git metadata');
  const allowed = ['native-app/package.json', 'native-app/package-lock.json', 'native-app/metro.config.js',
    'native-app/app/monitor.tsx', 'native-app/modules/fixture/android/src/main/Fixture.kt',
    'native-app/modules/fixture/ios/Fixture.swift', 'native-app/targets/occulert-watch/index.swift',
    'native-app/targets/occulert-watch/PrivacyInfo.xcprivacy', 'lib/event-outbox.ts'];
  const excluded = ['api/events.js', 'src/cloud-sync.js', 'package.json', 'lib/other.ts', 'lib/nested/engine.ts',
    'lib/event-outbox.ts.map', '.env', 'native-app/.env.production', 'native-app/.npmrc',
    'native-app/credentials.json', 'native-app/signing.p8', 'native-app/signing.p12', 'native-app/signing.key',
    'native-app/profile.mobileprovision', 'native-app/node_modules/fixture/index.js', 'native-app/.expo/types/router.d.ts',
    'native-app/.eas/metadata.json', 'native-app/ios/project.pbxproj', 'native-app/android/build.gradle',
    'native-app/targets/occulert-watch/Assets.xcassets/image.png', 'native-app/targets/occulert-watch/Info.plist',
    'native-app/dist/bundle.js', 'native-app/build/output.js', 'native-app/test-results/result.json',
    'native-app/.verification-receipts/receipt.json', 'native-app/app/build.log'];
  const fixture = mkdtempSync(join(tmpdir(), 'occulert-eas-policy-'));
  try {
    execFileSync('git', ['init', '-q', fixture]);
    writeFileSync(join(fixture, '.gitignore'), policy);
    // EAS fs.cp tests directory names without a trailing slash. Check these
    // before creating directories, so Git cannot infer their type for us.
    const deniedDirectories = ['native-app/.eas', 'native-app/.expo', 'native-app/.cache', 'native-app/node_modules',
      'native-app/ios', 'native-app/android', 'native-app/dist', 'native-app/build', 'native-app/.verification-receipts'];
    let directoryOutput;
    try { directoryOutput = execFileSync('git', ['check-ignore', '--no-index', '-z', '--stdin'], { cwd: fixture, input: ['native-app', 'lib', ...deniedDirectories].join('\0') + '\0', encoding: 'utf8' }); }
    catch (error) { if (error.status !== 1) throw error; directoryOutput = error.stdout; }
    assert.deepEqual(new Set(directoryOutput.split('\0').filter(Boolean)), new Set(deniedDirectories),
      'EAS may traverse only intended entries; generated directories must be excluded before descent');
    for (const name of [...allowed, ...excluded]) { mkdirSync(dirname(join(fixture, name)), { recursive: true }); writeFileSync(join(fixture, name), 'Synthetic packaging fixture\n'); }
    let output;
    try { output = execFileSync('git', ['check-ignore', '--no-index', '-z', '--stdin'], { cwd: fixture, input: [...allowed, ...excluded].join('\0') + '\0', encoding: 'utf8' }); }
    catch (error) { if (error.status !== 1) throw error; output = error.stdout; }
    const ignored = new Set(output.split('\0').filter(Boolean));
    for (const name of allowed) assert.equal(ignored.has(name), false, 'Required input excluded: ' + name);
    for (const name of excluded) assert.equal(ignored.has(name), true, 'Unexpected exposure: ' + name);
  } finally { rmSync(fixture, { recursive: true, force: true }); }
});

function archiveFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'occulert-eas-archive-'));
  const sourceRoot = join(directory, 'source'), archiveRoot = join(directory, 'archive');
  for (const name of ['native-app/package.json', 'native-app/package-lock.json', 'native-app/metro.config.js',
    'native-app/eas.json', 'native-app/lib/nativeEventOutbox.ts', 'native-app/lib/cloudSync.ts',
    'native-app/app/monitor.tsx', 'lib/event-outbox.ts']) for (const base of [sourceRoot, archiveRoot]) {
    mkdirSync(dirname(join(base, name)), { recursive: true }); writeFileSync(join(base, name), 'Synthetic ' + name + '\n');
  }
  return { directory, sourceRoot, archiveRoot };
}

test('archive proof accepts one byte-identical shared engine and rejects missing, changed or extra inputs', () => {
  const fixture = archiveFixture();
  try {
    const result = auditNativeArchive(fixture);
    assert.deepEqual(result.outsideApp, ['lib/event-outbox.ts']);
    assert.equal(result.sharedSha256, createHash('sha256').update(readFileSync(join(fixture.sourceRoot, 'lib/event-outbox.ts'))).digest('hex'));
    const engine = join(fixture.archiveRoot, 'lib/event-outbox.ts'), original = readFileSync(engine);
    writeFileSync(engine, 'Changed engine'); assert.throws(() => auditNativeArchive(fixture), /Archive bytes differ/);
    rmSync(engine); assert.throws(() => auditNativeArchive(fixture), /Missing archive input/); writeFileSync(engine, original);
    for (const name of ['lib/other.ts', 'api/events.js', 'native-app/.env.production', 'native-app/credentials.json', 'native-app/.git/config']) {
      mkdirSync(dirname(join(fixture.archiveRoot, name)), { recursive: true }); writeFileSync(join(fixture.archiveRoot, name), 'Synthetic forbidden fixture');
      assert.throws(() => auditNativeArchive(fixture), /Unexpected repository exposure|Secret\/generated path/);
      rmSync(join(fixture.archiveRoot, name), { force: true });
      // Empty forbidden directories are also rejected; remove this fixture's parents.
      if (name.startsWith('api/')) rmSync(join(fixture.archiveRoot, 'api'), { recursive: true, force: true });
      if (name.startsWith('native-app/.git/')) rmSync(join(fixture.archiveRoot, 'native-app/.git'), { recursive: true, force: true });
    }
    const link = join(fixture.archiveRoot, 'native-app', 'engine-link.ts');
    symlinkSync(join(fixture.sourceRoot, 'lib/event-outbox.ts'), link);
    assert.throws(() => auditNativeArchive(fixture), /Archive symlink/);
  } finally { rmSync(fixture.directory, { recursive: true, force: true }); }
});

test('iOS export proof requires one canonical source with exact archived bytes', () => {
  const fixture = archiveFixture(), exportRoot = join(fixture.directory, 'export');
  const directory = join(exportRoot, '_expo/static/js/ios');
  try {
    mkdirSync(directory, { recursive: true }); writeFileSync(join(directory, 'entry.hbc'), 'Synthetic Hermes fixture');
    const content = readFileSync(join(fixture.archiveRoot, 'lib/event-outbox.ts'), 'utf8');
    const map = { version: 3, sources: ['/lib/event-outbox.ts'], sourcesContent: [content] };
    const save = value => writeFileSync(join(directory, 'entry.hbc.map'), JSON.stringify(value));
    save(map);
    assert.equal(auditNativeExport({ ...fixture, exportRoot }).sharedSourceCount, 1);
    mkdirSync(join(fixture.archiveRoot, 'native-app/node_modules'), { recursive: true });
    writeFileSync(join(fixture.archiveRoot, 'native-app/node_modules/installed'), 'Synthetic installed dependency');
    assert.equal(Object.keys(verifyArchiveInputs(fixture)).length, 8, 'post-install input proof stays valid without mislabeling dependencies as archived inputs');
    assert.throws(() => auditNativeArchive(fixture), /Secret\/generated path/, 'pristine archive audit stays strict');
    save({ ...map, sourcesContent: ['Changed shared source'] });
    assert.throws(() => auditNativeExport({ ...fixture, exportRoot }), /Bundled shared source differs/);
    save({ ...map, sources: [], sourcesContent: [] });
    assert.throws(() => auditNativeExport({ ...fixture, exportRoot }), /must resolve exactly once/);
    save({ version: 3, sections: [{ map }, { map }] });
    assert.throws(() => auditNativeExport({ ...fixture, exportRoot }), /must resolve exactly once/);
  } finally { rmSync(fixture.directory, { recursive: true, force: true }); }
});
