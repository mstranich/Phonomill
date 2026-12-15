// In-page benchmark: a bundled 25 s clip through the loaded model, optionally also with ONNX Runtime's decoder.
// Each configuration gets one warm-up run (shader compilation) and then the median of `runs` timed runs.
const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
export async function deviceInfo(asr) {
    const { info } = asr;
    const parts = [info.device.toUpperCase(), info.encoderFile, "local Python backend"];
    parts.push(navigator.userAgent.replace(/^Mozilla\/5\.0 /, ""));
    return parts.join(" · ");
}
/** @param audio 16 kHz mono */
export async function runBenchmark(asr, audio, { compareOrt = false, runs = 3, onStatus } = {}) {
    const seconds = audio.length / 16000;
    const configs = [asr.info.decoderDevice];
    if (compareOrt && asr.info.device==="cuda") configs.push(configs[0]==="CPU"?"CUDA":"CPU");
    const results = [];
    try {
        for (const device of configs) {
            const c = {name:"ONNX Runtime decoder ("+device+")"};
            asr.useOrtDecoder(device==="CUDA");
            const times = [];
            let text = "";
            for (let i = 0; i <= runs; i++) {
                onStatus?.(`${c.name}: ${i === 0 ? "warm-up" : `run ${i} of ${runs}`}…`);
                const r = await asr.transcribeChunk(audio, { language: "en", mode: "verbatim", timestamps: true });
                if (i > 0)
                    times.push(r.timing);
                text = r.text;
            }
            const m = (k) => median(times.map((t) => t[k] || 0));
            const total = median(times.map((t) => t.features + t.encoder + t.decoder + (t.align || 0)));
            results.push({
                name: c.name, features: m("features"), encoder: m("encoder"), decoder: m("decoder"), tokens: m("tokens"),
                msPerToken: m("decoder") / Math.max(1, m("tokens")), align: m("align"), total, realtime: seconds / (total / 1000), text,
            });
        }
    }
    finally {
        asr.useOrtDecoder(asr.info.decoderDevice==="CUDA");
    }
    return results;
}
export function formatResults(results, info, seconds) {
    const ms = (x) => `${Math.round(x)} ms`;
    const lines = [`${seconds.toFixed(1)} s clip · ${info}`];
    for (const r of results)
        lines.push(`${r.name}: total ${ms(r.total)} (${r.realtime.toFixed(1)}x real time) · features ${ms(r.features)} · ` +
            `encoder ${ms(r.encoder)} · decoder ${ms(r.decoder)} for ${r.tokens} tokens (${r.msPerToken.toFixed(1)} ms/token) · timestamps ${ms(r.align)}`);
    return lines.join("\n");
}
