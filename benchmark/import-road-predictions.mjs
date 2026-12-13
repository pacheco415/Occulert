import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { contentSha256 } from './provenance.mjs';
import {
  MAX_INPUT_BYTES, assertFields, prepareRoadImport, readRoadFile, validateRoadBundle, writeNewReport,
} from './run-road-model-benchmark.mjs';

function convert(manifestFile, exportFile) {
  const { input: manifest, bytes: manifestBytes } = readRoadFile(manifestFile);
  assertFields(manifest, ['schemaVersion', 'kind', 'purpose', 'dataset', 'evaluation', 'models', 'clips'], 'manifest');
  if (manifest.schemaVersion !== 1 || manifest.kind !== 'road-label-manifest') {
    throw new Error('Expected a version 1 road-label-manifest');
  }

  const { input: data, bytes } = readRoadFile(exportFile);
  assertFields(data, ['schemaVersion', 'kind', 'manifestSha256', 'run', 'frames'], 'device export');
  if (data.schemaVersion !== 1 || data.kind !== 'road-device-export'
    || data.manifestSha256 !== contentSha256(manifestBytes)) {
    throw new Error('Expected a version 1 road-device-export bound to the exact manifest bytes');
  }
  assertFields(data.run, ['purpose', 'deviceClass', 'osVersion', 'build', 'runtime', 'timingScope'], 'run');
  const run = { ...data.run, manifestSha256: data.manifestSha256, exportSha256: contentSha256(bytes),
    importerSha256: contentSha256(readFileSync(new URL(import.meta.url))) };
  // Check all rights, splits and labels before using any prediction.
  const labels = prepareRoadImport(manifest, run, []);
  if (!Array.isArray(data.frames) || data.frames.length === 0 || data.frames.length > 8_000) {
    throw new Error('Expected 1 to 8000 exported rows');
  }
  const clips = new Map(labels.clips.map(clip => [clip.id, clip]));
  const predictions = [];
  for (const row of data.frames) {
    assertFields(row, ['modelId', 'artifactSha256', 'clipId', 'frameId', 'atMs', 'startedUs', 'finishedUs', 'result'], 'export row');
    const { startedUs, finishedUs, ...prediction } = row;
    if (!Number.isSafeInteger(startedUs) || !Number.isSafeInteger(finishedUs)
      || startedUs < 0 || finishedUs <= startedUs || finishedUs - startedUs > 60_000_000) {
      throw new Error('Invalid monotonic inference interval');
    }
    const clip = clips.get(row.clipId);
    if (!clip) throw new Error('Export references unknown clip');
    predictions.push({ ...prediction, lighting: clip.lighting, weather: clip.weather,
      measuredLatencyMs: (finishedUs - startedUs) / 1000 });
  }
  // The scorer checks exact frame time, artifact, duplicate keys and geometry.
  return prepareRoadImport(manifest, run, predictions);
}

try {
  const { values, tokens } = parseArgs({ tokens: true, options: {
    manifest: { type: 'string' }, export: { type: 'string' }, json: { type: 'string' }, check: { type: 'string' },
  } });
  if (tokens.length !== 3 || !values.manifest || !values.export || !(values.json || values.check)) {
    throw new Error('Usage: --manifest LABELS --export DEVICE_JSON (--json NEW_BUNDLE | --check EXISTING_BUNDLE)');
  }
  const bundle = convert(values.manifest, values.export);
  if (values.check) {
    const existing = validateRoadBundle(readRoadFile(values.check).input);
    if (existing.importSha256 !== bundle.importSha256) {
      throw new Error('Bundle differs from the supplied original files or importer');
    }
    console.error('Bundle matches the supplied original files and importer.');
  } else {
    const output = JSON.stringify(bundle) + '\n';
    if (Buffer.byteLength(output) > MAX_INPUT_BYTES) throw new Error('Converted bundle exceeds 2 MiB');
    writeNewReport(values.json, output);
  }
} catch (error) {
  const message = String(error.message).replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 512);
  console.error('Road prediction import failed: ' + message);
  process.exitCode = 1;
}
