# Elapsed fatigue replay · November 29, 2026

A five-second scripted eye closure produced the following accepted-alert times measured from closure onset. Each frame rate sampled the same wall-clock signal. A matched negative control used open eyes and two ordinary 200 ms blinks. A false alert means any alert outside the scripted sustained closure, including every alert in the control.

| Processed frames/s | Released first alert | Parked elapsed first alert | Released false alerts (positive / control) | Parked false alerts (positive / control) |
| ---: | ---: | ---: | ---: | ---: |
| 3 | 3.667 s | 2.000 s | 0 / 0 | 0 / 0 |
| 5 | 2.200 s | 1.800 s | 0 / 0 | 0 / 0 |
| 7.4 | 1.486 s | 1.486 s | 0 / 0 | 0 / 0 |

All six negative-control replays completed without an alert. Elapsed scaling reduced the 3-to-7.4 fps latency spread from 2.181 s to 0.514 s. Frame sampling, smoothing and other eligibility conditions still influence latency. This deterministic comparison measures accepted software decisions on one synthetic signal. Device capture delay, physical delivery and population accuracy need separate measurement. The elapsed option remains parked.

## Reproduce

From the repository root with Node 24 and dependencies installed, run:

```sh
node --input-type=module <<'JS'
import { initialScoringState } from './benchmark/released-scoring-oracle.mjs';
import { recordScoringFixture } from './scripts/lib/scoring-replay-fixture.mjs';
import { replayScoring } from './benchmark/replay-scoring.mjs';

for (const fps of [3, 5, 7.4]) {
  for (const positive of [false, true]) {
    const frames = [];
    for (let i = 0; i * 1000 / fps <= 45000; i++) {
      const atMs = Math.round(i * 1000 / fps);
      const blink = [8500, 18500].some(t => atMs >= t && atMs < t + 200);
      const closed = blink || (positive && atMs >= 30000 && atMs < 35000);
      frames.push({ atMs, ear: closed ? 0.09 : 0.30, hasFace: true, nod: false, turned: false });
    }
    const state = initialScoringState({ calibrating: false, calibrated: true, confidence: 100 });
    const { trace } = recordScoringFixture({ frames, state });
    for (const row of replayScoring(trace).variants.filter(v =>
      ['released', 'fatigue-timing-elapsed'].includes(v.name))) {
      if (row.status !== 'available') throw Error(row.reason);
      const target = a => positive && a.at_ms >= 30000 && a.at_ms < 35000;
      const first = row.alerts.find(target);
      console.log(fps, positive, row.name, first ? first.at_ms - 30000 : null,
        row.alerts.filter(a => !target(a)).length);
    }
  }
}
JS
```

Output columns are frame rate, positive/control boolean, variant, milliseconds from closure onset to first accepted alert (null when absent), and false-alert count.
