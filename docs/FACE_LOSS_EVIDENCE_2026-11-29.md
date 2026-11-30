# Face loss after elevated fatigue · November 29, 2026

Run `node benchmark/face-loss-evidence.mjs` with Node 24 and installed dependencies. The runner records synthetic observations through the browser scoring adapters and replays the same observations with the released configuration and `?noface-escalation=1`. Times are scoring decisions, in seconds. Audio delivery, driver response and real-world accuracy were not measured.

| Trace | Released accepted alerts | Parked accepted alerts | Extra | Time after face returns to reach confidence 45 |
| --- | --- | --- | ---: | ---: |
| Existing 25 s head turn | Distraction at 6.6, fatigue at 18.6 | Same | 0 | No face-loss interval |
| Existing 7 fps mixed trace | 8 fatigue alerts, first at 11.571 | Same | 0 | 1.143 s |
| Eyes closing for 1 s, then 16 s out of view | None | Face lost after fatigue, on the first missing frame | +1 | 0.8 s |
| Eyes closing for 1.2 s, then 16 s out of view | Fatigue 0.1 s before loss | Same | 0 | 0.8 s |
| Mirror glance, 0.6 s out of view | None | None | 0 | 0.1 s |
| Mount bump, 9 s out of view | None | None | 0 | 0.8 s |

The new fixtures use 100 ms frames, with loss beginning at 17 s, followed by four seconds of open-eye recovery. The shorter closure produced one extra parked alert with **0 ms latency** from loss onset. The longer closure had already alerted and the shared cooldown suppressed another alert. Neither benign fixture generated an additional scoring alert. These scripted cases do not establish a false-positive rate for drivers.

The ordinary tracking cue runs separately. The released browser checks for at least 5 s of continuous tracking loss and a 30 s warning cooldown. It can warn again during sustained loss. The replay counts above exclude that tone and voice cue. Fatigue eligibility after recovery also depends on score and cooldown in addition to confidence.

## Proposed parked experiment

After a qualifying loss episode begins, retain the last valid elevated observation (fatigue at least 35). While that same loss continues, try a tracking reminder at 10 s intervals, measured from loss onset. Suppress a reminder if another cue has sounded within that interval. End the schedule immediately on restored tracking, session stop or replacement. Never infer increased fatigue from missing frames alone. Compare cue counts against the released tracking reminder on longer mount obstructions and repeated glances before considering release. The cadence is a proposal only.
