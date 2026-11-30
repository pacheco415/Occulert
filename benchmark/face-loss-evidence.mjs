import { readFileSync } from 'node:fs';
import { recordScoringFixture } from '../scripts/lib/scoring-replay-fixture.mjs';
import { initialScoringState, syntheticScoringTrace } from './released-scoring-oracle.mjs';
import { replayScoring } from './replay-scoring.mjs';
import { faceLossTrace } from './fixtures/face-loss-evidence.mjs';

const existing = JSON.parse(readFileSync(new URL('./fixtures/head-turn-25s.json', import.meta.url)));
for (const [name, input] of [['existing head turn', existing],
    ['existing 7 fps', {frames:syntheticScoringTrace(7), lossStart:38000, recovery:45000, initialState:{}}],
    ...['closure', 'recent-alert', 'glance', 'bump'].map(kind => [kind, faceLossTrace(kind)])]) {
    const state = initialScoringState(input.initialState ?? {calibrating:false, calibrated:true, confidence:100});
    const {trace} = recordScoringFixture({frames:input.frames, state});
    const {variants} = replayScoring(trace);
    for (const variant of variants.filter(row => ['released','noface-escalation-1'].includes(row.name))) {
        if (variant.status !== 'available') throw Error(variant.reason);
        const recovered = variant.samples.find(row => row.at_ms >= input.recovery && row.confidence >= 45);
        console.log(JSON.stringify({name, variant:variant.name, alerts:variant.alerts,
            firstLossAlertMs:variant.alerts.find(a=>a.reason==='Face lost after fatigue')?.at_ms ?? null,
            recoveryTo45Ms:recovered ? recovered.at_ms - input.recovery : null}));
    }
}
