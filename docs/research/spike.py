"""CPU-only replay. Run one variant per fresh process."""

import asyncio
import base64
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import wave
from contextlib import asynccontextmanager, nullcontext
from time import perf_counter as clock

import numpy as np
import psutil
from playwright.async_api import async_playwright

from phonomill import streaming
from phonomill import transcriptions as api

from .cpu import audio, e, root, save

R = 16000
clip = audio()[17600:225600]
pcm = np.concatenate([clip] * 4 + [np.zeros(24000, "f")] + [clip] * 4)
# Attenuate 100 ms at the end of critical, inside context and at the start of critical. Simulate a short dropout.
for cut in (31.4, 64.6, 97.4):
    i = round(cut * R)
    pcm[i : i + 1600] *= 0.0001
live_pcm = np.concatenate([clip, clip, np.zeros(24000, "f"), clip[:86400]])


def sample_memory(stop, stats):
    p = psutil.Process()
    while not stop.wait(0.1):
        rss = 0
        for child in [p, *p.children(recursive=True)]:
            try:
                rss += child.memory_info().rss
            except psutil.Error:
                pass
        stats["MiB"] = max(stats.get("MiB", 0), round(rss / 2**20))


async def live(run):
    queue = asyncio.Queue()
    events = []

    class Sink:
        async def send_json(self, event):
            events.append(dict(event, at=clock() - start))

    start = clock()
    task = asyncio.create_task(
        streaming.process(Sink(), queue, {"language": "en"}, lambda opts, x, cb: run(x))
    )
    for i in range(0, len(live_pcm), 1600):
        await asyncio.sleep(max(0, start + (i + 1600) / R - clock()))
        await queue.put(live_pcm[i : i + 1600])
    await queue.put(None)
    await task
    return {
        "first": next(v["at"] for v in events if v["type"] == "partial" and v["text"]),
        "finals": [v for v in events if v["type"] == "final"],
        "total": clock() - start,
    }


async def files(run, overlap):
    start = clock()
    rows = []

    async def infer(x):
        return run(x)

    with tempfile.TemporaryFile() as f:
        with wave.open(f, "wb") as w:
            w.setparams((1, 2, R, 0, "NONE", ""))
            w.writeframes((pcm * 32768).astype("<i2").tobytes())
        f.seek(0)
        for pos, x in api.chunks(f):
            assert np.array_equal(pcm[pos : pos + len(x)], x)
            left = max(0, pos - overlap)
            right = min(len(pcm), pos + len(x) + overlap)
            async for off, block, result in api.recognize(left, pcm[left:right], infer):
                if overlap:
                    words = [
                        dict(w, start=w["start"] + (off - pos) / R, end=w["end"] + (off - pos) / R)
                        for w in result["words"]
                        if pos <= off + (w["start"] + w["end"]) * R / 2 < pos + len(x)
                    ]
                    result.update(words=words, text=" ".join(w["text"] for w in words))
                    rows.append([pos, len(x), result])
                else:
                    rows.append([off, len(block), result])
    return {"rows": rows, "total": clock() - start}


@asynccontextmanager
async def original_page():
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(channel="chrome", args=["--disable-gpu"])
        page = await browser.new_page()

        async def route(req):
            name = req.request.url.split("/")[-1]
            if name in ("asr.js", "features.js", "guard.js", "live.js"):
                body = await asyncio.to_thread(
                    subprocess.check_output, ["git", "show", "3ab119d:js/" + name]
                )
                await req.fulfill(body=body, content_type="application/javascript")
            else:
                await req.fulfill(body="<html></html>", content_type="text/html")

        await page.route("**/*", route)
        await page.goto("http://replay.local/")
        yield page
        await browser.close()


async def main(variant, mode):
    t = clock()
    stats = {}
    stop = threading.Event()
    threading.Thread(target=sample_memory, args=(stop, stats), daemon=True).start()
    if variant == "C":
        os.environ["PATH"] = os.pathsep.join(
            d for d in os.environ["PATH"].split(os.pathsep) if not shutil.which("node", path=d)
        )
        assert not shutil.which("node")
        from .prototype import install

        install()
    model = e.Speech("q4", False, False, False)
    stats["load"] = clock() - t
    calls = []

    def run(x):
        calls.append(len(x))
        return model.run(x, "en")

    async with original_page() if variant == "A" else nullcontext() as page:
        if page:

            async def predict(raw):
                return await asyncio.to_thread(run, np.frombuffer(base64.b64decode(raw), "f"))

            await page.expose_function("predict", predict)

            script = (root / "baseline.js").read_text(encoding="utf-8-sig")
        stats["setup"] = clock() - t
        results = []
        for _ in range(4):
            calls.clear()
            if variant == "A":
                raw = live_pcm if mode == "live" else pcm
                result = await page.evaluate(
                    script, {"pcm": base64.b64encode(raw).decode(), "live": mode == "live"}
                )
            elif mode == "live":
                result = await live(run)
            else:
                result = await files(run, 8000 if mode == "overlap" else 0)
            result["calls"] = calls.copy()
            results.append(result)
            save(f"spike-{variant}-{mode}", {"stats": stats, "runs": results})
            print(
                variant,
                mode,
                stats,
                result["total"],
                result.get("first"),
                [v["end"] for v in result.get("finals", [])],
                flush=True,
            )
    stop.set()


if __name__ == "__main__":
    pcm = (pcm * 32768).astype("<i2").astype("f") / 32768
    if sys.argv[1] in ("A", "B"):
        from .parity import historical_alignment, historical_worker

        with historical_worker() as worker, historical_alignment(worker):
            asyncio.run(main(*sys.argv[1:]))
    elif sys.argv[1] == "C":
        asyncio.run(main(*sys.argv[1:]))
    else:
        raise SystemExit("Select A, B or C")
