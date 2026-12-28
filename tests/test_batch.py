"""Recoverable batch queue: state file, resume semantics and API guards."""

import json
import threading
import time
import wave
from contextlib import contextmanager

import pytest
from fastapi.testclient import TestClient

from phonomill import batch
from phonomill.app import app

headers = {"X-Phonomill": "1"}


@contextmanager
def noop_job():
    yield


class FakeRuntime:
    """Scripted inference. `gate` blocks each call until released."""

    def __init__(self, results, gate=None, fail_on=None):
        self.results = list(results)
        self.gate = gate
        self.fail_on = fail_on
        self.calls = 0
        self.selected = {"model": "q4", "gpu": False}

    def job(self):
        return noop_job()

    def run(self, opts, audio):
        self.calls += 1
        if self.gate is not None:
            self.gate.wait(3)
        if self.fail_on is not None and self.calls == self.fail_on:
            raise RuntimeError("boom")
        return self.results[min(self.calls - 1, len(self.results) - 1)]


def words(text, start):
    return [{"text": text, "start": start, "end": start + 0.4, "speaker": 0}]


def make_wav(path, seconds=1.0):
    with wave.open(str(path), "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(16000)
        f.writeframes(b"\x01\x02" * int(16000 * seconds))


@pytest.fixture
def env(tmp_path, monkeypatch):
    """Queue state and media in tmp_path; two one-second chunk windows."""
    monkeypatch.setenv("PHONOMILL_BATCH_DIR", str(tmp_path / "state"))
    clip = tmp_path / "clip.wav"
    make_wav(clip)
    other = tmp_path / "other.wav"
    make_wav(other)
    monkeypatch.setattr(
        batch,
        "chunks",
        lambda fh: iter([(0, b"\x00" * 16000), (16000, b"\x00" * 16000)]),
    )
    return tmp_path


def start(queue):
    queue.start()


def wait_status(queue, job_id, status, timeout=20):
    deadline = time.time() + timeout
    while time.time() < deadline:
        job = queue.job(job_id)
        if job and job["status"] == status:
            return job
        time.sleep(0.05)
    raise AssertionError(f"job {job_id} never reached {status}: {queue.list()}")


def project(env, name="clip"):
    return json.loads((env / f"{name}.phonomill.json").read_text(encoding="utf-8"))


def batch_doc(env):
    return json.loads((env / "state" / "batch.json").read_text(encoding="utf-8"))


# --- defect 2: one Condition, API never blocks on the worker ----------------


def test_api_not_blocked_while_worker_idle(env):
    queue = batch.Queue(runtime=FakeRuntime([]), directory=env / "state")
    start(queue)
    time.sleep(0.7)  # let the worker fall idle and start waiting
    for _ in range(3):
        began = time.perf_counter()
        queue.list()
        assert time.perf_counter() - began < 0.4


def test_late_cancel_is_not_overwritten(env):
    gate = threading.Event()
    runtime = FakeRuntime([{"words": words("hi", 0.0), "text": "hi"}], gate=gate)
    queue = batch.Queue(runtime=runtime, directory=env / "state")
    job_id = queue.add([env / "clip.wav"])[0]["id"]
    start(queue)
    wait_status(queue, job_id, "running")
    queue.cancel(job_id)
    gate.set()
    time.sleep(0.3)
    assert queue.job(job_id)["status"] == "cancelled"
    assert not (env / "clip.phonomill.json").exists()


# --- defect 3: pausing frees the worker; resume continues from checkpoint ----


def test_resume_does_not_duplicate_words(env):
    gate = threading.Event()
    runtime = FakeRuntime([{"words": words("hello", 0.0), "text": "hello"}], gate=gate)
    queue = batch.Queue(runtime=runtime, directory=env / "state")
    job_id = queue.add([env / "clip.wav"])[0]["id"]
    start(queue)
    wait_status(queue, job_id, "running")
    queue.pause(job_id)
    gate.set()
    time.sleep(0.3)
    assert queue.job(job_id)["status"] == "paused"
    queue.resume(job_id)
    wait_status(queue, job_id, "done")
    assert [w["text"] for w in project(env)["words"]] == ["hello", "hello"]


def test_pause_frees_worker_for_other_jobs(env):
    gate = threading.Event()
    runtime = FakeRuntime([{"words": words("a", 0.0), "text": "a"}], gate=gate)
    queue = batch.Queue(runtime=runtime, directory=env / "state")
    first = queue.add([env / "clip.wav"])[0]["id"]
    second = queue.add([env / "other.wav"])[0]["id"]
    start(queue)
    wait_status(queue, first, "running")
    queue.pause(first)
    gate.set()
    wait_status(queue, second, "done")


# --- defect 5: checkpoints live in the batch dir, never the project ----------


def test_checkpoint_lives_in_batch_dir(env):
    gate = threading.Event()
    runtime = FakeRuntime([{"words": words("hello", 0.0), "text": "hello"}], gate=gate)
    queue = batch.Queue(runtime=runtime, directory=env / "state")
    job_id = queue.add([env / "clip.wav"])[0]["id"]
    start(queue)
    wait_status(queue, job_id, "running")
    queue.pause(job_id)
    gate.set()
    checkpoint = env / "state" / f"{job_id}.json"
    deadline = time.time() + 5
    while time.time() < deadline and not checkpoint.exists():
        time.sleep(0.05)
    assert checkpoint.exists()
    assert not (env / "clip.phonomill.json").exists()


def test_changed_file_fails_the_job(env):
    gate = threading.Event()
    runtime = FakeRuntime([{"words": words("x", 0.0), "text": "x"}], gate=gate)
    queue = batch.Queue(runtime=runtime, directory=env / "state")
    job_id = queue.add([env / "clip.wav"])[0]["id"]
    start(queue)
    wait_status(queue, job_id, "running")
    make_wav(env / "clip.wav", seconds=2.0)  # size and mtime change mid-job
    gate.set()
    wait_status(queue, job_id, "failed")
    assert queue.job(job_id)["note"] == "The file changed"


# --- defect 6: output rules, hashes in batch.json, replace is authorization --


def test_existing_project_skips_output(env):
    (env / "clip.phonomill.json").write_text(
        json.dumps(
            {
                "version": 1,
                "media": {"name": "clip.wav"},
                "words": [{"text": "kept", "start": 0, "end": 0.4, "speaker": 0}],
                "speakers": ["Speaker 1"],
                "completed": [{"start": 0, "end": 1}],
                "complete": True,
                "cues": [],
                "savedAt": 0,
                "revision": 0,
                "duration": 1,
                "model": "q4",
                "language": "",
            }
        ),
        encoding="utf-8",
    )
    runtime = FakeRuntime([{"words": words("new", 0.0), "text": "new"}])
    queue = batch.Queue(runtime=runtime, directory=env / "state")
    job_id = queue.add([env / "clip.wav"])[0]["id"]
    start(queue)
    wait_status(queue, job_id, "done")
    job = queue.job(job_id)
    assert job["skip"] is True and job["note"] == "output skipped"
    assert project(env)["words"][0]["text"] == "kept"


def test_replace_overwrites_finished_output(env):
    runtime = FakeRuntime([{"words": words("first", 0.0), "text": "first"}])
    queue = batch.Queue(runtime=runtime, directory=env / "state")
    job_id = queue.add([env / "clip.wav"])[0]["id"]
    start(queue)
    wait_status(queue, job_id, "done")
    assert project(env)["words"][0]["text"] == "first"
    runtime.results = [{"words": words("second", 0.0), "text": "second"}]
    runtime.calls = 0
    queue.replace(job_id)
    wait_status(queue, job_id, "done")
    assert project(env)["words"][0]["text"] == "second"


def test_srt_hash_recorded_in_batch_json(env):
    import hashlib

    runtime = FakeRuntime([{"words": words("v1", 0.0), "text": "v1"}])
    queue = batch.Queue(runtime=runtime, directory=env / "state")
    job_id = queue.add([env / "clip.wav"])[0]["id"]
    start(queue)
    wait_status(queue, job_id, "done")
    srt = env / "clip.srt"
    assert srt.is_file()
    assert batch_doc(env).get("srt_hashes") == {str(srt): hashlib.sha256(srt.read_bytes()).hexdigest()}
    assert "srt" not in project(env)


# --- defect 7: reorder keeps missing jobs, ignores duplicates ----------------


def test_reorder_keeps_missing_and_ignores_duplicates(env):
    queue = batch.Queue(runtime=FakeRuntime([]), directory=env / "state")
    a = queue.add([env / "clip.wav"])[0]["id"]
    b = queue.add([env / "other.wav"])[0]["id"]
    c = queue.add([env / "clip.wav"])[0]["id"]
    queue.reorder([c, c, a])  # duplicate c, missing b
    assert [j["id"] for j in queue.list()] == [c, a, b]


# --- defect 8: model and language come from the current selection ------------


def test_missing_model_fails_with_note(env, monkeypatch):
    none = {key: {"have": 0, "size": 1} for key in ("q4", "large-q4")}
    monkeypatch.setattr(batch.catalog, "inventory", lambda: none)
    runtime = FakeRuntime([{"words": words("x", 0.0), "text": "x"}])
    runtime.selected = None
    queue = batch.Queue(runtime=runtime, directory=env / "state")
    job_id = queue.add([env / "clip.wav"])[0]["id"]
    start(queue)
    wait_status(queue, job_id, "failed")
    assert "No speech model" in queue.job(job_id)["note"]


def test_model_comes_from_selected(env):
    runtime = FakeRuntime([{"words": words("x", 0.0), "text": "x"}])
    runtime.selected = {"model": "large-q4", "gpu": False}
    queue = batch.Queue(runtime=runtime, directory=env / "state")
    job_id = queue.add([env / "clip.wav"])[0]["id"]
    start(queue)
    wait_status(queue, job_id, "done")
    doc = project(env)
    assert doc["model"] == "large-q4"
    assert [m["key"] for m in doc["models"]] == ["large-q4"]
    assert {w["model"] for w in doc["words"]} == {0}
    assert {b["model"] for b in doc["completed"]} == {0}


# --- defect 9: wrapping and grouping match derivedCues ----------------------


def test_derive_cues_matches_typescript():
    single = [
        {
            "text": "The quick brown fox jumps over the lazy dog while the sun sets brightly",
            "start": 0,
            "end": 0.1,
            "speaker": 0,
        }
    ]
    assert [c["lines"] for c in batch.derive_cues(single)] == [
        ["The quick brown fox jumps over the", "lazy dog while the sun sets brightly"]
    ]
    cjk = [
        {"text": "これ", "start": 0, "end": 0.1, "speaker": 0},
        {"text": "テスト", "start": 0.2, "end": 0.5, "speaker": 0},
    ]
    assert [c["lines"] for c in batch.derive_cues(cjk)] == [["これテスト"]]
    grouped = [
        {"text": t, "start": s, "end": e, "speaker": 0}
        for t, s, e in [
            ("authentication", 0, 0.4),
            ("credentials", 0.5, 0.9),
            ("configuration", 1.0, 1.4),
            ("parameters", 1.5, 1.9),
            ("validation", 2.0, 2.4),
            ("processing", 2.5, 2.9),
            ("instructions", 3.0, 3.4),
        ]
    ]
    cues = batch.derive_cues(grouped)
    assert [(c["from"], c["to"]) for c in cues] == [(0, 5), (6, 6)]
    assert cues[0]["lines"] == [
        "authentication credentials configuration",
        "parameters validation processing",
    ]
    assert cues[1]["lines"] == ["instructions"]


# --- defect 10: lifecycle, corrupt state, restart ----------------------------


def test_stop_then_attach_works(env):
    runtime = FakeRuntime([{"words": words("ok", 0.0), "text": "ok"}])
    queue = batch.Queue(directory=env / "state")
    queue.attach(runtime)
    assert queue._worker is not None
    queue.stop(timeout=2)
    assert queue._worker is None
    queue.attach(FakeRuntime([{"words": words("ok", 0.0), "text": "ok"}]))
    job_id = queue.add([env / "other.wav"])[0]["id"]
    wait_status(queue, job_id, "done")


def test_corrupt_batch_json_kept_as_bad(env):
    state = env / "state"
    state.mkdir(parents=True, exist_ok=True)
    (state / "batch.json").write_text("{not json", encoding="utf-8")
    queue = batch.Queue(directory=state)
    queue.attach(FakeRuntime([{"words": words("ok", 0.0), "text": "ok"}]))
    assert queue.list() == []
    assert (state / "batch.json.bad").exists()


# --- defect 12: progress exposes duration and seconds ------------------------


def test_duration_and_seconds_exposed(env):
    queue = batch.Queue(runtime=FakeRuntime([]), directory=env / "state")
    job_id = queue.add([env / "clip.wav"])[0]["id"]
    job = next(j for j in queue.list() if j["id"] == job_id)
    assert job["duration"] == 1.0
    assert job["seconds"] == 0 and job["done"] == 0


# --- defect 1: no HTTP endpoint accepts or returns paths ---------------------


def test_api_guards_and_no_paths(env, monkeypatch):
    monkeypatch.setattr(batch.queue, "attach", lambda *a, **k: None)
    monkeypatch.setattr(batch.queue, "runtime", FakeRuntime([{"words": [], "text": ""}]))
    monkeypatch.setattr(batch.queue, "directory", env / "state")
    with TestClient(app) as client:
        assert (
            client.post(
                "/api/batch", json={"paths": [str(env / "clip.wav")]}, headers=headers
            ).status_code
            == 405
        )
        batch.queue.add([env / "clip.wav"])
        job_id = batch.queue.list()[0]["id"]
        deadline = time.time() + 5
        while time.time() < deadline:
            job = batch.queue.job(job_id)
            if job and job["status"] == "done":
                break
            time.sleep(0.1)
        listing = client.get("/api/batch")
        assert listing.status_code == 200
        assert str(env) not in listing.text
        assert '"path"' not in listing.text
        assert batch.queue.job(job_id)["status"] == "done"
        opened = client.post("/api/batch/open", json={"id": job_id})
        assert opened.status_code == 403
        opened = client.post("/api/batch/open", json={"id": job_id}, headers=headers)
        assert opened.status_code == 200
        assert "ref" in opened.json()
        assert str(env) not in opened.text


def test_installed_model_is_used_after_a_restart(env, monkeypatch):
    have = {"q4": {"have": 0, "size": 1}, "large-q4": {"have": 1, "size": 1}}
    monkeypatch.setattr(batch.catalog, "inventory", lambda: have)
    runtime = FakeRuntime([{"words": words("x", 0.0), "text": "x"}])
    runtime.selected = None
    queue = batch.Queue(runtime=runtime, directory=env / "state")
    job_id = queue.add([env / "clip.wav"])[0]["id"]
    wait_status(queue, job_id, "done")
    assert project(env)["model"] == "large-q4"


def test_quick_pause_and_resume_runs_the_job_once(env):
    gate = threading.Event()
    results = [{"words": words(t, 0.0), "text": t} for t in ("a", "a", "b")]
    runtime = FakeRuntime(results, gate=gate)
    queue = batch.Queue(runtime=runtime, directory=env / "state")
    job_id = queue.add([env / "clip.wav"])[0]["id"]
    while runtime.calls == 0:
        time.sleep(0.01)
    queue.pause(job_id)
    queue.resume(job_id)
    gate.set()
    wait_status(queue, job_id, "done")
    assert not queue.job(job_id).get("skip")
    assert [w["text"] for w in project(env)["words"]] == ["a", "b"]


def test_shutdown_during_inference_resumes_instead_of_failing(env):
    gate = threading.Event()
    runtime = FakeRuntime([{"words": words("a", 0.0), "text": "a"}], gate=gate, fail_on=1)
    queue = batch.Queue(directory=env / "state")
    queue.attach(runtime)
    job_id = queue.add([env / "clip.wav"])[0]["id"]
    while runtime.calls == 0:
        time.sleep(0.01)
    threading.Timer(0.2, gate.set).start()
    queue.stop(timeout=3)
    assert queue.job(job_id)["status"] == "running"
    queue.attach(FakeRuntime([{"words": words("a", 0.0), "text": "a"}]))
    assert len(queue.list()) == 1
    wait_status(queue, job_id, "done")


def test_unreadable_project_is_kept(env):
    path = env / "clip.phonomill.json"
    path.write_text('{"version": 99}', encoding="utf-8")
    runtime = FakeRuntime([{"words": words("a", 0.0), "text": "a"}])
    queue = batch.Queue(runtime=runtime, directory=env / "state")
    job_id = queue.add([env / "clip.wav"])[0]["id"]
    wait_status(queue, job_id, "done")
    assert queue.job(job_id)["skip"] and runtime.calls == 0
    assert path.read_text(encoding="utf-8") == '{"version": 99}'


def test_live_session_holds_the_queue_between_blocks(env):
    runtime = FakeRuntime([{"words": words("a", 0.0), "text": "a"}])
    queue = batch.Queue(runtime=runtime, directory=env / "state")
    batch.live.enter()
    try:
        job_id = queue.add([env / "clip.wav"])[0]["id"]
        time.sleep(0.5)
        assert runtime.calls == 0
    finally:
        batch.live.exit()
    wait_status(queue, job_id, "done")


def test_cues_to_srt_optional_speaker_labels():
    cues = [
        {"start": 0.0, "end": 1.0, "lines": ["Hello"], "speaker": 0},
        {"start": 1.2, "end": 2.0, "lines": ["Hi"], "speaker": 1},
    ]
    unlabeled = batch.cues_to_srt(cues, speakers=["Alice", "Bob"], include_speakers=False)
    assert "Alice:" not in unlabeled
    assert "Bob:" not in unlabeled
    assert "Hello" in unlabeled
    assert "Hi" in unlabeled

    labeled = batch.cues_to_srt(cues, speakers=["Alice", "Bob"], include_speakers=True)
    assert "Alice: Hello" in labeled
    assert "Bob: Hi" in labeled
