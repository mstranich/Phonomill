import hashlib
import json
import wave

import numpy as np
import pytest
from fastapi.testclient import TestClient

from phonomill import catalog, engine
from phonomill.app import app

client = TestClient(app)
headers = {"X-Phonomill": "1"}


def audio():
    with wave.open(str(catalog.ROOT / "assets/bench.wav")) as f:
        assert f.getframerate() == 16000 and f.getnchannels() == 1
        return np.frombuffer(f.readframes(f.getnframes()), "<i2").astype("f4") / 32768


def test_static_and_origin():
    r = client.get("/legacy/")
    assert r.status_code == 200 and "Phonomill" in r.text
    assert r.headers["cross-origin-opener-policy"] == "same-origin"
    for path in ["/.git/config", "/serve.py", "/models/q4/manifest.json", "/models/q4/encoder.onnx"]:
        assert client.get(path).status_code == 404
    assert (
        client.post(
            "/api/models/q4", headers={**headers, "Origin": "https://foreign.example"}
        ).status_code
        == 403
    )
    assert client.delete("/api/models/q4").status_code == 403
    assert client.post("/api/models/unknown", headers=headers).status_code == 404


def test_atomic_install(tmp_path, monkeypatch):
    monkeypatch.setattr(catalog, "MODELS", tmp_path)
    item = {"size": 3, "url": "https://example.org/data/weights", "sha256": "invalid"}
    monkeypatch.setitem(catalog.FILES, "test", {"weights": item})

    class Fake:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def raise_for_status(self):
            pass

        def iter_bytes(self, n):
            yield b"abc"

    monkeypatch.setattr(catalog.httpx, "stream", lambda *args, **kw: Fake())
    with pytest.raises(ValueError):
        catalog.install("test")
    assert not (tmp_path / "test/weights").exists()
    item["sha256"] = hashlib.sha256(b"abc").hexdigest()
    res = client.post("/api/models/test", headers=headers)
    assert json.loads(res.text)["got"] == 3
    assert client.get("/api/models").json()["test"]["have"] == 3
    assert client.delete("/api/models/test", headers=headers).is_success
    assert catalog.inventory()["test"]["have"] == 0


def test_guard():
    ids = [2, 3] * 32
    assert engine.trim(ids) and ids == [2, 3]
    assert not engine.trim([2, 3] * 3)


def test_local_pipeline(monkeypatch):
    inv = catalog.inventory()
    for k in ["q4", "voice", "rt", "en-es", "es-en"]:
        if inv[k]["size"] != inv[k]["have"]:
            pytest.skip("Install the local test models first")
    monkeypatch.setattr(catalog.httpx, "stream", lambda *a, **kw: pytest.fail("Network access"))
    opts = {"model": "q4", "gpu": False, "mode": "verbatim", "timestamps": True, "partial": True}
    assert client.post("/api/load", headers=headers, json=opts).json()["device"] == "cpu"
    pcm = audio().tobytes()
    with client.websocket_connect("/api/speech") as ws:
        ws.send_json(opts)
        ws.send_bytes(pcm)
        parts = []
        while "partial" in (msg := ws.receive_json()):
            parts.append(msg["partial"])
        r = msg["result"]
    assert parts and "blogs" in r["text"] and len(r["words"]) > 30
    assert all(0 <= w["start"] <= w["end"] <= 26 for w in r["words"])
    voice = client.post("/api/voice", headers=headers, content=pcm[:128000]).json()
    assert len(voice["print"]) == 256 and np.isclose(np.linalg.norm(voice["print"]), 1)
    for lang, target, text, expected in [
        ("en", "es", "Hello world.", "mundo"),
        ("es", "en", "Hola mundo.", "world"),
    ]:
        tr = client.post(
            "/api/translate", headers=headers, json={"from": lang, "to": target, "texts": [text]}
        )
        assert expected in tr.json()["texts"][0].lower()
