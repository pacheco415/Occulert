import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdir, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { Worker } from 'node:worker_threads';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { applyQueryDecoderPatch, patchQueryDecoder } from './patch-query-decoder.mjs';

const require = createRequire(new URL('../package.json', import.meta.url));

test('generated iOS HealthKit declarations include both Apple-required purpose strings', () => {
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  const cli = require.resolve('expo/bin/cli');
  const config = JSON.parse(execFileSync(process.execPath, [cli, 'config', '--type', 'introspect', '--json'], {
    cwd, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, EXPO_NO_TELEMETRY: '1' },
  }));
  const ios = config._internal.modResults.ios;
  assert.match(ios.infoPlist.NSHealthShareUsageDescription, /reads.*sleep.*heart rate variability/i);
  assert.match(ios.infoPlist.NSHealthUpdateUsageDescription, /does not write or modify Apple Health data/i);
  assert.equal(ios.entitlements['com.apple.developer.healthkit'], true);
  assert.notEqual(ios.entitlements['com.apple.developer.healthkit.background-delivery'], true);
});

test('Expo 58, React Native and the React renderer use matching supported versions', async () => {
  const expo = require('expo/package.json');
  const expoRequire = createRequire(require.resolve('expo/package.json'));
  const supported = require('expo/bundledNativeModules.json');
  const { satisfies } = expoRequire('semver');
  const react = require('react/package.json').version;
  assert.match(expo.version, /^58\./);
  for (const name of ['react-native', 'react-native-screens', 'expo-router', 'expo-secure-store', 'expo-status-bar']) {
    assert.ok(satisfies(require(`${name}/package.json`).version, supported[name]), `${name} must match Expo compatibility requirements`);
  }
  assert.ok(satisfies(react, supported.react), 'React must match Expo compatibility requirements');
  assert.equal(require('react-dom/package.json').version, react);
  const renderer = require('test-renderer/package.json');
  assert.ok(satisfies(react, renderer.testRenderer.supportedReactRange), 'Test renderer must support the installed React version');
});

test('Expo compatibility overrides supersede the bundle and unavailable overrides preserve its fallback', () => {
  const projectRoot = fileURLToPath(new URL('../', import.meta.url));
  // Isolate the API fixtures in a child so the installed resolver, its bundle
  // fallback and SDK normalization run without network access.
  execFileSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const { createRequire } = require('node:module');
    const { dirname, join } = require('node:path');
    const projectRoot = ${JSON.stringify(projectRoot)};
    const appRequire = createRequire(join(projectRoot, 'package.json'));
    const expoRequire = createRequire(appRequire.resolve('expo/package.json'));
    const cliRoot = dirname(expoRequire.resolve('@expo/cli/package.json'));
    const cliFile = path => join(cliRoot, 'build/src', path);
    const { CommandError } = expoRequire(cliFile('utils/errors.js'));
    const bundled = appRequire('expo/bundledNativeModules.json');
    const { satisfies } = expoRequire('semver');
    assert.equal(bundled['react-native'], '0.88.2');
    let metadata = { sdkVersions: { '58.0.0': {
      facebookReactNativeVersion: '0.88.0', facebookReactVersion: '19.3.0',
    } } };
    let sdkRequests = 0;
    let nativeRequests = 0;
    for (const [path, exports] of [
      ['api/getVersions.js', { getVersionsAsync: async options => {
        assert.equal(options.skipCache, true);
        sdkRequests++;
        return metadata;
      } }],
      ['api/getNativeModuleVersions.js', { getNativeModuleVersionsAsync: async sdk => {
        assert.equal(sdk, '58.0.0');
        nativeRequests++;
        throw new CommandError('API', 'Controlled native-module endpoint failure');
      } }],
    ]) {
      const filename = expoRequire.resolve(cliFile(path));
      require.cache[filename] = { id: filename, filename, loaded: true, exports };
    }
    const { getCombinedKnownVersionsAsync } = expoRequire(cliFile('start/doctor/dependencies/getVersionedPackages.js'));
    (async () => {
      const options = { projectRoot, sdkVersion: '58.0.0', skipCache: true };
      const supported = await getCombinedKnownVersionsAsync(options);
      assert.equal(supported['react-native'], '0.88.0');
      assert.equal(supported.react, '19.3.0');
      assert.equal(supported['react-dom'], '19.3.0');
      assert.equal(supported['expo-font'], bundled['expo-font']);
      assert.ok(satisfies('0.88.0', supported['react-native']));
      metadata = { sdkVersions: {} };
      const fallback = await getCombinedKnownVersionsAsync(options);
      assert.equal(fallback['react-native'], bundled['react-native']);
      assert.equal(satisfies('0.88.0', fallback['react-native']), false);
      assert.equal(sdkRequests, 2);
      assert.equal(nativeRequests, 2);
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `], { cwd: projectRoot, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
});

for (const [consumer, intermediates] of [
  ['@bacons/apple-targets', ['glob', 'minimatch']],
  ['@expo/fingerprint', ['minimatch']],
]) {
  test(`${consumer} brace expansion preserves globs and bounds hostile patterns`, async () => {
    let consumerRequire = createRequire(require.resolve(consumer));
    for (const dependency of intermediates) {
      consumerRequire = createRequire(consumerRequire.resolve(dependency));
    }
    const entry = consumerRequire.resolve('brace-expansion');
    const worker = new Worker(`
      const { parentPort } = require('node:worker_threads');
      const module = require(${JSON.stringify(entry)});
      const expand = module.expand || module.default || module;
      const normal = expand('src/{app,lib}/*.{ts,tsx}');
      for (const pattern of [
        '{a,'.repeat(4000) + 'z' + '}'.repeat(4000),
        '{'.repeat(3200) + 'a,b' + '}'.repeat(3200),
        '{a}' + '}'.repeat(64000) + ',z}',
      ]) expand(pattern);
      parentPort.postMessage(normal);
    `, { eval: true });
    try {
      const result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Brace expansion stalled')), 3000);
        worker.once('message', value => { clearTimeout(timer); resolve(value); });
        worker.once('error', error => { clearTimeout(timer); reject(error); });
      });
      assert.deepEqual(result, ['src/app/*.ts', 'src/app/*.tsx', 'src/lib/*.ts', 'src/lib/*.tsx']);
    } finally { await worker.terminate(); }
  });
}

for (const [consumer, viaGlob] of [
  ['@bacons/apple-targets', true],
  ['@expo/config', true],
  ['@expo/config-plugins', true],
  ['@expo/fingerprint', false],
]) {
  test(`${consumer} minimatch preserves file patterns and bounds globparts amplification`, { timeout: 8000 }, async () => {
    let consumerRequire = createRequire(require.resolve(consumer));
    if (viaGlob) consumerRequire = createRequire(consumerRequire.resolve('glob'));
    const worker = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads');
      const { Minimatch } = require(workerData.entry);
      const normal = new Minimatch('targets/*/expo-target.config.@(js|json)', { dot: true });
      const matches = ['targets/watch/expo-target.config.js', 'targets/.watch/expo-target.config.json',
        'targets/watch/expo-target.config.ts', 'targets/watch/nested/expo-target.config.js'].map(path => normal.match(path));
      // GHSA-g3hv-75wg-m249: repeated globstar/parent segments amplified
      // the preprocessing work at optimization level 2 in minimatch 7–10.
      let rejected = false;
      try { new Minimatch('a/**/../'.repeat(24) + 'target', { optimizationLevel: 2 }); }
      catch (error) {
        if (!(error instanceof RangeError) || !/too many patterns/.test(error.message)) throw error;
        rejected = true;
      }
      parentPort.postMessage({ matches, rejected });
    `, {
      eval: true, workerData: { entry: consumerRequire.resolve('minimatch') },
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
    });
    try {
      const result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Glob preprocessing stalled')), 5000);
        worker.once('message', value => { clearTimeout(timer); resolve(value); });
        worker.once('error', error => { clearTimeout(timer); reject(error); });
        worker.once('exit', code => { if (code) { clearTimeout(timer); reject(Error(`Glob worker exited ${code}`)); } });
      });
      assert.deepEqual(result, { matches: [true, true, false, false], rejected: true });
    } finally { await worker.terminate(); }
  });
}

test('Expo fingerprint ignore rules preserve hidden files, re-inclusions and directory pruning', () => {
  const fingerprintRoot = dirname(require.resolve('@expo/fingerprint/package.json'));
  const { buildPathMatchObjects, buildDirMatchObjects, isIgnoredPathWithMatchObjects } = require(join(fingerprintRoot, 'build/utils/Path.js'));
  const matches = buildPathMatchObjects(['**/node_modules/**', 'build/**', '!build/keep.txt', '.expo/**']);
  for (const [path, ignored] of [
    ['node_modules/pkg/file.js', true], ['../node_modules/pkg/file.js', true],
    ['build/output.txt', true], ['build/keep.txt', false],
    ['.expo/settings.json', true], ['app/index.tsx', false],
  ]) assert.equal(isIgnoredPathWithMatchObjects(path, matches), ignored, path);
  const directories = buildDirMatchObjects(matches);
  assert.equal(isIgnoredPathWithMatchObjects('build', directories), false, 'a re-included child prevents pruning its parent');
  assert.equal(isIgnoredPathWithMatchObjects('.expo', directories), true);
});

test('native tooling resolves patched WebSocket clients on the expected major versions', () => {
  const { satisfies } = createRequire(require.resolve('expo/package.json'))('semver');
  const clients = ['metro', 'react-native', 'react-devtools-core', '@react-native/dev-middleware', '@expo/cli'];
  const expoMetro = createRequire(require.resolve('@expo/metro/package.json'));
  for (const consumer of [...clients, '@expo/metro/metro']) {
    const entry = consumer === '@expo/metro/metro' ? expoMetro.resolve('metro') : require.resolve(consumer);
    const fromConsumer = createRequire(entry);
    const version = fromConsumer('ws/package.json').version;
    assert.ok(satisfies(version, consumer === '@expo/cli' ? '^8.23.4' : '^7.5.16'), consumer + ' resolved ws ' + version);
    assert.equal(typeof fromConsumer('ws').Server, 'function');
  }
});

test('Apple target discovery finds the Watch config without including nested or ignored targets', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'occulert-targets-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const watch = 'targets/occulert-watch/expo-target.config.js';
  for (const file of [watch, 'targets/demo/expo-target.config.json', 'targets/nested/extra/expo-target.config.js',
    'targets/other/notes.js']) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), '{}');
  }
  const { glob, globSync } = createRequire(require.resolve('@bacons/apple-targets'))('glob');
  const pattern = 'targets/*/expo-target.config.@(js|json)';
  const options = { cwd, nodir: true, ignore: ['targets/demo/**'] };
  assert.deepEqual(globSync(pattern, options), [watch]);
  assert.deepEqual(await glob(pattern, options), [watch]);
});

for (const consumer of ['@bacons/apple-targets', '@expo/config', '@expo/config-plugins']) {
  test(`${consumer} glob stops filesystem traversal when an AbortSignal fires`, { timeout: 5000 }, async () => {
    const consumerRequire = createRequire(require.resolve(consumer));
    const { glob } = consumerRequire('glob');
    const cwd = mkdtempSync(join(tmpdir(), 'occulert-glob-abort-'));
    const expected = [];
    const populate = (parent, depth) => {
      if (!depth) return;
      for (let index = 0; index < 3; index++) {
        const child = parent ? `${parent}/branch-${index}` : `branch-${index}`;
        mkdirSync(join(cwd, child));
        writeFileSync(join(cwd, child, 'fixture.txt'), 'fixture');
        expected.push(`${child}/fixture.txt`);
        populate(child, depth - 1);
      }
    };
    try {
      populate('', 3);
      assert.deepEqual((await glob('**/*.txt', { cwd })).sort(), expected.sort());

      const controller = new AbortController();
      const reason = new Error('Controlled traversal cancellation');
      let directoryReads = 0;
      let activeReads = 0;
      let resolveIdle;
      const idle = new Promise(resolve => { resolveIdle = resolve; });
      const traversal = glob('**/*', {
        cwd, signal: controller.signal,
        fs: {
          readdir(path, options, callback) {
            directoryReads++;
            activeReads++;
            readdir(path, options, (error, entries) => {
              // GHSA-3g3m-2fjr-6pw4: a rejected walk must not keep descending
              // after an in-flight directory read returns following cancellation.
              controller.abort(reason);
              try { callback(error, entries); }
              finally { if (--activeReads === 0) resolveIdle(); }
            });
          },
        },
      });
      await assert.rejects(traversal, error => error === reason);
      await idle;
      assert.equal(directoryReads, 1, 'aborted traversal must not read any child directories');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });
}

test('React DevTools shell quoting preserves arguments and rejects line terminators after comments', () => {
  const devtoolsRequire = createRequire(require.resolve('react-devtools-core'));
  const { parse, quote } = devtoolsRequire('shell-quote');
  const args = ['echo', 'driver name', "driver's route", 'route; literal', 'Café'];
  assert.deepEqual(parse(quote(args)), args);
  assert.deepEqual(parse('echo "driver name"'), ['echo', 'driver name']);
  for (const terminator of ['\n', '\r', '\u2028', '\u2029']) {
    assert.throws(() => quote(['echo', 'ok', { comment: 'fixture' }, `a${terminator}id;#`]), TypeError);
  }
});

test('SDK 58 Router preserves route query values without the legacy decoder', () => {
  const routerRoot = dirname(require.resolve('expo-router/package.json'));
  const { parseQueryParams } = require(join(routerRoot, 'build/fork/getStateFromPath-forks.js'));
  const { stringifySearchParams } = require(join(routerRoot, 'build/utils/queryParams.js'));
  const parse = path => ({ ...parseQueryParams(path, { name: 'fixture' }) });
  assert.deepEqual(parse('/?name=Caf%C3%A9+driver&name=Second&key=a%26b'), { name: ['Café driver', 'Second'], key: 'a&b' });
  assert.deepEqual(parse('/?' + stringifySearchParams({ route: 'a/b', name: 'Café driver', empty: null })), { route: 'a/b', name: 'Café driver', empty: '' });
  assert.deepEqual(parse('/?driver=one&driver=two'), { driver: ['one', 'two'] });
  assert.equal(parse('occulert://accept-invite?code=a%2Bb#details').code, 'a+b');
  assert.throws(() => require.resolve('query-string/package.json'), { code: 'MODULE_NOT_FOUND' });
  assert.equal(applyQueryDecoderPatch(), false, 'SDK 58 has no legacy decoder to patch');
  const patched = patchQueryDecoder("const decodeComponent = require('decode-uri-component');");
  assert.equal(patchQueryDecoder(patched.source).changed, false, 'the legacy patch remains idempotent');
  assert.throws(() => patchQueryDecoder('unrecognized upstream source'), /Cannot safely patch/);
});

test('malformed URL input is decoded without an unbounded CPU wait', async () => {
  const parser = join(dirname(require.resolve('expo-router/package.json')), 'build/fork/getStateFromPath-forks.js');
  const worker = new Worker(`const {parentPort}=require('node:worker_threads');const {parseQueryParams}=require(${JSON.stringify(parser)});parentPort.postMessage(typeof parseQueryParams('/?value='+ '%FF'.repeat(12000),{name:'fixture'}).value);`, { eval: true });
  try {
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Malformed query decoding stalled')), 3000);
      worker.once('message', message => { clearTimeout(timer); resolve(message); });
      worker.once('error', error => { clearTimeout(timer); reject(error); });
    });
    assert.equal(result, 'string');
  } finally { await worker.terminate(); }
});

test('Watch build plist parser and UUID generation retain their supported APIs', () => {
  const baconsRequire = createRequire(require.resolve('@bacons/xcode'));
  const plistModule = baconsRequire('@expo/plist');
  const plist = plistModule.default || plistModule;
  const value = { CFBundleIdentifier: 'com.occulert.fixture.watch', nested: { enabled: true }, array: ['a', 42] };
  assert.deepEqual(plist.parse(plist.build(value)), value);
  const plistRequire = createRequire(baconsRequire.resolve('@expo/plist'));
  const { DOMImplementation } = plistRequire('@xmldom/xmldom');
  assert.throws(() => new DOMImplementation().createDocument(null, 'root', null).createEntityReference('bad name'));
  for (const consumer of ['xcode', '@bacons/xcode']) {
    const consumerRequire = createRequire(require.resolve(consumer));
    const uuid = consumerRequire('uuid');
    assert.match(uuid.v4(), /^[0-9a-f-]{36}$/);
    assert.throws(() => uuid.v5('fixture', uuid.v5.DNS, new Uint8Array(1)), /buffer|bounds|length/i);
  }
  const project = require('xcode').project('fixture.pbxproj');
  project.hash = { project: { objects: {} } };
  assert.match(project.generateUuid(), /^[A-F0-9]{24}$/);
});

// Exercise Expo's real resolver; a JS platform guard cannot prevent Gradle linking.
test('Android excludes Apple Watch connectivity while iOS and Android cameras stay linked', () => {
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  const cli = join(dirname(require.resolve('expo-modules-autolinking/package.json')), 'bin/expo-modules-autolinking.js');
  const config = platform => JSON.parse(execFileSync(process.execPath, [cli, 'react-native-config', '--platform', platform, '--json'], { cwd, encoding:'utf8', timeout:30000, stdio:['ignore','pipe','pipe'] }));
  const android = config('android').dependencies, ios = config('ios').dependencies;
  assert.equal(android['react-native-watch-connectivity'], undefined);
  assert.ok(ios['react-native-watch-connectivity']?.platforms?.ios);
  assert.ok(android['react-native-vision-camera']?.platforms?.android);
});
