import {readFileSync} from 'node:fs';
const registry = JSON.parse(readFileSync('assets/translations.json','utf8'));
import {gunzipSync} from 'node:zlib';
/** The runtime's int8 matrix products: Firefox can supply fast native ones; elsewhere the ones built into the wasm. */
const GEMM = {
    int8_prepare_a: "int8PrepareAFallback", int8_prepare_b: "int8PrepareBFallback",
    int8_prepare_b_from_transposed: "int8PrepareBFromTransposedFallback",
    int8_prepare_b_from_quantized_transposed: "int8PrepareBFromQuantizedTransposedFallback",
    int8_prepare_bias: "int8PrepareBiasFallback", int8_multiply_and_add_bias: "int8MultiplyAndAddBiasFallback",
    int8_select_columns_of_b: "int8SelectColumnsOfBFallback",
};
/** Marian's options, as Firefox and the npm package set them (greedy decoding, int8 matrix products). */
const CONFIG = `
beam-size: 1
normalize: 1.0
word-penalty: 0
cpu-threads: 0
gemm-precision: int8shiftAlphaAll
skip-cost: true
alignment: soft
quiet: true
quiet-translation: true
max-length-break: 128
mini-batch-words: 1024
workspace: 128
max-length-factor: 2.0
`;
/** The model for one direction in the registry: the released one where there's a choice. */
export function pickEntry(reg, from, to) {
    const list = (reg.models[`${from}-${to}`] || []).filter((x) => typeof x === "object");
    return list.find((m) => m.releaseStatus?.startsWith("Release")) || list[0] || null;
}
export class Translator {
    b = null;
    service = null;
    models = new Map();
    /** The directions a translation from `from` to `to` needs: one, or two through English. */
    route(from, to) {
        return from === "en" || to === "en" ? [[from, to]] : [[from, "en"], ["en", to]];
    }
    async runtime() {
        if (this.b)
            return this.b;
        const buf = readFileSync('models/rt/runtime.wasm');
        const glue = readFileSync('vendor/bergamot/bergamot-translator.js','utf8');
        const mod = await WebAssembly.compile(buf);
        this.b = await new Promise((resolve, reject) => {
            const Module = {
                print: () => { }, printErr: (s) => console.error("bergamot:", s),
                onAbort: (e) => reject(new Error(`the translation runtime stopped: ${e}`)),
                instantiateWasm(info, accept) {
                    const gemm = Object.fromEntries(Object.entries(GEMM).map(([k, name]) => [k, (...a) => Module.asm[name](...a)]));
                    WebAssembly.instantiate(mod, { ...info, wasm_gemm: gemm }).then(accept, reject);
                    return {};
                },
                onRuntimeInitialized: () => queueMicrotask(() => resolve(Module)),
            };
            // the JavaScript half is a classic script that fills in a global Module
            new Function("Module","process","self","importScripts",glue)(Module,undefined,{location:{href:"file:///"}},()=>{});
        });
        this.service = new this.b.BlockingService({ cacheSize: 0 });
        return this.b;
    }
    model(from, to) {
        const key = `${from}-${to}`;
        let m = this.models.get(key);
        if (!m) {
            m = this.loadModel(from, to);
            m.catch(() => this.models.delete(key));
            this.models.set(key, m);
        }
        return m;
    }
    async loadModel(from, to) {
        const e = pickEntry(registry, from, to);
        if (!e) throw new Error(`No translation model from ${from} to ${to}`);
        const b = await this.runtime();
        const roles = Object.keys(e.files);
        const bufs = roles.map(r => gunzipSync(readFileSync(`models/${from}-${to}/${e.files[r].path}`)));
        const mem = (r, align) => {
            const i = roles.indexOf(r);
            if (i < 0)
                return null;
            const m = new b.AlignedMemory(bufs[i].byteLength, align);
            m.getByteArrayView().set(bufs[i]);
            return m;
        };
        const vocabs = new b.AlignedMemoryList();
        for (const v of (e.files.vocab ? ["vocab"] : ["srcVocab", "trgVocab"]))
            vocabs.push_back(mem(v, 64));
        return new b.TranslationModel(CONFIG, mem("model", 256), mem("lexicalShortlist", 64), vocabs, null);
    }
    /** Translates each text (a sentence or a few). Blocks this thread while it works, so run it in a worker. */
    async translate(texts, from, to) {
        if (from === to)
            return { texts, ms: 0 };
        const ms = await Promise.all(this.route(from, to).map(([a, z]) => this.model(a, z)));
        const b = this.b, keep = [];
        const msgs = new b.VectorString(), opts = new b.VectorResponseOptions();
        texts.forEach((t, i) => { if (t.trim()) {
            msgs.push_back(t);
            opts.push_back({ qualityScores: false, alignment: false, html: false });
            keep.push(i);
        } });
        const t0 = performance.now(), out = texts.map(() => "");
        try {
            if (!keep.length)
                return { texts: out, ms: 0 };
            const res = ms.length === 1 ? this.service.translate(ms[0], msgs, opts) : this.service.translateViaPivoting(ms[0], ms[1], msgs, opts);
            keep.forEach((i, k) => { out[i] = res.get(k).getTranslatedText(); });
            res.delete();
            return { texts: out, ms: performance.now() - t0 };
        }
        finally {
            msgs.delete();
            opts.delete();
        }
    }
}
