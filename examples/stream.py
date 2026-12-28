"""Stream 16 kHz mono PCM16 WAV audio to Phonomill at playback speed."""

import argparse
import asyncio
import json
import wave
from time import perf_counter

import numpy as np
from websockets.asyncio.client import connect


async def stream(url, path, model, language):
    async with connect(url, proxy=None) as ws:
        await ws.send(json.dumps({"type": "start", "model": model, "language": language}))
        ready = json.loads(await ws.recv())
        if ready["type"] != "ready":
            raise ValueError(ready)
        started = perf_counter()

        async def send():
            samples = 0
            with wave.open(path) as f:
                if (f.getnchannels(), f.getframerate(), f.getsampwidth()) != (1, 16000, 2):
                    raise ValueError("Expected mono 16 kHz PCM16 WAV")
                while raw := f.readframes(1600):
                    pcm = np.frombuffer(raw, "<i2").astype("<f4") / 32768
                    samples += len(pcm)
                    await asyncio.sleep(max(0, started + samples / 16000 - perf_counter()))
                    await ws.send(pcm.tobytes())
            await ws.send(json.dumps({"type": "end"}))

        async def receive():
            async for raw in ws:
                event = json.loads(raw)
                kind = event["type"]
                if kind == "done":
                    return
                if kind == "error":
                    raise RuntimeError(event["message"])
                elapsed = perf_counter() - started
                print(
                    f"{elapsed:.3f}s {kind} #{event['id']} (+{elapsed - event['end']:.3f}s) {event['text']}",
                    flush=True,
                )
            raise RuntimeError("Server closed before done")

        async with asyncio.TaskGroup() as group:
            group.create_task(send())
            group.create_task(receive())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", nargs="?", default="assets/bench.wav")
    parser.add_argument("--url", default="ws://127.0.0.1:8001/v1/audio/transcriptions")
    parser.add_argument("--model", default="nano")
    parser.add_argument("--language")
    args = parser.parse_args()
    asyncio.run(stream(args.url, args.path, args.model, args.language))
