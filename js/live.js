// The browser owns capture, playback and metering. Python owns turn detection and recognition.
import { SAMPLE_RATE } from "./features.js";
const FRAME = 480;
const WORKLET = `
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(2048); this.n = 0; }
  process(inputs) {
    const input = inputs[0];
    if (input && input.length) {
      const len = input[0].length;
      for (let i = 0; i < len; i++) {
        let s = 0;
        for (let c = 0; c < input.length; c++) s += input[c][i];
        this.buf[this.n++] = s / input.length;
        if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice()); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor("capture", Capture);
`;
/** Stateful box-filter resampler from the device rate to 16 kHz. */
function makeResampler(fromRate) {
    const r = fromRate / SAMPLE_RATE;
    let rest = new Float32Array(0);
    return (input) => {
        const x = new Float32Array(rest.length + input.length);
        x.set(rest);
        x.set(input, rest.length);
        const n = Math.floor(x.length / r);
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            const a = Math.floor(i * r), b = Math.max(a + 1, Math.floor((i + 1) * r));
            let s = 0;
            for (let j = a; j < b; j++)
                s += x[j];
            out[i] = s / (b - a);
        }
        rest = x.slice(Math.floor(n * r));
        return out;
    };
}
const concat = (parts) => {
    const out = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
    let o = 0;
    for (const p of parts) {
        out.set(p, o);
        o += p.length;
    }
    return out;
};
const rms = (x, a = 0, b = x.length) => {
    let s = 0;
    for (let i = a; i < b; i++)
        s += x[i] * x[i];
    return Math.sqrt(s / Math.max(1, b - a));
};
export class LiveSession {
    constructor(asr, {language=null, mode="verbatim", onUpdate, onFrame}) {
        this.asr = asr;
        this.options = {language, mode, input:"live", timestamps:true};
        this.onUpdate = onUpdate;
        this.onFrame = onFrame;
        this.finals = [];
        this.recording = [];
        this.total = this.metered = 0;
        this.carry = new Float32Array(0);
    }
    connect(onEnded) {
        const ws = this.socket = this.asr.connect(this.options);
        this.closed = new Promise(resolve => {
            ws.onclose = () => {
                resolve();
                if (!this.done) this.error ??= "Speech server disconnected";
                if (this.running) onEnded?.();
            };
        });
        return new Promise((resolve,reject) => {
            ws.addEventListener("close", () => reject(Error(this.error || "Speech server disconnected")));
            ws.onmessage = event => {
                const msg = JSON.parse(event.data);
                if (msg.type === "ready") return resolve();
                if (msg.type === "error") { this.error = msg.message; return; }
                if (msg.type === "done") { this.done = true; return; }
                if (msg.type === "final") {
                    if (msg.text) this.finals.push(msg);
                    this.pending = null;
                } else if (msg.type === "partial") {
                    this.partialGapS = msg.end - (this.pending?.end ?? msg.start);
                    this.pending = msg;
                } else return;
                this.onUpdate({finals:this.finals, tentative:this.pending?.text || "",
                    pending:this.pending ? [this.pending] : [], latencyMs:msg.latencyMs});
            };
        });
    }
    /**
     * Must be called synchronously from a user gesture (iOS keeps late AudioContexts suspended).
     * tab: listen to another browser tab instead of the microphone (Chrome and Edge on desktop: the share dialog
     * offers "Also share tab audio"); onEnded is called if the user stops sharing. deviceId: which microphone
     * (the default if absent or no longer there).
     */
    async start({ tab = false, onEnded, deviceId = null } = {}) {
        this.ctx = new AudioContext();
        this.ctx.resume();
        if (tab) {
            const opts = {
                video: true, // required by the API; dropped below
                audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
                selfBrowserSurface: "exclude", systemAudio: "include", surfaceSwitching: "include",
            };
            this.stream = await navigator.mediaDevices.getDisplayMedia(opts);
            const track = this.stream.getAudioTracks()[0];
            if (!track) {
                this.stream.getTracks().forEach((t) => t.stop());
                throw new Error("no sound was shared. Pick a tab and turn on sharing its audio; a window's sound can't be shared");
            }
            this.stream.getVideoTracks().forEach((t) => t.stop());
            track.onended = () => onEnded?.();
        }
        else {
            const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
            try {
                this.stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { ...audio, deviceId: { exact: deviceId } } : audio });
            }
            catch (e) {
                const name = e.name; // a DOMException (or Safari's OverconstrainedError)
                if (!deviceId || (name !== "OverconstrainedError" && name !== "NotFoundError"))
                    throw e;
                this.stream = await navigator.mediaDevices.getUserMedia({ audio }); // that microphone is gone: the default
            }
        }
        const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
        await this.ctx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        try {
            await this.connect(onEnded);
        } catch (error) {
            this.stream.getTracks().forEach(t => t.stop());
            this.ctx.close();
            throw error;
        }
        const src = this.ctx.createMediaStreamSource(this.stream);
        this.node = new AudioWorkletNode(this.ctx, "capture");
        const resample = makeResampler(this.ctx.sampleRate);
        this.node.port.onmessage = (e) => this.ingest(resample(e.data));
        src.connect(this.node);
        this.node.connect(this.ctx.destination); // outputs silence; keeps the graph running
        this.running = true;
        // iOS can suspend/interrupt the context when the mic session starts; keep nudging it back
        const nudge = () => this.running && this.ctx.state !== "running" && this.ctx.resume().catch(() => { }); // ctx: set above
        this.ctx.onstatechange = nudge;
        nudge();
    }
    /** Feed a 16 kHz clip instead of the microphone, playing it as it goes, at `rate` times real time. The audio
     * fed follows what is heard: the player's position while it plays, a clock if the browser blocks playback. */
    async startFromAudio(clip, { onEnded, rate = 1 } = {}) {
        await this.connect(onEnded);
        this.running = true;
        this.rate = rate;
        const player = (this.player = new Audio(URL.createObjectURL(wavBlob(clip))));
        player.preservesPitch = true;
        player.playbackRate = rate;
        player.play().catch(() => { });
        let fed = 0, clock = 0, last = performance.now();
        this.feed = setInterval(() => {
            const now = performance.now();
            clock += ((now - last) / 1000) * this.rate;
            last = now; // rate: set above
            const playing = !player.paused && player.currentTime > 0;
            if (playing)
                clock = player.currentTime;
            const due = Math.min(clip.length, Math.floor((player.ended ? Infinity : clock) * SAMPLE_RATE));
            if (due > fed) {
                this.ingest(clip.slice(fed, due));
                fed = due;
            }
            if (fed >= clip.length) {
                clearInterval(this.feed);
                onEnded?.();
            }
        }, 50);
    }
    /** Media only: play faster or slower from now on. */
    setRate(rate) {
        this.rate = rate;
        if (this.player)
            this.player.playbackRate = rate;
    }
    /** Snapshot for a status line: what the session has heard and done so far. */
    debug() {
        return {
            heard: this.total / SAMPLE_RATE,
            inSpeech: !!this.pending,
            partialGapS:this.partialGapS,
            finals:this.finals.length,
        };
    }
    ingest(pcm) {
        if (!this.running || this.socket.readyState !== WebSocket.OPEN) return;
        if (this.socket.bufferedAmount > 4 * 1024 * 1024) {
            this.error = "The server could not keep up with recording.";
            this.socket.close();
            return;
        }
        this.recording.push(pcm);
        this.total += pcm.length;
        for (let i = 0; i < pcm.length; i += SAMPLE_RATE)
            this.socket.send(pcm.subarray(i, i + SAMPLE_RATE));
        const data = concat([this.carry, pcm]);
        let i = 0;
        for (; i + FRAME <= data.length; i += FRAME) {
            const energy = rms(data, i, i + FRAME);
            this.onFrame?.(this.metered / SAMPLE_RATE, energy);
            this.metered += FRAME;
        }
        this.carry = data.slice(i);
    }
    /** The recorded audio between two times (s), e.g. to take a voice print of a committed sentence. */
    audioRange(t0, t1) {
        const a = Math.max(0, Math.floor(t0 * SAMPLE_RATE)), b = Math.floor(t1 * SAMPLE_RATE), out = new Float32Array(Math.max(0, b - a));
        let pos = 0;
        for (const c of this.recording) {
            const lo = Math.max(a, pos), hi = Math.min(b, pos + c.length);
            if (hi > lo)
                out.set(c.subarray(lo - pos, hi - pos), lo - a);
            pos += c.length;
            if (pos >= b)
                break;
        }
        return out;
    }
    /** Stop capturing, flush the open utterance; resolves with { finals, audio } when done. */
    async stop() {
        this.running = false;
        clearInterval(this.feed);
        this.player?.pause();
        this.node?.disconnect();
        this.stream?.getTracks().forEach((t) => t.stop());
        this.ctx?.close();
        if (this.socket.readyState === WebSocket.OPEN)
            this.socket.send(JSON.stringify({type:"end"}));
        await this.closed;
        return {finals:this.finals, audio:concat(this.recording), error:this.error};
    }
}
/** 16-bit PCM WAV for playback/download of the live recording. */
export function wavBlob(audio) {
    const buf = new ArrayBuffer(44 + audio.length * 2);
    const v = new DataView(buf);
    const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, "RIFF");
    v.setUint32(4, 36 + audio.length * 2, true);
    w(8, "WAVE");
    w(12, "fmt ");
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, SAMPLE_RATE, true);
    v.setUint32(28, SAMPLE_RATE * 2, true);
    v.setUint16(32, 2, true);
    v.setUint16(34, 16, true);
    w(36, "data");
    v.setUint32(40, audio.length * 2, true);
    for (let i = 0; i < audio.length; i++)
        v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, audio[i])) * 0x7fff, true);
    return new Blob([buf], { type: "audio/wav" });
}
