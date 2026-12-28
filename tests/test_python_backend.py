"""Offline regression checks for card 004. The historical worker is unnecessary."""

import wave
from contextlib import contextmanager

import numpy as np
import pytest
from fastapi.testclient import TestClient

from phonomill import alignment, app, catalog, engine
from phonomill.bergamot import Translator

client = TestClient(app.app, headers={"x-phonomill": "1"})


def installed(*keys):
    packages = catalog.inventory()
    if any(packages[k]["have"] != packages[k]["size"] for k in keys):
        pytest.skip(f"Install {keys} for the offline integration test")


def test_normalization_and_repeats():
    assert alignment.normalize("Straße ١٫٢ ３.１４! Σς") == "▁strasse▁١.٢▁3.14▁σσ"
    assert alignment.labels("3.14") != alignment.labels("314")
    assert alignment.labels("é") == alignment.labels("é")
    assert alignment.labels("𐍈")
    t = alignment.targets("of of", [], "en", engine.TOK)
    assert t["labels"] == [300, 300] and t["repeats"] == 1
    assert (
        alignment.align(t, np.zeros(3), np.zeros(2), 1)["error"]
        == "1 frames are too few for 2 CTC labels"
    )
    assert alignment.targets("?!", [], "es", engine.TOK)["labels"] == []


@pytest.mark.parametrize(("lang", "text"), [("zh", "中文"), ("ja", "東京"), (None, "日本語")])
def test_bytes(lang, text):
    ids = [engine.TOK["vocab"].index(f"<0x{b:02X}>") for b in text.encode()]
    words = alignment.targets(text, ids, lang, engine.TOK)["words"]
    assert [x["text"] for x in words] == list(text)


def test_short_boundary_fallback_and_ties():
    target = alignment.targets("of use", [], "en", engine.TOK)
    result = alignment.align(target, np.zeros(3), np.zeros(16), 8)
    assert result["error"] == "infeasible word boundary placement; kept CTC times"
    assert [w["end"] for w in result["words"]] == [0.04, 0.08]
    target = alignment.targets("use", [], "en", engine.TOK)
    result = alignment.align(target, np.zeros(16), np.zeros(128), 64)
    assert result == {"words": [{"text": "use", "start": 0, "end": 0.08}], "error": None}


def test_legacy_socket():
    installed("q4")
    with wave.open("assets/bench.wav") as f:
        pcm = np.frombuffer(f.readframes(96000), "<i2").astype("f") / 32768
    with client.websocket_connect("/api/speech") as ws:
        ws.send_json(
            {"model": "q4", "language": "en", "mode": "verbatim", "partial": True, "timestamps": True}
        )
        ws.send_bytes(pcm.tobytes())
        partials = []
        while "partial" in (message := ws.receive_json()):
            partials.append(message["partial"])
        assert partials and "blogs" in message["result"]["text"]
        assert message["result"]["words"] and not message["result"]["alignmentError"]


def translate(source, target, texts):
    return client.post("/api/translate", json={"from": source, "to": target, "texts": texts})


def test_translation_errors(tmp_path, monkeypatch):
    monkeypatch.setattr(catalog, "MODELS", tmp_path)
    assert translate("en", "en", ["", "Hello"]).json() == {"texts": ["", "Hello"], "ms": 0}
    assert translate("en", "es", [" "]).json()["texts"] == [""]
    assert translate("en", "es", ["Hello"]).status_code == 422
    assert translate("en", "es", "Hello").status_code == 422


def test_translation_lifecycle(tmp_path, monkeypatch):
    keys = ("rt", "en-es", "es-en", "en-fr")
    installed(*keys)
    sources = {
        info["url"]: catalog.MODELS / key / name
        for key in keys
        for name, info in catalog.FILES[key].items()
    }

    @contextmanager
    def offline(method, url, **kwargs):
        assert method == "GET"

        class Local:
            def raise_for_status(self):
                pass

            def iter_bytes(self, size):
                with sources[url].open("rb") as file:
                    while chunk := file.read(size):
                        yield chunk

        yield Local()

    translator = Translator()
    monkeypatch.setattr(app, "translator", translator)
    monkeypatch.setattr(catalog, "MODELS", tmp_path)
    monkeypatch.setattr(catalog.httpx, "stream", offline)
    for key in keys:
        catalog.install(key)
    assert translate("en", "es", ["Hello world.", "How are you?", "  ", "I love programming."]).json()[
        "texts"
    ] == ["Hola mundo.", "¿Cómo estás?", "", "Me encanta la programación."]
    assert translate("es", "fr", ["Hola mundo.", "", "Buenos días."]).json()["texts"] == [
        "Bonjour le monde.",
        "",
        "Bonjour.",
    ]
    assert client.delete("/api/models/en-es").is_success
    assert translator.runtime is None and catalog.inventory()["en-es"]["have"] == 0
    assert translate("en", "es", ["Hello"]).status_code == 422
    catalog.install("en-es")
    assert translate("en", "es", ["Hello world."]).json()["texts"] == ["Hola mundo."]
    translator.close()
