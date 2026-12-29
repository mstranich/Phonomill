import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from phonomill import app
from phonomill.transcriptions import PATH, RATE

client = TestClient(app.app)


def begin(ws, **kw):
    ws.send_json({"type": "start", "model": "nano", **kw})
    event = ws.receive_json()
    assert event["type"] == "ready"
    return event["model"]


def fake_engine(monkeypatch):
    blocks = []

    def infer(opts, audio, emit):
        blocks.append(audio)
        return {
            "text": "Example.",
            "timing": {},
            "looped": False,
            "capped": False,
            "words": [{"text": "Example.", "start": 0, "end": 0.2}],
        }

    monkeypatch.setattr(app, "infer", infer)
    return blocks


@pytest.mark.parametrize(
    ("model", "key"),
    [("nano", "q4"), ("q4", "q4"), ("transcribe", "large-q4"), ("large-q4", "large-q4")],
)
def test_mapping(model, key):
    with client.websocket_connect(PATH) as ws:
        assert begin(ws, model=model) == key
        ws.send_json({"type": "cancel"})
        assert ws.receive_json() == {"type": "cancelled"}
    with client.websocket_connect(PATH) as ws:
        ws.send_json({"type": "start", "model": model})
        assert ws.receive_json()["identity"]["key"] == key
        ws.send_json({"type": "cancel"})
        assert ws.receive_json() == {"type": "cancelled"}


def test_bad_model_and_origin():
    for fields in [{}, {"model": "whisper-1"}]:
        with client.websocket_connect(PATH) as ws:
            ws.send_json({"type": "start", **fields})
            assert ws.receive_json()["type"] == "error"
    with (
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect(PATH, headers={"origin": "https://unrelated.example"}),
    ):
        pytest.fail("Remote origin accepted")


def test_long_session(monkeypatch):
    blocks = fake_engine(monkeypatch)
    audio = np.random.default_rng(42).uniform(-0.2, 0.2, 75 * RATE + 177).astype("<f4")
    with client.websocket_connect(PATH) as ws:
        begin(ws, partial=False)
        for i in range(0, len(audio), 7199):
            ws.send_bytes(audio[i : i + 7199].tobytes())
        ws.send_json({"type": "end"})
        end = 0
        count = 0
        while (event := ws.receive_json())["type"] != "done":
            assert event["type"] == "final" and event["id"] == count
            assert event["start"] == end == event["words"][0]["start"]
            end = event["end"]
            count += 1
        assert count >= 4 and end == len(audio) / RATE
    np.testing.assert_array_equal(np.concatenate(blocks), audio)


def test_pause_partial_flush(monkeypatch):
    fake_engine(monkeypatch)
    with client.websocket_connect(PATH) as ws:
        begin(ws)
        speech = np.full(8000, 0.1, "<f4").tobytes()
        ws.send_bytes(speech)
        partial = ws.receive_json()
        assert partial["type"] == "partial" and partial["id"] == 0
        ws.send_bytes(bytes(RATE * 4))
        final = ws.receive_json()
        assert final["type"] == "final" and final["id"] == 0
        ws.send_bytes(speech)
        ws.send_json({"type": "end"})
        while (event := ws.receive_json())["type"] == "partial":
            assert event["id"] == 1
        assert event["type"] == "final" and event["id"] == 1
        assert ws.receive_json()["type"] == "done"


def test_cancel_and_invalid(monkeypatch):
    blocks = fake_engine(monkeypatch)
    with client.websocket_connect(PATH) as ws:
        begin(ws, partial=False)
        ws.send_bytes(np.full(8000, 0.1, "<f4").tobytes())
        ws.send_json({"type": "cancel"})
        assert ws.receive_json()["type"] == "cancelled"
    with client.websocket_connect(PATH) as ws:
        begin(ws)
        ws.send_bytes(b"bad")
        assert ws.receive_json()["type"] == "error"
    assert not blocks


def test_scheduled_chunks_hold_one_job(monkeypatch):
    blocks = fake_engine(monkeypatch)
    with client.websocket_connect(PATH) as ws:
        begin(ws, input="chunks")
        for i in range(2):
            ws.send_bytes(np.full(2 * RATE, 0.1, "<f4").tobytes())
            event = ws.receive_json()
            assert event["type"] == "final" and event["id"] == i
            assert event["start"] == 0 and event["end"] == 2
            assert app.runtime.status()["jobs"] > 0
        ws.send_json({"type": "end"})
        assert ws.receive_json()["type"] == "done"
    assert len(blocks) == 2


def test_capped_or_looped_segment_does_not_abort_stream(monkeypatch):
    def infer(opts, audio, emit):
        return {
            "text": "Partial trimmed.",
            "timing": {},
            "looped": True,
            "capped": True,
            "words": [{"text": "Partial", "start": 0, "end": 0.2}],
        }

    monkeypatch.setattr(app, "infer", infer)
    with client.websocket_connect(PATH) as ws:
        begin(ws, input="chunks")
        ws.send_bytes(np.full(2 * RATE, 0.1, "<f4").tobytes())
        event = ws.receive_json()
        assert event["type"] == "final"
        assert event["text"] == "Partial trimmed."
        ws.send_json({"type": "end"})
        assert ws.receive_json()["type"] == "done"
