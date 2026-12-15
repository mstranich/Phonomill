// Who's who as a board of people (docs/mockups/board.html): which column each speaker of a recording sits in, and
// whether it's there for sure or only sounds like them. Worked out afresh from Speakers on every change, so every
// decision (naming, putting under, rejecting) is an edge, and the columns are the groups those edges make.
//
// A column is one person:
//   - someone decided here (named by the user, or known from the start): keyed by their speaker id;
//   - a saved voice that someone here sounds like, or was recognised as (not confirmed yet): keyed by the name;
//   - not known yet: a speaker of their own, with the unnamed speakers that sound like them.
// A card is a speaker with words. It's "in" a column when the user put it there (under that person, or it is them);
// a "guess" when it's only recognised or suggested.
/** The board: known people first (most talk first, saved voices after), then everyone not known yet. */
export function place(sp, talk) {
    const cl = sp.clusters;
    const live = (i) => cl[i] && cl[i].merged == null;
    const ids = cl.flatMap((_, i) => (live(i) && (talk.get(i) || 0) > 0 ? [i] : []));
    const by = (a, b) => (talk.get(b) || 0) - (talk.get(a) || 0);
    const decided = (i) => { const c = cl[i]; return !!c && c.under == null && ((!!c.name && !c.auto) || !!c.seeded); };
    const cols = new Map();
    let hues = 0;
    const col = (key, head, name, known, why) => {
        let c = cols.get(key);
        if (!c) {
            const named = head == null && name ? cl.findIndex((o) => o.merged == null && o.name === name) : -1;
            const hue = head != null ? sp.personOf(head) % 6 : named >= 0 ? sp.personOf(named) % 6 : (6 - 1 - hues++ % 6);
            cols.set(key, (c = { key, head, name, known, why, hue, cards: [], talk: 0 }));
        }
        return c;
    };
    const add = (c, card) => { c.cards.push(card); if (!card.guess)
        c.talk += talk.get(card.id) || 0; };
    const sugName = (s) => (s ? (s.id != null ? sp.nameOf(s.id) : s.name) : undefined);
    // the people: decided here, then the speakers under someone
    const heads = [...new Set(ids.map((i) => sp.personOf(i)))].filter((p) => live(p));
    for (const p of heads.filter(decided).sort(by))
        col(`c${p}`, p, cl[p].name, true, cl[p].seeded ? "known from the start" : "named");
    /** Where speaker `t` (a person) is on the board, if they have a column yet. */
    const where = (t) => {
        t = sp.personOf(t);
        const c = cl[t];
        if (decided(t))
            return cols.get(`c${t}`);
        if (c?.auto && c.name && c.under == null)
            return col(`v:${c.name}`, null, c.name, true, "saved voice");
        return cols.get(`c${t}`);
    };
    const guessCard = (i, to, g) => ({
        id: i, guess: true, to, sim: g?.top.sim, next: g?.next ? Math.max(0, g.next.sim) : 0, nextName: sugName(g?.next), clear: !!g?.clear,
    });
    // speakers recognised from a saved voice, not confirmed: guesses in that voice's column
    for (const i of ids.filter((i) => cl[i].auto && cl[i].name && cl[i].under == null).sort(by)) {
        const g = sp.bestGuess(i), name = cl[i].name;
        const sim = sp.likeness(i) ?? g?.top.sim ?? 0;
        const other = g && sugName(g.top) !== name ? g.top : g?.next && sugName(g.next) !== name ? g.next : null;
        const next = other ? Math.max(0, other.sim) : 0;
        add(col(`v:${name}`, null, name, true, "saved voice"), { id: i, guess: true, to: { name }, sim, next, nextName: sugName(other), clear: sim - next >= 0.15 });
    }
    // the people themselves, and whoever is under them
    for (const i of ids.filter((i) => decided(i)).sort(by))
        add(cols.get(`c${i}`), { id: i, guess: false });
    // everyone else, most talk first: a guess where their best guess has a column already, else a column of their own
    const rest = ids.filter((i) => cl[i].under == null && !decided(i) && !(cl[i].auto && cl[i].name)).sort(by);
    for (const i of rest) {
        const c = cl[i], g = c.alone ? null : sp.bestGuess(i);
        if (g) {
            if (g.top.id == null) {
                add(col(`v:${g.top.name}`, null, g.top.name, true, "saved voice"), guessCard(i, { name: g.top.name }, g));
                continue;
            }
            const there = where(g.top.id);
            if (there) {
                add(there, guessCard(i, there.head != null ? { id: there.head } : { name: there.name }, g));
                continue;
            }
        }
        add(col(`c${i}`, i, null, false, ""), { id: i, guess: false });
    }
    // speakers under someone: with their person (unless that's a stub with no words: then where its name is)
    for (const i of ids.filter((i) => cl[i].under != null).sort(by)) {
        const p = sp.personOf(i), there = where(p) ?? col(`c${p}`, p, cl[p].name || null, decided(p), "");
        add(there, cl[i].auto ? { id: i, guess: true, to: { id: p } } : { id: i, guess: false });
    }
    const all = [...cols.values()].filter((c) => c.cards.length);
    for (const c of all)
        c.cards.sort((a, b) => +a.guess - +b.guess || (a.id === c.head ? -1 : b.id === c.head ? 1 : by(a.id, b.id)));
    // unknown columns that sound alike: say so
    for (const c of all)
        if (!c.known && c.cards.some((k) => k.guess))
            c.why = "these sound alike";
    const mass = (c) => c.cards.reduce((s, k) => s + (talk.get(k.id) || 0), 0);
    const rank = (c) => (c.known ? (c.head != null ? 0 : 1) : 2);
    return all.sort((a, b) => rank(a) - rank(b) || mass(b) - mass(a));
}
//# sourceMappingURL=board.js.map