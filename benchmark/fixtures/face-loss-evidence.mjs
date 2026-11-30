// Signal fixtures only. Milliseconds are relative to a stationary test clock.
export function faceLossTrace(kind) {
    const lossStart = 17000, duration = kind === 'glance' ? 600 : kind === 'bump' ? 9000 : 16000;
    const frames = [];
    for (let atMs = 0; atMs <= lossStart + duration + 4000; atMs += 100) {
        const hasFace = atMs < lossStart || atMs >= lossStart + duration;
        const closureMs = kind === 'closure' ? 1000 : kind === 'recent-alert' ? 1200 : 0;
        const closing = closureMs > 0 && atMs >= lossStart - closureMs && atMs < lossStart;
        frames.push({atMs, hasFace, ear: closing ? .09 : .30,
            turned: kind === 'glance' && atMs >= lossStart - 400 && atMs < lossStart, nod: false});
    }
    return {frames, lossStart, recovery: lossStart + duration};
}
