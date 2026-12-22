"""One resident speech worker. Only the worker imports ONNX Runtime."""

import asyncio
import multiprocessing as mp
import os
import threading
from contextlib import asynccontextmanager, contextmanager

import psutil
import pynvml as nv

from . import catalog
from .settings import SettingsStore


def worker(pipe, profile):
    if not profile or not profile[1]:
        os.environ["CUDA_VISIBLE_DEVICES"] = "-1"
    try:
        from . import engine

        speech = engine.Speech(*profile) if profile else None
        voice = None
        pipe.send(("result", speech.encoder_file if speech else None))
        while True:
            op, args = pipe.recv()
            try:
                if op == "voice":
                    if voice is None:
                        voice = engine.session(catalog.MODELS / "voice/voice.onnx", False)
                    result = engine.embed(voice, *args)
                else:
                    emit = (
                        (lambda text: pipe.send(("partial", text)))
                        if op == "partial"
                        else lambda _: None
                    )
                    result = speech.run(*args, emit=emit)
                pipe.send(("result", result))
            except Exception as exc:  # noqa: BLE001 - relay provider errors across the pipe
                pipe.send(("error", str(exc)))
    except (EOFError, BrokenPipeError, KeyboardInterrupt):
        pass
    except Exception as exc:  # noqa: BLE001 - relay provider errors across the pipe
        pipe.send(("error", str(exc)))
    finally:
        pipe.close()


def vram(device, pid):
    # Windows WDDM may withhold per-process figures. Never substitute device totals.
    try:
        for proc in nv.nvmlDeviceGetComputeRunningProcesses(device):
            if proc.pid == pid:
                if proc.usedGpuMemory is not None:
                    return proc.usedGpuMemory
                break
    except nv.NVMLError:
        pass
    if os.name == "nt":
        from .windows_memory import dedicated_bytes

        return dedicated_bytes(pid)
    return None


class Busy(Exception):
    pass


class Runtime:
    def __init__(self, gpu=None, settings_store: SettingsStore | None = None):
        self.gpu = gpu
        self.settings = settings_store or SettingsStore()
        saved = self.settings.get()
        self.state = threading.RLock()
        self.execution = threading.Lock()
        self.admission = asyncio.Lock()
        self.available = asyncio.Event()
        self.reserved = None
        self.users = 0
        self.jobs = 0
        self.pending = False
        self.process = self.pipe = self.profile = self.encoder = None
        self.timer = None
        self.timeout = saved["idleSeconds"]
        self.selected = {k: saved[k] for k in ("model", "gpu", "half", "decoderGpu", "threads")}

    def _stop(self):
        # Caller holds state. No inference may be using the pipe here.
        if self.timer:
            self.timer.cancel()
            self.timer = None
        if self.process:
            self.pipe.close()
            if self.process.is_alive():
                self.process.terminate()
            self.process.join()
            self.process.close()
        self.process = self.pipe = self.profile = self.encoder = None
        self.pending = False

    def unload(self):
        with self.state:
            if self.jobs:
                self.pending = True
            else:
                self._stop()

    def remove(self, key):
        with self.state:
            if self.jobs:
                raise Busy("Wait for transcription to finish before removing files.")
            if key == "voice" or (self.profile and key == self.profile[0]):
                self._stop()
            catalog.remove(key)

    def _expire(self):
        with self.state:
            if self.timer is threading.current_thread() and not self.jobs:
                self._stop()

    @contextmanager
    def job(self, *, exclusive=False):
        # Register before waiting for the execution lock. A file or live stream
        # holds its reservation across all its individual inference calls.
        with self.state:
            if exclusive and self.jobs:
                raise Busy("Wait for active jobs to finish before loading a model.")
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
                    if self.pending:
                        self._stop()
                    elif self.timeout and self.process:
                        self.timer = threading.Timer(self.timeout, self._expire)
                        self.timer.daemon = True
                        self.timer.start()

    def _receive(self, emit=None):
        try:
            while True:
                kind, value = self.pipe.recv()
                if kind != "partial":
                    break
                emit(value)
        except BaseException:
            # A failed callback can leave unread messages in the pipe.
            with self.state:
                self._stop()
            raise
        if kind == "error":
            raise RuntimeError(value)
        return value

    def _profile(self, opts):
        key = opts.get("model")
        if key not in catalog.SPEECH:
            raise ValueError("Unknown speech model")
        if any(type(opts.get(k, False)) is not bool for k in ("gpu", "half", "decoderGpu")):
            raise ValueError("Expected boolean engine options")
        default_threads = self.selected.get("threads", 4) if self.selected else 4
        threads = opts.get("threads", default_threads)
        if type(threads) is not int or not 1 <= threads <= 64:
            raise ValueError("threads must be an integer from 1 to 64")
        cuda = opts.get("gpu", False)
        if cuda and self.gpu is None:
            raise ValueError("CUDA unavailable. Choose CPU.")
        return (
            key,
            cuda,
            cuda and opts.get("half", True),
            cuda and opts.get("decoderGpu", False),
            threads,
        )

    @asynccontextmanager
    async def reserve(self, opts):
        """Keep a file or live session on one profile, including between chunks."""
        profile = self._profile(opts)
        with self.job():
            # Admit compatible clients together. An incompatible client at
            # the head of the queue waits for all previous users to finish.
            async with self.admission:
                if self.users and self.reserved != profile:
                    await self.available.wait()
                self.available.clear()
                self.reserved = profile
                self.users += 1
            try:
                yield
            finally:
                self.users -= 1
                if not self.users:
                    self.available.set()

    def _ensure(self, opts):
        profile = self._profile(opts) if opts is not None else None
        with self.state:
            if self.process and self.process.is_alive() and (profile is None or profile == self.profile):
                return
            pending = self.pending
            self._stop()
            self.pending = pending
            ctx = mp.get_context("spawn")
            parent, child = ctx.Pipe()
            proc = ctx.Process(target=worker, args=(child, profile), daemon=True)
            try:
                proc.start()
            finally:
                child.close()
            self.process, self.pipe, self.profile = proc, parent, profile
        try:
            encoder = self._receive()
            with self.state:
                self.encoder = encoder
        except BaseException:
            with self.state:
                self._stop()
            raise

    def load(self, opts):
        timeout = opts.get("idleSeconds", self.timeout)
        if type(timeout) is not int or not 0 <= timeout <= 86400:
            raise ValueError("idleSeconds must be an integer from 0 to 86400")
        with self.job(exclusive=True), self.execution:
            self._ensure(opts)
            with self.state:
                self.timeout = timeout
                self.selected = {
                    k: opts[k] for k in ("model", "gpu", "half", "decoderGpu", "threads") if k in opts
                }
                if "threads" not in self.selected:
                    self.selected["threads"] = self.profile[4]
                self.settings.save({**self.selected, "idleSeconds": timeout})
                return self._info()

    def _requires_reload(self, saved):
        if self.profile is None:
            return False
        cuda = saved["gpu"]
        target = (
            saved["model"],
            cuda,
            cuda and saved["half"],
            cuda and saved["decoderGpu"],
            saved["threads"],
        )
        return self.profile != target

    def get_settings(self):
        with self.state:
            saved = self.settings.get()
            return {
                "settings": saved,
                "path": str(self.settings.path),
                "requiresReload": self._requires_reload(saved),
                "error": self.settings.last_error,
            }

    def update_settings(self, patch):
        with self.state:
            saved = self.settings.save(patch)
            self.timeout = saved["idleSeconds"]
            self.selected = {k: saved[k] for k in ("model", "gpu", "half", "decoderGpu", "threads")}
            return {
                "settings": saved,
                "path": str(self.settings.path),
                "requiresReload": self._requires_reload(saved),
                "error": self.settings.last_error,
            }

    def run(self, opts, audio, emit=None):
        with self.job(), self.execution:
            self._ensure(opts)
            if opts is None:
                message = ("voice", (audio,))
            else:
                message = (
                    "partial" if emit else "speech",
                    (audio, opts.get("language"), opts["mode"], opts["timestamps"]),
                )
            self.pipe.send(message)
            return self._receive(emit)

    def _info(self):
        key, cuda, _half, decoder, threads = self.profile
        return {
            "model": key,
            "device": "cuda" if cuda else "cpu",
            "decoderDevice": "CUDA" if decoder else "CPU",
            "threads": threads,
            "encoderFile": self.encoder,
            "persisted": True,
            "source": "from local disk",
        }

    def status(self):
        with self.state:
            if self.process and not self.process.is_alive() and not self.jobs:
                self._stop()
            pid = self.process.pid if self.process else None
            rss = used = None
            if pid:
                try:
                    rss = psutil.Process(pid).memory_info().rss
                except psutil.Error:
                    pass
                used = vram(self.gpu, pid) if self.profile and self.profile[1] else 0
            return {
                "selected": self.selected,
                "idleSeconds": self.timeout,
                "jobs": self.jobs,
                "unloading": self.pending,
                "pid": pid,
                "rss": rss,
                "vram": used,
                "loading": bool(self.profile and not self.encoder),
                "loaded": self._info() if self.encoder else None,
            }
