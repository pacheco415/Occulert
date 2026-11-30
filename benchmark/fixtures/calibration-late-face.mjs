// Synthetic normalized eye aspect ratios. One short eye closure is followed
// by open-eye observations. Absence is explicit, never encoded as EAR zero.
export function lateFaceFrames(count) {
    const frames = [0, 1600, 3200, 3900].map(atMs => ({atMs, hasFace: false}));
    for (let index = 0; index < count; index++) {
        frames.push({atMs: 4000 + index * 250, hasFace: true, ear: index === 0 ? .17 : .30});
    }
    frames.push({atMs: 7200, hasFace: false}, {atMs: 7400, hasFace: false});
    return frames.map(frame => ({ear: 0, turned: false, ...frame}));
}
