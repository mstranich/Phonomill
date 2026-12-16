"""Compare the local spike logs with a reviewed excerpt of assets/bench.wav."""

import itertools
import json
import re
from difflib import SequenceMatcher
from statistics import median

from .spike import R, api, root

REFERENCE = """Appropriate use of blogs can empower students to become more analytical and critical.
Through actively responding to internet materials, students can define their positions in the context of others."""
# Word midpoints in the unmodified source, obtained by running Nano on bench.wav once.
MID = [
    1.52,
    1.945,
    2.18,
    2.64,
    3.235,
    3.63,
    4.185,
    4.49,
    4.75,
    5.06,
    5.51,
    5.905,
    6.255,
    6.82,
    7.21,
    7.755,
    8.1,
    8.35,
    8.83,
    9.715,
    10.02,
    10.36,
    10.675,
    11.13,
    11.655,
    11.775,
    12.18,
    12.73,
    13.545,
]


def tokens(s):
    return re.findall("[a-z]+", s.lower())


def report(path):
    data = json.loads(path.read_text(encoding="utf8"))
    cold, *warm = data["runs"]
    if len(warm) != 3:
        raise ValueError(f"Finish all four passes for {path.name}")
    run = warm[-1]
    print(
        path.stem,
        data["stats"],
        "cold",
        round(cold["total"], 3),
        "warm",
        round(median(v["total"] for v in warm), 3),
    )
    live = "finals" in run
    if live:
        print(
            "partial", median(v["first"] for v in warm), "flush", median(v["total"] - 32.9 for v in warm)
        )
        rows = [(v["start"] * R, (v["end"] - v["start"]) * R, v) for v in run["finals"]]
        ref = tokens(REFERENCE) * 2 + tokens(REFERENCE)[:13]
        times = [m - 1.1 + offset for offset in [0, 13, 27.5] for m in MID][: len(ref)]
    else:
        rows = run["rows"]
        ref = tokens(REFERENCE) * 8
        times = [m - 1.1 + i * 13 + 1.5 * (i >= 4) for i in range(8) for m in MID]
        print("cuts", [p / R for p, _, _ in rows], "retries", len(run["calls"]) - len(rows))
        cues = [(p / R + a, p / R + b) for p, n, r in rows for a, b, _ in api.cues(r, n / R)]
        print(
            "cues",
            len(cues),
            "out of order",
            sum(round(b, 3) > round(c, 3) for (_, b), (c, _) in itertools.pairwise(cues)),
        )
    observed = []
    mid = []
    for p, n, result in rows:
        observed.extend(tokens(result["text"]))
        for w in result["words"]:
            mid.extend([(0 if live else p / R) + (w["start"] + w["end"]) / 2] * len(tokens(w["text"])))
    assert len(mid) == len(observed)
    drift = []
    for op, a, b, c, d in SequenceMatcher(None, ref, observed, autojunk=False).get_opcodes():
        if op == "equal":
            drift.extend(abs(times[i] - mid[c + i - a]) for i in range(a, b))
        else:
            print(round(times[min(a, len(times) - 1)], 2), op, ref[a:b], observed[c:d])
    print("matched midpoint median/max ms", round(1000 * median(drift)), round(1000 * max(drift)))
    print(
        "stable text",
        all(
            [r["text"] for _, _, r in rows]
            == ([v["text"] for v in x["finals"]] if live else [r["text"] for _, _, r in x["rows"]])
            for x in data["runs"]
        ),
    )


if __name__ == "__main__":
    for variant, mode in [
        ("A", "files"),
        ("B", "files"),
        ("C", "files"),
        ("B", "overlap"),
        ("A", "live"),
        ("B", "live"),
        ("C", "live"),
    ]:
        report(root / f"spike-{variant}-{mode}.json")

    def signature(variant):
        data = json.loads((root / f"spike-{variant}-files.json").read_text(encoding="utf8"))
        return [
            [(p, n, r["tokens"], r["words"], r.get("alignmentError")) for p, n, r in run["rows"]]
            for run in data["runs"]
        ]

    print(
        "identical file cuts, tokens, words and errors",
        signature("A") == signature("B") == signature("C"),
    )
