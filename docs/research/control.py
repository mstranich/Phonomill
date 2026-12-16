"""Isolate voice similarity and the sub-600 ms rule without rerunning ASR."""

from .cpu import configure, e, np, save
from .voices import RATE, label, mix, score


def run():
    v = e.session(e.MODELS / "voice/voice.onnx", False)
    a, w = mix(range(6))
    chosen = [0, 1, 2, 3, 5]
    vectors = np.array(
        [
            e.embed(v, a[round((w[i]["start"] - 0.05) * RATE) : round((w[i]["end"] + 0.05) * RATE)])
            for i in chosen
        ]
    )
    # Give the short reply its own known speaker, after a clearly different voice.
    a, w = mix([1, 2, 4, 5])
    labels = label(v, a, w)
    assert labels[0]["speaker"] != labels[1]["speaker"]
    assert labels[2]["speaker"] == labels[1]["speaker"]
    save(
        "control",
        {
            "turns": chosen,
            "cosine": np.round(vectors @ vectors.T, 3).tolist(),
            "reply": labels,
            "score": score(labels),
        },
    )


if __name__ == "__main__":
    with configure(4):
        run()
