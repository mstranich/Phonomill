"""Sweep the voice grouping threshold over the same WAV and frozen word times."""

import itertools
import wave

from .check import load
from .cpu import configure, e, np, root, save
from .voices import label


def run():
    with wave.open(str(root / "conversation.wav")) as f:
        audio = np.frombuffer(f.readframes(f.getnframes()), "<i2").astype("f4") / 32768
    voice = e.session(e.MODELS / "voice/voice.onnx", False)
    thresholds = [
        0.25,
        0.35,
        0.42,
        0.45,
        0.5,
        0.51,
        0.52,
        0.53,
        0.55,
        0.56,
        0.57,
        0.58,
        0.59,
        0.6,
        0.65,
        0.7,
        0.75,
        0.8,
        0.85,
        0.9,
        0.95,
    ]
    results = {}
    for key in ["q4", "large-q4"]:
        raw = load("conversation-" + key)
        ref = raw["reference"]
        words = [
            {k: w[k] for k in ("text", "start", "end")}
            for s in raw["export"]["segments"]
            for w in s["words"]
        ]
        turns = []
        for w in words:
            mid = (w["start"] + w["end"]) / 2
            turns.append(
                min(range(len(ref)), key=lambda i: max(0, ref[i]["start"] - mid, mid - ref[i]["end"]))
            )
        rows = []
        for threshold, output in zip(thresholds, label(voice, audio, words, thresholds), strict=True):
            ids = [w["speaker"] for w in output]
            n = len(set(ids))
            correct = max(
                sum(order["ABC".index(ref[i]["ref"])] == s for i, s in zip(turns, ids, strict=True))
                for order in itertools.permutations(range(max(3, n)), 3)
            )
            groups = [
                sorted({s for i, s in zip(turns, ids, strict=True) if i == j}) for j in range(len(ref))
            ]
            rows.append(
                {
                    "threshold": threshold,
                    "clusters": n,
                    "correct": correct,
                    "total": len(ids),
                    "byTurn": groups,
                }
            )
            print(key, threshold, n, correct, groups)
        results[key] = rows
    save("thresholds", results)


if __name__ == "__main__":
    with configure(4):
        run()
