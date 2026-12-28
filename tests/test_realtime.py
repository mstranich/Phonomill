"""Tests for the OpenAI Realtime-compatible transcription WebSocket endpoint."""

from __future__ import annotations

import asyncio
import base64
import socket
import threading
import time
from contextlib import asynccontextmanager

import numpy as np
import pytest
import uvicorn
from fastapi.testclient import TestClient
from openai import AsyncOpenAI
from starlette.websockets import WebSocketDisconnect

from phonomill import app as phonomill_app
from phonomill import realtime
from phonomill.transcriptions import RequestError


def _pcm16_b64(samples: np.ndarray) -> str:
    clipped = np.clip(samples, -1.0, 1.0)
    pcm = (clipped * 32767.0).astype("<i2")
    return base64.b64encode(pcm.tobytes()).decode("ascii")


def _speech_signal(seconds: float = 0.6, rate: int = 24000, amp: float = 0.3) -> np.ndarray:
    t = np.arange(int(seconds * rate), dtype=np.float32) / rate
    return (amp * np.sin(2 * np.pi * 440.0 * t)).astype(np.float32)


def _fake_result(text: str, language: str = "en") -> dict:
    return {
        "text": text,
        "language": language,
        "words": [],
        "capped": False,
        "looped": False,
        "timing": {"features": 1, "encoder": 2, "decoder": 3, "tokens": 4},
    }


def _make_fake_env(monkeypatch, infer_fn=None, settings=None):
    reserved = {"count": 0, "active": 0, "opts": []}
    cfg = {
        "model": "q4",
        "gpu": False,
        "half": True,
        "decoderGpu": False,
        "threads": 4,
        "apiEnabled": True,
        "lanEnabled": False,
        "internetEnabled": False,
    }
    if settings:
        cfg.update(settings)

    @asynccontextmanager
    async def fake_reserve(opts):
        reserved["count"] += 1
        reserved["active"] += 1
        reserved["opts"].append(dict(opts))
        try:
            yield
        finally:
            reserved["active"] -= 1

    def default_infer(opts, audio, emit=None):
        return _fake_result("hello world", opts.get("language") or "en")

    monkeypatch.setattr(phonomill_app.runtime.settings, "get", lambda: dict(cfg))
    monkeypatch.setattr(phonomill_app.runtime, "reserve", fake_reserve)
    monkeypatch.setattr(phonomill_app, "infer", infer_fn or default_infer)
    return reserved, cfg


def test_resampler_split_invariance():
    rng = np.random.default_rng(42)
    signal = rng.uniform(-0.8, 0.8, size=24000 * 2).astype(np.float32)

    whole = realtime.Resampler(24000).process(signal)

    for chunk_size in (1, 7, 13, 240, 1024, 4800):
        r = realtime.Resampler(24000)
        parts = [r.process(signal[i : i + chunk_size]) for i in range(0, len(signal), chunk_size)]
        split = np.concatenate(parts)
        assert len(split) == len(whole), f"length mismatch for chunk_size={chunk_size}"
        np.testing.assert_allclose(split, whole, atol=1e-6)


def test_resampler_16k_passthrough():
    signal = _speech_signal(0.1, rate=16000)
    out = realtime.Resampler(16000).process(signal)
    np.testing.assert_allclose(out, signal, atol=1e-7)


def test_stable_delta_tracker_revised_partials():
    tracker = realtime.StableDeltaTracker("en")
    assert tracker.feed_partial("hello there") == ""
    assert tracker.feed_partial("hello world") == "hello"
    # Second partial revises earlier word: must never retract or repeat.
    assert tracker.feed_partial("hi world foo") == ""
    assert tracker.feed_partial("hello world foo bar") == ""
    assert tracker.feed_partial("hello world foo bar") == " world foo bar"


def test_stable_delta_tracker_punctuation_change_does_not_freeze():
    tracker = realtime.StableDeltaTracker("en")
    assert tracker.feed_partial("critical through the") == ""
    assert tracker.feed_partial("critical through next") == "critical through"
    # Punctuation and casing change on already-emitted words must not freeze subsequent deltas.
    assert tracker.feed_partial("critical. Through the next step") == ""
    assert tracker.feed_partial("critical. Through the next step now") == " the next step"


def test_manual_mode_and_session_update(monkeypatch):
    calls = []

    def fake_infer(opts, audio, emit=None):
        calls.append((dict(opts), len(audio)))
        return _fake_result(f"turn {len(calls)}", opts.get("language") or "en")

    reserved, _cfg = _make_fake_env(monkeypatch, fake_infer)
    client = TestClient(phonomill_app.app)
    with client.websocket_connect("/v1/realtime?intent=transcription") as ws:
        created = ws.receive_json()
        assert created["type"] == "session.created"
        assert created["session"]["type"] == "transcription"
        assert created["session"]["audio"]["input"]["format"]["rate"] == 24000

        ws.send_json(
            {
                "type": "session.update",
                "event_id": "evt_1",
                "session": {
                    "type": "transcription",
                    "audio": {
                        "input": {
                            "format": {"type": "audio/pcm", "rate": 24000},
                            "transcription": {
                                "model": "whisper-1",
                                "language": "es",
                                "prompt": "ignored prompt",
                            },
                            "turn_detection": None,
                        }
                    },
                },
            }
        )
        updated = ws.receive_json()
        assert updated["type"] == "session.updated"
        assert updated["session"]["audio"]["input"]["transcription"] == {
            "model": "whisper-1",
            "language": "es",
        }
        assert updated["session"]["audio"]["input"]["turn_detection"] is None

        # Turn 1
        ws.send_json({"type": "input_audio_buffer.append", "audio": _pcm16_b64(_speech_signal(0.4))})
        ws.send_json({"type": "input_audio_buffer.commit"})
        committed1 = ws.receive_json()
        completed1 = ws.receive_json()
        assert committed1["type"] == "input_audio_buffer.committed"
        assert completed1["type"] == "conversation.item.input_audio_transcription.completed"
        assert completed1["item_id"] == committed1["item_id"]
        assert completed1["transcript"] == "turn 1"
        assert completed1["usage"]["type"] == "duration"

        # Clear uncommitted audio
        ws.send_json({"type": "input_audio_buffer.append", "audio": _pcm16_b64(_speech_signal(0.2))})
        ws.send_json({"type": "input_audio_buffer.clear"})
        assert ws.receive_json()["type"] == "input_audio_buffer.cleared"

        # Turn 2 at 16 kHz after changing format while buffer is empty
        ws.send_json(
            {
                "type": "session.update",
                "session": {
                    "type": "transcription",
                    "audio": {"input": {"format": {"type": "audio/pcm", "rate": 16000}}},
                },
            }
        )
        assert ws.receive_json()["session"]["audio"]["input"]["format"]["rate"] == 16000

        ws.send_json(
            {"type": "input_audio_buffer.append", "audio": _pcm16_b64(_speech_signal(0.4, rate=16000))}
        )
        ws.send_json({"type": "input_audio_buffer.commit"})
        committed2 = ws.receive_json()
        completed2 = ws.receive_json()
        assert committed2["previous_item_id"] == committed1["item_id"]
        assert completed2["item_id"] == committed2["item_id"]
        assert completed2["transcript"] == "turn 2"

    assert reserved["active"] == 0
    assert calls[0][0]["model"] == "q4"
    assert calls[0][0]["language"] == "es"


def test_errors_keep_session_usable(monkeypatch):
    _make_fake_env(monkeypatch)
    client = TestClient(phonomill_app.app)
    with client.websocket_connect("/v1/realtime?intent=transcription") as ws:
        assert ws.receive_json()["type"] == "session.created"

        # Invalid JSON
        ws.send_text("{not json")
        err = ws.receive_json()
        assert err["type"] == "error"

        # Unsupported session.type
        ws.send_json({"type": "session.update", "event_id": "e_type", "session": {"type": "realtime"}})
        err = ws.receive_json()
        assert err["type"] == "error"
        assert err["error"]["event_id"] == "e_type"

        # Reject semantic_vad
        ws.send_json(
            {
                "type": "session.update",
                "event_id": "e_vad",
                "session": {
                    "type": "transcription",
                    "audio": {"input": {"turn_detection": {"type": "semantic_vad"}}},
                },
            }
        )
        err = ws.receive_json()
        assert err["type"] == "error"
        assert err["error"]["event_id"] == "e_vad"

        # Invalid base64 audio
        ws.send_json({"type": "input_audio_buffer.append", "event_id": "e_b64", "audio": "!!!"})
        err = ws.receive_json()
        assert err["type"] == "error"
        assert err["error"]["event_id"] == "e_b64"

        # Empty commit
        ws.send_json({"type": "input_audio_buffer.commit", "event_id": "e_empty"})
        err = ws.receive_json()
        assert err["type"] == "error"
        assert err["error"]["event_id"] == "e_empty"

        # Session still works after errors
        ws.send_json(
            {
                "type": "session.update",
                "session": {"type": "transcription", "audio": {"input": {"turn_detection": None}}},
            }
        )
        assert ws.receive_json()["type"] == "session.updated"

        # Cannot change model while audio is buffered
        ws.send_json({"type": "input_audio_buffer.append", "audio": _pcm16_b64(_speech_signal(0.1))})
        ws.send_json(
            {
                "type": "session.update",
                "event_id": "e_state",
                "session": {
                    "type": "transcription",
                    "audio": {"input": {"transcription": {"model": "transcribe"}}},
                },
            }
        )
        err = ws.receive_json()
        assert err["type"] == "error"
        assert err["error"]["event_id"] == "e_state"


def test_failed_turn_does_not_break_next_turn(monkeypatch):
    state = {"n": 0}

    def flaky_infer(opts, audio, emit=None):
        state["n"] += 1
        if state["n"] == 1:
            raise RequestError("boom", 503, "model")
        return _fake_result("recovered")

    _make_fake_env(monkeypatch, flaky_infer)
    client = TestClient(phonomill_app.app)
    with client.websocket_connect("/v1/realtime?intent=transcription") as ws:
        assert ws.receive_json()["type"] == "session.created"
        ws.send_json(
            {
                "type": "session.update",
                "session": {"type": "transcription", "audio": {"input": {"turn_detection": None}}},
            }
        )
        assert ws.receive_json()["type"] == "session.updated"

        ws.send_json({"type": "input_audio_buffer.append", "audio": _pcm16_b64(_speech_signal(0.3))})
        ws.send_json({"type": "input_audio_buffer.commit"})
        committed1 = ws.receive_json()
        failed1 = ws.receive_json()
        assert failed1["type"] == "conversation.item.input_audio_transcription.failed"
        assert failed1["item_id"] == committed1["item_id"]

        ws.send_json({"type": "input_audio_buffer.append", "audio": _pcm16_b64(_speech_signal(0.3))})
        ws.send_json({"type": "input_audio_buffer.commit"})
        committed2 = ws.receive_json()
        completed2 = ws.receive_json()
        assert completed2["type"] == "conversation.item.input_audio_transcription.completed"
        assert completed2["item_id"] == committed2["item_id"]
        assert completed2["transcript"] == "recovered"


def test_server_vad_turn_events(monkeypatch):
    _make_fake_env(monkeypatch, lambda opts, audio, emit=None: _fake_result("vad hello"))
    client = TestClient(phonomill_app.app)
    with client.websocket_connect("/v1/realtime?intent=transcription") as ws:
        created = ws.receive_json()
        assert created["session"]["audio"]["input"]["turn_detection"]["type"] == "server_vad"

        speech = _speech_signal(0.8, rate=24000, amp=0.3)
        silence = np.zeros(int(1.2 * 24000), dtype=np.float32)
        payload = np.concatenate((speech, silence))
        events = []
        chunk = 2400  # 100 ms
        for i in range(0, len(payload), chunk):
            ws.send_json({"type": "input_audio_buffer.append", "audio": _pcm16_b64(payload[i : i + chunk])})
        # Send one more small silence chunk to make sure trailing silence triggers commit
        ws.send_json({"type": "input_audio_buffer.clear"})
        while True:
            ev = ws.receive_json()
            events.append(ev)
            if ev["type"] == "input_audio_buffer.cleared":
                break

        types = [e["type"] for e in events]
        assert "input_audio_buffer.speech_started" in types
        assert "input_audio_buffer.speech_stopped" in types
        assert "input_audio_buffer.committed" in types
        assert "conversation.item.input_audio_transcription.completed" in types
        completed = next(e for e in events if e["type"] == "conversation.item.input_audio_transcription.completed")
        committed = next(e for e in events if e["type"] == "input_audio_buffer.committed")
        assert completed["item_id"] == committed["item_id"]
        assert completed["transcript"] == "vad hello"


def test_query_params_model_and_language(monkeypatch):
    _make_fake_env(monkeypatch, settings={"model": "large-q4"})
    client = TestClient(phonomill_app.app)
    with client.websocket_connect("/v1/realtime?intent=transcription&model=nano&language=es") as ws:
        created = ws.receive_json()
        assert created["type"] == "session.created"
        assert created["session"]["audio"]["input"]["transcription"] == {
            "model": "nano",
            "language": "es",
        }

    with client.websocket_connect("/v1/realtime?model=whisper-1&language=en") as ws:
        created = ws.receive_json()
        assert created["session"]["audio"]["input"]["transcription"] == {
            "model": "whisper-1",
            "language": "en",
        }

    with client.websocket_connect("/v1/realtime?model=bad&language=zz") as ws:
        created = ws.receive_json()
        assert created["type"] == "session.created"
        err1 = ws.receive_json()
        err2 = ws.receive_json()
        assert err1["type"] == "error" and err1["error"]["param"] == "model"
        assert err2["type"] == "error" and err2["error"]["param"] == "language"


def test_access_control_disabled_api(monkeypatch):
    _make_fake_env(monkeypatch, settings={"apiEnabled": False})
    client = TestClient(phonomill_app.app)
    with pytest.raises(WebSocketDisconnect) as exc_info, client.websocket_connect(
        "/v1/realtime?intent=transcription"
    ):
        pass
    assert exc_info.value.code == 4403


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def test_openai_sdk_against_local_server(monkeypatch):
    _make_fake_env(monkeypatch, lambda opts, audio, emit=None: _fake_result("sdk transcript"))
    port = _free_port()
    config = uvicorn.Config(phonomill_app.app, host="127.0.0.1", port=port, log_level="error")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.time() + 10
    while not server.started and time.time() < deadline:
        time.sleep(0.05)
    assert server.started

    async def run_client():
        client = AsyncOpenAI(
            api_key="local",
            base_url=f"http://127.0.0.1:{port}/v1",
            websocket_base_url=f"ws://127.0.0.1:{port}/v1",
        )
        received = []
        async with client.realtime.connect(extra_query={"intent": "transcription"}) as conn:
            created = await conn.recv()
            assert created.type == "session.created"
            await conn.send(
                {
                    "type": "session.update",
                    "session": {
                        "type": "transcription",
                        "audio": {
                            "input": {
                                "format": {"type": "audio/pcm", "rate": 24000},
                                "transcription": {"model": "whisper-1", "language": "en"},
                                "turn_detection": None,
                            }
                        },
                    },
                }
            )
            updated = await conn.recv()
            assert updated.type == "session.updated"
            await conn.send(
                {
                    "type": "input_audio_buffer.append",
                    "audio": _pcm16_b64(_speech_signal(0.4, rate=24000)),
                }
            )
            await conn.send({"type": "input_audio_buffer.commit"})
            while True:
                ev = await conn.recv()
                received.append(ev)
                if ev.type == "conversation.item.input_audio_transcription.completed":
                    break
        return received

    try:
        events = asyncio.run(run_client())
        assert [e.type for e in events] == [
            "input_audio_buffer.committed",
            "conversation.item.input_audio_transcription.completed",
        ]
        assert events[-1].transcript == "sdk transcript"
    finally:
        server.should_exit = True
        thread.join(timeout=5)
