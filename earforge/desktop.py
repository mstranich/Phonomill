"""Desktop window and the narrow native bridge exposed to JavaScript.

pywebview is imported lazily so this module imports on servers without a
GUI toolkit. Only ``open_media``, ``save``, ``release``, ``add_to_batch``
and ``add_folder_to_batch`` are public; pywebview exposes every public
attribute of the js_api object, so everything else is prefixed with an
underscore to keep it out of the JavaScript surface.
"""

import os
import tempfile
import threading
import time
from pathlib import Path, PureWindowsPath
from urllib.parse import urlsplit

from . import batch
from .media import AUDIO, VIDEO, refs

START_TIMEOUT = 30
_MEDIA_EXTS = ";".join("*." + ext[1:] for ext in sorted(AUDIO | VIDEO))
_MEDIA_FILTER = f"Media ({_MEDIA_EXTS})"


def storage_dir():
    """Per-user directory for webview cookies and site data."""
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
        return os.path.join(base, "Earforge", "webview")
    base = os.environ.get("XDG_DATA_HOME") or os.path.join(os.path.expanduser("~"), ".local", "share")
    return os.path.join(base, "earforge", "webview")


FLUSH_TIMEOUT = 3.0


class WindowCloser:
    """Cancel the first close, flush pending saves once, then destroy the window.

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
        self._lock = threading.Lock()
        self._started = False

    def on_closing(self):
        if self._done.is_set():
            return  # the flush finished; let the window close
        with self._lock:
            if not self._started:
                self._started = True
                threading.Thread(target=self._flush_then_destroy, daemon=True).start()
        return False

    def _flush_then_destroy(self):
        settled = threading.Event()

        def callback(result):
            settled.set()

        # finally so a hung or throwing evaluate_js still destroys after the bound.
        try:
            self._window.evaluate_js(
                "window.__earforgeFlushProjects && window.__earforgeFlushProjects();",
                callback=callback,
            )
        finally:
            settled.wait(self._timeout)
            self._done.set()
            self._window.destroy()


class Bridge:
    def __init__(self, url, queue=None):
        self._window = None
        self._url = url
        self._media_dir = None
        self._queue = queue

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
        return refs.register(path)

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

    def add_to_batch(self):
        self._desktop_origin()
        import webview

        return self._batch.add(self._pick(webview.FileDialog.OPEN, allow_multiple=True))

    def add_folder_to_batch(self):
        self._desktop_origin()
        import webview

        picked = self._pick(webview.FileDialog.FOLDER, allow_multiple=False)
        if not picked:
            return None
        return self._batch.add_folder(picked[0])

    def pick_watch_folder(self):
        self._desktop_origin()
        import webview

        picked = self._pick(webview.FileDialog.FOLDER, allow_multiple=False)
        if not picked:
            return None
        return picked[0]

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

    def release(self, ref):
        self._desktop_origin()
        refs.revoke(ref)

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


def run(server, sockets, url, storage):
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
        "Earforge", url + "desktop/", js_api=bridge, width=1280, height=820, text_select=True
    )

    closer = WindowCloser(bridge._window)
    events = getattr(bridge._window, "events", None)
    if events is not None:
        events.closing += closer.on_closing
    try:
        webview.start(private_mode=False, storage_path=storage)
    except webview.errors.WebViewException as exc:
        print(f"Cannot open the desktop window ({exc}). Use {url} in a browser.", flush=True)

    refs.clear()
    if server is not None and thread is not None:
        server.should_exit = True
        thread.join(timeout=5)
        if thread.is_alive():
            server.force_exit = True
            thread.join(timeout=2)
