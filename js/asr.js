// Playback-aware scheduling stays beside the player. Python handles each chunk.
import { SAMPLE_RATE } from "./features.js";
import { guardedChunk } from "./guard.js";
const CHUNK_S = 35, OVERLAP_S = 5, ENERGY_WIN = 1600;
/** Split long audio at the quietest 0.1 s window in the last 5 s of each 35 s chunk (as transformers does). */
export function splitAudio(audio) {
    const size = CHUNK_S * SAMPLE_RATE, ctx = OVERLAP_S * SAMPLE_RATE;
    if (audio.length <= (CHUNK_S - OVERLAP_S) * SAMPLE_RATE)
        return [{ start: 0, audio }];
    const chunks = [];
    let idx = 0;
    while (idx < audio.length) {
        if (idx + size >= audio.length) {
            chunks.push([idx, audio.length]);
            break;
        }
        const s = Math.max(idx, idx + size - ctx), e = Math.min(idx + size, audio.length);
        let split = Math.floor((s + e) / 2);
        if (e - s > ENERGY_WIN) {
            let best = Infinity;
            for (let i = s; i < e - ENERGY_WIN; i += ENERGY_WIN) {
                let en = 0;
                for (let j = i; j < i + ENERGY_WIN; j++)
                    en += audio[j] * audio[j];
                if (en < best) {
                    best = en;
                    split = i;
                }
            }
        }
        split = Math.max(idx + 1, Math.min(split, audio.length));
        chunks.push([idx, split]);
        idx = split;
    }
    return chunks.map(([a, b]) => ({ start: a, audio: audio.subarray(a, b) }));
}
export class Transcriber {
    /** Transcribe audio of any length. Returns segments with start/end seconds. */
    async transcribe(audio, { language = null, mode = "verbatim", onSegment, onToken, priority, timestamps = true, have = [] } = {}) {
        const segments = [], left = splitAudio(audio);
        // chunks split the same way as before (the same audio, decoded the same way) are done already
        for (const h of [...have].sort((a, b) => a.start - b.start)) {
            const i = left.findIndex((c) => Math.abs(c.start / SAMPLE_RATE - h.start) < 1e-3 && Math.abs(c.start / SAMPLE_RATE + c.audio.length / SAMPLE_RATE - h.end) < 1e-3);
            if (i < 0)
                continue;
            left.splice(i, 1);
            segments.push({ ...h, timing: { features: 0, encoder: 0, decoder: 0, tokens: 0 } });
        }
        const endOf = (c) => (c.start + c.audio.length) / SAMPLE_RATE;
        let waitFor = undefined;
        while (left.length) {
            const t = (await priority?.()) ?? 0, after = left.findIndex((c) => endOf(c) > t);
            const [chunk] = left.splice(after >= 0 ? after : left.length - 1, 1); // left stays in time order
            const start = chunk.start / SAMPLE_RATE;
            const end = start + chunk.audio.length / SAMPLE_RATE;
            const [chars, secs] = segments.reduce(([c, d], x) => [c + x.text.length, d + x.end - x.start], [0, 0]);
            const rate = secs > 5 && chars ? chars / secs : 14; // characters a second
            const r = await guardedChunk((a, o) => this.transcribeChunk(a, o), chunk.audio, {
                // the partial text has no timings yet: give it the span it likely covers at the pace heard so far, so
                // it doesn't spread over the whole chunk and then shrink back as tokens arrive
                language, mode, timestamps, onToken: (text) => onToken?.(segments, { start, end: Math.min(end, start + text.length / rate), text }),
            });
            const seg = { start, end, text: r.text, timing: r.timing, ...(r.language ? { language: r.language } : {}) };
            if (r.words)
                seg.words = r.words.map((w) => ({ ...w, start: w.start + start, end: w.end + start }));
            const at = segments.findIndex((x) => x.start > start);
            segments.splice(at < 0 ? segments.length : at, 0, seg);
            await waitFor; // the previous chunk's follow-up work (it ran alongside this chunk)
            waitFor = onSegment?.(seg, segments);
        }
        await waitFor;
        return segments;
    }
}
