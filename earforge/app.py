import asyncio
import json
import os
import threading
from collections import deque
from time import perf_counter
from urllib.parse import urlsplit

import httpx
import numpy as np
import psutil
import pynvml as nv
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import catalog, engine, streaming, transcriptions
from .bergamot import Translator
from .catalog import MODELS, ROOT

app = FastAPI(docs_url=None, redoc_url=None)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "testserver"])
for directory in ["js", "assets"]:
    app.mount("/" + directory, StaticFiles(directory=ROOT / directory))

gpu = None
if os.environ.get("CUDA_VISIBLE_DEVICES") != "-1":
    try:
        nv.nvmlInit()
        gpu = nv.nvmlDeviceGetHandleByIndex(0)
    except nv.NVMLError:
        pass

translator = Translator()
lock = threading.Lock()
active = voice = config = None
runs = deque(maxlen=500)
peak = 0


def same_origin(req):
    origin = req.headers.get("origin")
    return not origin or urlsplit(origin).netloc == req.headers.get("host")


@app.middleware("http")
async def headers(req: Request, call_next):
    if req.method not in ("GET", "HEAD") and (
        not same_origin(req)
        or (req.url.path != transcriptions.PATH and req.headers.get("x-earforge") != "1")
    ):
        return JSONResponse({"detail": "Local requests only"}, 403)
    res = await call_next(req)
    res.headers.update(
        {
            "Cross-Origin-Embedder-Policy": "credentialless",
            "Cross-Origin-Opener-Policy": "same-origin",
            "Cross-Origin-Resource-Policy": "same-origin",
            "Cache-Control": "no-cache",
        }
    )
    return res


@app.get("/")
@app.get("/index.html")
def index():
    return FileResponse(ROOT / "index.html")


@app.get("/api/models")
def models():
    return catalog.inventory()


@app.get("/api/usage")
def usage():
    global peak
    used = None
    if gpu:
        used = nv.nvmlDeviceGetMemoryInfo(gpu).used
        peak = max(peak, used)
    t = perf_counter()
    busy = sum(max(0, b - max(a, t - 10)) for a, b in runs.copy())
    return {
        "gpu": nv.nvmlDeviceGetName(gpu) if gpu else None,
        "gpuBytes": used,
        "gpuPeakBytes": peak,
        "wasmBytes": None,
        "rss": psutil.Process().memory_info().rss,
        "modelBusy": min(1, busy / 10),
    }


@app.post("/api/models/{key}")
async def download(key: str):
    if key not in catalog.FILES:
        raise HTTPException(404)
    queue = asyncio.Queue()
    loop = asyncio.get_running_loop()

    def send(data):
        loop.call_soon_threadsafe(queue.put_nowait, data)

    def work():
        try:
            catalog.install(key, lambda got, total: send({"got": got, "total": total}))
        except (OSError, ValueError, httpx.HTTPError) as err:
            send({"error": str(err).splitlines()[0]})
        finally:
            send(None)

    async def stream():
        task = asyncio.create_task(run_in_threadpool(work))
        while (item := await queue.get()) is not None:
            yield json.dumps(item) + "\n"
        await task

    return StreamingResponse(stream(), media_type="application/x-ndjson")


@app.delete("/api/models/{key}")
def remove(key: str):
    global active, voice, config
    if key not in catalog.FILES:
        raise HTTPException(404)
    with lock:
        if config and key == config[0]:
            active = config = None
        elif key == "voice":
            voice = None
        elif key == "rt" or key in catalog.TRANSLATIONS:
            translator.remove(key)
            return True
        catalog.remove(key)
    return True


def get_engine(opts):
    global active, config
    key = opts["model"]
    cuda = bool(gpu and opts.get("gpu"))
    wanted = (key, cuda, cuda and opts.get("half", True), cuda and opts.get("decoderGpu", False))
    if config != wanted:
        active = config = None
        active = engine.Speech(*wanted)
        config = wanted
    return active


@app.post("/api/load")
def load(opts: dict):
    with lock:
        try:
            model = get_engine(opts)
        except Exception as e:
            raise HTTPException(422, str(e)) from e
        return {
            "device": "cuda" if config[1] else "cpu",
            "decoderDevice": "CUDA" if config[3] else "CPU",
            "encoderFile": model.encoder_file,
            "persisted": True,
            "source": "from local disk",
        }


@app.websocket("/api/speech")
async def speech(ws: WebSocket):
    if not same_origin(ws):
        return await ws.close()
    await ws.accept()
    try:
        opts = await ws.receive_json()
        audio = pcm(await ws.receive_bytes())
        loop = asyncio.get_running_loop()

        def emit(text):
            asyncio.run_coroutine_threadsafe(ws.send_json({"partial": text}), loop).result(timeout=15)

        def run():
            with lock:
                start = perf_counter()
                try:
                    return get_engine(opts).run(
                        audio,
                        opts.get("language"),
                        opts["mode"],
                        opts["timestamps"],
                        emit if opts["partial"] else lambda _: None,
                    )
                finally:
                    runs.append((start, perf_counter()))

        result = await run_in_threadpool(run)
        await ws.send_json({"result": result})
        await ws.close()
    except WebSocketDisconnect:
        pass
    except Exception as e:  # noqa: BLE001 - relay native provider failures over the socket
        try:
            await ws.send_json({"error": str(e)})
            await ws.close()
        except (RuntimeError, WebSocketDisconnect):
            pass


def pcm(data):
    samples = np.frombuffer(data, dtype="<f4")
    if not 320 <= len(samples) <= 16000 * 36 or not np.isfinite(samples).all():
        raise ValueError("Expected 16 kHz mono PCM, 20 ms to 36 seconds")
    return samples


@app.post("/api/voice")
async def voiceprint(req: Request):
    audio = pcm(await req.body())

    def run():
        global voice
        with lock:
            if voice is None:
                voice = engine.session(MODELS / "voice/voice.onnx", False)
            start = perf_counter()
            vec = engine.embed(voice, audio)
            runs.append((start, perf_counter()))
            return {"print": vec, "ms": (perf_counter() - start) * 1000}

    return await run_in_threadpool(run)


@app.post("/api/translate")
def translate(data: dict):
    try:
        return translator.translate(data["texts"], data["from"], data["to"])
    except Exception as e:
        raise HTTPException(422, str(e)) from e


def infer(opts, audio, emit=None):
    with lock:
        start = perf_counter()
        try:
            speech = get_engine(opts)
            return speech.run(
                audio, opts.get("language"), opts["mode"], opts["timestamps"], emit or (lambda _: None)
            )
        except Exception as exc:
            raise transcriptions.RequestError(
                f"Cannot run {opts['model']}. Check the local model installation.",
                503,
                "model",
            ) from exc
        finally:
            runs.append((start, perf_counter()))


def infer_file(model, audio, language, timestamps):
    return infer(
        {"model": model, "language": language, "mode": "verbatim", "timestamps": timestamps}, audio
    )


@app.websocket(transcriptions.PATH)
async def transcribe_stream(ws: WebSocket):
    if not same_origin(ws):
        return await ws.close()
    await streaming.session(ws, infer)


@app.post(transcriptions.PATH)
async def transcribe_file(request: Request):
    return await transcriptions.handle(request, infer_file)
