"""Disposable English alignment prototype. Only used by spike 003."""

import json
from functools import cache
from itertools import pairwise

import numpy as np

from .cpu import e

ctc = json.loads((e.ROOT / "assets/ctc_tokenizer.json").read_text(encoding="utf8"))
ranks = {m: i for i, m in enumerate(ctc["merges"])}


@cache
def labels(word):
    # Restricted to the English fixture. No decimal, byte or CJK normalization.
    parts = ["▁"] + [c for c in word.lower() if c.isalnum()]
    while len(parts) > 1:
        rank = min(ranks.get(a + " " + b, float("inf")) for a, b in pairwise(parts))
        if rank == float("inf"):
            break
        pair = ctc["merges"][rank].split(" ")
        merged = []
        i = 0
        while i < len(parts):
            if parts[i : i + 2] == pair:
                merged.append("".join(pair))
                i += 2
            else:
                merged.append(parts[i])
                i += 1
        parts = merged
    return [ctc["vocab"][p] for p in parts if ctc["vocab"][p] != ctc["blank"]]


def targets(text):
    words = [{"text": w, "labels": labels(w)} for w in text.split()]
    flat = [i for w in words for i in w["labels"]]
    return {"words": words, "labels": flat, "repeats": sum(a == b for a, b in pairwise(flat))}


def spans(scores):
    # Alternate blanks and label indices. Prefer stay over one or two steps.
    n, m = scores.shape
    states = 2 * m - 1
    back = np.zeros((n, states), np.int8)
    alpha = np.full(states, -np.inf)
    alpha[0] = 0
    cols = np.full(states, m - 1)
    cols[1::2] = np.arange(m - 1)
    options = np.full((3, states), -np.inf)
    for t, row in enumerate(scores):
        options[0] = alpha
        options[1, 1:] = alpha[:-1]
        options[2, 3::2] = alpha[1:-2:2]
        back[t] = options.argmax(axis=0)
        alpha = options.max(axis=0) + row[cols]
    state = states - 1 - int(alpha[-2] > alpha[-1])
    if not np.isfinite(alpha[state]):
        return None
    path = np.empty(n, int)
    for t in reversed(range(n)):
        path[t] = state
        state -= int(back[t, state])
    ids = np.arange(1, states, 2)
    return np.column_stack([np.searchsorted(path, ids), np.searchsorted(path, ids + 1)])


def place(boundary, anchors):
    matrix = np.pad(boundary.astype(float), ((0, 1), (0, 0)), mode="edge")
    history = []
    origin = 0
    best = indices = np.empty(0)
    for i, anchor in enumerate(anchors):
        positions = np.arange(max(0, anchor - 48), min(len(matrix), anchor + 49))
        values = matrix[positions, i % 2] - 0.05 * np.abs(positions - anchor)
        if i:
            latest = np.minimum(positions - 6 * (i % 2) - origin, len(best) - 1)
            values += np.where(latest >= 0, best[latest.clip(0)], -np.inf)
            history.append(indices[latest.clip(0)] + origin)
        if not np.isfinite(values).any():
            return None
        origin = positions[0]
        best = np.maximum.accumulate(values)
        indices = np.maximum.accumulate(np.where(values == best, np.arange(len(values)), 0))
    result = [int(positions[values.argmax()])]
    for pointers, anchor in zip(reversed(history), anchors[:0:-1]):
        result.append(int(pointers[result[-1] - max(0, anchor - 48)]))
    return result[::-1]


def align(target, scores, boundary, frames):
    n = (frames + 7) // 8
    count = len(target["labels"])
    scores = scores.reshape(n, count + 1)
    split = 1 if n >= count + target["repeats"] else 2
    if split * n < count + target["repeats"]:
        return {"words": [], "error": f"{n} frames are too few for {count} CTC labels"}
    times = spans(np.repeat(scores, split, axis=0) if split == 2 else scores)
    if times is None:
        return {"words": [], "error": "forced alignment failed"}
    anchors = []
    words = []
    k = 0
    for w in target["words"]:
        if w["labels"]:
            words.append(w["text"])
            anchors.append(int(times[k, 0]) * 8 // split)
            k += len(w["labels"])
            anchors.append(int(times[k - 1, 1]) * 8 // split)
    path = place(boundary.reshape(frames, 2), anchors)
    error = None
    if path is None:
        path = np.minimum(anchors, frames).tolist()
        error = "infeasible word boundary placement; kept CTC times"
    return {
        "words": [
            {"text": w, "start": a * 0.01, "end": b * 0.01}
            for w, a, b in zip(words, path[::2], path[1::2])
        ],
        "error": error,
    }


def install():
    """Use the same decoder and retain the encoder outputs for the Python head."""
    original = e.Speech.run

    class Capture:
        def __init__(self, encoder):
            self.encoder = encoder

        def run(self, names, feeds):
            self.features = feeds["features"]
            k, v, self.ts, self.wb = self.encoder.run([*names, "h_ts", "h_wb"], feeds)
            return k, v

    def run(self, audio, language):
        assert language == "en"
        encoder = self.encoder
        self.encoder = capture = Capture(encoder)
        try:
            result = original(self, audio, language, timestamps=False)
        finally:
            self.encoder = encoder
        t = e.now()
        target = targets(result["text"])
        result["words"] = []
        if target["labels"]:
            arrays = self.align.run(
                ["ctc", "boundary"],
                {
                    "h_ts": capture.ts,
                    "h_wb": capture.wb,
                    "features": capture.features,
                    "labels": np.array(target["labels"], np.int64),
                },
            )
            timed = align(target, *arrays, capture.features.shape[1])
            result.update(words=timed["words"], alignmentError=timed["error"])
        result["timing"]["align"] = (e.now() - t) * 1000
        return result

    e.Speech.run = run
