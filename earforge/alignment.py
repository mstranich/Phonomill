"""CTC tokenization, Viterbi alignment and word boundary refinement."""

import json
import re
import unicodedata
from functools import lru_cache
from itertools import pairwise

import numpy as np

from .catalog import ROOT

ctc = json.loads((ROOT / "assets/ctc_tokenizer.json").read_text(encoding="utf8"))
ranks = {m: i for i, m in enumerate(ctc["merges"])}


def normalize(word):
    text = unicodedata.normalize("NFKC", word).lower().replace("ß", "ss").replace("ς", "σ")
    text = re.sub(r"[\s\ufeff]+", " ", text)

    def decimal(s, i):
        return 0 < i < len(s) - 1 and all(
            unicodedata.category(s[j]) in ("Nd", "No") for j in (i - 1, i + 1)
        )

    text = "".join("." if c == "٫" and decimal(text, i) else c for i, c in enumerate(text))
    text = "".join(c for c in text if c == "." or unicodedata.category(c)[0] not in "CPS")
    text = "".join(c for i, c in enumerate(text) if c != "." or decimal(text, i))
    return "▁" + text.strip().replace(" ", "▁")


@lru_cache(maxsize=16384)
def labels(word):
    parts = list(normalize(word))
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
    ids = []
    for piece in parts:
        if piece in ctc["vocab"]:
            ids.append(ctc["vocab"][piece])
        else:
            ids.extend(ctc["vocab"].get(f"<0x{b:02X}>") for b in piece.encode())
    return [i for i in ids if i is not None and i != ctc["blank"]]


CJ_RANGES = (
    (0x4E00, 0x9FFF),
    (0x3400, 0x4DBF),
    (0x20000, 0x2A6DF),
    (0x2A700, 0x2CEAF),
    (0xF900, 0xFAFF),
    (0x2F800, 0x2FA1F),
    (0x3040, 0x30FF),
    (0x31F0, 0x31FF),
    (0xFF66, 0xFF9F),
)


def unspaced(text):
    letters = [ord(c) for c in text if c.isalpha()]
    return 2 * sum(any(lo <= cp <= hi for lo, hi in CJ_RANGES) for cp in letters) > len(letters)


def split_words(text, tokens, lang, tokenizer):
    if lang not in ("ja", "zh") and (lang or not unspaced(text)):
        yield from filter(None, unicodedata.normalize("NFKC", text).split(" "))
        return
    pending = bytearray()
    for token in tokens:
        if token in tokenizer["special"]:
            continue
        piece = tokenizer["vocab"][token]
        if re.fullmatch(r"<0x[0-9a-fA-F]{2}>", piece):
            pending.append(int(piece[3:5], 16))
            try:
                yield pending.decode().removeprefix("\ufeff")
            except UnicodeDecodeError:
                continue
        else:
            yield piece.replace("▁", " ").removeprefix(" ")
        pending.clear()


def targets(text, tokens, language, tokenizer):
    words = [{"text": w, "labels": labels(w)} for w in split_words(text, tokens, language, tokenizer)]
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
    if not count:
        return {"words": [], "error": None}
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
