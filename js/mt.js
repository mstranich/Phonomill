import {api,install} from "./modelstore.js";
export const REGISTRY="/assets/translations.json", RUNTIME_WASM="/rt", RUNTIME_HASH="rt", RUNTIME_BYTES=5174294;
export function pickEntry(reg, from, to) {
    const list = (reg.models[`${from}-${to}`] || []).filter((x) => typeof x === "object");
    return list.find((m) => m.releaseStatus?.startsWith("Release")) || list[0] || null;
}
/** What one direction downloads. */
export const entryBytes = (e) => Object.values(e.files).reduce((a, f) => a + (f.size ?? f.uncompressedSize ?? 0), 0);
/** Where a model file is and the key it's stored under on this device. */
export const fileUrl = (reg, f) => `${reg.baseUrl}/${f.path}`;
export const fileKey = (f) => f.uncompressedHash || f.path.replace(/\W/g, "").slice(-16);
/** The directory holding one direction's files (all of them under it), for counting and deleting what's stored. */
export const directionDir = (reg, from, to) => `${reg.baseUrl}/models/${from}-${to}/`;

export async function loadRegistry() {
    const catalog = await (await fetch(REGISTRY)).json();
    catalog.baseUrl = location.origin;
    return catalog;
}
export class Translator {
    async catalog() {
        return (this.registry ??= await loadRegistry());
    }
    /** The model for one direction (one of the two languages is English). */
    async entry(from, to) {
        return pickEntry(await this.catalog(), from, to);
    }
    /** The directions a translation from `from` to `to` needs: one, or two through English. */
    route(from, to) {
        return from === "en" || to === "en" ? [[from, to]] : [[from, "en"], ["en", to]];
    }
    /** What translating from→to needs, or null if there's no model for part of it. */
    async plan(from, to) {
        const out = [];
        for (const [a, z] of this.route(from, to)) {
            const e = await this.entry(a, z);
            if (!e)
                return null;
            out.push({ from: a, to: z, architecture: e.architecture, bytes: e.files.model?.uncompressedSize || 0 });
        }
        return out;
    }

    async prepare(from,to,progress) {
        const ids = ["rt",...this.route(from,to).map(pair=>pair.join("-"))];
        const all = await api("models");
        const missing = ids.filter(k=>all[k].have<all[k].size);
        const total = missing.reduce((n,k)=>n+all[k].size,0);
        let done = 0;
        for (const id of missing) {
            await install(id,got=>progress?.(done+got,total));
            done += all[id].size;
        }
    }
    translate(texts,from,to) { return api("translate",{texts,from,to}); }
}
