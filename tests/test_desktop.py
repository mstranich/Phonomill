"""Desktop bridge and routes, exercised through a fake window (no GUI)."""

import socket
import threading
import time
import wave
from pathlib import Path

import httpx
import pytest
import uvicorn
import webview
from fastapi.testclient import TestClient

from phonomill import app as server
from phonomill import desktop, media

client = TestClient(server.app)
SERVER = "http://localhost:9000/"
DESKTOP = "http://localhost:9000/desktop/"


@pytest.fixture
def clip(tmp_path):
    path = tmp_path / "clip.wav"
    with wave.open(str(path), "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(16000)
        f.writeframes(b"\x01\x02" * 4000)
    return path


class FakeWindow:
    def __init__(self, url=DESKTOP, dialogs=None):
        self.url = url
        self.dialogs = list(dialogs or [])
        self.calls = []

    def get_current_url(self):
        return self.url

    def hide(self):
        pass

    def show(self):
        pass

    def create_file_dialog(
        self, dialog_type, directory="", allow_multiple=False, save_filename="", file_types=()
    ):
        self.calls.append({"type": dialog_type, "directory": directory, "save": save_filename})
        return self.dialogs.pop(0) if self.dialogs else None


def bridge_for(window):
    bridge = desktop.Bridge(SERVER)
    bridge._window = window
    return bridge


def test_public_attributes():
    public = {name for name in vars(desktop.Bridge) if not name.startswith("_")}
    assert public == {
        "open_media",
        "save",
        "release",
        "add_to_batch",
        "add_folder_to_batch",
        "pick_watch_folder",
        "minimize_to_tray",
        "quit_app",
    }


def test_minimize_and_quit_callbacks():
    events = []
    window = FakeWindow()
    bridge = desktop.Bridge(
        SERVER,
        on_minimize=lambda: events.append("minimize"),
        on_quit=lambda: events.append("quit"),
    )
    bridge._window = window
    bridge.minimize_to_tray()
    bridge.quit_app()
    assert events == ["minimize", "quit"]


def test_window_closer_requests_modal_before_quit():
    scripts = []
    destroyed = threading.Event()

    class StubWindow:
        def evaluate_js(self, script, callback=None):
            scripts.append(script)
            if callback is not None:
                callback(None)

        def destroy(self):
            destroyed.set()

    closer = desktop.WindowCloser(StubWindow(), timeout=1.0)
    assert closer.on_closing() is False
    time.sleep(0.05)
    assert any("__phonomillRequestClose" in s for s in scripts)
    assert not destroyed.is_set()

    closer.quit()
    assert destroyed.wait(1.0)
    assert any("__phonomillFlushProjects" in s for s in scripts)


def test_open_media(clip):
    window = FakeWindow(dialogs=[(str(clip),)])
    result = bridge_for(window).open_media()
    assert result and result["name"] == "clip.wav"
    assert window.calls[0]["directory"] == ""


def test_open_media_cancel():
    assert bridge_for(FakeWindow()).open_media() is None


class RecordingQueue:
    def __init__(self):
        self.added = []
        self.folders = []

    def add(self, paths):
        self.added.append(list(paths))
        return [{"id": "j1", "name": Path(paths[-1]).name}]

    def add_folder(self, folder):
        self.folders.append(folder)
        return [{"id": "j2", "name": Path(folder).name}]


def bridge_for_queue(window, queue):
    bridge = desktop.Bridge(SERVER, queue=queue)
    bridge._window = window
    return bridge


def test_add_to_batch_lists_selected_files(tmp_path):
    clip = tmp_path / "clip.wav"
    with wave.open(str(clip), "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(16000)
        f.writeframes(b"\x01\x02" * 200)
    queue = RecordingQueue()
    window = FakeWindow(dialogs=[[str(clip)]])
    result = bridge_for_queue(window, queue).add_to_batch()
    assert result == [{"id": "j1", "name": "clip.wav"}]
    assert queue.added == [[str(clip)]]


def test_add_folder_to_batch_is_not_recursive(tmp_path):
    folder = tmp_path / "folder"
    folder.mkdir()
    queue = RecordingQueue()
    window = FakeWindow(dialogs=[(str(folder),)])
    result = bridge_for_queue(window, queue).add_folder_to_batch()
    assert result == [{"id": "j2", "name": "folder"}]
    assert queue.folders == [str(folder)]


def test_add_folder_to_batch_cancel():
    queue = RecordingQueue()
    assert bridge_for_queue(FakeWindow(), queue).add_folder_to_batch() is None
    assert queue.folders == []


def test_add_to_batch_rejects_foreign_origin():
    queue = RecordingQueue()
    window = FakeWindow(url="http://localhost:9000/")
    with pytest.raises(PermissionError):
        bridge_for_queue(window, queue).add_to_batch()
    assert queue.added == []


def test_save_overwrite(tmp_path):
    target = tmp_path / "out.srt"
    target.write_text("old", encoding="utf8")
    window = FakeWindow(dialogs=[(str(target),)])
    assert bridge_for(window).save("out.srt", "new\n") is True
    assert target.read_text(encoding="utf8") == "new\n"


def test_save_cancel():
    assert bridge_for(FakeWindow(dialogs=[None])).save("out.srt", "x") is False


def test_save_traversal(tmp_path):
    target = tmp_path / "x.srt"
    window = FakeWindow(dialogs=[(str(target),)])
    assert bridge_for(window).save("..\\..\\x.srt", "data\n") is True
    assert window.calls[-1]["save"] == "x.srt"
    assert target.read_text(encoding="utf8") == "data\n"


def test_save_preserves_lf_and_unicode(tmp_path):
    target = tmp_path / "out.srt"
    window = FakeWindow(dialogs=[(str(target),)])
    content = "héllo\nwörld\n"
    assert bridge_for(window).save("out.srt", content) is True
    assert target.read_bytes() == content.encode("utf8")
    assert b"\r\n" not in target.read_bytes()


def test_save_starts_in_media_folder(clip, tmp_path):
    target = tmp_path / "out.srt"
    window = FakeWindow(dialogs=[(str(clip),), (str(target),)])
    bridge = bridge_for(window)
    bridge.open_media()
    assert bridge.save("out.srt", "hi\n") is True
    assert window.calls[-1]["directory"] == str(clip.parent)


def test_release(clip):
    bridge = bridge_for(FakeWindow())
    ref = media.refs.register(clip)["ref"]
    bridge.release(ref)
    with pytest.raises(KeyError):
        media.refs.resolve(ref)


@pytest.mark.parametrize(
    "url",
    [
        "http://localhost:8000/desktop/",
        "http://127.0.0.1:9000/desktop/",
        "https://localhost:9000/desktop/",
        "http://localhost:9000/",
    ],
)
def test_origin_rejects(url):
    bridge = bridge_for(FakeWindow(url))
    with pytest.raises(PermissionError):
        bridge.open_media()


def test_origin_accepts_desktop():
    bridge_for(FakeWindow())._desktop_origin()


@pytest.fixture
def dist(tmp_path, monkeypatch):
    (tmp_path / "index.html").write_text("<app-root></app-root>", encoding="utf8")
    (tmp_path / "main.js").write_text("console.log(1)", encoding="utf8")
    monkeypatch.setattr(server, "_desktop_dist_dir", lambda: tmp_path)


def test_desktop_redirect():
    res = client.get("/desktop", follow_redirects=False)
    assert res.status_code == 307 and res.headers["location"] == "/desktop/"


def test_desktop_serves(dist):
    assert "app-root" in client.get("/desktop/").text
    assert "app-root" in client.get("/desktop/home").text
    assert client.get("/desktop/main.js").text == "console.log(1)"
    assert client.get("/desktop/missing.js").status_code == 404


def test_desktop_missing_build(monkeypatch):
    monkeypatch.setattr(server, "_desktop_dist_dir", lambda: None)
    assert client.get("/desktop/").status_code == 503
    assert client.get("/desktop/main.js").status_code == 404


def test_server_stops_with_window(clip, monkeypatch, tmp_path):
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    url = f"http://localhost:{listener.getsockname()[1]}/"
    uvicorn_server = uvicorn.Server(uvicorn.Config(server.app, access_log=False))
    ref = media.refs.register(clip)["ref"]
    seen = {}

    def create_window(title, target, js_api, **kwargs):
        seen.update(target=target, api=js_api)
        return FakeWindow(target)

    def start(**kwargs):
        seen["private"] = kwargs["private_mode"]
        seen["open"] = httpx.get(f"{url}api/media/{ref}").status_code

    monkeypatch.setattr(webview, "create_window", create_window)
    monkeypatch.setattr(webview, "start", start)
    thread = threading.Thread(
        target=desktop.run, args=(uvicorn_server, [listener], url, str(tmp_path)), daemon=True
    )
    thread.start()
    try:
        thread.join(timeout=15)
        assert not thread.is_alive()
        assert not media.refs._items
        assert seen["open"] == 200 and seen["private"] is False
        assert seen["target"] == url + "desktop/" and isinstance(seen["api"], desktop.Bridge)
    finally:
        uvicorn_server.should_exit = True
        thread.join(timeout=15)
        listener.close()


class EvalWindow:
    def __init__(self, hang=0, callback=True):
        self.hang = hang
        self.callback = callback
        self.destroyed = False
        self.eval_calls = 0

    def evaluate_js(self, script, callback=None):
        self.eval_calls += 1
        if self.hang:
            time.sleep(self.hang)
        if callback and self.callback:
            callback(None)

    def destroy(self):
        self.destroyed = True


def wait_destroyed(win, timeout=2.0):
    deadline = time.monotonic() + timeout
    while not win.destroyed and time.monotonic() < deadline:
        time.sleep(0.02)
    return win.destroyed


def test_closing_cancels_first_event_and_destroys_after_flush():
    win = EvalWindow()
    closer = desktop.WindowCloser(win, timeout=1.0)
    closer.quit()
    assert wait_destroyed(win)
    assert win.eval_calls == 1
    # After the flush the close is no longer cancelled.
    assert closer.on_closing() is None


def test_closing_is_bounded_when_page_hangs():
    win = EvalWindow(callback=False)
    closer = desktop.WindowCloser(win, timeout=0.2)
    started = time.perf_counter()
    closer.quit()
    assert wait_destroyed(win, timeout=1.0)
    assert time.perf_counter() - started < 1.0


def test_second_close_click_while_waiting_does_nothing():
    win = EvalWindow(callback=False)
    closer = desktop.WindowCloser(win, timeout=1.0)
    closer.quit()
    assert closer.on_closing() is False
    time.sleep(0.1)
    assert win.eval_calls == 1
