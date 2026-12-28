"""Physical CPU worker lifecycle and HTTP controls, without downloads."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from time import monotonic, sleep

import numpy as np
import psutil
import pytest
from fastapi.testclient import TestClient

from phonomill import app, catalog
from phonomill.runtime import Runtime

CPU = {"model": "q4", "gpu": False, "mode": "verbatim", "timestamps": False}
PCM = np.full(16000, 0.1, dtype=np.float32)


@pytest.fixture
def server(monkeypatch):
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "-1")
    monkeypatch.setattr(app, "runtime", Runtime())
    with TestClient(app.app, headers={"X-Phonomill": "1"}) as client:
        yield client


def installed():
    item = catalog.inventory()["q4"]
    if item["have"] != item["size"]:
        pytest.skip("Install q4 first")


def wait_for(predicate):
    deadline = monotonic() + 10
    while not predicate():
        assert monotonic() < deadline
        sleep(0.03)


def test_controls(server):
    assert server.get("/api/engine").json()["pid"] is None
    assert server.post("/api/unload", headers={"Origin": "https://example.org"}).status_code == 403
    for values in [
        {"gpu": True},
        {"model": "unknown"},
        {"gpu": 1},
        {"idleSeconds": -1},
        {"idleSeconds": True},
        {"idleSeconds": 86401},
    ]:
        assert server.post("/api/load", json={**CPU, **values}).status_code == 422
    assert server.get("/api/engine").json()["pid"] is None


def test_cpu_lifecycle(server):
    installed()
    assert server.post("/api/load", json={**CPU, "idleSeconds": 0}).is_success
    state = server.get("/api/engine").json()
    proc = psutil.Process(state["pid"])
    assert state["loaded"]["device"] == "cpu" and state["rss"] > 0 and state["vram"] == 0
    assert proc.environ()["CUDA_VISIBLE_DEVICES"] == "-1"
    assert not any("onnxruntime_providers_cuda" in m.path.lower() for m in proc.memory_maps())
    assert server.post("/api/load", json=CPU).is_success
    assert server.get("/api/engine").json()["pid"] == proc.pid
    released = server.post("/api/unload").json()
    assert not proc.is_running() and released["pid"] is None and released["loaded"] is None
    assert released["idleSeconds"] == 0 and released["selected"]["model"] == "q4"
    assert server.get("/api/engine").json() == released
    assert "text" in app.runtime.run(CPU, PCM)
    assert server.post("/api/load", json={**CPU, "idleSeconds": 1}).is_success
    reloaded = psutil.Process(server.get("/api/engine").json()["pid"])
    with server.websocket_connect("/v1/audio/transcriptions") as ws:
        ws.send_json({"type": "start", "model": "nano"})
        assert ws.receive_json()["type"] == "ready"
        sleep(1.2)
        assert reloaded.is_running()
        ws.send_json({"type": "end"})
        assert ws.receive_json()["type"] == "done"
    wait_for(lambda: not reloaded.is_running())
    assert server.get("/api/engine").json()["loaded"] is None
    assert "text" in app.runtime.run(CPU, PCM)


def test_queued_requests_defer_unload(server):
    installed()
    runtime = app.runtime
    runtime.load(CPU)
    proc = psutil.Process(runtime.status()["pid"])
    with ThreadPoolExecutor(max_workers=2) as pool:
        with runtime.execution:
            tasks = [pool.submit(runtime.run, CPU, PCM) for _ in range(2)]
            wait_for(lambda: runtime.status()["jobs"] == 2)
            assert server.post("/api/unload").json()["unloading"]
            assert server.post("/api/load", json=CPU).status_code == 409
            assert proc.is_running()
        assert all("text" in task.result() for task in tasks)
    assert not proc.is_running() and not runtime.status()["unloading"]


def test_incompatible_sessions_wait():
    runtime = Runtime()

    async def run():
        async def other():
            async with runtime.reserve({"model": "large-q4"}):
                assert runtime.users == 1

        async with runtime.reserve(CPU), runtime.reserve(CPU):
            waiting = asyncio.create_task(other())
            await asyncio.sleep(0)
            assert not waiting.done() and runtime.users == 2 and runtime.jobs == 3
            runtime.unload()
            assert runtime.pending
        await asyncio.wait_for(waiting, 1)
        assert runtime.jobs == 0 and not runtime.pending

    asyncio.run(run())


def test_windows_dedicated_memory_filters_by_pid():
    from phonomill.windows_memory import Item, Value, total

    rows = [
        Item("pid_123_luid_A_phys_0", Value(0, 1024)),
        Item("pid_123_luid_B_phys_1", Value(1, 2048)),
        Item("pid_1234_luid_A_phys_0", Value(0, 9999)),
    ]
    assert total(rows, 123) == 3072
    assert total(rows, 12) is None
    rows[0].value.status = 2
    assert total(rows, 123) is None
