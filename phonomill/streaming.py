"""Continuous PCM sessions. Keep inference off the event loop and bound queued audio."""

import asyncio
import json
import re
from collections import deque
from time import perf_counter

import numpy as np
from starlette.concurrency import run_in_threadpool
from starlette.websockets import WebSocketDisconnect

from . import catalog
from .transcriptions import LANGUAGES, MODELS, RATE, RequestError, recognize

FRAME = 480
MAX_TURN = 20 * RATE


class Turns:
    """30 ms energy VAD, 510 ms pre-roll, one second of trailing silence."""

    def __init__(self, silence_ms: int = 990):
        self.noise = deque(maxlen=100)
        self.pre = deque(maxlen=17)
        self.frames = []
        self.total = self.silence = self.voiced = 0
        self.carry = np.empty(0, dtype="f4")
        self.silence_frames = 33
        self.set_silence_ms(silence_ms)

    def set_silence_ms(self, silence_ms: int | float) -> int:
        ms = max(150, min(5000, int(round(float(silence_ms)))))
        self.silence_frames = max(5, round(ms * RATE / (1000 * FRAME)))
        return self.silence_frames * FRAME * 1000 // RATE

    def current(self):
        return self.total - len(self.frames) * FRAME, np.concatenate(self.frames)

    def feed(self, audio):
        data = np.concatenate((self.carry, audio))
        stop = len(data) // FRAME * FRAME
        self.carry = data[stop:].copy()
        for frame in data[:stop].reshape(-1, FRAME):
            self.total += FRAME
            energy = float(np.sqrt(np.mean(frame**2)))
            self.noise.append(energy)
            floor = sorted(self.noise)[len(self.noise) // 10]
            speech = energy > max(0.002, min(0.02, 3 * floor))
            if not self.frames:
                if not speech:
                    self.pre.append(frame.copy())
                    continue
                self.frames.extend(self.pre)
                self.pre.clear()
            self.frames.append(frame.copy())
            if speech:
                self.voiced += 1
                self.silence = 0
            else:
                self.silence += 1
            if self.silence >= self.silence_frames:
                if self.voiced >= 9:
                    yield (*self.current(), False)
                self.frames.clear()
                self.silence = self.voiced = 0
            elif len(self.frames) * FRAME >= MAX_TURN:
                offset, block = self.current()
                # Cut at the quietest 100 ms in the interval 5 to 2 s before the end.
                start = len(block) - 5 * RATE
                windows = np.lib.stride_tricks.sliding_window_view(block[start : -2 * RATE], 1600)[::160]
                cut = (start + int(np.argmin(np.mean(windows**2, axis=1))) * 160 + 800) // FRAME
                yield offset, block[: cut * FRAME], True
                self.frames = self.frames[cut:]
                self.voiced = len(self.frames) - self.silence

    def flush(self):
        if self.frames:
            start, audio = self.current()
            return start, np.concatenate((audio, self.carry))
        if len(self.carry) >= 320 and np.max(np.abs(self.carry)) > 0.002:
            return self.total, self.carry
        return None


def options(msg):
    if not isinstance(msg, dict) or msg.get("type") != "start":
        raise ValueError("Expected a start message.")
    key = msg.get("model")
    if not isinstance(key, str) or key not in MODELS:
        raise ValueError("Choose nano, transcribe, q4 or large-q4.")
    if msg.get("language") is not None and msg["language"] not in LANGUAGES:
        raise ValueError("Unsupported language.")
    if msg.get("mode", "verbatim") not in ("clean", "verbatim"):
        raise ValueError("Invalid mode.")
    if msg.get("input", "live") not in ("live", "chunk", "chunks"):
        raise ValueError("Invalid input.")
    for k in ("gpu", "half", "decoderGpu", "timestamps", "partial"):
        if k in msg and not isinstance(msg[k], bool):
            raise ValueError(f"Expected boolean {k}.")
    silence_ms = msg.get("silence_duration_ms", 990)
    if isinstance(silence_ms, bool) or not isinstance(silence_ms, (int, float)) or not 150 <= float(silence_ms) <= 5000:
        raise ValueError("silence_duration_ms must be between 150 and 5000.")
    return {
        **msg,
        "model": MODELS[key],
        "mode": msg.get("mode", "verbatim"),
        "timestamps": msg.get("timestamps", True),
        "silence_duration_ms": int(round(float(silence_ms))),
    }


async def receive(ws, queue, kind):
    chunk = kind in ("chunk", "chunks")
    while True:
        msg = await ws.receive()
        if msg["type"] == "websocket.disconnect":
            raise WebSocketDisconnect()
        raw = msg.get("bytes")
        if raw is None:
            control = json.loads(msg.get("text", ""))
            if control == {"type": "cancel"}:
                return "cancelled"
            if control != {"type": "end"}:
                raise ValueError("Expected binary PCM, end or cancel.")
            await queue.put(None)
            return "end"
        samples = np.frombuffer(raw, dtype="<f4")
        if not 0 < len(samples) <= RATE * (36 if chunk else 1) or not np.isfinite(samples).all():
            raise ValueError("Expected finite 16 kHz mono float32 PCM within the frame limit.")
        if chunk and len(samples) < 320:
            raise ValueError("Chunk too short.")
        await queue.put(samples)
        if kind == "chunk":
            await queue.put(None)
            return "end"


async def process(ws, queue, opts, infer):
    turns = Turns(silence_ms=opts.get("silence_duration_ms", 990))
    turn_id = 0
    continuing = False
    last_size = 0
    next_partial = 0
    chunk = opts.get("input") in ("chunk", "chunks")
    loop = asyncio.get_running_loop()

    async def publish(offset, audio, final, forced=False):
        nonlocal turn_id, continuing, last_size, next_partial
        started = perf_counter()
        words = []
        texts = []
        timing = {"features": 0, "encoder": 0, "decoder": 0, "tokens": 0}
        language = opts.get("language")

        def emit(text):
            event = {"type": "partial", "id": turn_id, "text": text}
            asyncio.run_coroutine_threadsafe(ws.send_json(event), loop).result(timeout=15)

        async def run(block):
            callback = emit if chunk and opts.get("partial", True) else None
            return await run_in_threadpool(infer, opts, block, callback)

        async for pos, _, result in recognize(offset, audio, run, strict=False):
            language = language or result.get("language")
            texts.append(result["text"])
            for k, v in result["timing"].items():
                timing[k] = timing.get(k, 0) + v
            for w in result.get("words", []):
                words.append({**w, "start": w["start"] + pos / RATE, "end": w["end"] + pos / RATE})
        text = ("" if language in ("zh", "ja") else " ").join(texts)
        if continuing and text[:1].isupper() and text[1:2].islower():
            text = text[:1].lower() + text[1:]
            if words:
                words[0]["text"] = words[0]["text"][:1].lower() + words[0]["text"][1:]
        elapsed = perf_counter() - started
        await ws.send_json(
            {
                "type": "final" if final else "partial",
                "id": turn_id,
                "start": offset / RATE,
                "end": (offset + len(audio)) / RATE,
                "text": text,
                "language": language,
                "words": words,
                "timing": timing,
                "latencyMs": elapsed * 1000,
            }
        )
        if final:
            continuing = forced and not re.search(r"[.!?。！？]$", text)
            turn_id += 1
            last_size = next_partial = 0
        else:
            last_size = len(audio)
            next_partial = perf_counter() + elapsed * 2 / 3

    while (audio := await queue.get()) is not None:
        if chunk:
            await publish(0, audio, True)
            continue
        for start, block, forced in turns.feed(audio):
            await publish(start, block, True, forced)
        if (
            opts.get("partial", True)
            and queue.empty()
            and turns.voiced >= 9
            and len(turns.frames) * FRAME - last_size >= 4800
            and perf_counter() >= next_partial
        ):
            await publish(*turns.current(), False)
    if not chunk and (tail := turns.flush()) is not None:
        await publish(*tail, True)


async def session(ws, infer, reserve):
    await ws.accept()
    try:
        opts = options(await ws.receive_json())
        async with reserve(opts):
            await ws.send_json(
                {
                    "type": "ready",
                    "model": opts["model"],
                    "identity": catalog.IDENTITY.get(opts["model"]),
                }
            )
            queue = asyncio.Queue(maxsize=32)
            reader = asyncio.create_task(receive(ws, queue, opts.get("input")))
            worker = asyncio.create_task(process(ws, queue, opts, infer))
            try:
                await asyncio.wait([reader, worker], return_when=asyncio.FIRST_COMPLETED)
                if worker.done():
                    worker.result()
                if await reader == "cancelled":
                    worker.cancel()
                    await ws.send_json({"type": "cancelled"})
                else:
                    await worker
                    await ws.send_json({"type": "done"})
            finally:
                for task in (reader, worker):
                    task.cancel()
                await asyncio.gather(reader, worker, return_exceptions=True)
        await ws.close()
    except WebSocketDisconnect:
        return
    except (RequestError, ValueError, KeyError) as exc:
        await ws.send_json({"type": "error", "message": str(exc)})
        await ws.close(code=1008)
