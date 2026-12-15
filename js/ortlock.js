// Keep playback, live requests and benchmarks in order.
let tail = Promise.resolve();
export function exclusive(fn) {
    const run = tail.then(fn, fn);
    tail = run.catch(() => { });
    return run;
}
