"""Automated tests for TTS streaming, OpenAI HTTP API, ElevenLabs/Deepgram WS, and settings."""

from __future__ import annotations

import base64
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

from phonomill import app as app_mod
from phonomill.settings import SettingsStore
from phonomill.tts import (
    ClauseBuffer,
    encode_audio,
    pcm16_bytes,
    register_cloned_voice,
    resolve_model_and_voice,
)


def test_clause_buffer_streaming_and_clear():
    buf = ClauseBuffer(min_clause_chars=16, max_clause_chars=80)
    assert buf.push("Hola") == []
    assert buf.push(", cómo estás? ") == ["Hola, cómo estás?"]
    assert buf.push("Esto sigue en streaming") == []
    buf.clear()
    assert buf.flush() == []


def test_resolve_openai_aliases():
    assert resolve_model_and_voice("tts-1", "alloy", default_model="supertonic-3", default_voice="F1") == (
        "supertonic-3",
        "F1",
    )
    assert resolve_model_and_voice("libra-tts", "sofia") == ("libra-tts", "sofia")
    with pytest.raises(ValueError):
        resolve_model_and_voice("nonexistent-model", "F1")


def test_encode_audio_pcm_and_wav():
    sig = np.linspace(-0.5, 0.5, 2400, dtype=np.float32)
    pcm = encode_audio(sig, 24000, "pcm")
    assert len(pcm) == 2400 * 2
    wav = encode_audio(sig, 24000, "wav")
    assert wav[:4] == b"RIFF"
    assert wav[8:12] == b"WAVE"


def test_settings_tts_roundtrip(tmp_path: Path):
    store = SettingsStore(tmp_path / "settings.toml")
    saved = store.save(
        {
            "ttsModel": "libra-tts",
            "ttsDevice": "cpu",
            "ttsThreads": 8,
            "ttsIdleSeconds": 300,
            "ttsVoice": "sofia",
            "ttsLanguage": "es",
            "ttsSpeed": 1.15,
        }
    )
    assert saved["ttsModel"] == "libra-tts"
    assert saved["ttsThreads"] == 8
    assert saved["ttsSpeed"] == 1.15
    reloaded = SettingsStore(tmp_path / "settings.toml").get()
    assert reloaded["ttsModel"] == "libra-tts"
    assert reloaded["ttsSpeed"] == 1.15


def test_voice_cloning_rejects_short_reference(tmp_path: Path):
    short_audio = np.zeros(int(0.2 * 44100), dtype=np.float32)
    with pytest.raises(ValueError, match="at least 0.5 s"):
        register_cloned_voice(
            tmp_path / "model",
            tmp_path / "voices",
            name="short",
            transcript="hola",
            audio_f32=short_audio,
            sample_rate=44100,
        )


def _fake_synthesize_stream(
    text: str,
    *,
    model: str | None = None,
    voice: str = "",
    language: str = "en",
    speed: float = 1.0,
    device: str | None = None,
    threads: int | None = None,
    req_id: str | None = None,
    priority: int = 1,
    on_chunk=None,
):
    sr = 24000
    chunk = np.full(1200, 0.1, dtype=np.float32)
    if on_chunk is not None:
        on_chunk(chunk, sr)
    return chunk, sr, {"model": model or "supertonic-3", "device": "cpu", "rtf": 0.1, "sampleRate": sr}


@pytest.fixture
def tts_client(monkeypatch):
    monkeypatch.setattr(app_mod.tts_runtime, "synthesize_stream", _fake_synthesize_stream)
    monkeypatch.setattr(app_mod.tts_runtime, "cancel", lambda req_id=None: None)
    orig_get = app_mod.runtime.settings.get
    monkeypatch.setattr(app_mod.runtime.settings, "get", lambda: {**orig_get(), "apiEnabled": True})
    return TestClient(app_mod.app)


def test_openai_speech_wav_pcm_and_sse(tts_client: TestClient):
    r_wav = tts_client.post(
        "/v1/audio/speech",
        json={"model": "tts-1", "voice": "alloy", "input": "Hola mundo.", "response_format": "wav"},
    )
    assert r_wav.status_code == 200
    assert r_wav.content[:4] == b"RIFF"

    r_pcm = tts_client.post(
        "/v1/audio/speech",
        json={"model": "supertonic-3", "voice": "F1", "input": "Hola mundo.", "response_format": "pcm"},
    )
    assert r_pcm.status_code == 200
    assert len(r_pcm.content) == len(pcm16_bytes(np.full(1200, 0.1, dtype=np.float32)))

    r_sse = tts_client.post(
        "/v1/audio/speech",
        json={
            "model": "supertonic-3",
            "voice": "F1",
            "input": "Hola mundo.",
            "response_format": "pcm",
            "stream_format": "sse",
        },
    )
    assert r_sse.status_code == 200
    assert "speech.audio.delta" in r_sse.text
    assert "speech.audio.done" in r_sse.text


def test_voices_and_models_endpoints(tts_client: TestClient):
    r_v = tts_client.get("/v1/audio/voices")
    assert r_v.status_code == 200
    assert any(v["model"] == "supertonic-3" for v in r_v.json()["voices"])

    r_m = tts_client.get("/v1/models")
    assert r_m.status_code == 200
    ids = {m["id"] for m in r_m.json()["data"]}
    assert {"tts-1", "supertonic-3", "libra-tts", "audio8-int4"}.issubset(ids)


def test_elevenlabs_ws_stream_and_cancel(tts_client: TestClient):
    with tts_client.websocket_connect("/v1/text-to-speech/F1/stream-input?model_id=supertonic-3") as ws:
        ws.send_json({"text": "Hola, esto es una prueba. ", "try_trigger_generation": True})
        msg = ws.receive_json()
        assert msg["isFinal"] is False
        assert msg["utteranceFinal"] is True
        assert msg["text"] == "Hola, esto es una prueba."
        assert len(base64.b64decode(msg["audio"])) > 0
        ws.send_json({"cancel": True})
        cancel_msg = ws.receive_json()
        assert cancel_msg["cancelled"] is True
        ws.send_json({"text": ""})
        done = ws.receive_json()
        assert done["isFinal"] is True


def test_deepgram_ws_speak_flush_clear_close(tts_client: TestClient):
    with tts_client.websocket_connect("/v1/speak?model=supertonic-3&voice=F1") as ws:
        meta = ws.receive_json()
        assert meta["type"] == "Metadata"
        assert meta["sample_rate"] == 44100
        ws.send_json({"type": "Speak", "text": "Hola mundo. "})
        utt = ws.receive_json()
        assert utt["type"] == "Utterance"
        assert utt["text"] == "Hola mundo."
        pcm = ws.receive_bytes()
        assert len(pcm) > 0
        utt_end = ws.receive_json()
        assert utt_end["type"] == "UtteranceEnd"
        ws.send_json({"type": "Clear"})
        assert ws.receive_json()["type"] == "Cleared"
        ws.send_json({"type": "Speak", "text": "Fin"})
        ws.send_json({"type": "Flush"})
        assert ws.receive_json()["type"] == "Utterance"
        pcm2 = ws.receive_bytes()
        assert len(pcm2) > 0
        assert ws.receive_json()["type"] == "UtteranceEnd"
        assert ws.receive_json()["type"] == "Flushed"
        ws.send_json({"type": "Close"})
        assert ws.receive_json()["type"] == "Flushed"


def test_clause_buffer_no_mid_token_split_and_code_fences():
    from phonomill.tts.streaming import ClauseBuffer, detect_clause_language

    buf = ClauseBuffer()
    assert buf.push("main") == []
    assert buf.push(".") == []
    assert buf.push("ts") == []
    assert buf.flush() == ["main.ts"]

    assert buf.push("3") == []
    assert buf.push(".") == []
    assert buf.push("5") == []
    assert buf.flush() == ["3.5"]

    out = []
    out.extend(buf.push("Hola.\n```python\n"))
    out.extend(buf.push("x = 1.\ny = 2.\n"))
    out.extend(buf.push("```\nAdiós."))
    out.extend(buf.flush())
    assert out == ["Hola.", "Adiós."]

    assert detect_clause_language("Hola, ¿cómo estás hoy?") == "es"
    assert detect_clause_language("Hello, how are you doing today?") == "en"


def test_ws_validation_errors(tts_client: TestClient):
    with tts_client.websocket_connect("/v1/speak?model=supertonic-3&voice=no_existe") as ws:
        err = ws.receive_json()
        assert err["type"] == "Error"
    with tts_client.websocket_connect("/v1/speak?model=supertonic-3&voice=F1&speed=abc") as ws:
        err = ws.receive_json()
        assert err["type"] == "Error"
    with tts_client.websocket_connect("/v1/text-to-speech/no_existe/stream-input?model_id=supertonic-3") as ws:
        err = ws.receive_json()
        assert "Unknown voice" in err["error"]
    with tts_client.websocket_connect("/v1/text-to-speech/F1/stream-input?model_id=supertonic-3&speed=abc") as ws:
        err = ws.receive_json()
        assert "speed" in err["error"]


def test_turns_configurable_silence_duration():
    from phonomill.streaming import Turns

    t = Turns(silence_ms=450)
    assert t.silence_frames == 15
    assert t.set_silence_ms(300) == 300
    assert t.silence_frames == 10
    assert t.set_silence_ms(50) == 150
    assert t.silence_frames == 5


def test_http_validation_limits_language_speed_and_unpronounceable(tts_client: TestClient):
    # Item 2: input > 4096 chars
    r_long = tts_client.post(
        "/v1/audio/speech",
        json={"model": "supertonic-3", "voice": "F1", "input": "a" * 4097, "response_format": "wav"},
    )
    assert r_long.status_code == 400
    assert r_long.json()["error"]["param"] == "input"

    # Item 7: invalid language
    r_lang = tts_client.post(
        "/v1/audio/speech",
        json={"model": "supertonic-3", "voice": "F1", "input": "Hola.", "language": "xx", "response_format": "wav"},
    )
    assert r_lang.status_code == 400
    assert r_lang.json()["error"]["param"] == "language"

    # Item 8: speed outside 0.5..2.0
    for bad_speed in (0.25, 3.0):
        r_spd = tts_client.post(
            "/v1/audio/speech",
            json={"model": "supertonic-3", "voice": "F1", "input": "Hola.", "speed": bad_speed, "response_format": "wav"},
        )
        assert r_spd.status_code == 400
        assert r_spd.json()["error"]["param"] == "speed"

    # Item 9: unpronounceable input
    for empty_like in ("...", "🎉🎉"):
        r_empty = tts_client.post(
            "/v1/audio/speech",
            json={"model": "supertonic-3", "voice": "F1", "input": empty_like, "response_format": "wav"},
        )
        assert r_empty.status_code == 400
        assert r_empty.json()["error"]["param"] == "input"


def test_models_include_stt_kind(tts_client: TestClient):
    r_m = tts_client.get("/v1/models")
    assert r_m.status_code == 200
    for item in r_m.json()["data"]:
        assert item.get("kind") in ("stt", "tts")


def test_clause_buffer_abbreviations_and_conjunction_split():
    buf = ClauseBuffer()
    out = []
    out.extend(buf.push("El Sr. Pérez y la Dra. Gómez hablaron con Mr. Smith, p. ej. ayer. Luego salieron. "))
    assert out == [
        "El Sr. Pérez y la Dra. Gómez hablaron con Mr. Smith, p. ej. ayer.",
        "Luego salieron.",
    ]

    buf2 = ClauseBuffer()
    first = buf2.push("Revisé todo el informe que me pediste y encontré dos detalles importantes ")
    assert first == ["Revisé todo el informe que me pediste"]
    assert buf2.flush() == ["y encontré dos detalles importantes"]


def test_deepgram_ws_invalid_json_and_oversized_non_fatal(tts_client: TestClient):
    with tts_client.websocket_connect("/v1/speak?model=supertonic-3&voice=F1&language=xx") as ws:
        err = ws.receive_json()
        assert err["type"] == "Error"

    with tts_client.websocket_connect("/v1/speak?model=supertonic-3&voice=F1") as ws:
        assert ws.receive_json()["type"] == "Metadata"
        ws.send_text("{bad json")
        warn = ws.receive_json()
        assert warn["type"] == "Warning"
        ws.send_json({"type": "Speak", "text": "a" * 100_001})
        warn2 = ws.receive_json()
        assert warn2["type"] == "Warning"
        ws.send_json({"type": "Speak", "text": "Hola."})
        ws.send_json({"type": "Flush"})
        assert ws.receive_json()["type"] == "Utterance"
        assert len(ws.receive_bytes()) > 0
        assert ws.receive_json()["type"] == "UtteranceEnd"
        assert ws.receive_json()["type"] == "Flushed"


def test_full_app_asgi_disconnect_cancels_wav(monkeypatch):
    import asyncio
    import json
    import threading
    import time

    cancelled_ids: list[str] = []
    stop_ev = threading.Event()

    def _slow_synth(text, *, req_id=None, **kwargs):
        stop_ev.wait(timeout=3.0)
        return np.full(1200, 0.1, dtype=np.float32), 24000, {"sampleRate": 24000}

    def _fake_cancel(req_id=None):
        cancelled_ids.append(req_id)
        stop_ev.set()

    monkeypatch.setattr(app_mod.tts_runtime, "synthesize_stream", _slow_synth)
    monkeypatch.setattr(app_mod.tts_runtime, "cancel", _fake_cancel)
    orig_get = app_mod.runtime.settings.get
    monkeypatch.setattr(app_mod.runtime.settings, "get", lambda: {**orig_get(), "apiEnabled": True})

    body = json.dumps({
        "model": "supertonic-3",
        "voice": "F1",
        "input": "Hola mundo.",
        "response_format": "wav",
    }).encode("utf-8")

    async def _run():
        sent_body = False
        disconnect_at = time.monotonic() + 0.05

        async def _receive():
            nonlocal sent_body
            if not sent_body:
                sent_body = True
                return {"type": "http.request", "body": body, "more_body": False}
            rem = disconnect_at - time.monotonic()
            if rem > 0:
                await asyncio.sleep(rem)
            return {"type": "http.disconnect"}

        async def _send(_msg):
            return None

        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": "/v1/audio/speech",
            "raw_path": b"/v1/audio/speech",
            "query_string": b"",
            "headers": [
                (b"host", b"127.0.0.1:8232"),
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode("ascii")),
            ],
            "client": ("127.0.0.1", 12345),
            "server": ("127.0.0.1", 8232),
        }
        t0 = time.monotonic()
        await app_mod.app(scope, _receive, _send)
        return time.monotonic() - t0

    elapsed = asyncio.run(_run())
    assert cancelled_ids, "Expected disconnect watcher to invoke tts_runtime.cancel(req_id)"
    assert elapsed < 0.5, f"Expected WAV cancel under 0.5 s, took {elapsed:.3f} s"


def test_deepgram_ws_300_sentences_burst_and_mid_clear(tts_client: TestClient, monkeypatch):
    import time

    # 1. All 300 sentences queued in a burst must be spoken in exact order with 0 warnings.
    with tts_client.websocket_connect("/v1/speak?model=supertonic-3&voice=F1") as ws:
        assert ws.receive_json()["type"] == "Metadata"
        for i in range(300):
            ws.send_json({"type": "Speak", "text": f"Oración número {i}. "})
        ws.send_json({"type": "Flush"})
        received_texts = []
        while True:
            msg = ws.receive_json()
            if msg["type"] == "Flushed":
                break
            assert msg["type"] == "Utterance", f"Unexpected message: {msg}"
            received_texts.append(msg["text"])
            assert len(ws.receive_bytes()) > 0
            assert ws.receive_json()["type"] == "UtteranceEnd"
        assert received_texts == [f"Oración número {i}." for i in range(300)]

    # 2. Clear sent mid-burst cancels in < 0.5 s with no stale utterances leaking after Cleared.
    def _slightly_slow(text, *, model=None, on_chunk=None, **kwargs):
        time.sleep(0.005)
        chunk = np.full(400, 0.1, dtype=np.float32)
        if on_chunk is not None:
            on_chunk(chunk, 44100)
        return chunk, 44100, {"model": model or "supertonic-3", "sampleRate": 44100}

    monkeypatch.setattr(app_mod.tts_runtime, "synthesize_stream", _slightly_slow)
    with tts_client.websocket_connect("/v1/speak?model=supertonic-3&voice=F1") as ws:
        assert ws.receive_json()["type"] == "Metadata"
        for i in range(300):
            ws.send_json({"type": "Speak", "text": f"Oración larga {i}. "})
        for _ in range(5):
            assert ws.receive_json()["type"] == "Utterance"
            ws.receive_bytes()
            assert ws.receive_json()["type"] == "UtteranceEnd"
        t0 = time.monotonic()
        ws.send_json({"type": "Clear"})
        while True:
            ev = ws.receive()
            if ev.get("text"):
                data = __import__("json").loads(ev["text"])
                if data.get("type") == "Cleared":
                    break
        elapsed = time.monotonic() - t0
        assert elapsed < 0.5, f"Clear took {elapsed:.3f} s"
        ws.send_json({"type": "Speak", "text": "Después del corte."})
        ws.send_json({"type": "Flush"})
        utt = ws.receive_json()
        assert utt["type"] == "Utterance" and utt["text"] == "Después del corte."
        assert len(ws.receive_bytes()) > 0
        assert ws.receive_json()["type"] == "UtteranceEnd"
        assert ws.receive_json()["type"] == "Flushed"
        ws.send_json({"type": "Close"})
        assert ws.receive_json()["type"] == "Flushed"


def test_priority_gate_preempts_between_clauses():
    import threading
    import time
    from phonomill.tts_runtime import _PriorityGate

    gate = _PriorityGate()
    order: list[str] = []
    started_clause0 = threading.Event()

    def _low():
        for i in range(5):
            with gate.acquire(priority=1):
                order.append(f"low-{i}")
                if i == 0:
                    started_clause0.set()
                time.sleep(0.05)

    def _high():
        started_clause0.wait(timeout=1.0)
        time.sleep(0.01)
        with gate.acquire(priority=0):
            order.append("high")

    t_low = threading.Thread(target=_low)
    t_high = threading.Thread(target=_high)
    t_low.start()
    t_high.start()
    t_low.join(timeout=2.0)
    t_high.join(timeout=2.0)
    assert order.index("high") == 1, f"Expected high priority right after clause 0, got {order}"
