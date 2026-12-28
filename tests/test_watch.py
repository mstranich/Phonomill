import os
import time
import wave
from pathlib import Path

from phonomill.batch import Queue
from phonomill.watch import Watcher


def _make_wav(path: Path, seconds: float = 0.2, rate: int = 16000) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    frames = int(seconds * rate)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(b"\x00\x00" * frames)
    return path


class _FakeQueue:
    def __init__(self):
        self.calls: list[dict] = []

    def add_with_policy(self, paths, *, formats=None, output_dir=None, options=None):
        added = []
        for p in paths:
            item = {
                "path": Path(p),
                "formats": list(formats or ["srt", "project"]),
                "output_dir": output_dir,
                "options": options,
            }
            self.calls.append(item)
            added.append({"id": f"job-{len(self.calls)}", "name": Path(p).name})
        return added


def test_new_vs_existing_files(tmp_path: Path):
    folder = tmp_path / "media"
    _make_wav(folder / "existing.wav")

    queue = _FakeQueue()
    watcher = Watcher(queue=queue, directory=tmp_path / "state", stable_checks=2)
    watcher.create({"path": str(folder), "include_existing": False})

    # Existing file is snapshotted and ignored.
    watcher.scan_once()
    watcher.scan_once()
    assert queue.calls == []

    # A newly arriving file is enqueued after becoming stable.
    _make_wav(folder / "new.wav", seconds=0.3)
    watcher.scan_once()
    assert queue.calls == []
    watcher.scan_once()
    assert [c["path"].name for c in queue.calls] == ["new.wav"]


def test_include_existing_files(tmp_path: Path):
    folder = tmp_path / "media"
    _make_wav(folder / "existing.wav")

    queue = _FakeQueue()
    watcher = Watcher(queue=queue, directory=tmp_path / "state", stable_checks=2)
    watcher.create({"path": str(folder), "include_existing": True})

    watcher.scan_once()
    assert queue.calls == []
    watcher.scan_once()
    assert [c["path"].name for c in queue.calls] == ["existing.wav"]


def test_partial_writes_wait_until_stable(tmp_path: Path):
    folder = tmp_path / "media"
    target = folder / "growing.wav"
    _make_wav(target, seconds=0.1)

    queue = _FakeQueue()
    watcher = Watcher(queue=queue, directory=tmp_path / "state", stable_checks=2)
    watcher.create({"path": str(folder), "include_existing": True})

    watcher.scan_once()
    assert watcher.list()[0]["syncing_count"] == 1
    assert queue.calls == []

    # File changes before second check -> stability counter resets.
    time.sleep(0.02)
    _make_wav(target, seconds=0.2)
    watcher.scan_once()
    assert watcher.list()[0]["syncing_count"] == 1
    assert queue.calls == []

    # Unchanged on next check -> enqueued.
    watcher.scan_once()
    assert [c["path"].name for c in queue.calls] == ["growing.wav"]
    assert watcher.list()[0]["syncing_count"] == 0


def test_cloud_only_files_wait_until_local(tmp_path: Path):
    folder = tmp_path / "cloud"
    target = _make_wav(folder / "remote.wav")
    cloud_flag = {"remote": True}

    queue = _FakeQueue()
    watcher = Watcher(
        queue=queue,
        directory=tmp_path / "state",
        stable_checks=1,
        cloud_check=lambda p: cloud_flag["remote"],
    )
    watcher.create({"path": str(folder), "include_existing": True})

    watcher.scan_once()
    assert watcher.list()[0]["syncing_count"] == 1
    assert queue.calls == []

    cloud_flag["remote"] = False
    watcher.scan_once()
    assert [c["path"].name for c in queue.calls] == ["remote.wav"]
    assert watcher.list()[0]["syncing_count"] == 0


def test_hydrate_cloud_option_requests_download(tmp_path: Path):
    folder = tmp_path / "cloud"
    _make_wav(folder / "remote.wav")
    cloud_flag = {"remote": True}
    hydrated: list[Path] = []

    def _fake_hydrate(path: Path) -> None:
        hydrated.append(path)
        cloud_flag["remote"] = False

    queue = _FakeQueue()
    watcher = Watcher(
        queue=queue,
        directory=tmp_path / "state",
        stable_checks=1,
        cloud_check=lambda p: cloud_flag["remote"],
        hydrate_fn=_fake_hydrate,
    )
    rule = watcher.create({"path": str(folder), "include_existing": True, "hydrate_cloud": False})

    # Disabled by default: never triggers hydration.
    watcher.scan_once()
    assert hydrated == []
    assert queue.calls == []

    # Enabled explicitly: triggers hydration and enqueues once local.
    watcher.update(rule["id"], {"hydrate_cloud": True})
    watcher.scan_once()
    deadline = time.time() + 2.0
    while not hydrated and time.time() < deadline:
        time.sleep(0.01)
    assert [p.name for p in hydrated] == ["remote.wav"]

    watcher.scan_once()
    assert [c["path"].name for c in queue.calls] == ["remote.wav"]


def test_renames_and_restarts_do_not_duplicate(tmp_path: Path):
    folder = tmp_path / "media"
    state_dir = tmp_path / "state"
    original = _make_wav(folder / "take1.wav")

    queue1 = _FakeQueue()
    watcher1 = Watcher(queue=queue1, directory=state_dir, stable_checks=1)
    watcher1.create({"path": str(folder), "include_existing": True})
    watcher1.scan_once()
    assert [c["path"].name for c in queue1.calls] == ["take1.wav"]

    # Rename the already-processed file and restart Watcher.
    renamed = folder / "take1-renamed.wav"
    os.replace(original, renamed)

    queue2 = _FakeQueue()
    watcher2 = Watcher(queue=queue2, directory=state_dir, stable_checks=1)
    watcher2.scan_once()
    assert queue2.calls == []


def test_disconnected_folder_recovers(tmp_path: Path):
    folder = tmp_path / "external"
    state_dir = tmp_path / "state"

    queue = _FakeQueue()
    watcher = Watcher(queue=queue, directory=state_dir, stable_checks=1)
    watcher.create({"path": str(folder), "include_existing": True})

    watcher.scan_once()
    assert watcher.list()[0]["status"] == "disconnected"

    _make_wav(folder / "returned.wav")
    watcher.scan_once()
    assert watcher.list()[0]["status"] == "watching"
    assert [c["path"].name for c in queue.calls] == ["returned.wav"]


def test_outputs_written_beside_media(tmp_path: Path, monkeypatch):
    import numpy as np
    from phonomill import batch as batch_mod, projects

    folder = tmp_path / "media"
    media = _make_wav(folder / "clip.wav")
    monkeypatch.setattr(batch_mod, "chunks", lambda handle: [(0, np.zeros(3200, dtype=np.float32))])

    class _DummyRuntime:
        selected = {"model": "q4"}

        def run(self, opts, audio):
            return {"words": [{"text": "hello", "start": 0.0, "end": 0.2, "speaker": 0}]}

    queue = Queue(runtime=_DummyRuntime(), directory=tmp_path / "batch_state")
    queue.add_with_policy([media], formats=["srt", "project"])
    # Wait briefly for worker thread to finish the tiny clip.
    deadline = time.time() + 5.0
    while time.time() < deadline:
        jobs = queue.list()
        if jobs and jobs[0]["status"] in ("done", "failed"):
            break
        time.sleep(0.05)
    queue.stop()

    assert queue.list()[0]["status"] == "done", queue.list()[0]
    assert (folder / "clip.srt").is_file()
    assert projects.project_path(media).is_file()
    assert projects.project_path(media).parent == folder
