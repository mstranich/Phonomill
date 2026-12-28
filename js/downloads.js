// Everything the page downloads, handled one way: before the first download of something it says what and how big
// (unless "Download without asking" is set), every download shows its progress on one line, and "On this device"
// lists what's stored, with sizes and Delete. The page supplies the items (main.ts); this module draws them.
import { keepInView } from "./popup.js";
const ASK_KEY = "downloads";
/** Whether to ask before downloading (the default), or just download. */
export const askFirst = () => localStorage.getItem(ASK_KEY) !== "always";
export const setAskFirst = (on) => localStorage.setItem(ASK_KEY, on ? "ask" : "always");
export const fmtBytes = (b) => b <= 0 ? "nothing" : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e5 ? `${Math.round(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`;
const el = (tag, cls = "", text = "") => {
    const e = document.createElement(tag);
    if (cls)
        e.className = cls;
    if (text)
        e.textContent = text;
    return e;
};
const shown = (e) => e.getClientRects().length > 0;
let closeCard = null;
/** Asks whether to download `needs` in a card under `anchor` (or `fallback`, if the anchor is hidden). Resolves true
 * to go ahead: at once if nothing is needed or asking is off. "Always download" also turns asking off. */
export function ask(anchor, fallback, title, body, needs) {
    needs = needs.filter((n) => n.bytes > 0);
    if (!needs.length || !askFirst())
        return Promise.resolve(true);
    closeCard?.();
    const at = shown(anchor) || !fallback ? anchor : fallback;
    const total = needs.reduce((a, n) => a + n.bytes, 0);
    const card = el("div", "ask");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", title);
    const what = el("div", "ask-what");
    for (const n of needs)
        what.append(el("span", "", n.name), el("span", "num", fmtBytes(n.bytes)));
    const go = el("button", "btn primary", `Download ${fmtBytes(total)}`), always = el("button", "btn", "Always download"), no = el("button", "btn quiet", "Cancel");
    for (const b of [go, always, no])
        b.type = "button";
    const acts = el("div", "ask-acts");
    acts.append(go, always, no);
    card.append(el("h3", "", title), el("p", "", body), what, acts, el("p", "ask-note", "It stays on this device until you delete it under On this device."));
    document.body.append(card);
    const place = () => {
        const r = at.getBoundingClientRect(), h = card.offsetHeight;
        const below = r.bottom + 8 + h <= innerHeight || r.top - 8 - h < 0;
        card.style.top = `${below ? r.bottom + 8 : r.top - 8 - h}px`;
        card.style.left = `${r.left}px`;
        keepInView(card);
    };
    place();
    addEventListener("scroll", place, true);
    addEventListener("resize", place);
    go.focus();
    return new Promise((resolve) => {
        const done = (ok) => {
            removeEventListener("scroll", place, true);
            removeEventListener("resize", place);
            removeEventListener("pointerdown", outside, true);
            card.remove();
            closeCard = null;
            if (shown(at))
                at.focus?.();
            resolve(ok);
        };
        const outside = (e) => { if (!card.contains(e.target))
            done(false); };
        closeCard = () => done(false);
        go.onclick = () => done(true);
        always.onclick = () => { setAskFirst(false); done(true); };
        no.onclick = () => done(false);
        card.onkeydown = (e) => { if (e.key === "Escape") {
            e.stopPropagation();
            done(false);
        } };
        addEventListener("pointerdown", outside, true);
    });
}
const jobs = new Set();
let line = null;
const changed = new Set();
/** Calls f when a download finishes (to update totals). */
export const onStoreChange = (f) => changed.add(f);
export const storeChanged = () => { for (const f of changed)
    f(); };
/** Where progress shows: a box holding a text and a bar (see index.html). */
export function progressLine(box, text, bar) { line = { box, text, bar }; draw(); }
function draw() {
    if (!line)
        return;
    const all = [...jobs];
    line.box.hidden = !all.length;
    if (!all.length)
        return;
    const [first] = all, mb = (b) => Math.round(b / 1e6);
    line.text.textContent = `Downloading ${first.label}: ${mb(first.got)}${first.total ? ` of ${mb(first.total)}` : ""} MB` +
        (all.length > 1 ? `, and ${all.length - 1} more` : "");
    const got = all.reduce((a, j) => a + j.got, 0), total = all.reduce((a, j) => a + j.total, 0);
    line.bar.style.width = total ? `${(100 * got) / total}%` : "0";
}
/** A download in progress, shown on the progress line from its first byte until done(). */
export function track(label) {
    const job = { label, got: 0, total: 0 };
    let on = false;
    return {
        progress(got, total) {
            if (!on) {
                if (total && got >= total)
                    return;
                jobs.add(job);
                on = true;
            } // a stored file reports all at once
            job.got = got;
            job.total = total;
            draw();
        },
        done() {
            if (on) {
                jobs.delete(job);
                draw();
                storeChanged();
            }
        },
    };
}
const BLOCK = 4e6; // one square: 4 MB
const FOLD_OVER = 3; // more items than this not stored, in one kind, fold away
/** The "On this device" dialog: what's stored, by kind, as squares and as a list with Delete. */
export class StorePanel {
    groups = [];
    /** kinds whose folded list was opened (kept open across refreshes) */
    unfolded = new Set();
    dlg;
    load;
    constructor(dlg, load) {
        this.dlg = dlg;
        this.load = load;
        dlg.querySelector("[data-keep]").onclick = async () => {
            await navigator.storage?.persist?.().catch(() => false);
            this.render();
        };
        for (const b of dlg.querySelectorAll("[data-ask]"))
            b.onclick = () => { setAskFirst(b.dataset.ask === "ask"); this.render(); };
        const blocks = dlg.querySelector(".blocks"), list = dlg.querySelector(".store-groups");
        const light = (id) => {
            blocks.classList.toggle("hl", !!id);
            for (const b of blocks.children)
                b.classList.toggle("on", b.dataset.of === id);
        };
        list.addEventListener("pointerover", (e) => light(e.target.closest(".store-item")?.dataset.id));
        list.addEventListener("pointerleave", () => light());
        blocks.addEventListener("pointerover", (e) => light(e.target.dataset?.of));
        blocks.addEventListener("pointerleave", () => light());
    }
    async open() {
        this.dlg.showModal();
        await this.refresh();
    }
    async refresh() {
        this.dlg.querySelector(".store-groups").textContent = "Looking…";
        try {
            this.groups = await this.load();
        }
        catch (e) {
            console.error(e);
            this.groups = [];
        }
        await this.render();
    }
    async render() {
        const d = this.dlg, stored = this.groups.flatMap((g) => g.items.filter((i) => i.stored).map((i) => ({ g, i })));
        const used = stored.reduce((a, { i }) => a + i.bytes, 0);
        const blocks = d.querySelector(".blocks");
        blocks.replaceChildren(...stored.flatMap(({ g, i }) => Array.from({ length: Math.max(1, Math.round(i.bytes / BLOCK)) }, () => {
            const b = el("i");
            b.dataset.of = i.id;
            b.style.setProperty("--c", g.color);
            b.title = `${i.name}, ${fmtBytes(i.bytes)}`;
            return b;
        })));
        const legend = d.querySelector(".legend");
        legend.replaceChildren(...this.groups.map((g) => {
            const s = el("span"), sw = el("i");
            sw.style.background = g.color;
            s.append(sw, `${g.name} ${fmtBytes(g.items.filter((i) => i.stored).reduce((a, i) => a + i.bytes, 0))}`);
            return s;
        }), el("span", "", `Each square is ${fmtBytes(BLOCK)}`));
        const kept = await navigator.storage?.persisted?.().catch(() => false);
        d.querySelector(".usage").textContent = `Phonomill keeps ${fmtBytes(used)} on this device.`;
        d.querySelector(".kept").textContent = kept ? "Browser data has persistent storage." : "The browser may clear saved transcripts and names when space runs low.";
        d.querySelector("[data-keep]").hidden = !!kept;
        for (const b of d.querySelectorAll("[data-ask]"))
            b.setAttribute("aria-pressed", String((b.dataset.ask === "ask") === askFirst()));
        const list = d.querySelector(".store-groups");
        list.replaceChildren(...this.groups.map((g) => {
            const box = el("div", "store-group");
            box.append(el("h3", "", g.name));
            // what's stored stays in sight; a long list of what isn't (the translation languages) folds away
            const off = g.items.filter((i) => !i.stored), fold = off.length > FOLD_OVER;
            for (const i of g.items)
                if (!fold || i.stored)
                    box.append(this.row(i));
            if (fold) {
                const more = el("details", "store-more"), sum = el("summary", "", `${off.length} more you can download`);
                sum.append(el("span", "sub", ` ${fmtBytes(Math.min(...off.map((i) => i.bytes)))} to ${fmtBytes(Math.max(...off.map((i) => i.bytes)))} each`));
                more.append(sum, ...off.map((i) => this.row(i)));
                more.open = this.unfolded.has(g.name);
                more.ontoggle = () => { if (more.open)
                    this.unfolded.add(g.name);
                else
                    this.unfolded.delete(g.name); };
                box.append(more);
            }
            if (g.note)
                box.append(el("p", "store-note", g.note));
            return box;
        }));
    }
    row(i) {
        const r = el("div", `store-item${i.stored ? "" : " off"}`), name = el("span"), act = el("span", "act");
        r.dataset.id = i.id;
        name.append(el("span", "nm", i.name));
        if (i.tag && i.stored)
            name.append(el("span", "tag", i.tag));
        if (i.sub)
            name.append(el("span", "sub", i.sub));
        const b = el("button", "btn small", i.stored ? i.verb || "Delete" : "Download");
        b.type = "button";
        const run = i.stored ? i.remove : i.get;
        if (!run)
            b.hidden = true;
        else
            b.onclick = async () => {
                b.disabled = true;
                b.textContent = i.stored ? "Deleting…" : "Downloading…";
                try {
                    await run();
                }
                catch (e) {
                    console.error(e);
                    b.disabled = false;
                    b.textContent = "Try again";
                    r.append(el("span", "sub err", `Couldn't ${i.stored ? "delete it" : "download it"}: ${e instanceof Error ? e.message : e}`));
                    return;
                }
                storeChanged();
                await this.refresh();
            };
        act.append(b);
        r.append(name, el("span", "num", i.stored ? fmtBytes(i.bytes) : `${fmtBytes(i.bytes)} to download`), act);
        return r;
    }
}
