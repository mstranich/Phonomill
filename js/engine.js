import {api,install,modelDownload} from "./modelstore.js";
import {Transcriber} from "./asr.js";
import {exclusive} from "./ortlock.js";

export async function openModels() {
    return {host:{usage:()=>api("usage")},where:"backend"};
}

export class Speech extends Transcriber {
    static async load(m,o) {
        if (await modelDownload(o.model)) await install(o.model,o.onProgress);
        const engine = new Speech();
        engine.where = m.where;
        engine.options = {model:o.model,gpu:o.device!=="cpu",half:o.encoder!=="fp32",decoderGpu:o.decoderDevice==="cuda"};
        engine.info = await api("load",engine.options);
        return engine;
    }
    connect(options) {
        const url = new URL("/v1/audio/transcriptions", location.href);
        url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
        const ws = new WebSocket(url);
        ws.onopen = () => ws.send(JSON.stringify({type:"start", ...this.options, ...options}));
        return ws;
    }
    transcribeChunk(audio,{language=null,mode="verbatim",timestamps=false,onToken}={}) {
        return exclusive(()=>new Promise((resolve,reject)=>{
            const ws = this.connect({input:"chunk", language, mode, timestamps, partial:!!onToken});
            ws.onmessage = event => {
                const msg = JSON.parse(event.data);
                if (msg.type === "ready") ws.send(audio);
                if (msg.type === "partial") onToken?.(msg.text);
                if (msg.type === "error") reject(Error(msg.message));
                if (msg.type === "final") resolve(msg);
            };
            ws.onclose = ()=>reject(Error("Speech server disconnected"));
        }));
    }
    useOrtDecoder(on) {
        this.options.decoderGpu = on;
    }
}

export class Voice {
    static async load() { return new Voice(); }
    async embed(audio) {
        const result = await api("voice",audio);
        this.lastRunMs = result.ms;
        return Float32Array.from(result.print);
    }
}
