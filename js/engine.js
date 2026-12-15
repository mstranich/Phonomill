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
    transcribeChunk(audio,{language=null,mode="verbatim",timestamps=false,onToken}={}) {
        return exclusive(()=>new Promise((resolve,reject)=>{
            const url = new URL("/api/speech",location.href);
            url.protocol = location.protocol==="https:" ? "wss:" : "ws:";
            const ws = new WebSocket(url);
            ws.onopen = ()=>{
                ws.send(JSON.stringify({...this.options,language,mode,timestamps,partial:!!onToken}));
                ws.send(audio);
            };
            ws.onmessage = event=>{
                const message = JSON.parse(event.data);
                if (message.error) reject(Error(message.error));
                else if (message.result) resolve(message.result);
                else onToken?.(message.partial);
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
