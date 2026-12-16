"""Local speech sessions. Each request carries its model configuration."""

import atexit
import base64
import json
import os
import re
import subprocess
import sys
import threading
from pathlib import Path
from time import perf_counter as now

import numpy as np
import onnxruntime as ort

from .catalog import MODELS, ROOT, SPEECH
from .features import log_mel

if os.name == "nt":
    bins = list((Path(sys.prefix) / "Lib/site-packages/nvidia").glob("*/bin"))
    os.environ["PATH"] = os.pathsep.join([*map(str, bins), os.environ["PATH"]])
ort.preload_dlls(directory="")
MEL = np.fromfile(ROOT / "assets/mel_filters.bin", dtype="f4").reshape(128, 257).astype(float)
TOK = json.loads((ROOT / "assets/tokenizer.json").read_text(encoding="utf8"))
SPECIAL = set(TOK["special"])


class Worker:
    def __init__(self):
        self.lock = threading.Lock()
        self.process = None

    def close(self):
        with self.lock:
            if self.process:
                self.process.terminate()
                self.process.wait()
                self.process = None

    def __call__(self, *args):
        with self.lock:
            if not self.process or self.process.poll() is not None:
                self.process = subprocess.Popen(
                    ["node", "earforge/worker.mjs"],
                    cwd=ROOT,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    encoding="utf8",
                )
            p = self.process
            p.stdin.write(json.dumps(args) + "\n")
            p.stdin.flush()
            msg = json.loads(p.stdout.readline())
            if "error" in msg:
                raise RuntimeError(msg["error"])
            return msg["result"]


align_worker = Worker()
translator = Worker()
atexit.register(align_worker.close)
atexit.register(translator.close)


def session(path, gpu):
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    opts.log_severity_level = 3
    opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
    provider = "CUDAExecutionProvider" if gpu else "CPUExecutionProvider"
    s = ort.InferenceSession(str(path), sess_options=opts, providers=[provider])
    if provider not in s.get_providers():
        raise RuntimeError(f"{provider} unavailable")
    s.disable_fallback()
    return s


def decode(ids):
    buf = bytearray()
    for i in ids:
        if i in SPECIAL:
            continue
        word = TOK["vocab"][i]
        if re.fullmatch(r"<0x[0-9a-fA-F]{2}>", word):
            buf.append(int(word[3:5], 16))
        else:
            buf.extend(word.replace("▁", " ").encode())
    return buf.decode(errors="replace").removeprefix(" ")


def trim(out, capped=False):
    # Keep the original Earshot thresholds for repetitive tails.
    for n in range(1, min(len(out) // 3, 256 if capped else 128) + 1):
        copies = max(3, (32 + n - 1) // n) if capped else max(4, (min(192, max(64, 8 * n)) + n - 1) // n)
        if len(out) >= n * copies and out[-n * copies :] == out[-n:] * copies:
            while len(out) >= 2 * n and out[-2 * n : -n] == out[-n:]:
                del out[-n:]
            return True
    return False


class Speech:
    def __init__(self, model, gpu, half, decoder_gpu):
        if model not in SPEECH:
            raise ValueError("Unknown speech model")
        root = MODELS / model
        self.encoder_file = "encoder-fp16.onnx" if gpu and half else "encoder.onnx"
        self.encoder = session(root / self.encoder_file, gpu)
        self.decoder = session(root / "decoder.onnx", gpu and decoder_gpu)
        self.align = session(root / "align.onnx", False)
        self.cache = [x for x in self.decoder.get_inputs() if x.name.startswith("past_")]
        self.fused = any(x.name == "past_k_0" for x in self.cache)
        self.names = [x.name for x in self.decoder.get_outputs()]

    def run(self, audio, language=None, mode="verbatim", timestamps=True, emit=lambda _: None):
        t = now()
        feats = log_mel(audio, MEL)
        frames = feats.shape[1]
        timing = {"features": (now() - t) * 1000}
        t = now()
        names = ["cross_k", "cross_v"] + (["h_ts", "h_wb"] if timestamps else [])
        enc = dict(zip(names, self.encoder.run(names, {"features": feats})))
        timing["encoder"] = (now() - t) * 1000
        t = now()
        cache = {
            x.name: np.empty(
                (1 if self.fused else len(enc["cross_k"]), x.shape[1], 0, x.shape[3]), np.float32
            )
            for x in self.cache
        }
        tags = ["startofcontext", "startoftranscript", "pnc", mode] + ([language] if language else [])
        ids = [13764] + [TOK["ids"][f"<|{x}|>"] for x in tags]
        past, out, loop = 0, [], False
        while past + len(ids) < 512:
            past += len(ids)
            feed = dict(
                input_ids=np.array([ids], np.int64),
                cross_k=enc["cross_k"],
                cross_v=enc["cross_v"],
                **cache,
            )
            if self.fused:
                feed.update(
                    seqlens_k=np.array([past - 1], np.int32), total_seq_len=np.array(past, np.int32)
                )
            res = dict(zip(self.names, self.decoder.run(None, feed)))
            cache = {k: res[k.replace("past", "present")] for k in cache}
            best = int(res["logits"].reshape(-1, res["logits"].shape[-1])[-1].argmax())
            if best == 3:
                break
            ids = [best]
            out.append(best)
            if len(out) % 8 == 0 and trim(out):
                loop = True
                break
            emit(decode(out))
        capped = past + len(ids) >= 512 and not loop and best != 3
        if capped:
            trim(out, True)
        timing.update(decoder=(now() - t) * 1000, tokens=len(out))
        if (
            not language
            and out
            and out[0] in SPECIAL
            and re.fullmatch(r"<\|[a-z]{2,3}\|>", TOK["vocab"][out[0]])
        ):
            language = TOK["vocab"][out.pop(0)][2:-2]
        text = decode(out).strip()
        result = {
            "text": text,
            "tokens": out,
            "language": language,
            "timing": timing,
            "capped": capped,
            "looped": loop,
        }
        if timestamps:
            t = now()
            target = align_worker("targets", text, out, language)
            result["words"] = []
            if target["labels"]:
                arrays = self.align.run(
                    ["ctc", "boundary"],
                    {
                        "h_ts": enc["h_ts"],
                        "h_wb": enc["h_wb"],
                        "features": feats,
                        "labels": np.array(target["labels"], np.int64),
                    },
                )
                timed = align_worker(
                    "words", target, *(base64.b64encode(a.tobytes()).decode() for a in arrays), frames
                )
                result.update(words=timed["words"], alignmentError=timed.get("error"))
            timing["align"] = (now() - t) * 1000
        return result


def embed(model, audio):
    x = np.lib.stride_tricks.sliding_window_view(audio, 400)[::160].astype(float) * 32768
    x -= x.mean(axis=1, keepdims=True)
    x -= 0.97 * np.concatenate([x[:, :1], x[:, :-1]], axis=1)
    power = abs(np.fft.rfft(x * np.hamming(400), 512))[:, :256] ** 2

    def mel(hz):
        return 1127 * np.log1p(hz / 700)

    bands, step = np.linspace(mel(20), mel(8000), 82, retstep=True)
    weights = np.maximum(0, 1 - abs(mel(np.arange(256) * 16000 / 512)[:, None] - bands[1:-1]) / step)
    data = np.log(np.maximum(power @ weights, np.finfo("f4").eps))
    feats = (data - data.mean(axis=0))[None].astype("f4")
    vec = model.run(["embs"], {"feats": feats})[0].flatten()
    return (vec / (np.linalg.norm(vec) or 1)).tolist()
