"""Offline sanity checks of the saved experimental outputs."""

import json
from pathlib import Path


def load(name):
    return json.loads(Path(__file__).with_name(name + ".json").read_text(encoding="utf8"))


def check():
    cases = load("performance")["cases"]
    contract = load("contract")
    speakers = load("diarization")
    assert len(cases) == 6
    assert {(c["model"], c["threads"]) for c in cases} == {
        (k, n) for k in ("q4", "large-q4") for n in (2, 4, 8)
    }
    for c in cases:
        assert len(c["runs"]) == 12
        for duration, align, first, total, tokens, rss in c["runs"]:
            assert total > 0 and rss > 0 and tokens >= 0
            assert first is None or 0 <= first <= total
        print(c["model"], c["threads"], c["load_s"], c["runs"][6], c["runs"][-1], c["released"])
    for k in ("q4", "large-q4"):
        data = contract[k]
        assert data["encoder"]["inputs"]["features"][1] == [1, "frames", 128]
        assert data["decoder"]["outputs"]["logits"][1] == [1, 16384]
        assert data["voice"]["outputs"]["embs"][1] == ["B", 256]
        assert "Expected: 1" in data["batch_2"]
        assert data["auto"]["language"] == "es"
        assert len(data["forced"]["words"]) == 10
        assert all(w["end"] >= w["start"] >= 0 for w in data["forced"]["words"])
        assert speakers[k]["score"]["total"] == len(speakers[k]["words"]) > 0
    for name in ["two", "three", "short", "overlap", "mp3", "noise"]:
        s = speakers[name]
        assert 0 <= s["correct"] <= s["total"] == len(s["labels"])
    control = load("control")
    assert control["score"]["labels"] == [0, 1, 1, 0]
    print("OK")


if __name__ == "__main__":
    check()
