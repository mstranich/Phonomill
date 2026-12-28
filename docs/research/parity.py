"""Compare the Python backend with the last Node worker, only in this research process."""

import base64
import json
import subprocess
import tempfile
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

import numpy as np

from phonomill import alignment, transcriptions
from phonomill.bergamot import Translator

from .cpu import audio, configure, e

BASE = "7452156"


@contextmanager
def historical_worker():
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        (root / "package.json").write_text('{"type":"module"}')
        for name in (
            "phonomill/worker.mjs",
            "phonomill/bergamot.mjs",
            "js/align.js",
            "js/tokenizer.js",
            "vendor/bergamot/bergamot-translator.js",
        ):
            path = root / name
            path.parent.mkdir(exist_ok=True, parents=True)
            data = subprocess.check_output(["git", "show", BASE + ":" + name])
            if name.endswith("bergamot.mjs"):
                data = data.replace(
                    b"'vendor/bergamot/bergamot-translator.js'",
                    json.dumps(str(root / "vendor/bergamot/bergamot-translator.js")).encode(),
                )
            path.write_bytes(data)
        with subprocess.Popen(
            ["node", root / "phonomill/worker.mjs"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            encoding="utf8",
        ) as proc:

            def call(*args):
                proc.stdin.write(json.dumps(args) + "\n")
                proc.stdin.flush()
                msg = json.loads(proc.stdout.readline())
                assert "error" not in msg, msg
                return msg["result"]

            try:
                yield call
            finally:
                proc.stdin.close()


@contextmanager
def historical_alignment(call):
    """Run the archived 003 experiments without changing the production engine."""

    def targets(text, tokens, lang, tokenizer):
        return call("targets", text, tokens, lang)

    def align(target, c, b, frames):
        return call("words", target, *(base64.b64encode(a).decode() for a in (c, b)), frames)

    with patch.object(alignment, "targets", targets), patch.object(alignment, "align", align):
        yield


def compare(worker):
    original_targets = alignment.targets
    original_align = alignment.align

    def targets(text, tokens, lang, tokenizer):
        result = original_targets(text, tokens, lang, tokenizer)
        assert result == worker("targets", text, tokens, lang), (lang, text, result)
        return result

    def align(target, c, b, frames):
        result = original_align(target, c, b, frames)
        other = worker("words", target, *(base64.b64encode(a).decode() for a in (c, b)), frames)
        assert result == other, (result, other)
        return result

    with (
        configure(4),
        patch.object(alignment, "targets", targets),
        patch.object(alignment, "align", align),
    ):
        model = e.Speech("q4", False, False, False)
        clip = audio()[:96000]
        for lang in transcriptions.LANGUAGES:
            result = model.run(clip, lang)
            assert result["words"], (lang, result)
            print(lang, len(result["words"]), flush=True)
    for text in ["3.14 ١٫٢ Straße Σς é é 😀 ① ³", "go go", "?!", "Ａ Ｂ，テスト", "𐍈"]:
        targets(text, [], "en", e.TOK)
    for lang, text in [("ja", "日本語"), ("zh", "中文"), (None, "東京")]:
        ids = [e.TOK["vocab"].index(f"<0x{v:02X}>") for v in text.encode()]
        targets(text, ids, lang, e.TOK)
    for text, frames in [("go go", 1), ("of", 3), ("of use", 8), ("use", 64)]:
        target = targets(text, [], "en", e.TOK)
        align(
            target,
            np.zeros(((frames + 7) // 8, len(target["labels"]) + 1), "f"),
            np.zeros((frames, 2), "f"),
            frames,
        )
    print("Alignment parity OK", flush=True)
    translator = Translator()
    for source, target, texts in [
        ("en", "es", ["Hello world.", "How are you?", "  ", "I love programming."]),
        ("es", "fr", ["Hola mundo.", "", "Buenos días."]),
    ]:
        ref = worker("translate", texts, source, target)
        result = translator.translate(texts, source, target)
        assert ref["texts"] == result["texts"], (ref, result)
        print(source, target, result)
    translator.close()


if __name__ == "__main__":
    with historical_worker() as worker:
        compare(worker)
