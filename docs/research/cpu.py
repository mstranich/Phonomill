"""Run from repo root with python -m docs.research.cpu."""

import os

os.environ["CUDA_VISIBLE_DEVICES"] = "-1"
import gc
import json
import platform
import subprocess
import sys
import wave
from pathlib import Path
from time import perf_counter as clock
from unittest.mock import patch

import numpy as np
import onnxruntime as ort
import psutil

with patch.object(ort, "preload_dlls"):
    from earforge import engine as e
root = Path(__file__).parent


def save(name, data):
    (root / (name + ".json")).write_text(
        json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf8"
    )


def audio():
    with wave.open("assets/bench.wav") as f:
        return np.frombuffer(f.readframes(f.getnframes()), "<i2").astype("f4") / 32768


def configure(n):
    make = ort.InferenceSession

    def session(path, sess_options, providers):
        assert providers == ["CPUExecutionProvider"]
        sess_options.intra_op_num_threads = n
        s = make(path, sess_options=sess_options, providers=providers)
        assert s.get_providers() == providers
        return s

    return patch.object(ort, "InferenceSession", session)


def perf(key, n):
    a = np.resize(audio(), 560000)
    rss = lambda: round(psutil.Process().memory_info().rss / 1048576, 1)
    data = {"model": key, "threads": n, "baseline": rss(), "runs": []}
    with configure(n):
        t = clock()
        m = e.Speech(key, False, False, False)
        data.update(load_s=round(clock() - t, 3), loaded=rss())
        for seconds in [1, 1, 3, 5, 10, 35]:
            for align in [False, True]:
                first = []
                t = clock()
                r = m.run(
                    a[: seconds * 16000],
                    "en",
                    "verbatim",
                    align,
                    lambda _, first=first, t=t: first.append(clock() - t) if not first else None,
                )
                data["runs"].append(
                    [
                        seconds,
                        align,
                        round(first[0], 3) if first else None,
                        round(clock() - t, 3),
                        r["timing"]["tokens"],
                        rss(),
                    ]
                )
                assert not r["looped"] and not r["capped"]
        del m
        e.align_worker.close()
        gc.collect()
        data["released"] = rss()
    return data


if __name__ == "__main__":
    if len(sys.argv) > 1:
        print(json.dumps(perf(sys.argv[1], int(sys.argv[2]))))
    else:
        out = {
            "cpu": platform.processor(),
            "python": platform.python_version(),
            "ort": ort.__version__,
            "numpy": np.__version__,
            "columns": ["seconds", "align", "first_s", "total_s", "tokens", "rss_MiB"],
            "cases": [],
        }
        for key in ["q4", "large-q4"]:
            for n in [4, 8, 2]:
                print(key, n, flush=True)
                out["cases"].append(
                    json.loads(
                        subprocess.check_output([sys.executable, "-m", "docs.research.cpu", key, str(n)])
                    )
                )
                save("performance", out)
