"""Compare Node and NumPy on identical tensors and measure serialization."""

import base64
from statistics import median
from time import perf_counter as clock

import numpy as np

from .cpu import e
from .parity import historical_alignment, historical_worker
from .prototype import align, targets
from .spike import pcm


def compare(worker):
    model = e.Speech("q4", False, False, False)
    captured = []

    def record(method, *args):
        result = worker(method, *args)
        if method == "targets":
            assert targets(args[0]) == result
            captured.append([args, result])
        else:
            target, c, b, frames = args
            scores, boundary = [np.frombuffer(base64.b64decode(x), "f") for x in (c, b)]
            assert align(target, scores, boundary, frames) == result
            captured[-1].extend([scores, boundary, frames, result])
        return result

    samples = (pcm * 32768).astype("<i2").astype("f") / 32768
    with historical_alignment(record):
        for i, j in [(0, 314), (314, 646), (646, 974), (974, 1055)]:
            model.run(samples[i * 1600 : j * 1600], "en")
    print("words labels raw bytes base64 bytes")
    print(
        sum(len(row[1]["words"]) for row in captured),
        sum(len(row[1]["labels"]) for row in captured),
        sum(x.nbytes for row in captured for x in row[2:4]),
        sum(len(base64.b64encode(x)) for row in captured for x in row[2:4]),
    )
    timings = []
    for _ in range(15):
        sums = np.zeros(4)
        for args, target, c, b, frames, expected in captured:
            t0 = clock()
            payload = [base64.b64encode(x.tobytes()).decode() for x in (c, b)]
            t1 = clock()
            # Use the actual worker with
            # an empty label list to decode the full payload but skip the Viterbi pass.
            worker("words", {**target, "labels": []}, *payload, frames)
            t2 = clock()
            result = worker("words", worker("targets", *args), *payload, frames)
            t3 = clock()
            py = align(targets(args[0]), c, b, frames)
            t4 = clock()
            assert result == py == expected
            sums += np.diff([t0, t1, t2, t3, t4]) * 1000
        timings.append(sums)
    print(
        "ms encode / payload roundtrip / Node pair / Python",
        [round(median(v), 3) for v in zip(*timings)],
    )
    failure_cases(worker)


def failure_cases(worker):
    # Coverage for short segments, frame doubling, impossible placement and ties.
    for text, frames in [("appropriate use of blogs", 1), ("of", 3), ("of use", 8), ("use", 64)]:
        target = targets(text)
        n = (frames + 7) // 8
        arrays = [np.zeros(n * (len(target["labels"]) + 1), "f"), np.zeros(frames * 2, "f")]
        js = worker("words", target, *(base64.b64encode(a).decode() for a in arrays), frames)
        assert js == align(target, *arrays, frames)
        print(text, frames, js)
    # This is a known gap in the deliberately restricted tokenizer.
    assert worker("targets", "3.14", [], "en") != targets("3.14")


if __name__ == "__main__":
    with historical_worker() as worker:
        compare(worker)
