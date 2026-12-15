const perf = performance;
// Main-thread load: a 100 ms timer that fires late was kept waiting by other work on the thread.
const lags = [];
let last = performance.now();
setInterval(() => {
    const now = performance.now();
    lags.push([now, Math.max(0, now - last - 100)]);
    last = now;
    while (lags.length && lags[0][0] < now - 5000)
        lags.shift();
}, 100);
let cpuPressure = null;
try {
    // inside a frame that doesn't allow it (e.g. the Hugging Face Space page) asking would only log a violation
    const policy = document.featurePolicy;
    if ("PressureObserver" in globalThis && policy?.allowsFeature("compute-pressure") !== false) {
        const obs = new globalThis.PressureObserver((recs) => (cpuPressure = recs.at(-1).state));
        obs.observe("cpu").catch(() => { });
    }
}
catch { /* not allowed here */ }
let pageBytes = null, pageMeasuring = false;
async function measurePage() {
    if (pageMeasuring || !globalThis.crossOriginIsolated || !perf.measureUserAgentSpecificMemory)
        return;
    pageMeasuring = true;
    try {
        pageBytes = (await perf.measureUserAgentSpecificMemory()).bytes;
    }
    catch { /* unsupported */ }
    pageMeasuring = false;
}
measurePage();
setInterval(measurePage, 10000);
let storage = null;
async function measureStorage() {
    try {
        storage = await navigator.storage.estimate();
    }
    catch { /* unsupported */ }
}
measureStorage();
setInterval(measureStorage, 10000);
let backend = {modelBusy:0};
export function countModelsWith(get) {
    const poll = () => get().then(u=>backend=u).catch(()=>{});
    poll();
    setInterval(poll,1000);
}
/** A snapshot; null fields are not available in this browser. */
export function snapshot() {
    const nav = navigator;
    const m = backend;
    return {
        gpuBytes: m.gpuBytes,
        gpuPeakBytes: m.gpuPeakBytes,
        pageBytes, // JS + WebAssembly, Chromium only (needs cross-origin isolation)
        jsHeapBytes: perf.memory?.usedJSHeapSize ?? null,
        rss: m.rss,
        mainThreadBusy: Math.min(1, lags.reduce((a, [, l]) => a + l, 0) / 5000),
        modelBusy: m.modelBusy,
        cpuPressure,
        cores: navigator.hardwareConcurrency || null,
        deviceMemoryGB: nav.deviceMemory ?? null,
        storageUsed: storage?.usage ?? null,
        storageQuota: storage?.quota ?? null,
    };
}
