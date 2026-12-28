"""Desktop window and the narrow native bridge exposed to JavaScript.

pywebview is imported lazily so this module imports on servers without a
GUI toolkit. Only ``open_media``, ``save``, ``release``, ``add_to_batch``
and ``add_folder_to_batch`` are public; pywebview exposes every public
attribute of the js_api object, so everything else is prefixed with an
underscore to keep it out of the JavaScript surface.
"""

import base64
import json
import os
import tempfile
import threading
import time
import webbrowser
from pathlib import Path, PureWindowsPath
from urllib.parse import urlsplit

from . import batch, projects, recent
from .media import AUDIO, VIDEO, refs
from .tray import ICON_PATH, TrayController

START_TIMEOUT = 30
_MEDIA_EXTS = ";".join("*." + ext[1:] for ext in sorted(AUDIO | VIDEO))
_MEDIA_FILTER = f"Media ({_MEDIA_EXTS})"


def storage_dir():
    """Per-user directory for webview cookies and site data."""
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
        return os.path.join(base, "Phonomill", "webview")
    base = os.environ.get("XDG_DATA_HOME") or os.path.join(os.path.expanduser("~"), ".local", "share")
    return os.path.join(base, "phonomill", "webview")


FLUSH_TIMEOUT = 3.0


class WindowCloser:
    """Intercept close clicks to show the in-app modal, or flush and destroy on quit.

    evaluate_js needs the UI thread the closing handler runs on, and the flush
    promise is not awaited there, so the flush happens on a worker: the handler
    cancels the close, the worker waits at most FLUSH_TIMEOUT for the flush
    callback, then sets the done flag and destroys the window. A second close
    click while the worker runs is ignored.
    """

    def __init__(self, window, timeout=FLUSH_TIMEOUT):
        self._window = window
        self._timeout = timeout
        self._done = threading.Event()
        self._force_quit = threading.Event()
        self._lock = threading.Lock()
        self._started = False

    def on_closing(self):
        if self._done.is_set():
            return  # the flush finished; let the window close
        if self._force_quit.is_set():
            self._start_flush()
            return False
        threading.Thread(target=self._request_close, daemon=True).start()
        return False

    def quit(self):
        self._force_quit.set()
        self._start_flush()

    def _start_flush(self):
        with self._lock:
            if not self._started:
                self._started = True
                threading.Thread(target=self._flush_then_destroy, daemon=True).start()

    def _request_close(self):
        self._window.evaluate_js(
            "window.__phonomillRequestClose && window.__phonomillRequestClose();"
        )

    def _flush_then_destroy(self):
        settled = threading.Event()

        def callback(result):
            settled.set()

        # finally so a hung or throwing evaluate_js still destroys after the bound.
        try:
            self._window.evaluate_js(
                "window.__phonomillFlushProjects && window.__phonomillFlushProjects();",
                callback=callback,
            )
        finally:
            settled.wait(self._timeout)
            self._done.set()
            self._window.destroy()


class Bridge:
    def __init__(self, url, queue=None, on_minimize=None, on_quit=None):
        self._window = None
        self._url = url
        self._media_dir = None
        self._queue = queue
        self._on_minimize = on_minimize
        self._on_quit = on_quit

    @property
    def _batch(self):
        return self._queue if self._queue is not None else batch.queue

    def _desktop_origin(self):
        current = urlsplit(self._window.get_current_url() or "")
        expected = urlsplit(self._url)
        if (
            current.scheme != expected.scheme
            or current.netloc != expected.netloc
            or not current.path.startswith("/desktop/")
        ):
            raise PermissionError("The bridge is only available from the desktop window")

    def open_media(self):
        self._desktop_origin()
        import webview

        result = self._window.create_file_dialog(
            webview.FileDialog.OPEN,
            directory=self._media_dir or "",
            file_types=(_MEDIA_FILTER, "All files (*.*)"),
        )
        if not result:
            return None
        path = result[0] if isinstance(result, (list, tuple)) else result
        self._media_dir = str(Path(path).parent)
        info = refs.register(path)
        recent.recent_store.record(path)
        return info

    def _pick(self, dialog_type, allow_multiple=False):
        result = self._window.create_file_dialog(
            dialog_type,
            directory=self._media_dir or "",
            allow_multiple=allow_multiple,
            file_types=(_MEDIA_FILTER, "All files (*.*)"),
        )
        if not result:
            return []
        if isinstance(result, (list, tuple)):
            return [str(item) for item in result]
        return [str(result)]

    def add_to_batch(self, options=None):
        self._desktop_origin()
        import webview

        opts = options if isinstance(options, dict) else None
        return self._batch.add(self._pick(webview.FileDialog.OPEN, allow_multiple=True), options=opts)

    def add_folder_to_batch(self, options=None):
        self._desktop_origin()
        import webview

        picked = self._pick(webview.FileDialog.FOLDER, allow_multiple=False)
        if not picked:
            return None
        opts = options if isinstance(options, dict) else None
        return self._batch.add_folder(picked[0], options=opts)

    def pick_watch_folder(self):
        self._desktop_origin()
        import webview

        picked = self._pick(webview.FileDialog.FOLDER, allow_multiple=False)
        if not picked:
            return None
        return picked[0]

    def pick_executable(self):
        self._desktop_origin()
        import webview

        file_types = (
            ("Executable (*.exe;*.cmd;*.bat)", "All files (*.*)")
            if os.name == "nt"
            else ("All files (*.*)",)
        )
        result = self._window.create_file_dialog(
            webview.FileDialog.OPEN,
            allow_multiple=False,
            file_types=file_types,
        )
        if not result:
            return None
        return result[0] if isinstance(result, (list, tuple)) else result

    def save(self, filename, content):
        self._desktop_origin()
        import webview

        # PureWindowsPath splits on both separators on every platform.
        base = PureWindowsPath(filename).name
        if not base:
            return False
        suffix = PureWindowsPath(base).suffix[1:]
        kind = (f"{suffix.upper()} (*.{suffix})",) if suffix.isalnum() else ()
        result = self._window.create_file_dialog(
            webview.FileDialog.SAVE,
            directory=self._media_dir or "",
            save_filename=base,
            file_types=(*kind, "All files (*.*)"),
        )
        if not result:
            return False
        path = result[0] if isinstance(result, (list, tuple)) else result
        self._write(path, content)
        return True

    def save_binary(self, filename, base64_data, project_json=None):
        self._desktop_origin()
        import webview

        base = PureWindowsPath(filename).name
        if not base:
            return None
        suffix = PureWindowsPath(base).suffix[1:]
        kind = (f"{suffix.upper()} (*.{suffix})",) if suffix.isalnum() else ()
        result = self._window.create_file_dialog(
            webview.FileDialog.SAVE,
            directory=self._media_dir or "",
            save_filename=base,
            file_types=(*kind, "All files (*.*)"),
        )
        if not result:
            return None
        path_str = result[0] if isinstance(result, (list, tuple)) else result
        target = Path(path_str)
        data = base64.b64decode(base64_data)
        self._write_bytes(target, data)
        self._media_dir = str(target.parent)
        if project_json:
            body = json.loads(project_json)
            proj_path = projects.project_path(target)
            doc = projects.build(body, target, 1)
            projects.save(proj_path, doc)
            recent.recent_store.record(
                target,
                project_path=proj_path,
                duration_sec=doc.get("duration"),
                complete=doc.get("complete"),
                speaker_count=len(doc.get("speakers") or []) or 1,
            )
        else:
            recent.recent_store.record(target)
        return refs.register(target)

    def release(self, ref):
        self._desktop_origin()
        refs.revoke(ref)

    def minimize_to_tray(self):
        self._desktop_origin()
        if self._on_minimize is not None:
            self._on_minimize()
        else:
            self._window.hide()

    def quit_app(self):
        self._desktop_origin()
        if self._on_quit is not None:
            self._on_quit()

    def _write(self, path, content):
        path = Path(path)
        fd, tmp = tempfile.mkstemp(dir=path.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
                handle.write(content)
            os.replace(tmp, path)
        except OSError:
            os.unlink(tmp)
            raise

    def _write_bytes(self, path, data):
        path = Path(path)
        fd, tmp = tempfile.mkstemp(dir=path.parent)
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(data)
            os.replace(tmp, path)
        except OSError:
            os.unlink(tmp)
            raise


def _attach_webview2_permissions(window, expected_url):
    """Auto-allow microphone permission for Phonomill's own origin in WebView2."""
    if os.name != "nt":
        return
    expected = urlsplit(expected_url)
    hooked = {"done": False}

    def _on_permission(sender, args):
        try:
            req = urlsplit(str(args.Uri or ""))
            if req.scheme != expected.scheme or req.netloc != expected.netloc:
                return
            kind = str(getattr(args, "PermissionKind", "")).split(".")[-1]
            if kind not in {"Microphone", "ClipboardRead"}:
                return
            from Microsoft.Web.WebView2.Core import CoreWebView2PermissionState

            try:
                args.State = CoreWebView2PermissionState.Allow
            except AttributeError:
                args.set_State(CoreWebView2PermissionState.Allow)
            args.Handled = True
        except Exception as exc:
            print(f"[desktop] microphone permission handler failed: {exc}", flush=True)

    def _hook_ui():
        if hooked["done"]:
            return
        try:
            native = getattr(window, "native", None)
            browser = getattr(native, "browser", None) or getattr(native, "webview", None)
            webview_ctrl = getattr(browser, "webview", browser)
            core = getattr(webview_ctrl, "CoreWebView2", None)
            if core is not None:
                core.PermissionRequested += _on_permission
                hooked["done"] = True
        except Exception as exc:
            print(f"[desktop] could not attach PermissionRequested: {exc}", flush=True)

    def _hook():
        try:
            native = getattr(window, "native", None)
            if native is not None and hasattr(native, "Invoke"):
                from System import Action

                native.Invoke(Action(_hook_ui))
            else:
                _hook_ui()
        except Exception as exc:
            print(f"[desktop] could not marshal PermissionRequested hook: {exc}", flush=True)

    events = getattr(window, "events", None)
    if events is not None:
        if hasattr(events, "shown"):
            events.shown += _hook
        if hasattr(events, "loaded"):
            events.loaded += _hook


def run(server, sockets, url, storage, start_hidden=False):
    import webview

    thread = None
    if server is not None:
        thread = threading.Thread(target=server.run, kwargs={"sockets": sockets}, daemon=True)
        thread.start()
        deadline = time.monotonic() + START_TIMEOUT
        while not server.started:
            if not thread.is_alive():
                raise RuntimeError("The server thread exited before it started")
            if time.monotonic() >= deadline:
                raise RuntimeError(f"The server did not start within {START_TIMEOUT} seconds")
            time.sleep(0.05)

    bridge = Bridge(url)
    bridge._window = webview.create_window(
        "Phonomill",
        url + "desktop/",
        js_api=bridge,
        width=1280,
        height=820,
        text_select=True,
        hidden=start_hidden,
    )

    closer = WindowCloser(bridge._window)
    bridge._on_minimize = bridge._window.hide
    bridge._on_quit = closer.quit
    _attach_webview2_permissions(bridge._window, url)
    events = getattr(bridge._window, "events", None)
    if events is not None:
        events.closing += closer.on_closing

    def _tray_status():
        from . import app as app_mod

        svc = app_mod.public_listener.status(app_mod.runtime.settings)
        loaded = app_mod.runtime.status().get("loaded")
        return {
            "http_running": bool(svc.get("running")),
            "http_port": svc.get("activePort"),
            "http_url": svc.get("url"),
            "model_loaded": loaded.get("model") if isinstance(loaded, dict) else None,
        }

    def _open_webui():
        st = _tray_status()
        if st.get("http_running") and st.get("http_url"):
            webbrowser.open(st["http_url"])

    def _unload_model():
        from . import app as app_mod

        app_mod.runtime.unload()

    tray = TrayController(
        on_open_desktop=bridge._window.show,
        on_open_webui=_open_webui,
        on_unload_model=_unload_model,
        on_quit=closer.quit,
        get_status=_tray_status,
    )
    tray.start()
    start_kwargs = {"private_mode": False, "storage_path": storage}
    if ICON_PATH.is_file():
        start_kwargs["icon"] = str(ICON_PATH)
    try:
        try:
            webview.start(**start_kwargs)
        except TypeError:
            start_kwargs.pop("icon", None)
            webview.start(**start_kwargs)
    except webview.errors.WebViewException as exc:
        print(f"Cannot open the desktop window ({exc}). Use {url} in a browser.", flush=True)
    finally:
        tray.stop()

    refs.clear()
    if server is not None and thread is not None:
        server.should_exit = True
        thread.join(timeout=5)
        if thread.is_alive():
            server.force_exit = True
            thread.join(timeout=2)
