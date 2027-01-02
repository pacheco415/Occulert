// Run against the upstream v5.2.4 checkout, without installing it into the app.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';

const folder = process.argv[2];
if (!folder) throw Error('Pass the react-native-vision-camera package directory');
function read(path) {
  const source = readFileSync(join(folder, path), 'utf8');
  console.log(path, createHash('sha256').update(source).digest('hex'));
  return source;
}
const manifest = JSON.parse(read('package.json'));
assert.equal(manifest.name, 'react-native-vision-camera');
assert.equal(manifest.version, '5.2.4');
const spec = read('src/specs/session/CameraSession.nitro.ts');
const swift = read('ios/Hybrid Objects/HybridCameraSession.swift');
// These characterize the reviewed implementation. Fail on drift for manual
// re-review, never infer that a differently shaped API is automatically safe.
assert.match(swift, /\nfinal class HybridCameraSession: HybridCameraSessionSpec \{\s+let session: AVCaptureSession\s+private static let queue:/);
assert.match(swift, /Promise\.parallel\(Self\.queue\)/);
assert.match(swift, /let isMultiCam = connections\.count > 1/);
assert.match(swift, /defer \{\s+self\.session\.commitConfiguration\(\)/);
assert.match(swift, /try self\.updateConnections\(connections\)[\s\S]*for connection in connections \{[\s\S]*try self\.configureConnection\(connection, isMultiCam: isMultiCam\)/);
assert.match(swift, /device\.activeFormat = resolved\.negotiatedFormat\.format/);
assert.doesNotMatch(spec + swift, /hardwareCost|systemPressureCost/);
console.log('BLOCKED | No session cost read before commit through this API. Removing road renegotiates driver format in single-input mode.');
process.exitCode = 1;
