"""Exercise curl and the OpenAI SDK against a temporary loopback server."""

import re
import socket
import subprocess
import threading
import time
from contextlib import contextmanager

import pytest
import uvicorn
from openai import OpenAI

from phonomill import app, catalog
from phonomill import transcriptions as api


@contextmanager
def local_server():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(uvicorn.Config(app.app, log_level="error"))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            while not server.started:
                assert thread.is_alive()
                time.sleep(0.05)
            yield f"http://127.0.0.1:{sock.getsockname()[1]}"
        finally:
            server.should_exit = True
            thread.join(15)
            assert not thread.is_alive()


def test_clients(tmp_path):
    inv = catalog.inventory()["q4"]
    if inv["have"] != inv["size"]:
        pytest.skip("Install q4 to exercise the local clients")
    wav = tmp_path / "two.wav"
    video = tmp_path / "two.mp4"
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            str(catalog.ROOT / "assets/bench.wav"),
            "-af",
            "apad=whole_dur=32,aloop=loop=1:size=512000",
            str(wav),
        ],
        check=True,
    )
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=size=160x120:rate=1",
            "-i",
            str(wav),
            "-c:v",
            "mpeg4",
            "-c:a",
            "aac",
            "-shortest",
            str(video),
        ],
        check=True,
    )
    with local_server() as url:
        raw = subprocess.check_output(
            [
                "curl",
                "--fail-with-body",
                "-sS",
                url + api.PATH,
                "-F",
                f"file=@{wav}",
                "-F",
                "model=nano",
                "-F",
                "language=en",
                "-F",
                "response_format=srt",
            ]
        )
        text = raw.decode("utf8")
        print(text)
        assert text.lower().count("blogs") == 2
        times = []
        for i, cue in enumerate(text.strip().split("\n\n"), 1):
            number, timing, body = cue.split("\n", 2)
            assert int(number) == i and body
            start, end = timing.split(" --> ")
            assert re.fullmatch(r"\d{2}:\d{2}:\d{2},\d{3}", start)
            assert start < end and (not times or times[-1] <= start)
            times.append(end)
        assert "00:00:50" < times[-1] < "00:01:04"
        with OpenAI(api_key="local", base_url=url + "/v1", max_retries=0) as client:
            r = client.audio.transcriptions.create(model="nano", file=video)
            subtitles = client.audio.transcriptions.create(
                model="nano", file=video, response_format="srt", language="en"
            )
            assert subtitles.lower().count("blogs") == 2
            assert "00:00:33," in subtitles
            print(r.text)
            assert r.text.lower().count("blogs") == 2
        assert app.runtime.profile[:2] == ("q4", False)


def test_validation(monkeypatch):
    from fastapi.testclient import TestClient

    client = TestClient(app.app)

    def send(content=b"invalid", **options):
        return client.post(
            api.PATH, data={"model": "nano", **options}, files={"file": ("clip.wav", content)}
        )

    for fields in [{}, {"model": "unknown"}]:
        r = client.post(api.PATH, data=fields, files={"file": ("a.wav", b"input")})
        assert r.status_code == 400 and r.json()["error"]["param"] == "model"
    assert send(b"").status_code == 400
    assert send().status_code == 400
    for key in ["model", "language", "response_format", "stream", "temperature", "unknown"]:
        response = send(**{key: "unsupported"})
        assert response.status_code == 400 and response.json()["error"]["param"] == key
    assert client.post(api.PATH, headers={"origin": "https://unrelated.example"}).status_code == 403
    assert client.post("/api/load", json={}).status_code == 403
    monkeypatch.setattr(api, "MAX_BYTES", 128)
    assert send().status_code == 413


def test_disconnect_closes_upload_and_decoder(monkeypatch):
    import io
    import wave

    from fastapi.testclient import TestClient
    from starlette.requests import Request

    source = io.BytesIO()
    with wave.open(source, "wb") as f:
        f.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        f.writeframes(b"\x00\x10" * 16000 * 75)
    uploads = []
    processes = []
    decode = api.chunks
    spawn = subprocess.Popen

    def track(file):
        uploads.append(file)
        yield from decode(file)

    def start(*args, **kw):
        proc = spawn(*args, **kw)
        processes.append(proc)
        return proc

    async def disconnect(_):
        return True

    monkeypatch.setattr(Request, "is_disconnected", disconnect)
    monkeypatch.setattr(api, "chunks", track)
    monkeypatch.setattr(subprocess, "Popen", start)
    response = TestClient(app.app).post(
        api.PATH, data={"model": "nano"}, files={"file": ("test.wav", source.getvalue())}
    )
    assert response.status_code == 499
    assert uploads[0].closed
    assert processes[0].poll() is not None


def test_retry_and_utf8(monkeypatch):
    import numpy as np
    from fastapi.testclient import TestClient

    def chunks(_):
        yield 0, np.ones(12 * api.RATE, dtype="f4")

    def infer(model, audio, language, timestamps):
        assert model == "large-q4" and language == "es" and timestamps
        return {
            "text": "¿Cómo está?",
            "looped": len(audio) == 12 * api.RATE,
            "capped": False,
            "words": [
                {"text": "Cómo", "start": 0, "end": 0.2},
                {"text": "está", "start": 0.3, "end": 0.6},
            ],
        }

    monkeypatch.setattr(api, "chunks", chunks)
    monkeypatch.setattr(app, "infer_file", infer)
    r = TestClient(app.app).post(
        api.PATH,
        data={"model": "transcribe", "language": "es", "response_format": "srt"},
        files={"file": ("test.wav", b"test")},
    )
    assert r.status_code == 200
    assert r.content.decode("utf8").count("¿Cómo está?") == 2
    assert "2\n00:00:04,050 --> 00:00:04,650" in r.text
    assert api.timestamp(3723004) == "01:02:03,004"


@pytest.fixture
def stub(monkeypatch):
    """Two chunks in different languages, with a fake engine that records its calls."""
    import numpy as np
    from fastapi.testclient import TestClient

    calls = []

    def chunks(_):
        yield 0, np.ones(10 * api.RATE, dtype="f4")
        yield 10 * api.RATE, np.ones(5 * api.RATE, dtype="f4")

    def infer(model, audio, language, timestamps):
        calls.append((model, timestamps))
        first = len(audio) == 10 * api.RATE
        return {
            "text": "Hola <b>." if first else "Bye.",
            "language": "es" if first else "en",
            "looped": False,
            "capped": False,
            "words": [{"text": "Hola" if first else "Bye", "start": 1, "end": 1.5}],
        }

    settings = {**app.runtime.settings.get(), "apiEnabled": True, "model": "large-q4"}
    monkeypatch.setattr(app.runtime.settings, "get", lambda: dict(settings))
    monkeypatch.setattr(api, "chunks", chunks)
    monkeypatch.setattr(app, "infer_file", infer)
    client = TestClient(app.app)

    def send(**data):
        return client.post(
            api.PATH, data={"model": "whisper-1", **data}, files={"file": ("a.wav", b"test")}
        )

    return client, send, calls, settings


def test_whisper_alias_and_ignored_options(stub):
    _, send, calls, settings = stub
    r = send(prompt="Names", temperature="0.2", stream="false")
    assert r.status_code == 200 and r.json() == {"text": "Hola <b>. Bye."}
    assert calls == [("large-q4", False)] * 2
    settings["model"] = "q4"
    calls.clear()
    assert send().status_code == 200 and calls[0][0] == "q4"
    for data in [{"temperature": "2"}, {"temperature": "nan"}, {"stream": "true"}]:
        r = send(**data)
        assert r.status_code == 400 and r.json()["error"]["param"] == next(iter(data))


def test_text_and_vtt(stub):
    _, send, _, _ = stub
    r = send(response_format="text")
    assert r.headers["content-type"].startswith("text/plain") and r.text == "Hola <b>. Bye.\n"
    r = send(response_format="vtt")
    assert r.headers["content-type"].startswith("text/vtt")
    assert r.text == (
        "WEBVTT\n\n00:00:01.000 --> 00:00:01.500\nHola &lt;b&gt;.\n"
        "\n00:00:11.000 --> 00:00:11.500\nBye.\n"
    )


def test_verbose_json(stub):
    from openai.types.audio import TranscriptionVerbose

    _, send, _, _ = stub
    r = send(response_format="verbose_json").json()
    TranscriptionVerbose.model_validate(r)
    assert (r["language"], r["duration"], r["text"]) == ("spanish", 15, "Hola <b>. Bye.")
    assert [(s["id"], s["start"], s["end"], s["seek"]) for s in r["segments"]] == [
        (0, 1, 1.5, 0),
        (1, 11, 11.5, 1000),
    ]
    assert "words" not in r
    key = "timestamp_granularities[]"
    r = send(response_format="verbose_json", **{key: ["word"]}).json()
    assert "segments" not in r
    assert r["words"][1] == {"word": "Bye", "start": 11, "end": 11.5}
    r = send(response_format="verbose_json", **{key: ["word", "segment"]}).json()
    assert r["words"] and r["segments"]
    assert send(**{key: ["word"]}).json()["error"]["param"] == key
    assert send(response_format="verbose_json", **{key: ["line"]}).status_code == 400


def test_models(stub, monkeypatch):
    client, _, _, settings = stub
    sizes = {"q4": {"have": 1, "size": 1}, "large-q4": {"have": 0, "size": 1}}
    monkeypatch.setattr(catalog, "inventory", lambda: sizes)
    r = client.get("/v1/models").json()
    assert r["object"] == "list" and [m["id"] for m in r["data"] if m.get("kind") == "stt"] == ["nano", "q4"]
    settings["model"] = "q4"
    assert client.get("/v1/models/whisper-1").json()["object"] == "model"
    r = client.get("/v1/models/transcribe")
    assert r.status_code == 404 and r.json()["error"]["code"] == "model_not_found"
    settings["apiEnabled"] = False
    assert client.get("/v1/models").status_code == 403
