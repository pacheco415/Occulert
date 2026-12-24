import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  createRoadReport,
  MAX_INPUT_BYTES,
  scoreRoadModels,
  validateRoadBundle,
} from '../benchmark/run-road-model-benchmark.mjs';

const runner = fileURLToPath(new URL('../benchmark/run-road-model-benchmark.mjs', import.meta.url));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const clone = value => structuredClone(value);
const lane = () => ({ state: 'present', leftX: 0.25, rightX: 0.75 });
const lead = () => ({ state: 'present', box: [0.25, 0.25, 0.5, 0.5] });
const absent = () => ({ state: 'absent' });
const unavailable = () => ({ state: 'unavailable' });
const unlabeled = () => ({ state: 'unlabeled' });

// Independent scalar examples. No model, image, clip, or permission is implied.
function bundle() {
  const truth = index => index < 5 ? 'present' : index < 9 ? 'absent' : 'unlabeled';
  const frame = (index, atMs) => ({
    id: `f${index}`,
    atMs,
    lane: truth(index) === 'present' ? lane() : { state: truth(index) },
    leadVehicle: truth(index) === 'present' ? lead() : { state: truth(index) },
  });
  const input = {
    schemaVersion: 1,
    kind: 'synthetic-road-fixture',
    dataset: {
      id: 'independent-road-scalars',
      version: '1',
      origin: 'hand-authored-synthetic-scalars',
      license: 'NOASSERTION',
    },
    evaluation: { laneReferenceY: 0.75, laneTolerance: 0.05, leadIoUThreshold: 0.5 },
    models: [
      { id: 'lane-a', task: 'lane', version: 'fixture-1', origin: 'synthetic-predictions', license: 'NOASSERTION', declaredSizeBytes: 123456 },
      { id: 'lead-a', task: 'lead-vehicle', version: 'fixture-1', origin: 'synthetic-predictions', license: 'NOASSERTION', declaredSizeBytes: 654321 },
    ],
    clips: [
      { id: 'day', sourceGroup: 'source-day', split: 'test', lighting: 'day', weather: 'dry', durationMs: 1000, license: 'NOASSERTION', frames: Array.from({ length: 6 }, (_, i) => frame(i, i * 100)) },
      { id: 'night', sourceGroup: 'source-night', split: 'train', lighting: 'night', weather: 'rain', durationMs: 1000, license: 'NOASSERTION', frames: Array.from({ length: 6 }, (_, i) => frame(i + 6, i * 100)) },
    ],
    predictions: [],
  };
  // f4/f8/f11 are omitted; f3/f7/f10 explicitly unavailable. The bad
  // localization at f1 is both a false output and a missed labeled object.
  const rows = [
    [0, 'present', 0], [1, 'bad', 10], [2, 'absent', null],
    [3, 'unavailable', 20], [5, 'present', 30], [6, 'absent', 40],
    [7, 'unavailable', null], [9, 'present', 50], [10, 'unavailable', null],
  ];
  for (const model of input.models) {
    for (const [index, state, simulatedLatencyMs] of rows) {
      let result = state === 'absent' ? absent() : state === 'unavailable' ? unavailable() : model.task === 'lane' ? lane() : lead();
      if (state === 'bad') result = model.task === 'lane'
        ? { state: 'present', leftX: 0.4, rightX: 0.75 }
        : { state: 'present', box: [0, 0, 0.1, 0.1] };
      input.predictions.push({ modelId: model.id, clipId: index < 6 ? 'day' : 'night', frameId: `f${index}`, result, simulatedLatencyMs });
    }
  }
  return input;
}

function singleFrame(truth, prediction, task = 'lane', simulatedLatencyMs = 0) {
  const input = bundle();
  input.models = [input.models[task === 'lane' ? 0 : 1]];
  input.clips = [{ ...input.clips[0], frames: [{ id: 'only', atMs: 0, lane: task === 'lane' ? truth : unlabeled(), leadVehicle: task === 'lead-vehicle' ? truth : unlabeled() }] }];
  input.predictions = prediction === undefined ? [] : [{ modelId: input.models[0].id, clipId: 'day', frameId: 'only', result: prediction, simulatedLatencyMs }];
  return input;
}

const countKeys = [
  'frames', 'labeledFrames', 'unlabeledFrames', 'positiveFrames', 'negativeFrames',
  'coveredLabeledFrames', 'coveredPositiveFrames', 'coveredNegativeFrames',
  'missingPredictions', 'unavailablePredictions', 'unlabeledOutputs',
  'truePositives', 'falsePositives', 'falseNegatives', 'trueNegatives',
  'falsePositivesOnNegativeFrames', 'localizationErrors',
];
const rateKeys = ['coverage', 'recall', 'coveredRecall', 'precision', 'f1', 'falsePositiveRateOnCoveredNegatives'];

function assertEmptyMetrics(metrics) {
  for (const key of countKeys) assert.equal(metrics[key], 0, key);
  for (const key of rateKeys) assert.equal(metrics[key], null, key);
  assert.deepEqual(metrics.simulatedLatencyMs, { samples: 0, missing: 0, mean: null, median: null, p95: null });
}

test('lane and lead scoring retain misses, false localization, abstention, and declared latency denominators', () => {
  const input = bundle();
  const before = clone(input);
  validateRoadBundle(input);
  const models = scoreRoadModels(input);
  assert.deepEqual(models.map(model => [model.id, model.task]), [['lane-a', 'lane'], ['lead-a', 'lead-vehicle']]);
  for (const model of models) {
    const metrics = model.overall;
    assert.deepEqual(Object.fromEntries(countKeys.map(key => [key, metrics[key]])), {
      frames: 12, labeledFrames: 9, unlabeledFrames: 3, positiveFrames: 5, negativeFrames: 4,
      coveredLabeledFrames: 5, coveredPositiveFrames: 3, coveredNegativeFrames: 2,
      missingPredictions: 3, unavailablePredictions: 3, unlabeledOutputs: 1,
      truePositives: 1, falsePositives: 2, falseNegatives: 4, trueNegatives: 1,
      falsePositivesOnNegativeFrames: 1, localizationErrors: 1,
    });
    assert.equal(metrics.coverage, 5 / 9);
    assert.equal(metrics.recall, 1 / 5);
    assert.equal(metrics.coveredRecall, 1 / 3);
    assert.equal(metrics.precision, 1 / 3);
    assert.equal(metrics.f1, 1 / 4);
    assert.equal(metrics.falsePositiveRateOnCoveredNegatives, 1 / 2);
    assert.deepEqual(metrics.simulatedLatencyMs, { samples: 6, missing: 3, mean: 25, median: 25, p95: 47.5 });
  }
  assert.deepEqual(input, before, 'validation and scoring must not rewrite the source fixture');
});

test('slices retain zero support and aggregate counts rather than averaging slice rates', () => {
  for (const model of scoreRoadModels(bundle())) {
    assert.deepEqual(model.slices.lighting.map(slice => slice.value).sort(), ['dawn-dusk', 'day', 'night', 'unknown']);
    assert.deepEqual(model.slices.weather.map(slice => slice.value).sort(), ['dry', 'fog', 'rain', 'snow', 'unknown']);
    const day = model.slices.lighting.find(slice => slice.value === 'day');
    const night = model.slices.lighting.find(slice => slice.value === 'night');
    assert.equal(day.frames, 6);
    assert.equal(day.coverage, 4 / 6);
    assert.equal(night.frames, 6);
    assert.equal(night.coverage, 1 / 3);
    assert.notEqual(model.overall.coverage, (day.coverage + night.coverage) / 2);
    assert.equal(model.overall.coveredLabeledFrames, day.coveredLabeledFrames + night.coveredLabeledFrames);
    assert.equal(model.overall.labeledFrames, day.labeledFrames + night.labeledFrames);
    assertEmptyMetrics(model.slices.lighting.find(slice => slice.value === 'unknown'));
    assertEmptyMetrics(model.slices.weather.find(slice => slice.value === 'fog'));
  }
});

test('train/test selection retains models and rejects a vacuous held-out report', () => {
  const input = bundle();
  const selected = scoreRoadModels(input, { split: 'test' });
  assert.equal(selected.length, 2);
  assert.equal(selected[0].overall.frames, 6);
  assert.equal(selected[0].overall.positiveFrames, 5);
  assert.equal(selected[0].overall.missingPredictions, 1);
  assert.equal(selected[0].overall.recall, 1 / 5);
  input.clips = input.clips.filter(clip => clip.split === 'test');
  input.predictions = input.predictions.filter(row => row.clipId === 'day');
  assert.throws(() => scoreRoadModels(input, { split: 'train' }), /No clips selected/);
  assert.throws(() => scoreRoadModels(input, { split: 'validation' }));
});

test('model results are independent even when two candidates share a task', () => {
  const input = bundle();
  input.models.push({ ...input.models[0], id: 'lane-missing', version: 'fixture-2' });
  const result = scoreRoadModels(input);
  assert.equal(result.length, 3);
  const missing = result.find(model => model.id === 'lane-missing').overall;
  assert.equal(missing.frames, 12);
  assert.equal(missing.missingPredictions, 12);
  assert.equal(missing.falseNegatives, 5);
  assert.equal(missing.trueNegatives, 0);
  assert.equal(missing.recall, 0);
  assert.equal(missing.coverage, 0);
  assert.equal(missing.coveredRecall, null);
  assert.equal(result.find(model => model.id === 'lane-a').overall.recall, 1 / 5);
});

test('inclusive lane tolerance checks both edges and inclusive lead IoU uses normalized xywh', () => {
  const boundary = singleFrame(lane(), { state: 'present', leftX: 0.375, rightX: 0.625 });
  boundary.evaluation.laneTolerance = 0.125;
  assert.equal(scoreRoadModels(boundary)[0].overall.truePositives, 1);
  for (const edge of ['leftX', 'rightX']) {
    const outside = clone(boundary);
    outside.predictions[0].result[edge] += edge === 'leftX' ? 1e-8 : -1e-8;
    const metrics = scoreRoadModels(outside)[0].overall;
    assert.equal(metrics.truePositives, 0);
    assert.equal(metrics.falsePositives, 1);
    assert.equal(metrics.falseNegatives, 1);
    assert.equal(metrics.localizationErrors, 1);
    assert.equal(metrics.falsePositiveRateOnCoveredNegatives, null);
  }
  const boxBoundary = singleFrame({ state: 'present', box: [0, 0, 1, 0.5] }, { state: 'present', box: [0.5, 0, 0.5, 0.5] }, 'lead-vehicle');
  assert.equal(scoreRoadModels(boxBoundary)[0].overall.truePositives, 1);
  boxBoundary.predictions[0].result.box = [0.500001, 0, 0.499999, 0.5];
  assert.equal(scoreRoadModels(boxBoundary)[0].overall.localizationErrors, 1);
});

test('tiny IoU thresholds do not turn disjoint or negligible overlap into a match', () => {
  const input = singleFrame(
    { state: 'present', box: [0, 0, 0.5, 0.5] },
    { state: 'present', box: [0.75, 0.75, 0.25, 0.25] },
    'lead-vehicle',
  );
  input.evaluation.leadIoUThreshold = 1e-16;
  for (const box of [[0.75, 0.75, 0.25, 0.25], [0.49999999999999994, 0.49999999999999994, 0.5, 0.5]]) {
    input.predictions[0].result.box = box;
    const metrics = scoreRoadModels(input)[0].overall;
    assert.equal(metrics.truePositives, 0);
    assert.equal(metrics.falsePositives, 1);
    assert.equal(metrics.falseNegatives, 1);
    assert.equal(metrics.localizationErrors, 1);
  }
});

test('resolved tiny-box corners match themselves at IoU one and adjacent boxes stay disjoint', () => {
  const tiny = { state: 'present', box: [0.5, 0.5, 6e-17, 6e-17] };
  const input = singleFrame(clone(tiny), clone(tiny), 'lead-vehicle');
  input.evaluation.leadIoUThreshold = 1;
  const identical = scoreRoadModels(input)[0].overall;
  assert.equal(identical.truePositives, 1);
  assert.equal(identical.falsePositives, 0);
  assert.equal(identical.falseNegatives, 0);
  input.predictions[0].result.box = [0.5000000000000001, 0.5, 6e-17, 6e-17];
  input.evaluation.leadIoUThreshold = 1e-16;
  const adjacent = scoreRoadModels(input)[0].overall;
  assert.equal(adjacent.truePositives, 0);
  assert.equal(adjacent.falsePositives, 1);
  assert.equal(adjacent.falseNegatives, 1);
});

test('zero-support ratios differ from supported zero performance', () => {
  const negative = scoreRoadModels(singleFrame(absent(), absent()))[0].overall;
  assert.equal(negative.trueNegatives, 1);
  assert.equal(negative.coverage, 1);
  assert.equal(negative.falsePositiveRateOnCoveredNegatives, 0);
  assert.equal(negative.recall, null);
  assert.equal(negative.precision, null);
  assert.equal(negative.f1, null);

  const miss = scoreRoadModels(singleFrame(lane(), absent()))[0].overall;
  assert.equal(miss.recall, 0);
  assert.equal(miss.coveredRecall, 0);
  assert.equal(miss.f1, 0);
  assert.equal(miss.precision, null);
  const abstention = scoreRoadModels(singleFrame(lane(), unavailable()))[0].overall;
  assert.equal(abstention.recall, 0);
  assert.equal(abstention.coverage, 0);
  assert.equal(abstention.coveredRecall, null);
  assert.equal(abstention.falseNegatives, 1);
  const missingNegative = scoreRoadModels(singleFrame(absent(), undefined))[0].overall;
  assert.equal(missingNegative.trueNegatives, 0);
  assert.equal(missingNegative.coverage, 0);
  assert.equal(missingNegative.falsePositiveRateOnCoveredNegatives, null);
  const falseOutput = scoreRoadModels(singleFrame(absent(), lane()))[0].overall;
  assert.equal(falseOutput.precision, 0);
  assert.equal(falseOutput.f1, 0);
  assert.equal(falseOutput.falsePositiveRateOnCoveredNegatives, 1);
});

test('unlabeled truth never enters confusion counts and timing zero is a real sample', () => {
  for (const prediction of [lane(), absent(), unavailable(), undefined]) {
    const metrics = scoreRoadModels(singleFrame(unlabeled(), prediction))[0].overall;
    assert.equal(metrics.frames, 1);
    assert.equal(metrics.unlabeledFrames, 1);
    assert.equal(metrics.labeledFrames, 0);
    for (const key of ['truePositives', 'falsePositives', 'falseNegatives', 'trueNegatives', 'localizationErrors']) assert.equal(metrics[key], 0, key);
    for (const key of rateKeys) assert.equal(metrics[key], null, key);
    assert.equal(metrics.unlabeledOutputs, prediction && prediction.state !== 'unavailable' ? 1 : 0);
  }
  assert.deepEqual(scoreRoadModels(singleFrame(lane(), lane(), 'lane', 0))[0].overall.simulatedLatencyMs, { samples: 1, missing: 0, mean: 0, median: 0, p95: 0 });
  assert.deepEqual(scoreRoadModels(singleFrame(lane(), lane(), 'lane', null))[0].overall.simulatedLatencyMs, { samples: 0, missing: 1, mean: null, median: null, p95: null });
});

test('strict schema rejects malformed metadata, states, geometries, and nonfinite values', async t => {
  const cases = [
    ['unknown root field', input => { input.mediaPath = 'invented.mp4'; }],
    ['unsupported schema', input => { input.schemaVersion = 2; }],
    ['real evidence kind', input => { input.kind = 'real-road-evaluation'; }],
    ['non-synthetic dataset', input => { input.dataset.origin = 'camera'; }],
    ['unknown dataset field', input => { input.dataset.consent = true; }],
    ['missing dataset license', input => { delete input.dataset.license; }],
    ['empty model version', input => { input.models[0].version = ''; }],
    ['non-synthetic model', input => { input.models[0].origin = 'executed-model'; }],
    ['negative declared size', input => { input.models[0].declaredSizeBytes = -1; }],
    ['fractional declared size', input => { input.models[0].declaredSizeBytes = 1.5; }],
    ['unknown model field', input => { input.models[0].verifiedSizeBytes = 1; }],
    ['unknown task', input => { input.models[0].task = 'distance'; }],
    ['invalid reference y', input => { input.evaluation.laneReferenceY = 2; }],
    ['negative tolerance', input => { input.evaluation.laneTolerance = -0.1; }],
    ['invalid IoU threshold', input => { input.evaluation.leadIoUThreshold = 1.1; }],
    ['unknown lighting', input => { input.clips[0].lighting = 'sunset'; }],
    ['unknown weather', input => { input.clips[0].weather = 'ice'; }],
    ['zero duration', input => { input.clips[0].durationMs = 0; }],
    ['negative frame time', input => { input.clips[0].frames[0].atMs = -1; }],
    ['frame beyond duration', input => { input.clips[0].frames[0].atMs = 1001; }],
    ['out-of-order frame times', input => { input.clips[0].frames[2].atMs = 50; }],
    ['unavailable truth', input => { input.clips[0].frames[0].lane = unavailable(); }],
    ['unlabeled prediction', input => { input.predictions[0].result = unlabeled(); }],
    ['crossed lane edges', input => { input.predictions[0].result.leftX = 0.9; }],
    ['out-of-range lane edge', input => { input.clips[0].frames[0].lane.leftX = -0.1; }],
    ['nonfinite lane edge', input => { input.clips[0].frames[0].lane.leftX = NaN; }],
    ['absent geometry contradiction', input => { input.predictions[2].result.leftX = 0.25; }],
    ['unavailable geometry contradiction', input => { input.predictions[3].result.box = [0, 0, 1, 1]; }],
    ['lead box beyond bounds', input => { input.clips[0].frames[0].leadVehicle.box = [0.8, 0, 0.3, 0.5]; }],
    ['zero lead width', input => { input.clips[0].frames[0].leadVehicle.box[2] = 0; }],
    ['wrong box length', input => { input.clips[0].frames[0].leadVehicle.box = [0, 0, 1]; }],
    ['sparse box coordinates', input => { input.clips[0].frames[0].leadVehicle.box = [0, , 1, 1]; }],
    ['underflowed positive box area', input => { input.clips[0].frames[0].leadVehicle.box = [0, 0, 1e-200, 1e-200]; }],
    ['nonrepresentable translated box width', input => { input.clips[0].frames[0].leadVehicle.box = [0.5, 0, 1e-200, 0.25]; }],
    ['wrong task geometry', input => { input.predictions[0].result = lead(); }],
    ['missing timing field', input => { delete input.predictions[0].simulatedLatencyMs; }],
    ['negative timing', input => { input.predictions[0].simulatedLatencyMs = -1; }],
    ['infinite timing', input => { input.predictions[0].simulatedLatencyMs = Infinity; }],
    ['string timing', input => { input.predictions[0].simulatedLatencyMs = '0'; }],
  ];
  for (const [name, mutate] of cases) {
    await t.test(name, () => {
      const input = bundle();
      mutate(input);
      assert.throws(() => validateRoadBundle(input));
      assert.throws(() => scoreRoadModels(input));
    });
  }
});

test('references, duplicates, and source-group leakage are validated before split selection', async t => {
  const cases = [
    ['duplicate model', input => { input.models.push(clone(input.models[0])); }],
    ['duplicate clip', input => { input.clips.push(clone(input.clips[0])); }],
    ['duplicate frame', input => { input.clips[0].frames[1].id = input.clips[0].frames[0].id; }],
    ['duplicate prediction', input => { input.predictions.push(clone(input.predictions[0])); }],
    ['unknown model', input => { input.predictions[0].modelId = 'unknown'; }],
    ['unknown clip', input => { input.predictions[0].clipId = 'unknown'; }],
    ['unknown frame', input => { input.predictions[0].frameId = 'unknown'; }],
    ['frame in wrong clip', input => { input.predictions[0].frameId = 'f6'; }],
    ['source group crosses splits', input => { input.clips[1].sourceGroup = input.clips[0].sourceGroup; }],
    ['malformed excluded frame', input => { input.clips[1].frames[0].leadVehicle.box = [0, 0, -1, 1]; }],
    ['malformed excluded timing', input => { input.predictions.find(row => row.clipId === 'night').simulatedLatencyMs = -1; }],
  ];
  for (const [name, mutate] of cases) {
    await t.test(name, () => {
      const input = bundle();
      mutate(input);
      assert.throws(() => validateRoadBundle(input));
      assert.throws(() => scoreRoadModels(input, { split: 'test' }));
    });
  }
});

test('direct API rejects oversized model, clip, frame, and prediction collections', async t => {
  const cases = [
    ['models', input => { input.models.push(...Array.from({ length: 7 }, (_, index) => ({ ...input.models[0], id: `model-${index}` }))); }],
    ['clips', input => { input.clips.push(...Array.from({ length: 31 }, (_, index) => ({ ...clone(input.clips[0]), id: `clip-${index}`, sourceGroup: `source-${index}` }))); }],
    ['frames', input => {
      input.clips[0].durationMs = 2000;
      input.clips[0].frames = Array.from({ length: 1001 }, (_, index) => ({ id: `f${index}`, atMs: index, lane: lane(), leadVehicle: lead() }));
    }],
    ['predictions', input => { input.predictions = Array.from({ length: 8001 }, () => clone(input.predictions[0])); }],
  ];
  for (const [name, mutate] of cases) {
    await t.test(name, () => {
      const input = bundle();
      mutate(input);
      assert.throws(() => validateRoadBundle(input), /array length/);
    });
  }
});

test('prototype-like identifiers are ordinary IDs and never combine model evidence', () => {
  const input = singleFrame(lane(), lane());
  input.models[0].id = '__proto__';
  input.clips[0].id = 'constructor';
  input.clips[0].frames[0].id = 'toString';
  Object.assign(input.predictions[0], { modelId: '__proto__', clipId: 'constructor', frameId: 'toString' });
  const result = scoreRoadModels(input);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, '__proto__');
  assert.equal(result[0].overall.truePositives, 1);
});

async function withTemporaryDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'occulert-road-benchmark-'));
  try { return await run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

function cli(args, cwd) {
  return spawnSync(process.execPath, [runner, ...args], { cwd, encoding: 'utf8', timeout: 10000 });
}

test('report hashes exact input bytes and configuration, retaining synthetic metadata without a real-model claim', () => {
  const input = bundle();
  const inputBytes = Buffer.from(`${JSON.stringify(input, null, 2)}\n`);
  const report = createRoadReport(input, { inputBytes, split: 'all', ranAt: '2026-11-03T00:00:00.000Z' });
  assert.equal(report.kind, 'synthetic-road-contract-report');
  assert.deepEqual(report.evidence, {
    syntheticFixtureOnly: true,
    realModelsExecuted: false,
    realRoadAccuracyEstablished: false,
    onDeviceLatencyMeasured: false,
    appIntegrationAuthorized: false,
  });
  assert.equal(report.provenance.inputSha256, sha256(inputBytes));
  assert.equal(report.provenance.ranAt, '2026-11-03T00:00:00.000Z');
  assert.match(report.provenance.configSha256, /^[0-9a-f]{64}$/);
  assert.equal(report.modelResults.length, 2);
  for (const model of report.modelResults) {
    const declared = input.models.find(candidate => candidate.id === model.id);
    assert.equal(model.metadata.origin, 'synthetic-predictions');
    assert.equal(model.metadata.licenseDeclaration, 'NOASSERTION');
    assert.equal(model.metadata.declaredSizeBytes, declared.declaredSizeBytes);
    assert.equal(model.metadata.sizeEvidence, 'fictional-fixture-declaration');
    assert.equal(model.metadata.measuredModelSizeBytes, null);
    assert.equal(model.metadata.verifiedArtifactSha256, null);
    assert.match(model.metadata.metadataSha256, /^[0-9a-f]{64}$/);
  }
  const alternateBytes = Buffer.from(JSON.stringify(input));
  const reformatted = createRoadReport(input, { inputBytes: alternateBytes });
  assert.notEqual(reformatted.provenance.inputSha256, report.provenance.inputSha256);
  assert.equal(reformatted.provenance.configSha256, report.provenance.configSha256);
  const changed = clone(input);
  changed.evaluation.laneTolerance = 0.1;
  assert.notEqual(createRoadReport(changed, { inputBytes: Buffer.from(JSON.stringify(changed)) }).provenance.configSha256, report.provenance.configSha256);
  const revisedModel = clone(input);
  revisedModel.models[0].version = 'fixture-2';
  revisedModel.models[0].license = 'different-unverified-declaration';
  revisedModel.models[0].declaredSizeBytes += 1;
  const revisedReport = createRoadReport(revisedModel);
  assert.notEqual(revisedReport.modelResults[0].metadata.metadataSha256, report.modelResults[0].metadata.metadataSha256);
  assert.equal(revisedReport.modelResults[1].metadata.metadataSha256, report.modelResults[1].metadata.metadataSha256);
  assert.equal(revisedReport.provenance.configSha256, report.provenance.configSha256);
  assert.equal(revisedReport.modelResults[0].metadata.licenseDeclaration, 'different-unverified-declaration');
  assert.equal(revisedReport.modelResults[0].metadata.measuredModelSizeBytes, null);
  assert.equal(revisedReport.modelResults[0].metadata.verifiedArtifactSha256, null);
  assert.equal(revisedReport.evidence.realModelsExecuted, false);
  assert.throws(() => createRoadReport(input, { inputBytes: Buffer.from(JSON.stringify(changed)) }), /do not match/);
  assert.throws(() => createRoadReport(input, { inputBytes: Buffer.from([0xff]) }));
  assert.throws(() => createRoadReport(input, { ranAt: 'not-a-timestamp' }));
});

test('report rejects caller properties omitted from the JSON evidence it would hash', () => {
  const input = singleFrame(lane(), lane());
  Object.defineProperty(input.evaluation, 'laneTolerance', { value: 0.05, enumerable: false });
  validateRoadBundle(input);
  assert.throws(() => createRoadReport(input));
});

test('checked-in synthetic example remains valid and shows separate reference and sparse candidates', () => {
  const input = JSON.parse(readFileSync(new URL('../benchmark/fixtures/road-model-synthetic.json', import.meta.url), 'utf8'));
  validateRoadBundle(input);
  const result = createRoadReport(input);
  assert.equal(result.evidence.syntheticFixtureOnly, true);
  assert.equal(result.evidence.realModelsExecuted, false);
  assert.equal(result.evidence.onDeviceLatencyMeasured, false);
  assert.equal(result.modelResults.length, input.models.length);
  for (const id of ['lane-reference', 'lead-reference']) {
    const reference = result.modelResults.find(model => model.id === id);
    assert.equal(reference.overall.recall, 1);
    assert.equal(reference.metadata.licenseDeclaration, 'NOASSERTION');
    assert.equal(reference.metadata.measuredModelSizeBytes, null);
  }
  const sparse = result.modelResults.find(model => model.id === 'lane-sparse');
  assert.ok(sparse.overall.coverage < 1);
  assert.ok(sparse.overall.missingPredictions + sparse.overall.unavailablePredictions > 0);
});

test('CLI runs from an unrelated cwd and records the actual runner source hash', () => withTemporaryDirectory(directory => {
  const input = join(directory, 'input.json');
  const output = join(directory, 'report.json');
  const inputBytes = Buffer.from(`${JSON.stringify(bundle(), null, 2)}\n`);
  writeFileSync(input, inputBytes);
  const result = cli(['--input', input, '--split', 'test', '--json', output], directory);
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), report);
  assert.equal(report.modelResults[0].overall.frames, 6);
  assert.equal(report.provenance.inputSha256, sha256(inputBytes));
  assert.equal(report.provenance.sourceHashes['benchmark/run-road-model-benchmark.mjs'], sha256(readFileSync(runner)));
  assert.equal(report.provenance.sourceHashes['benchmark/provenance.mjs'], sha256(readFileSync(new URL('../benchmark/provenance.mjs', import.meta.url))));
  assert.match(report.provenance.runnerCommit, /^[0-9a-f]{40}$/);
}));

test('CLI rejects malformed or excluded data without printing a report or creating output', async t => {
  const cases = [
    ['malformed JSON', Buffer.from('{')],
    ['invalid UTF-8', Buffer.from([0xff, 0xfe])],
    ['non-synthetic input', Buffer.from(JSON.stringify({ ...bundle(), kind: 'camera-evaluation' }))],
    ['invalid training row when selecting test', (() => { const input = bundle(); input.clips[1].frames[0].leadVehicle.box = [0, 0, -1, 1]; return Buffer.from(JSON.stringify(input)); })()],
  ];
  for (const [name, bytes] of cases) {
    await t.test(name, () => withTemporaryDirectory(directory => {
      const input = join(directory, 'bad.json');
      const output = join(directory, 'report.json');
      writeFileSync(input, bytes);
      const result = cli(['--input', input, '--split', 'test', '--json', output], directory);
      assert.equal(result.error, undefined, result.error?.message);
      assert.notEqual(result.status, 0);
      assert.equal(result.stdout, '');
      assert.equal(existsSync(output), false);
    }));
  }
});

test('CLI accepts the exact UTF-8 byte limit and rejects one byte beyond it', () => withTemporaryDirectory(directory => {
  const limit = 2 * 1024 * 1024;
  assert.equal(MAX_INPUT_BYTES, limit);
  const json = Buffer.from(JSON.stringify(singleFrame(lane(), lane())));
  const bounded = Buffer.concat([json, Buffer.alloc(limit - json.length, 0x20)]);
  const input = join(directory, 'bounded.json');
  writeFileSync(input, bounded);
  const accepted = cli(['--input', input], directory);
  assert.equal(accepted.error, undefined, accepted.error?.message);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(JSON.parse(accepted.stdout).provenance.inputSha256, sha256(bounded));
  writeFileSync(input, Buffer.concat([bounded, Buffer.from(' ')]));
  const output = join(directory, 'report.json');
  const rejected = cli(['--input', input, '--json', output], directory);
  assert.equal(rejected.error, undefined, rejected.error?.message);
  assert.notEqual(rejected.status, 0);
  assert.equal(rejected.stdout, '');
  assert.equal(existsSync(output), false);
}));

test('CLI rejects a huge unknown control-character key with a bounded single-line diagnostic', () => withTemporaryDirectory(directory => {
  const input = bundle();
  input[`untrusted-key-${'x'.repeat(20000)}\u001b[31m\n\u0000`] = 'not part of the schema';
  const filename = join(directory, 'bad-key.json');
  const output = join(directory, 'report.json');
  writeFileSync(filename, JSON.stringify(input));
  const result = cli(['--input', filename, '--json', output], directory);
  assert.equal(result.error, undefined, result.error?.message);
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.equal(existsSync(output), false);
  assert.match(result.stderr, /^[^\u0000-\u001f\u007f]{1,600}\n$/);
  assert.doesNotMatch(result.stderr, /untrusted-key-/);
}));

test('CLI rejects ambiguous flags and preserves an existing output byte for byte', async t => {
  await withTemporaryDirectory(async directory => {
    const input = join(directory, 'input.json');
    const output = join(directory, 'existing.json');
    writeFileSync(input, JSON.stringify(bundle()));
    const original = 'existing output must survive\n';
    writeFileSync(output, original);
    const overwrite = cli(['--input', input, '--json', output], directory);
    assert.notEqual(overwrite.status, 0);
    assert.equal(overwrite.stdout, '');
    assert.equal(readFileSync(output, 'utf8'), original);
    const flags = [
      [], ['--input'], ['--input', input, '--unknown'],
      ['--input', input, '--input', input], ['--input', input, '--split', 'validation'],
      ['--input', input, '--split', 'test', '--split', 'train'],
      ['--input', input, '--json'], ['--input', input, 'extra-positional'],
    ];
    for (const args of flags) {
      await t.test(JSON.stringify(args), () => {
        const result = cli(args, directory);
        assert.equal(result.error, undefined, result.error?.message);
        assert.notEqual(result.status, 0);
        assert.equal(result.stdout, '');
      });
    }
  });
});

// All consent, clearance and timing values below are invented. Nothing is
// captured, recorded or inferred. Keep these rows out of device reports.
const importer = fileURLToPath(new URL('../benchmark/import-road-predictions.mjs', import.meta.url));

function exampleExport() {
  const { predictions, ...manifest } = bundle();
  manifest.kind = 'road-label-manifest';
  manifest.purpose = 'contract-test';
  manifest.dataset = { id: 'test-labels', version: '1', origin: 'independent-road-labels', license: 'test-data' };
  for (const clip of manifest.clips) {
    clip.consent = { status: 'granted', recordId: 'test-consent-' + clip.id };
    clip.license = { id: 'test-license', recordId: 'test-license-' + clip.id, commercialEvaluation: true };
  }
  for (const [index, model] of manifest.models.entries()) {
    const artifactSha256 = sha256('example-' + model.id);
    Object.assign(model, { origin: 'device-export', artifactSha256, license: index ? 'AGPL-3.0-only' : 'MIT',
      clearance: { recordId: 'test-clearance-' + model.id, artifactSha256, commercialEvaluation: true,
        ...(index ? { basis: 'owner-agreement', commercialLicense: 'LicenseRef-Commercial-TestVendor' } : { basis: 'standard' }) } });
  }
  const data = {
    schemaVersion: 1, kind: 'road-device-export', manifestSha256: sha256(JSON.stringify(manifest)),
    run: { purpose: 'contract-test', deviceClass: 'lab', osVersion: '1', build: 'test-build',
      runtime: 'test-runtime', timingScope: 'monotonic-inference-us' },
    frames: predictions.map(({ modelId, clipId, frameId, result }, index) => {
      const artifactSha256 = manifest.models.find(model => model.id === modelId).artifactSha256;
      const atMs = manifest.clips.find(clip => clip.id === clipId).frames.find(frame => frame.id === frameId).atMs;
      const startedUs = index * 100_000;
      return { modelId, artifactSha256, clipId, frameId, result, atMs, startedUs, finishedUs: startedUs + 1250 + index * 500 };
    }),
  };
  return { manifest, data };
}

function invokeImport(directory, { manifest, data }, extra = []) {
  writeFileSync(join(directory, 'labels.json'), JSON.stringify(manifest));
  writeFileSync(join(directory, 'export.json'), JSON.stringify(data));
  return spawnSync(process.execPath, [importer, '--manifest', 'labels.json', '--export', 'export.json',
    '--json', 'bundle.json', ...extra], { cwd: directory, encoding: 'utf8', timeout: 10000 });
}

function importedExample(directory, sample = exampleExport()) {
  const result = invokeImport(directory, sample);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  return JSON.parse(readFileSync(join(directory, 'bundle.json'), 'utf8'));
}

test('import and score both tasks using frozen labels, timestamps and measured timing fields', () => withTemporaryDirectory(directory => {
  const sample = exampleExport();
  const input = importedExample(directory, sample);
  assert.equal(input.kind, 'authorized-road-clips');
  assert.equal(input.run.manifestSha256, sha256(JSON.stringify(sample.manifest)));
  assert.equal(input.run.exportSha256, sha256(JSON.stringify(sample.data)));
  assert.equal(input.run.importerSha256, sha256(readFileSync(importer)));
  assert.equal(input.predictions[0].measuredLatencyMs, 1.25);
  assert.equal(input.predictions[5].lighting, 'night');
  assert.equal(input.predictions[5].weather, 'rain');
  assert.ok(!JSON.stringify(input).includes('simulatedLatencyMs'));
  const result = cli(['--input', 'bundle.json', '--split', 'test', '--json', 'report.json'], directory);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Contract test only/);
  const report = JSON.parse(result.stdout);
  assert.equal(report.kind, 'road-import-contract-report');
  assert.equal(report.evidence.syntheticFixtureOnly, true);
  assert.equal(report.evidence.timingSource, 'fictional-test-input');
  assert.equal(report.evidence.appIntegrationAuthorized, false);
  assert.equal(report.provenance.inputSha256, sha256(readFileSync(join(directory, 'bundle.json'))));
  assert.deepEqual(report.provenance.run, input.run);
  assert.match(input.importSha256, /^[0-9a-f]{64}$/);
  assert.equal(report.provenance.importSha256, input.importSha256);
  assert.doesNotMatch(result.stdout, /test-consent-|test-clearance-|test-license-/);
  const [laneModel, leadModel] = report.modelResults;
  assert.deepEqual(laneModel.overall.measuredLatencyMs, { samples: 5, missing: 0, mean: 2.25, median: 2.25, p95: 3.15 });
  assert.equal(laneModel.overall.falseNegatives, 4);
  assert.equal(laneModel.overall.unavailablePredictions, 1);
  assert.equal(laneModel.overall.missingPredictions, 1);
  assert.equal(laneModel.slices.lighting.find(slice => slice.value === 'day').truePositives, 1);
  assert.equal(laneModel.slices.weather.find(slice => slice.value === 'rain').measuredLatencyMs.p95, null);
  assert.equal(leadModel.overall.measuredLatencyMs.median, 6.75);
  assert.equal(leadModel.metadata.commercialLicense, 'LicenseRef-Commercial-TestVendor');
  assert.equal(leadModel.metadata.verifiedArtifactSha256, null);
  const previous = readFileSync(join(directory, 'bundle.json'));
  assert.notEqual(invokeImport(directory, sample).status, 0);
  assert.deepEqual(readFileSync(join(directory, 'bundle.json')), previous);
}));

test('joint lighting and weather expose missed night rain coverage without mixing in training clips', () => withTemporaryDirectory(directory => {
  const sample = exampleExport();
  const clips = sample.manifest.clips;
  // Day/dry has model outputs. Night/rain has training outputs but only
  // missing predictions in the held-out split. Repeated frame IDs are local.
  for (const [id, lighting, weather, sourceGroup] of [
    ['wet-a', 'night', 'rain', 'one-recording'],
    ['wet-b', 'night', 'rain', 'one-recording'],
    ['wet-c', 'night', 'rain', 'second-recording'],
    ['wet-day', 'day', 'rain', 'other-recording'],
    ['dry-night', 'night', 'dry', 'last-recording'],
  ]) {
    const clip = { ...clone(clips[0]), id, lighting, weather, sourceGroup };
    clip.frames = clip.frames.slice(0, 1);
    clips.push(clip);
  }
  sample.data.manifestSha256 = sha256(JSON.stringify(sample.manifest));
  const input = importedExample(directory, sample);
  const report = createRoadReport(input, { split: 'test' });
  for (const model of report.modelResults) {
    const cells = model.slices.lightingWeather;
    assert.equal(cells.length, 20);
    assert.equal(new Set(cells.map(c => c.lighting + '/' + c.weather)).size, 20);
    for (const key of countKeys) {
      assert.equal(cells.reduce((sum, c) => sum + c[key], 0), model.overall[key], key);
    }
    const rain = cells.find(c => c.lighting === 'night' && c.weather === 'rain');
    assert.equal(rain.clips, 3);
    assert.equal(rain.sourceGroups, 2);
    assert.equal(rain.falseNegatives, 3);
    assert.equal(rain.missingPredictions, 3);
    assert.equal(rain.coverage, 0);
    assert.equal(rain.measuredLatencyMs.p95, null);
    const empty = cells.find(c => c.lighting === 'dawn-dusk' && c.weather === 'fog');
    assert.equal(empty.clips, 0);
    assert.equal(empty.sourceGroups, 0);
    assert.equal(empty.coverage, null);
    assert.equal(empty.recall, null);
    assert.equal(empty.measuredLatencyMs.samples, 0);
  }
  const [training] = scoreRoadModels(input, { split: 'train' });
  const night = training.slices.lightingWeather.find(c => c.lighting === 'night' && c.weather === 'rain');
  assert.equal(night.measuredLatencyMs.samples, 4);
  assert.equal(night.clips, 1);
  assert.doesNotMatch(JSON.stringify(report), /one-recording|second-recording|wet-a|wet-b|wet-c/);
  assert.equal(Object.hasOwn(createRoadReport(bundle()).modelResults[0].slices, 'lightingWeather'), false);
}));

test('device report describes supplied evidence without asserting verification or integration', () => withTemporaryDirectory(directory => {
  const sample = exampleExport();
  sample.manifest.purpose = sample.data.run.purpose = 'device-evaluation';
  sample.data.manifestSha256 = sha256(JSON.stringify(sample.manifest));
  const input = importedExample(directory, sample);
  const report = createRoadReport(input);
  assert.equal(report.kind, 'authorized-road-clips-report');
  assert.equal(report.evidence.timingSource, 'supplied-device-export');
  for (const field of ['rightsIndependentlyVerified', 'realModelsExecuted', 'realRoadAccuracyEstablished',
    'appIntegrationAuthorized', 'onDeviceLatencyMeasured']) assert.equal(report.evidence[field], false);
  assert.equal(report.modelResults[0].slices.weather.find(slice => slice.value === 'rain').measuredLatencyMs.samples, 4);
  assert.equal(report.modelResults[0].metadata.declaredArtifactSha256, input.models[0].artifactSha256);
  assert.equal(report.modelResults[0].metadata.measuredModelSizeBytes, null);
}));

test('rights and device rows are checked again before any split is selected', t => withTemporaryDirectory(async directory => {
  const original = importedExample(directory);
  const cases = [
    ['missing consent', b => { delete b.clips[1].consent; }],
    ['withdrawn consent', b => { b.clips[1].consent.status = 'withdrawn'; }],
    ['no consent record', b => { b.clips[1].consent.recordId = ''; }],
    ['no commercial clip rights', b => { b.clips[1].license.commercialEvaluation = false; }],
    ['unknown clip rights', b => { b.clips[1].license.id = 'NOASSERTION'; }],
    ['missing clip license record', b => { delete b.clips[1].license.recordId; }],
    ['model clearance denied', b => { b.models[0].clearance.commercialEvaluation = false; }],
    ['approval for different weights', b => { b.models[0].clearance.artifactSha256 = sha256('other'); }],
    ['AGPL without owner record', b => { b.models[0].license = 'AGPL-3.0-only'; }],
    ['noncommercial terms', b => { b.models[0].license = 'CC-BY-NC-4.0'; }],
    ['unknown terms', b => { b.models[0].license = 'NOASSERTION'; }],
    ['missing agreement', b => { delete b.models[1].clearance.commercialLicense; }],
    ['owner record without a name', b => { b.models[1].clearance.commercialLicense = 'LicenseRef-Commercial-'; }],
    ['same license as override', b => { b.models[1].clearance.commercialLicense = b.models[1].license; }],
    ['no owner record', b => { b.models[1].clearance.recordId = 'pending'; }],
    ['missing run hash', b => { delete b.run.exportSha256; }],
    ['mixed timing fields', b => { b.predictions[5].simulatedLatencyMs = 10; }],
    ['missing timing', b => { b.predictions[5].measuredLatencyMs = null; }],
    ['zero timing', b => { b.predictions[5].measuredLatencyMs = 0; }],
    ['wrong condition', b => { b.predictions[5].weather = 'dry'; }],
    ['wrong lighting', b => { b.predictions[5].lighting = 'day'; }],
    ['wrong timestamp', b => { b.predictions[5].atMs++; }],
    ['model artifact changed', b => { b.predictions[5].artifactSha256 = sha256('wrong'); }],
    ['cross-split leakage', b => { b.clips[1].sourceGroup = b.clips[0].sourceGroup; }],
    ['kind relabeling', b => { b.kind = 'synthetic-road-fixture'; }],
  ];
  for (const [name, mutate] of cases) await t.test(name, () => {
    const input = clone(original);
    mutate(input);
    // A stale checksum must never mask a missing rights or schema check.
    const validationError = error => error instanceof Error && !error.message.includes('importSha256');
    assert.throws(() => scoreRoadModels(input, { split: 'test' }), validationError);
    assert.throws(() => createRoadReport(input, { split: 'test' }), validationError);
  });
}));

test('read-only check compares a valid import with the exact retained originals', () => withTemporaryDirectory(directory => {
  const sample = exampleExport();
  const input = importedExample(directory, sample);
  const path = join(directory, 'bundle.json');
  const pretty = JSON.stringify(input, null, 2);
  writeFileSync(path, pretty);
  const check = () => spawnSync(process.execPath, [importer, '--manifest', 'labels.json', '--export', 'export.json',
    '--check', 'bundle.json'], { cwd: directory, encoding: 'utf8', timeout: 10000 });
  const match = check();
  assert.equal(match.status, 0, match.stderr);
  assert.match(match.stderr, /matches the supplied original/);
  assert.equal(match.stdout, '');
  assert.notEqual(invokeImport(directory, sample, ['--check', 'bundle.json']).status, 0);
  sample.data.frames[0].finishedUs++;
  writeFileSync(join(directory, 'export.json'), JSON.stringify(sample.data));
  const mismatch = check();
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /differs from the supplied original/);
  assert.equal(mismatch.stdout, '');
  assert.equal(readFileSync(path, 'utf8'), pretty);
}));

test('valid-looking edits after import cannot change evidence before scoring a split', t => withTemporaryDirectory(async directory => {
  const original = importedExample(directory);
  const cases = [
    ['test relabeled as device', b => { b.run.purpose = 'device-evaluation'; }],
    ['another consent record', b => { b.clips[1].consent.recordId = 'different'; }],
    ['another commercial agreement', b => { b.models[1].clearance.commercialLicense = 'LicenseRef-Commercial-Other'; }],
    ['relabeled truth', b => { b.clips[0].frames[0].lane = absent(); }],
    ['changed timing', b => { b.predictions[0].measuredLatencyMs = 999; }],
    ['edited output', b => { b.predictions[0].result = absent(); }],
    ['omission in another split', b => { b.predictions.pop(); }],
    ['changed scoring rule', b => { b.evaluation.laneTolerance = 0.9; }],
    ['replaced source digest', b => { b.run.exportSha256 = sha256('other'); }],
    ['deleted checksum', b => { delete b.importSha256; }],
  ];
  for (const [name, mutate] of cases) await t.test(name, () => {
    const changed = clone(original);
    mutate(changed);
    assert.throws(() => validateRoadBundle(changed), /importSha256/);
    assert.throws(() => scoreRoadModels(changed, { split: 'test' }), /importSha256/);
    assert.throws(() => createRoadReport(changed, { split: 'test' }), /importSha256/);
  });
  const reordered = Object.fromEntries(Object.entries(original).reverse());
  reordered.run = Object.fromEntries(Object.entries(original.run).reverse());
  assert.deepEqual(scoreRoadModels(reordered), scoreRoadModels(original));
  const changed = clone(original);
  changed.run.purpose = 'device-evaluation';
  writeFileSync(join(directory, 'edited.json'), JSON.stringify(changed));
  const result = cli(['--input', 'edited.json', '--json', 'report.json'], directory);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /importSha256/);
  assert.equal(result.stdout, '');
  assert.equal(existsSync(join(directory, 'report.json')), false);
}));

test('invalid exports fail atomically without printing inputs', async t => {
  const cases = [
    ['purpose differs from frozen manifest', ({ data }) => { data.run.purpose = 'device-evaluation'; }],
    ['manifest drift', ({ manifest }) => { manifest.dataset.version = '2'; }],
    ['withdrawn consent', ({ manifest, data }) => {
      manifest.clips[1].consent.status = 'withdrawn';
      data.manifestSha256 = sha256(JSON.stringify(manifest));
    }],
    ['no frames', ({ data }) => { data.frames = []; }],
    ['extra data', ({ data }) => { data.frames[0].location = 'private-field'; }],
    ['duplicate row', ({ data }) => { data.frames.push(data.frames[0]); }],
    ['wrong model', ({ data }) => { data.frames[0].artifactSha256 = sha256('wrong'); }],
    ['unknown clip', ({ data }) => { data.frames[0].clipId = 'other'; }],
    ['frame misalignment', ({ data }) => { data.frames[0].atMs++; }],
    ['unmeasured timing', ({ data }) => { delete data.frames[0].startedUs; }],
    ['negative time', ({ data }) => { data.frames[0].startedUs = -1; }],
    ['reversed time', ({ data }) => { data.frames[1].finishedUs = 0; }],
    ['unsafe clock', ({ data }) => { data.frames[1].finishedUs = 2 ** 53; }],
    ['oversized interval', ({ data }) => { data.frames[0].finishedUs = 60_000_001; }],
    ['wrong timing scope', ({ data }) => { data.run.timingScope = 'wall-clock'; }],
    ['duplicate flag', () => {}, ['--json', 'new.json']],
  ];
  for (const [name, mutate, extra] of cases) await t.test(name, () => withTemporaryDirectory(directory => {
    const sample = exampleExport();
    mutate(sample);
    const result = invokeImport(directory, sample, extra);
    assert.equal(result.error, undefined);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /private-field|test-consent-|test-clearance-/);
    for (const file of ['bundle.json', 'new.json']) assert.equal(existsSync(join(directory, file)), false);
  }));
});
