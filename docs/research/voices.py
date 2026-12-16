import itertools
import json
import re
import subprocess

from .cpu import configure, e, np, root, save

RATE = 16000
lines = re.findall(r'@"?\("[^"]+","([^"]+)"', (root / "voices.ps1").read_text(encoding="utf-8-sig"))
assert len(lines) == 6


def ff(args, raw=None):
    return subprocess.check_output(["ffmpeg", "-v", "error", *args, "-"], input=raw)


def read(i):
    a = np.frombuffer(
        ff(["-i", str(root / f"{i}.wav"), "-ar", "16000", "-ac", "1", "-f", "f32le"]), "<f4"
    )
    indices = np.flatnonzero(abs(a) > 0.007)
    return a[indices[0] : indices[-1] + 1]


def mix(ids, overlap=False):
    a = np.zeros(3200, "f4")
    spans = []
    for i in ids:
        b = read(i)
        start = len(a) - (16000 if overlap and i == 1 else 0)
        a = np.pad(a, (0, max(0, start + len(b) - len(a))))
        a[start : start + len(b)] += b * 0.5
        spans.append(
            {"text": lines[i], "start": start / RATE, "end": (start + len(b)) / RATE, "ref": "ABCABB"[i]}
        )
        a = np.pad(a, (0, 9600))
    return a, spans


def label(v, a, words, thresholds=None):
    def node(**kw):
        return json.loads(
            subprocess.check_output(
                ["node", str(root / "label.mjs")], input=json.dumps(dict(words=words, **kw)).encode()
            )
        )

    prints = {}
    for x, y in node():
        i, j = round(x * RATE), round(y * RATE)
        prints[f"{i}:{j}"] = e.embed(v, a[i:j])
    if thresholds is not None:
        return [node(prints=prints, threshold=t) for t in thresholds]
    return node(prints=prints)


def score(words):
    refs = sorted({w["ref"] for w in words})
    ids = sorted({w["speaker"] for w in words})
    n = max(len(ids), len(refs))
    assert n <= 8

    def hits(order):
        match = dict(zip(order, refs))
        return sum(match.get(w["speaker"]) == w["ref"] for w in words)

    return {
        "clusters": len(ids),
        "correct": max(map(hits, itertools.permutations(range(n)))),
        "total": len(words),
        "labels": [w["speaker"] for w in words],
    }


def run():
    v = e.session(e.MODELS / "voice/voice.onnx", False)
    result = {}
    for name, ids in [
        ("two", [0, 1, 3, 5]),
        ("three", [0, 1, 2, 3, 5]),
        ("short", [0, 1, 2, 3, 4, 5]),
        ("overlap", [0, 1, 2, 3, 5]),
        ("noise", [0, 1, 2, 3, 5]),
        ("mp3", [0, 1, 2, 3, 5]),
    ]:
        a, w = mix(ids, name == "overlap")
        if name == "noise":
            a += np.random.default_rng(42).normal(0, np.std(a) / np.sqrt(10), len(a))
        if name == "mp3":
            mp3 = ff(
                [
                    "-ar",
                    "16000",
                    "-ac",
                    "1",
                    "-f",
                    "f32le",
                    "-i",
                    "-",
                    "-ar",
                    "8000",
                    "-b:a",
                    "64k",
                    "-f",
                    "mp3",
                ],
                a.tobytes(),
            )
            decoded = np.frombuffer(ff(["-i", "-", "-ar", "16000", "-f", "f32le"], mp3), "<f4")
            delay = int(np.argmax(np.correlate(decoded[:24000], a[:16000], "valid")))
            a = decoded[delay : delay + len(a)]
        result[name] = score(label(v, a, w))
    a, w = mix(range(6))
    result["reference"] = w
    for key in ["q4", "large-q4"]:
        m = e.Speech(key, False, False, False)
        r = m.run(a, "es")
        words = label(v, a, r["words"])
        for word in words:
            mid = (word["start"] + word["end"]) / 2
            word["ref"] = min(w, key=lambda x: max(0, x["start"] - mid, mid - x["end"]))["ref"]
        result[key] = {"text": r["text"], "score": score(words), "words": words}
        del m
    save("diarization", result)


if __name__ == "__main__":
    with configure(4):
        run()
