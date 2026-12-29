import asyncio
import json
import os
import secrets
import threading
from collections import deque
from contextlib import asynccontextmanager
from pathlib import Path
from time import perf_counter
from urllib.parse import urlsplit

import httpx
import numpy as np
import psutil
import pynvml as nv
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    RedirectResponse,
    StreamingResponse,
)
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from . import (
    autostart,
    batch,
    catalog,
    online,
    projects,
    realtime,
    recent,
    service,
    streaming,
    transcriptions,
    tts_api,
    watch,
)
from .bergamot import Translator
from .catalog import ROOT
from .media import Expired, refs
from .runtime import Busy, Runtime
from .tts import decode_wav_mono
from .tts_runtime import TtsRuntime


def _install_proactor_reset_filter(loop: asyncio.AbstractEventLoop) -> None:
    """Ignore benign WinError 10054 raised by CPython's Proactor _call_connection_lost callback."""
    previous = loop.get_exception_handler()

    def handler(current_loop: asyncio.AbstractEventLoop, context: dict) -> None:
        exc = context.get("exception")
        handle = context.get("handle")
        if isinstance(exc, ConnectionResetError) and handle is not None:
            callback = getattr(handle, "_callback", None)
            if getattr(callback, "__name__", "") == "_call_connection_lost":
                return
        if previous is not None:
            previous(current_loop, context)
        else:
            current_loop.default_exception_handler(context)

    loop.set_exception_handler(handler)


@asynccontextmanager
async def lifespan(app):
    if os.name == "nt":
        _install_proactor_reset_filter(asyncio.get_running_loop())
    batch.queue.attach(runtime, lock=_PROJECT_LOCK)
    watch.watcher.attach(batch.queue)
    try:
        yield
    finally:
        public_listener.stop()
        watch.watcher.stop()
        batch.queue.stop()
        tts_runtime.unload()
        runtime.unload()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None)
app.mount("/assets", StaticFiles(directory=ROOT / "assets"))
for directory in ["js", "assets"]:
    app.mount("/legacy/" + directory, StaticFiles(directory=ROOT / directory))

gpu = None
if os.environ.get("CUDA_VISIBLE_DEVICES") != "-1":
    try:
        nv.nvmlInit()
        gpu = nv.nvmlDeviceGetHandleByIndex(0)
    except nv.NVMLError:
        pass

translator = Translator()
runtime = Runtime(gpu)
tts_runtime = TtsRuntime(gpu, runtime.settings)
public_listener = service.PublicListener()
_internal_port: int | None = None
_desktop_token: str | None = None
_DESKTOP_COOKIE = "phonomill_desktop"
_DESKTOP_ONLY_SETTING_KEYS = frozenset(
    {"youtubeEnabled", "ytDlpPath", "onlineDownloadsDir", "onlineMaxMb", "onlineTimeoutSec"}
)


def init_desktop_token() -> str:
    global _desktop_token
    _desktop_token = secrets.token_urlsafe(32)
    return _desktop_token


def request_scope(request: Request) -> str:
    """Classify a request into 'desktop', 'localhost', or 'remote'."""
    client_host = request.client.host if request.client else None
    server = request.scope.get("server")
    server_port = server[1] if server else None
    if _internal_port is not None:
        if server_port == _internal_port and (
            service.is_loopback(client_host) or client_host == "testclient"
        ):
            if _desktop_token is None or request.cookies.get(_DESKTOP_COOKIE) == _desktop_token:
                return "desktop"
    elif client_host == "testclient":
        return "desktop"
    if service.is_loopback(client_host):
        return "localhost"
    return "remote"


def _require_desktop(request: Request) -> None:
    if request_scope(request) != "desktop":
        raise HTTPException(403, "Desktop session required")


def _require_local(request: Request) -> None:
    if request_scope(request) not in ("desktop", "localhost"):
        raise HTTPException(403, "Local access required")


runs = deque(maxlen=500)
peak = 0
# Serializes project revision check-and-write so two PUTs cannot both win the
# same revision, and keeps the file I/O off the event loop.
_PROJECT_LOCK = threading.Lock()


def same_origin(req):
    origin = req.headers.get("origin")
    return not origin or urlsplit(origin).netloc == req.headers.get("host")


_SECURITY_HEADERS = (
    (b"cross-origin-embedder-policy", b"credentialless"),
    (b"cross-origin-opener-policy", b"same-origin"),
    (b"cross-origin-resource-policy", b"same-origin"),
    (b"cache-control", b"no-cache"),
)


class _SecurityHeadersMiddleware:
    """Pure ASGI middleware so request.is_disconnected() sees http.disconnect immediately."""

    def __init__(self, asgi_app):
        self.app = asgi_app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        req = Request(scope)
        cfg = runtime.settings.get()
        client_host = req.client.host if req.client else None
        if not service.is_client_allowed(
            client_host,
            lan_enabled=bool(cfg["lanEnabled"]),
            internet_enabled=bool(cfg["internetEnabled"]),
        ):
            resp = JSONResponse({"detail": "Client IP not allowed by current network scope"}, 403)
            await resp(scope, receive, send)
            return
        if req.method not in ("GET", "HEAD") and (
            not same_origin(req)
            or (
                req.url.path not in (transcriptions.PATH, tts_api.SPEECH_PATH)
                and req.headers.get("x-phonomill") != "1"
            )
        ):
            resp = JSONResponse({"detail": "Local requests only"}, 403)
            await resp(scope, receive, send)
            return

        async def _send_with_headers(message):
            if message["type"] == "http.response.start":
                raw_headers = list(message.get("headers") or [])
                existing = {k.lower() for k, _ in raw_headers}
                for hk, hv in _SECURITY_HEADERS:
                    if hk not in existing:
                        raw_headers.append((hk, hv))
                    else:
                        raw_headers = [(k, hv if k.lower() == hk else v) for k, v in raw_headers]
                message = {**message, "headers": raw_headers}
            await send(message)

        await self.app(scope, receive, _send_with_headers)


app.add_middleware(_SecurityHeadersMiddleware)


BUILD_MISSING = """<!doctype html><html lang="en"><meta charset="utf-8"><title>Phonomill</title>
<h1>The WebUI has not been built</h1>
<p>Run <code>npm ci</code> and <code>npm run build:browser</code> or <code>npm run build:desktop</code> in <code>frontend</code>, then reload.</p>
<p>The <a href="/legacy/">original WebUI</a> works without a build.</p></html>"""
_ANGULAR_ROUTES = {"", "home", "editor", "tts", "online", "batch", "folders", "api", "settings", "settings/models"}


def _resolve_dist(base):
    nested = base / "browser"
    if (nested / "index.html").is_file():
        return nested
    if (base / "index.html").is_file():
        return base
    return None


def _angular_dist_dir():
    return _resolve_dist(ROOT / "frontend" / "dist" / "browser")


def _desktop_dist_dir():
    return _resolve_dist(ROOT / "frontend" / "dist" / "desktop")


def _serve_dist(dist_dir, rel):
    """Serve rel from dist_dir, or None when it is neither a route nor a file."""
    if rel in _ANGULAR_ROUTES:
        if dist_dir is None:
            return HTMLResponse(BUILD_MISSING, 503)
        return FileResponse(dist_dir / "index.html")
    if dist_dir is not None:
        candidate = (dist_dir / rel).resolve()
        if candidate.parent == dist_dir.resolve() and candidate.is_file():
            return FileResponse(candidate)
    return None


# The original WebUI loads its scripts and samples from relative paths, so the final slash matters.
@app.get("/legacy")
def legacy_redirect(req: Request):
    query = f"?{req.url.query}" if req.url.query else ""
    return RedirectResponse("/legacy/" + query)


@app.get("/legacy/")
def legacy():
    return FileResponse(ROOT / "index.html")


# Registered before the catch-all so /desktop and its files win over /{path}.
@app.get("/desktop")
def desktop_root():
    return RedirectResponse("/desktop/")


@app.get("/desktop/")
@app.get("/desktop/settings/models")
@app.get("/desktop/{path}")
def desktop(request: Request, path: str = ""):
    if request.url.path.endswith("/settings/models"):
        path = "settings/models"
    if _internal_port is not None:
        server = request.scope.get("server")
        if not server or server[1] != _internal_port:
            raise HTTPException(404)
    res = _serve_dist(_desktop_dist_dir(), path)
    if res is None:
        raise HTTPException(404)
    if _desktop_token is not None:
        res.set_cookie(
            _DESKTOP_COOKIE,
            _desktop_token,
            httponly=True,
            samesite="strict",
            path="/",
        )
    return res


# One segment only: nested paths such as /api/engine keep their own routes and 404s.
@app.get("/")
@app.get("/settings/models")
@app.get("/{path}")
def webui(request: Request, path: str = ""):
    if request.url.path == "/settings/models":
        path = "settings/models"
    if _internal_port is not None:
        server = request.scope.get("server")
        if server and server[1] == _internal_port:
            raise HTTPException(404)
    res = _serve_dist(_angular_dist_dir(), path)
    if res is None:
        raise HTTPException(404)
    return res


@app.get("/api/capabilities")
def get_capabilities(request: Request):
    return service.capabilities_for_scope(request_scope(request))


# Media is served straight from disk; the ref hides the path and Range lets players seek.
@app.get("/api/media/{ref}")
@app.head("/api/media/{ref}")
def media(ref: str, request: Request):
    _require_local(request)
    if not same_origin(request):
        raise HTTPException(403)
    site = request.headers.get("sec-fetch-site")
    if site is not None and site not in ("same-origin", "none"):
        raise HTTPException(403)
    try:
        path = refs.resolve(ref)
    except KeyError:
        raise HTTPException(404)
    except Expired:
        raise HTTPException(410)
    return FileResponse(path)


def _media_project_path(ref: str, request: Request) -> Path:
    _require_local(request)
    if not same_origin(request):
        raise HTTPException(403)
    site = request.headers.get("sec-fetch-site")
    if site is not None and site not in ("same-origin", "none"):
        raise HTTPException(403)
    try:
        media = refs.resolve(ref)
    except KeyError:
        raise HTTPException(404)
    except Expired:
        raise HTTPException(410)
    return projects.project_path(media)


@app.get("/api/media/{ref}/project")
def get_project(ref: str, request: Request):
    path = _media_project_path(ref, request)
    if not path.is_file():
        raise HTTPException(404)
    try:
        return projects.load(path)
    except projects.ProjectError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.put("/api/media/{ref}/project")
async def put_project(ref: str, request: Request):
    path = _media_project_path(ref, request)
    raw = await request.body()
    if len(raw) > projects.MAX_BYTES:
        raise HTTPException(413, "Project body too large")
    try:
        body = json.loads(raw)
    except ValueError as exc:
        raise HTTPException(422, f"Invalid JSON: {exc}") from exc
    try:
        projects.validate(body)
    except projects.ProjectError as exc:
        raise HTTPException(422, str(exc)) from exc

    def commit() -> dict:
        with _PROJECT_LOCK:
            current = _stored_revision(path)
            if body["revision"] != current:
                raise HTTPException(409, f"Revision conflict: stored {current}")
            media = refs.resolve(ref)
            doc = projects.build(body, media, current + 1)
            projects.save(path, doc)
            recent.recent_store.record(
                media,
                project_path=path,
                duration_sec=doc.get("duration"),
                complete=doc.get("complete"),
                speaker_count=len(doc.get("speakers") or []) or 1,
            )
            return doc

    return await run_in_threadpool(commit)


def _stored_revision(path: Path) -> int:
    if not path.is_file():
        return 0
    try:
        return projects.load(path)["revision"]
    except projects.ProjectError:
        return -1


def _require_same_origin(request: Request) -> None:
    if not same_origin(request):
        raise HTTPException(403)
    site = request.headers.get("sec-fetch-site")
    if site is not None and site not in ("same-origin", "none"):
        raise HTTPException(403)


@app.get("/api/recent")
def list_recent(request: Request):
    _require_local(request)
    _require_same_origin(request)
    return {"items": recent.recent_store.list_items()}


@app.post("/api/recent/{item_id}/open")
def open_recent(item_id: str, request: Request):
    _require_local(request)
    _require_same_origin(request)
    entry = recent.recent_store.get_entry(item_id)
    if entry is None:
        raise HTTPException(404, "Recent entry not found")
    media_path = Path(entry.get("mediaPath") or "")
    if not media_path.is_file():
        raise HTTPException(404, "Media file not found on disk")
    info = refs.register(media_path)
    recent.recent_store.record(media_path)
    return info


@app.get("/api/recent/{item_id}/project")
def get_recent_project(item_id: str, request: Request):
    _require_local(request)
    _require_same_origin(request)
    entry = recent.recent_store.get_entry(item_id)
    if entry is None:
        raise HTTPException(404, "Recent entry not found")
    project_path_str = entry.get("projectPath")
    if project_path_str:
        path = Path(project_path_str)
    else:
        media_path = entry.get("mediaPath") or ""
        if not media_path:
            raise HTTPException(404, "Project file not found")
        path = projects.project_path(Path(media_path))
    if not path.is_file():
        raise HTTPException(404, "Project file not found")
    try:
        return projects.load(path)
    except projects.ProjectError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/recent/{item_id}/relocate")
async def relocate_recent(item_id: str, request: Request):
    _require_local(request)
    _require_same_origin(request)
    try:
        body = await request.json()
    except ValueError as exc:
        raise HTTPException(422, f"Invalid JSON: {exc}") from exc
    ref = body.get("ref") if isinstance(body, dict) else None
    if not isinstance(ref, str) or not ref:
        raise HTTPException(422, "ref must be a non-empty string")
    try:
        new_media = refs.resolve(ref)
    except KeyError:
        raise HTTPException(404, "Media reference not found")
    except Expired:
        raise HTTPException(410, "Media reference expired")
    updated = recent.recent_store.relocate(item_id, new_media, projects.project_path(new_media))
    if updated is None:
        raise HTTPException(404, "Recent entry not found")
    return updated


@app.delete("/api/recent/{item_id}")
def delete_recent(item_id: str, request: Request):
    _require_local(request)
    _require_same_origin(request)
    if not recent.recent_store.remove(item_id):
        raise HTTPException(404, "Recent entry not found")
    return {"removed": True}


_BATCH_ACTIONS = ("pause", "resume", "cancel", "retry", "remove", "replace")


@app.get("/api/online/status")
def online_status():
    return online.downloads.status(runtime.settings.get())


@app.post("/api/online/search")
async def online_search(request: Request):
    _require_desktop(request)
    try:
        body = json.loads(await request.body())
    except ValueError as exc:
        raise HTTPException(422, f"Invalid JSON: {exc}") from exc
    if not isinstance(body, dict):
        raise HTTPException(400, "Expected a JSON object")
    query = str(body.get("query") or "").strip()
    source = str(body.get("source") or "youtube").strip()
    if source != "youtube":
        raise HTTPException(400, f"Unsupported server search source: {source}")
    return await run_in_threadpool(online.search_youtube, query, runtime.settings.get())


@app.post("/api/online/preview")
async def online_preview(request: Request):
    _require_desktop(request)
    try:
        body = json.loads(await request.body())
    except ValueError as exc:
        raise HTTPException(422, f"Invalid JSON: {exc}") from exc
    if not isinstance(body, dict):
        raise HTTPException(400, "Expected a JSON object")
    url = str(body.get("url") or "").strip()
    playlist_mode = str(body.get("playlistMode") or "ask")
    try:
        return await run_in_threadpool(online.preview_url, url, runtime.settings.get(), playlist_mode)
    except online.UnsafeUrlError as exc:
        raise HTTPException(400, str(exc)) from exc
    except online.OnlineError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.get("/api/online/downloads")
def online_downloads_list():
    return online.downloads.list_jobs(runtime.settings.get())


@app.post("/api/online/downloads")
async def online_downloads_start(request: Request):
    _require_desktop(request)
    try:
        body = json.loads(await request.body())
    except ValueError as exc:
        raise HTTPException(422, f"Invalid JSON: {exc}") from exc
    if not isinstance(body, dict):
        raise HTTPException(400, "Expected a JSON object")
    try:
        return online.downloads.start_download(body, runtime.settings.get())
    except online.UnsafeUrlError as exc:
        raise HTTPException(400, str(exc)) from exc
    except online.OnlineError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/online/downloads/{job_id}/cancel")
def online_downloads_cancel(job_id: str, request: Request):
    _require_desktop(request)
    if not online.downloads.cancel(job_id):
        raise HTTPException(404, "No such download")
    return online.downloads.list_jobs(runtime.settings.get())


@app.post("/api/online/downloads/{job_id}/open")
def online_downloads_open(job_id: str, request: Request):
    _require_desktop(request)
    opened = online.downloads.open_download(job_id)
    if opened is None:
        raise HTTPException(404, "No finished download to open")
    return opened


@app.post("/api/online/downloads/clear")
def online_downloads_clear(request: Request):
    _require_desktop(request)
    online.downloads.clear_finished()
    return online.downloads.list_jobs(runtime.settings.get())


@app.delete("/api/online/downloads/{job_id}")
def online_downloads_remove(job_id: str, request: Request):
    _require_desktop(request)
    if not online.downloads.remove(job_id):
        raise HTTPException(404, "No finished download to remove")
    return online.downloads.list_jobs(runtime.settings.get())


@app.post("/api/online/proxy")
async def online_proxy(request: Request):
    _require_desktop(request)
    try:
        body = json.loads(await request.body())
    except ValueError as exc:
        raise HTTPException(422, f"Invalid JSON: {exc}") from exc
    url = str((body or {}).get("url") or "").strip() if isinstance(body, dict) else ""
    try:
        result = await run_in_threadpool(online.fetch_rss_or_audio, url, runtime.settings.get())
    except online.UnsafeUrlError as exc:
        raise HTTPException(400, str(exc)) from exc
    except online.OnlineError as exc:
        raise HTTPException(502, str(exc)) from exc
    return StreamingResponse(
        iter([result["body"]]),
        status_code=result["status"],
        media_type=result["contentType"],
    )


@app.get("/api/batch")
def batch_list():
    return batch.queue.list()


@app.post("/api/batch/clear")
def batch_clear(request: Request):
    _require_desktop(request)
    batch.queue.clear_finished()
    return batch.queue.list()


@app.post("/api/batch/{job_id}/{action}")
def batch_action(job_id: str, action: str, request: Request):
    _require_desktop(request)
    if action not in _BATCH_ACTIONS or batch.queue.job(job_id) is None:
        raise HTTPException(404, "No such job")
    getattr(batch.queue, action)(job_id)
    return batch.queue.list()


@app.put("/api/batch/order")
async def batch_order(request: Request):
    _require_desktop(request)
    try:
        body = json.loads(await request.body())
    except ValueError as exc:
        raise HTTPException(422, f"Invalid JSON: {exc}") from exc
    order = body.get("order")
    if not isinstance(order, list) or not all(isinstance(i, str) for i in order):
        raise HTTPException(400, "Expected an order array of job ids")
    batch.queue.reorder(order)
    return batch.queue.list()


@app.post("/api/batch/open")
async def batch_open(request: Request):
    _require_desktop(request)
    try:
        body = json.loads(await request.body())
    except ValueError as exc:
        raise HTTPException(422, f"Invalid JSON: {exc}") from exc
    opened = batch.queue.open(body.get("id", ""))
    if opened is None:
        raise HTTPException(404, "No finished output to open")
    return opened


@app.get("/api/watch")
def watch_list():
    return watch.watcher.list()


@app.post("/api/watch")
async def watch_create(request: Request):
    _require_desktop(request)
    try:
        body = json.loads(await request.body())
    except ValueError as exc:
        raise HTTPException(422, f"Invalid JSON: {exc}") from exc
    if not isinstance(body, dict):
        raise HTTPException(400, "Invalid JSON object")
    try:
        return watch.watcher.create(body)
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@app.patch("/api/watch/{rule_id}")
async def watch_update(rule_id: str, request: Request):
    _require_desktop(request)
    try:
        body = json.loads(await request.body())
    except ValueError as exc:
        raise HTTPException(422, f"Invalid JSON: {exc}") from exc
    if not isinstance(body, dict):
        raise HTTPException(400, "Invalid JSON object")
    updated = watch.watcher.update(rule_id, body)
    if updated is None:
        raise HTTPException(404, "No such watched folder")
    return updated


@app.delete("/api/watch/{rule_id}")
def watch_delete(rule_id: str, request: Request):
    _require_desktop(request)
    if not watch.watcher.delete(rule_id):
        raise HTTPException(404, "No such watched folder")
    return watch.watcher.list()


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
        "cudaAvailable": bool(gpu and catalog.cuda_libraries_available()),
        "gpuBytes": used,
        "gpuPeakBytes": peak,
        "wasmBytes": None,
        "rss": psutil.Process().memory_info().rss,
        "modelBusy": min(1, busy / 10),
    }


@app.post("/api/models/{key}")
async def download(key: str, request: Request):
    _require_local(request)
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
def remove(key: str, request: Request):
    _require_local(request)
    if key not in catalog.FILES:
        raise HTTPException(404)
    if key == "rt" or key in catalog.TRANSLATIONS:
        translator.remove(key)
    else:
        try:
            runtime.remove(key)
        except Busy as exc:
            raise HTTPException(409, str(exc)) from exc
    return True


@app.get("/api/settings")
def get_settings():
    return runtime.get_settings()


@app.put("/api/settings")
async def put_settings(request: Request):
    _require_local(request)
    try:
        body = json.loads(await request.body())
    except ValueError as exc:
        raise HTTPException(422, f"Invalid JSON: {exc}") from exc
    if isinstance(body, dict) and request_scope(request) != "desktop":
        restricted = sorted(k for k in body if k in _DESKTOP_ONLY_SETTING_KEYS)
        if restricted:
            raise HTTPException(
                403,
                f"Desktop session required to change online settings: {', '.join(restricted)}",
            )
    try:
        return runtime.update_settings(body)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except OSError as exc:
        raise HTTPException(503, f"Could not write settings: {exc}") from exc


@app.get("/api/autostart")
def get_autostart(request: Request):
    _require_local(request)
    return {"enabled": autostart.is_enabled(), "supported": autostart.is_supported()}


@app.put("/api/autostart")
async def put_autostart(request: Request):
    _require_local(request)
    try:
        body = json.loads(await request.body())
    except ValueError as exc:
        raise HTTPException(422, f"Invalid JSON: {exc}") from exc
    if not isinstance(body, dict) or type(body.get("enabled")) is not bool:
        raise HTTPException(422, "Expected JSON object with boolean 'enabled'")
    try:
        enabled = autostart.set_enabled(body["enabled"])
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except OSError as exc:
        raise HTTPException(503, f"Could not update startup setting: {exc}") from exc
    return {"enabled": enabled, "supported": autostart.is_supported()}


@app.get("/api/service")
def get_service():
    return public_listener.status(runtime.settings)


@app.put("/api/service")
async def put_service(request: Request):
    _require_local(request)
    try:
        body = json.loads(await request.body())
    except ValueError as exc:
        raise HTTPException(422, f"Invalid JSON: {exc}") from exc
    if not isinstance(body, dict):
        raise HTTPException(422, "Expected a JSON object")
    patch = {
        k: body[k] for k in ("apiEnabled", "port", "lanEnabled", "internetEnabled") if k in body
    }
    if patch.get("apiEnabled") is False and request_scope(request) != "desktop":
        raise HTTPException(403, "Desktop session required to disable the API & WebUI service")
    prev = runtime.settings.get()
    try:
        saved = runtime.settings.save(patch)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except OSError as exc:
        raise HTTPException(503, f"Could not write settings: {exc}") from exc
    try:
        await run_in_threadpool(
            public_listener.reconfigure,
            app,
            enabled=bool(saved["apiEnabled"]),
            port=int(saved["port"]),
            lan_enabled=bool(saved["lanEnabled"]),
            internet_enabled=bool(saved["internetEnabled"]),
        )
    except OSError as exc:
        runtime.settings.save(prev)
        raise HTTPException(409, str(exc)) from exc
    return public_listener.status(runtime.settings)


@app.get("/api/engine")
def status():
    return runtime.status()


@app.post("/api/unload")
def unload(request: Request):
    _require_local(request)
    runtime.unload()
    return runtime.status()


@app.post("/api/load")
def load(opts: dict, request: Request):
    _require_local(request)
    try:
        return runtime.load(opts)
    except Busy as exc:
        raise HTTPException(409, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(422, str(exc)) from exc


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

        async with runtime.reserve(opts):
            result = await run_in_threadpool(infer, opts, audio, emit if opts["partial"] else None)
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

    start = perf_counter()
    vec = await run_in_threadpool(runtime.run, None, audio)
    runs.append((start, perf_counter()))
    return {"print": vec, "ms": (perf_counter() - start) * 1000}


@app.post("/api/translate")
def translate(data: dict):
    try:
        return translator.translate(data["texts"], data["from"], data["to"])
    except Exception as e:
        raise HTTPException(422, str(e)) from e


def infer(opts, audio, emit=None):
    start = perf_counter()
    try:
        return runtime.run(opts, audio, emit)
    except Exception as exc:
        raise transcriptions.RequestError(
            f"Cannot run {opts['model']}. Check the local model installation and device.",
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
        return await ws.close(code=4403)
    if not runtime.settings.get()["apiEnabled"] and not ws.headers.get("origin"):
        return await ws.close(code=4403)
    batch.live.enter()
    try:
        await streaming.session(ws, infer, runtime.reserve)
    finally:
        batch.live.exit()


@app.websocket(realtime.PATH)
async def transcribe_realtime(ws: WebSocket):
    cfg = runtime.settings.get()
    client_host = ws.client.host if ws.client else None
    if not service.is_client_allowed(
        client_host,
        lan_enabled=bool(cfg["lanEnabled"]),
        internet_enabled=bool(cfg["internetEnabled"]),
    ):
        return await ws.close(code=4403)
    if not same_origin(ws):
        return await ws.close(code=4403)
    if not cfg["apiEnabled"] and not ws.headers.get("origin"):
        return await ws.close(code=4403)
    batch.live.enter()
    try:
        await realtime.session(ws, infer, runtime.reserve, runtime.settings.get)
    finally:
        batch.live.exit()


def require_api(request):
    if not runtime.settings.get()["apiEnabled"] and not (
        same_origin(request) and request.headers.get("x-phonomill") == "1"
    ):
        raise HTTPException(403, "External Whisper API is disabled")


@app.post(transcriptions.PATH)
async def transcribe_file(request: Request):
    require_api(request)
    configured = str(runtime.settings.get()["model"])
    return await transcriptions.handle(request, infer_file, runtime.reserve, configured)


@app.get("/v1/models")
def api_models(request: Request):
    require_api(request)
    inv = catalog.inventory()
    items = transcriptions.model_list(inv, runtime.settings.get()["model"])
    data = [{**item, "kind": "stt"} for item in items.values()]
    for alias in ("tts-1", "tts-1-hd", "gpt-4o-mini-tts"):
        data.append({"id": alias, "object": "model", "owned_by": "phonomill", "kind": "tts"})
    for key in catalog.TTS_MODELS:
        entry = inv.get(key, {})
        installed = bool(entry.get("size")) and entry.get("have") == entry.get("size")
        data.append({"id": key, "object": "model", "owned_by": "phonomill", "installed": installed, "kind": "tts"})
    return {"object": "list", "data": data}


@app.get("/v1/models/{name}")
def api_model(request: Request, name: str):
    require_api(request)
    items = transcriptions.model_list(catalog.inventory(), runtime.settings.get()["model"])
    if name in items:
        return {**items[name], "kind": "stt"}
    if name in catalog.TTS_MODELS or name in ("tts-1", "tts-1-hd", "gpt-4o-mini-tts"):
        return {"id": name, "object": "model", "owned_by": "phonomill", "kind": "tts"}
    error = transcriptions.RequestError("Model not found or not installed.", 404, "model")
    return transcriptions.error_response(error, "model_not_found")


@app.post(tts_api.SPEECH_PATH)
async def api_audio_speech(request: Request):
    require_api(request)
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        return JSONResponse({"error": {"message": "Invalid JSON body"}}, 400)
    return await tts_api.handle_openai_speech(body, tts_runtime, request=request)


@app.get(tts_api.VOICES_PATH)
def api_audio_voices(request: Request):
    require_api(request)
    return {"voices": tts_runtime.list_voices()}


@app.websocket(tts_api.ELEVENLABS_WS_PATH)
async def ws_elevenlabs_tts(ws: WebSocket, voice_id: str):
    cfg = runtime.settings.get()
    client_host = ws.client.host if ws.client else None
    if not service.is_client_allowed(
        client_host,
        lan_enabled=bool(cfg["lanEnabled"]),
        internet_enabled=bool(cfg["internetEnabled"]),
    ):
        return await ws.close(code=4403)
    if not same_origin(ws):
        return await ws.close(code=4403)
    if not cfg["apiEnabled"] and not ws.headers.get("origin"):
        return await ws.close(code=4403)
    await tts_api.handle_elevenlabs_ws(ws, voice_id, tts_runtime)


@app.websocket(tts_api.DEEPGRAM_WS_PATH)
async def ws_deepgram_tts(ws: WebSocket):
    cfg = runtime.settings.get()
    client_host = ws.client.host if ws.client else None
    if not service.is_client_allowed(
        client_host,
        lan_enabled=bool(cfg["lanEnabled"]),
        internet_enabled=bool(cfg["internetEnabled"]),
    ):
        return await ws.close(code=4403)
    if not same_origin(ws):
        return await ws.close(code=4403)
    if not cfg["apiEnabled"] and not ws.headers.get("origin"):
        return await ws.close(code=4403)
    await tts_api.handle_deepgram_ws(ws, tts_runtime)


# --- Internal UI TTS endpoints ---


@app.get("/api/tts/status")
def api_tts_status():
    return {
        **tts_runtime.status(),
        "models": catalog.TTS_META,
        "voices": tts_runtime.list_voices(),
        "cudaAvailable": gpu is not None and catalog.cuda_libraries_available(),
        "hasGpu": gpu is not None,
    }


@app.post("/api/tts/load")
async def api_tts_load(request: Request):
    _require_local(request)
    body = await request.json() if await request.body() else {}
    try:
        return await run_in_threadpool(tts_runtime.load, body)
    except Busy as exc:
        raise HTTPException(409, str(exc)) from exc
    except (ValueError, FileNotFoundError, RuntimeError) as exc:
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/tts/unload")
def api_tts_unload(request: Request):
    _require_local(request)
    tts_runtime.unload()
    return tts_runtime.status()


@app.post("/api/tts/cancel")
def api_tts_cancel():
    tts_runtime.cancel()
    return {"cancelled": True}


@app.post("/api/tts/synthesize")
async def api_tts_synthesize(request: Request):
    body = await request.json()
    return await tts_api.handle_openai_speech(body, tts_runtime, request=request)


@app.post("/api/tts/benchmark")
async def api_tts_benchmark(request: Request):
    _require_local(request)
    body = await request.json()
    model = str(body.get("model") or "")
    device = str(body.get("device") or "cpu").lower()
    threads = int(body.get("threads") or runtime.settings.get().get("ttsThreads", 4))
    if model not in catalog.TTS_MODELS:
        raise HTTPException(400, f"Unknown TTS model: {model!r}")
    try:
        return await run_in_threadpool(tts_runtime.benchmark, model, device, threads)
    except Busy as exc:
        raise HTTPException(409, str(exc)) from exc
    except (ValueError, FileNotFoundError, RuntimeError) as exc:
        raise HTTPException(400, str(exc)) from exc


@app.get("/api/tts/voices")
def api_tts_voices():
    return {"voices": tts_runtime.list_voices()}


@app.post("/api/tts/voices/register")
async def api_tts_register_voice(request: Request):
    _require_local(request)
    form = await request.form()
    name = str(form.get("name") or "")
    transcript = str(form.get("transcript") or "")
    start_s = float(form.get("start_s") or 0.0)
    end_raw = form.get("end_s")
    end_s = float(end_raw) if end_raw not in (None, "") else None
    upload = form.get("audio")
    if upload is None or not hasattr(upload, "read"):
        raise HTTPException(400, "Missing 'audio' file upload.")
    raw = await upload.read()
    try:
        audio_f32, _orig_dur = decode_wav_mono(raw)
        meta = await run_in_threadpool(
            tts_runtime.register_voice,
            name=name,
            transcript=transcript,
            audio_f32=audio_f32,
            sample_rate=44100,
            start_s=start_s,
            end_s=end_s,
        )
        return meta
    except Busy as exc:
        raise HTTPException(409, str(exc)) from exc
    except (ValueError, FileNotFoundError, RuntimeError) as exc:
        raise HTTPException(400, str(exc)) from exc


@app.delete("/api/tts/voices/{name}")
def api_tts_delete_voice(request: Request, name: str):
    _require_local(request)
    try:
        deleted = tts_runtime.delete_voice(name)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    if not deleted:
        raise HTTPException(404, "Voice profile not found.")
    return {"deleted": name}
