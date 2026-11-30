# Late first face calibration replay · November 29, 2026

The first face arrives at 4,000 ms with an eye aspect ratio (EAR) of 0.17. Subsequent face frames arrive every 250 ms with EAR 0.30. Two missing-face observations at 7,200 and 7,400 ms close the parked measurement window. The replay uses the actual six-frame EAR smoothing and medium sensitivity.

| Observed face frames | Released accepted frames | Released closed threshold | Parked accepted frames | Parked closed threshold |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 0 | 0.180 default | 0 | 0.180 default |
| 1 | 1 | 0.120 personalized | 1 | 0.180 default |
| 11 | 1 | 0.120 personalized | 11 | 0.180 default |
| 12 | 1 | 0.120 personalized | 12 | 0.188 personalized |

With no face the parked session waits for its first observation. Stopping it reports Default. Once the window has started, the next observation at or beyond its deadline finalizes it even if the face has disappeared. A face arriving strictly after the deadline cannot supply a missing sample. All eight runs issued zero fatigue alerts. These synthetic setup sequences measure calibration handling. They supply no real-world alert accuracy estimate.

Reproduce with `npm run test:scoring-replay`. The late-first-face case in `scripts/test-scoring-replay.mjs` compares both replay variants against the compiled live adapters using `benchmark/fixtures/calibration-late-face.mjs`. The released one-sample rule is preserved. The stopped report gives the observed frame count when personalized.
