// Run CTC word alignment and Mozilla translation models for Earforge.
import {createInterface} from 'node:readline';
import {readFileSync} from 'node:fs';
import {CtcTokenizer, alignmentTargets, ctcFrames, timeWords} from '../js/align.js';
import {Tokenizer} from '../js/tokenizer.js';
import {Translator} from './bergamot.mjs';
const read = name => JSON.parse(readFileSync('assets/'+name+'.json','utf8'));
const tk = new Tokenizer(read('tokenizer')), ctc = new CtcTokenizer(read('ctc_tokenizer'));
const mt = new Translator();
const floats = s => {
    const b = Buffer.from(s,'base64');
    return new Float32Array(b.buffer,b.byteOffset,b.length/4);
};
const calls = {
    targets: (text,tokens,lang) => alignmentTargets(text,tokens,lang,tk,ctc),
    words: (target,c,b,frames) => timeWords(target,floats(c),ctcFrames(frames),floats(b),frames),
    translate: (...args) => mt.translate(...args)
};
for await (const line of createInterface({input:process.stdin})) {
    try {
        const [method,...args] = JSON.parse(line);
        const result = await calls[method](...args);
        console.log(JSON.stringify({result}));
    } catch(e) { console.log(JSON.stringify({error:String(e.stack)})); }
}
