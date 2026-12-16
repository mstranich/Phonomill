import {Speakers, phrases} from "../../js/speakers.js";
import {readFileSync} from "node:fs";
globalThis.localStorage = {getItem: () => null};
const {words, prints, threshold} = JSON.parse(readFileSync(0, "utf8"));
if (!prints) {
    console.log(JSON.stringify(phrases(words).filter(p => p.end-p.start >= .6)
        .map(p => [Math.max(0,p.start-.05),p.end+.05])));
} else {
    const sp = new Speakers({embed: async key => Float32Array.from(prints[key])}, threshold);
    await sp.label([{words}], (a,b) => Math.round(a*16000)+":"+Math.round(b*16000));
    console.log(JSON.stringify(words));
}
