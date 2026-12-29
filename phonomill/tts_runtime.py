"""Independent resident TTS worker and runtime manager.

Runs TTS in its own child process alongside the STT worker so STT and TTS
can stay loaded concurrently without turn-taking reload latency, support
immediate barge-in/cancellation, and leave dGPU VRAM free for external LLMs.
"""

from __future__ import annotations

import heapq
import multiprocessing as mp
import os
import threading
import time
import uuid
from collections.abc import Callable
from contextlib import contextmanager

import numpy as np
import psutil

from . import catalog
from .runtime import Busy, vram
from .settings import SettingsStore
from .tts import (
    create_tts_engine,
    delete_cloned_voice,
    detect_clause_language,
    list_all_voices,
    list_cloned_voices,
    openvino_available,
    register_cloned_voice,
    split_text_clauses,
)


def _tts_worker(pipe, profile):
    """Child process entrypoint. Only the worker imports ONNX Runtime for TTS."""
    model_key, device, threads = profile
    if device != "cuda":
        os.environ["CUDA_VISIBLE_DEVICES"] = "-1"
    try:
        t0 = time.perf_counter()
        engine = create_tts_engine(model_key, device=device, threads=threads)
        if model_key == "supertonic-3":
            try:
                engine.synthesize("ok", voice="F1", language="es", steps=2)
            except Exception:  # noqa: BLE001
                pass
        load_s = round(time.perf_counter() - t0, 3)
        pipe.send(("ready", {"sampleRate": engine.sample_rate, "loadSeconds": load_s}))
        while True:
            op, payload = pipe.recv()
            try:
                if op == "synthesize":
                    req_id = str(payload.get("req_id") or "")
                    text = payload["text"]
                    voice = payload.get("voice", "")
                    raw_lang = payload.get("language", "en")
                    speed = float(payload.get("speed", 1.0))
                    clauses = split_text_clauses(text) if payload.get("stream", False) else [text]
                    sr = int(engine.sample_rate)
                    cancelled = False

                    def _cancel_check() -> bool:
                        nonlocal cancelled
                        if cancelled:
                            return True
                        while pipe.poll():
                            cmd, c_payload = pipe.recv()
                            if cmd == "cancel" and (c_payload is None or c_payload == req_id):
                                cancelled = True
                        return cancelled

                    for idx, clause in enumerate(clauses):
                        if _cancel_check():
                            pipe.send(("cancelled", req_id, None))
                            break
                        clause_lang = (
                            detect_clause_language(clause) if raw_lang == "auto" else raw_lang
                        )
                        emitted_sub = False

                        def _on_subchunk(sub_arr: np.ndarray, _idx: int = idx) -> None:
                            nonlocal emitted_sub
                            if not _cancel_check() and sub_arr.size > 0:
                                emitted_sub = True
                                pipe.send(
                                    ("chunk", req_id, (sub_arr.astype(np.float32, copy=False), sr, _idx))
                                )

                        audio = engine.synthesize(
                            clause,
                            voice=voice,
                            language=clause_lang,
                            speed=speed,
                            cancel_check=_cancel_check,
                            on_chunk=_on_subchunk,
                        )
                        if cancelled or _cancel_check():
                            pipe.send(("cancelled", req_id, None))
                            break
                        if not emitted_sub:
                            pipe.send(("chunk", req_id, (audio.astype(np.float32, copy=False), sr, idx)))
                    else:
                        pipe.send(("done", req_id, {"sampleRate": sr}))
                elif op == "cancel":
                    # Ignore idle/stale cancel signals so they never pollute the next request.
                    pass
                else:
                    pipe.send(("error", "", f"Unknown TTS worker op: {op!r}"))
            except Exception as exc:  # noqa: BLE001
                pipe.send(("error", payload.get("req_id", "") if isinstance(payload, dict) else "", str(exc)))
    except (EOFError, BrokenPipeError, KeyboardInterrupt):
        pass
    except Exception as exc:  # noqa: BLE001
        try:
            pipe.send(("error", str(exc)))
        except Exception:  # noqa: BLE001
            pass
    finally:
        pipe.close()


class _PriorityGate:
    """Thread-safe priority mutex (0 = realtime WebSocket, 1 = HTTP) with FIFO tie-breaking."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._busy = False
        self._seq = 0
        self._waiters: list[tuple[int, int, threading.Event]] = []

    @contextmanager
    def acquire(self, priority: int = 1):
        ev: threading.Event | None = None
        with self._lock:
            if not self._busy:
                self._busy = True
            else:
                ev = threading.Event()
                self._seq += 1
                heapq.heappush(self._waiters, (int(priority), self._seq, ev))
        if ev is not None:
            ev.wait()
        try:
            yield
        finally:
            with self._lock:
                if self._waiters:
                    _, _, next_ev = heapq.heappop(self._waiters)
                    next_ev.set()
                else:
                    self._busy = False


class TtsRuntime:
    """Lifecycle, memory, synthesis, streaming, and benchmark manager for TTS."""

    def __init__(self, gpu=None, settings_store: SettingsStore | None = None):
        self.gpu = gpu
        self.settings = settings_store or SettingsStore()
        self.state = threading.RLock()
        self._gate = _PriorityGate()
        self.execution = self._gate.acquire(1)  # backwards-compat attribute
        self.jobs = 0
        self._synth_count = 0
        self.generating = False
        self.pending_unload = False
        self.process = None
        self.pipe = None
        self.profile: tuple[str, str, int] | None = None
        self.sample_rate: int | None = None
        self.load_seconds: float | None = None
        self.timer: threading.Timer | None = None
        self._cancel_event = threading.Event()
        self._active_req_id: str | None = None
        self._cancelled_req_ids: set[str] = set()
        saved = self.settings.get()
        self.timeout = int(saved.get("ttsIdleSeconds", 600))

    def _stop(self) -> None:
        if self.timer:
            self.timer.cancel()
            self.timer = None
        if self.process:
            try:
                self.pipe.close()
            except Exception:  # noqa: BLE001
                pass
            if self.process.is_alive():
                self.process.terminate()
            self.process.join(timeout=5)
            self.process.close()
        self.process = None
        self.pipe = None
        self.profile = None
        self.sample_rate = None
        self.load_seconds = None
        self.pending_unload = False

    def unload(self) -> None:
        with self.state:
            if self.jobs:
                self.pending_unload = True
            else:
                self._stop()

    def remove(self, key: str) -> None:
        with self.state:
            if self.jobs:
                raise Busy("Wait for active TTS generation to finish before removing files.")
            if self.profile and self.profile[0] == key:
                self._stop()
            catalog.remove(key)

    def _expire(self) -> None:
        with self.state:
            if self.timer is threading.current_thread() and not self.jobs:
                self._stop()

    @contextmanager
    def job(self, *, exclusive: bool = False):
        with self.state:
            if exclusive and self.jobs:
                raise Busy("Wait for active TTS jobs to finish before loading a model.")
            if self.timer:
                self.timer.cancel()
                self.timer = None
            self.jobs += 1
        try:
            yield
        finally:
            with self.state:
                self.jobs -= 1
                if not self.jobs:
                    self.generating = False
                    if self.pending_unload:
                        self._stop()
                    elif self.timeout and self.process:
                        self.timer = threading.Timer(self.timeout, self._expire)
                        self.timer.daemon = True
                        self.timer.start()

    def _profile(self, opts: dict | None = None) -> tuple[str, str, int]:
        saved = self.settings.get()
        opts = opts or {}
        model = str(opts.get("model") or saved.get("ttsModel", "supertonic-3"))
        if model not in catalog.TTS_MODELS:
            raise ValueError(f"Unknown TTS model: {model!r}")
        device = str(opts.get("device") or saved.get("ttsDevice", "cpu")).strip().lower()
        if device not in ("cpu", "cuda", "igpu"):
            raise ValueError(f"Unsupported TTS device: {device!r}")
        if device == "cuda" and (self.gpu is None or not catalog.cuda_libraries_available()):
            raise ValueError("CUDA unavailable. Install phonomill-cuda or choose CPU.")
        if device == "igpu" and not openvino_available():
            raise ValueError("Intel iGPU via OpenVINO is unavailable.")
        threads = int(opts.get("threads", saved.get("ttsThreads", 4)))
        if not 1 <= threads <= 64:
            raise ValueError("ttsThreads must be an integer from 1 to 64.")
        return (model, device, threads)

    def _ensure(self, opts: dict | None = None) -> None:
        profile = self._profile(opts)
        with self.state:
            if self.process and self.process.is_alive() and self.profile == profile:
                return
            pending = self.pending_unload
            self._stop()
            self.pending_unload = pending
            ctx = mp.get_context("spawn")
            parent, child = ctx.Pipe()
            proc = ctx.Process(target=_tts_worker, args=(child, profile), daemon=True)
            try:
                proc.start()
            finally:
                child.close()
            self.process, self.pipe, self.profile = proc, parent, profile
        try:
            kind, value = self.pipe.recv()
            if kind == "error":
                raise RuntimeError(value)
            if kind != "ready":
                raise RuntimeError(f"Unexpected TTS worker handshake: {kind!r}")
            with self.state:
                self.sample_rate = int(value["sampleRate"])
                self.load_seconds = float(value["loadSeconds"])
        except BaseException:
            with self.state:
                self._stop()
            raise

    def load(self, opts: dict | None = None) -> dict:
        with self.job(exclusive=True), self._gate.acquire(priority=0):
            self._ensure(opts)
            return self.status()

    def cancel(self, req_id: str | None = None) -> None:
        with self.state:
            if req_id is not None:
                if len(self._cancelled_req_ids) > 256:
                    self._cancelled_req_ids.clear()
                self._cancelled_req_ids.add(req_id)
                if self._active_req_id != req_id:
                    return
            self._cancel_event.set()
            if self.pipe and self.process and self.process.is_alive() and self._active_req_id is not None:
                try:
                    self.pipe.send(("cancel", req_id))
                except Exception:  # noqa: BLE001
                    pass

    def synthesize_stream(
        self,
        text: str,
        *,
        model: str | None = None,
        voice: str = "",
        language: str = "en",
        speed: float = 1.0,
        device: str | None = None,
        threads: int | None = None,
        req_id: str | None = None,
        priority: int = 1,
        on_chunk: Callable[[np.ndarray, int], None] | None = None,
    ) -> tuple[np.ndarray, int, dict]:
        """Synthesize text clause-by-clause, yielding the worker gate between clauses."""
        self._cancel_event.clear()
        rid = req_id or uuid.uuid4().hex
        opts = {}
        if model:
            opts["model"] = model
        if device:
            opts["device"] = device
        if threads is not None:
            opts["threads"] = threads
        clauses = split_text_clauses(text)
        t0 = time.perf_counter()
        ttfa_ms: float | None = None
        chunks: list[np.ndarray] = []
        sr = self.sample_rate or int(
            catalog.TTS_META.get(model or "supertonic-3", {}).get("sampleRate", 24000)
        )
        was_cancelled = False

        with self.job():
            with self.state:
                self._synth_count += 1
                self.generating = True
            try:
                for clause in clauses:
                    with self.state:
                        if rid in self._cancelled_req_ids:
                            self._cancelled_req_ids.discard(rid)
                            was_cancelled = True
                            break
                    with self._gate.acquire(priority=priority):
                        with self.state:
                            if rid in self._cancelled_req_ids:
                                self._cancelled_req_ids.discard(rid)
                                was_cancelled = True
                                break
                        self._ensure(opts)
                        with self.state:
                            if rid in self._cancelled_req_ids:
                                self._cancelled_req_ids.discard(rid)
                                was_cancelled = True
                                break
                            self._active_req_id = rid
                        sr = self.sample_rate or sr
                        self.pipe.send(
                            (
                                "synthesize",
                                {
                                    "req_id": rid,
                                    "text": clause,
                                    "voice": voice,
                                    "language": language,
                                    "speed": speed,
                                    "stream": False,
                                },
                            )
                        )
                        try:
                            while True:
                                msg = self.pipe.recv()
                                if len(msg) == 3:
                                    kind, msg_rid, value = msg
                                    if msg_rid and msg_rid != rid:
                                        continue
                                else:
                                    kind, value = msg
                                if kind == "chunk":
                                    arr, chunk_sr, _idx = value
                                    sr = int(chunk_sr)
                                    if ttfa_ms is None:
                                        ttfa_ms = round((time.perf_counter() - t0) * 1000.0, 1)
                                    if arr.size:
                                        chunks.append(arr)
                                        if on_chunk is not None:
                                            on_chunk(arr, sr)
                                elif kind == "done":
                                    break
                                elif kind == "cancelled":
                                    was_cancelled = True
                                    break
                                elif kind == "error":
                                    raise RuntimeError(value)
                        except BaseException:
                            with self.state:
                                self._stop()
                            raise
                        finally:
                            with self.state:
                                if self._active_req_id == rid:
                                    self._active_req_id = None
                    if was_cancelled:
                        break
            finally:
                with self.state:
                    self._synth_count = max(0, self._synth_count - 1)
                    self.generating = self._synth_count > 0
                    self._cancelled_req_ids.discard(rid)
                    if self._active_req_id == rid:
                        self._active_req_id = None
            total_s = round(time.perf_counter() - t0, 3)
            audio = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)
            audio_s = round(len(audio) / sr, 3) if len(audio) else 0.0
            rtf = round(total_s / audio_s, 3) if audio_s > 0 else None
            return (
                audio,
                sr,
                {
                    "model": self.profile[0] if self.profile else model,
                    "device": self.profile[1] if self.profile else device,
                    "ttfaMs": ttfa_ms,
                    "totalSeconds": total_s,
                    "audioSeconds": audio_s,
                    "rtf": rtf,
                    "sampleRate": sr,
                },
            )

    def benchmark(self, model: str, device: str = "cpu", threads: int = 4) -> dict:
        """Run a short deterministic benchmark on the requested model and device."""
        sample_text = (
            "Hola, esta es una prueba rápida de síntesis con WebSocket streaming en Phonomill."
        )
        t_load0 = time.perf_counter()
        self.load({"model": model, "device": device, "threads": threads})
        load_s = round(self.load_seconds or (time.perf_counter() - t_load0), 3)
        voice = catalog.TTS_META[model]["defaultVoice"]
        if model == "audio8-int4":
            cloned = list_cloned_voices(catalog.tts_voices_dir())
            if not cloned:
                raise ValueError("Register at least one reference voice before benchmarking Audio8.")
            voice = cloned[0]["name"]
        _audio, sr, metrics = self.synthesize_stream(
            sample_text,
            model=model,
            voice=voice,
            language="es",
            speed=1.0,
            device=device,
            threads=threads,
        )
        st = self.status()
        rtf = metrics.get("rtf")
        if rtf is not None and rtf <= 0.85:
            verdict = f"Realtime ready ({round(1.0 / rtf, 1)}× realtime)"
        elif rtf is not None and rtf <= 1.25:
            verdict = "Near realtime (works with short pre-buffer)"
        else:
            verdict = "Batch / non-realtime on this device"
        return {
            **metrics,
            "loadSeconds": load_s,
            "ramBytes": st.get("ram"),
            "vramBytes": st.get("vram"),
            "verdict": verdict,
        }

    def register_voice(
        self,
        *,
        name: str,
        transcript: str,
        audio_f32: np.ndarray,
        sample_rate: int,
        start_s: float = 0.0,
        end_s: float | None = None,
    ) -> dict:
        """Unload active TTS session while encoding reference audio, then register profile."""
        with self.job(exclusive=True), self.execution:
            prev_profile = self.profile
            self._stop()
            saved = self.settings.get()
            meta = register_cloned_voice(
                catalog.MODELS / "audio8-int4",
                catalog.tts_voices_dir(),
                name=name,
                transcript=transcript,
                audio_f32=audio_f32,
                sample_rate=sample_rate,
                start_s=start_s,
                end_s=end_s,
                threads=int(saved.get("ttsThreads", 4)),
            )
            if prev_profile is not None:
                try:
                    self._ensure({"model": prev_profile[0], "device": prev_profile[1], "threads": prev_profile[2]})
                except Exception:  # noqa: BLE001
                    pass
            return meta

    def list_voices(self) -> list[dict]:
        return list_all_voices(catalog.tts_voices_dir())

    def delete_voice(self, name: str) -> bool:
        return delete_cloned_voice(catalog.tts_voices_dir(), name)

    def status(self) -> dict:
        with self.state:
            loaded = bool(self.process and self.process.is_alive() and self.profile)
            ram_bytes = None
            vram_bytes = None
            if loaded:
                try:
                    ram_bytes = psutil.Process(self.process.pid).memory_info().rss
                except psutil.Error:
                    pass
                if self.gpu is not None and self.profile and self.profile[1] == "cuda":
                    vram_bytes = vram(self.gpu, self.process.pid)
            return {
                "loaded": loaded,
                "generating": self.generating,
                "busy": self.jobs > 0,
                "model": self.profile[0] if loaded and self.profile else None,
                "device": self.profile[1] if loaded and self.profile else None,
                "threads": self.profile[2] if loaded and self.profile else None,
                "sampleRate": self.sample_rate if loaded else None,
                "ram": ram_bytes,
                "vram": vram_bytes,
                "openvinoAvailable": openvino_available(),
            }
