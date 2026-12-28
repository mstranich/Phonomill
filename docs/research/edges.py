"""Isolate retry, silence and last-window differences without loading a model."""

import asyncio
import tempfile
import wave

import numpy as np

from phonomill.streaming import Turns

from .spike import R, api, original_page


async def main():
    pcm = np.full(36 * R, 0.25, "f")
    pcm[349 * 1600 : 350 * 1600] = 0
    with tempfile.TemporaryFile() as f:
        with wave.open(f, "wb") as w:
            w.setparams((1, 2, R, 0, "NONE", ""))
            w.writeframes((pcm * 32768).astype("<i2").tobytes())
        f.seek(0)
        cuts = [p / R for p, _ in api.chunks(f)]
    calls = []

    async def infer(x):
        calls.append(len(x) / R)
        return {"text": "ok", "capped": len(calls) == 1, "looped": False}

    for x in (np.zeros_like(pcm), pcm[: 10 * R]):
        async for _ in api.recognize(0, x, infer):
            pass
    assert calls == [10, 3.05, 6.95]
    turns = Turns()
    assert not list(turns.feed(np.zeros_like(pcm))) and turns.flush() is None
    async with original_page() as page:
        output = await page.evaluate("""async () => {
            const {splitAudio}=await import('./asr.js');
            const {guardedChunk}=await import('./guard.js');
            const pcm=new Float32Array(36*16000).fill(.25);
            pcm.fill(0,349*1600,350*1600);
            const calls=[];
            const infer=async x=>{
                calls.push(x.length/16000);
                return {text:'ok',tokens:[],timing:{},capped:calls.length===1};
            };
            await guardedChunk(infer,new Float32Array(pcm.length));
            await guardedChunk(infer,pcm.slice(0,160000));
            return {cuts:splitAudio(pcm).map(x=>x.start/16000),calls};
        }""")
    print("A", output, "B", cuts, calls)
    assert output["calls"] == calls
    assert output["cuts"] == [0, 30] and cuts == [0, 34.9]


if __name__ == "__main__":
    asyncio.run(main())
