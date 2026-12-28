"""Local speech sessions. Each request carries its model configuration."""

import json
import os
import re
import sys
from pathlib import Path
from time import perf_counter as now

import numpy as np
import onnxruntime as ort

from . import alignment
from .catalog import MODELS, ROOT, SPEECH
from .features import log_mel


def cuda_bin_dirs() -> list[Path]:
    """Locate NVIDIA CUDA DLL directories for source and packaged installs."""
    if os.name != "nt":
        return []
    dirs: list[Path] = []
    seen: set[str] = set()

    def _add(path: Path) -> None:
        if path.is_dir():
            key = str(path).lower()
            if key not in seen:
                seen.add(key)
                dirs.append(path)

    # 1. Explicit override
    override = os.environ.get("PHONOMILL_CUDA_DIR")
    if override:
        base = Path(override)
        _add(base)
        for p in base.glob("nvidia/*/bin"):
            _add(p)
        for p in base.glob("*/bin"):
            _add(p)

    # 2. Installed Scoop companion package: <scoop>/apps/phonomill-cuda/current
    exe_dir = Path(sys.executable).parent
    for candidate in (
        exe_dir / "cuda",
        exe_dir / "_internal" / "nvidia",
        exe_dir.parent.parent / "phonomill-cuda" / "current",
    ):
        if candidate.is_dir():
            _add(candidate)
            for p in candidate.glob("nvidia/*/bin"):
                _add(p)
            for p in candidate.glob("*/bin"):
                _add(p)

    # 3. Standard Python virtualenv / site-packages
    for p in (Path(sys.prefix) / "Lib/site-packages/nvidia").glob("*/bin"):
        _add(p)

    return dirs


def _configure_cuda_dlls() -> None:
    if os.name == "nt":
        bins = cuda_bin_dirs()
        if bins:
            os.environ["PATH"] = os.pathsep.join([*map(str, bins), os.environ.get("PATH", "")])
            for b in bins:
                try:
                    os.add_dll_directory(str(b))
                except OSError:
                    pass
    if os.environ.get("CUDA_VISIBLE_DEVICES") != "-1":
        try:
            ort.preload_dlls(directory="")
        except Exception:  # noqa: BLE001 - CPU mode must still work without CUDA DLLs
            pass


_configure_cuda_dlls()
MEL = np.fromfile(ROOT / "assets/mel_filters.bin", dtype="f4").reshape(128, 257).astype(float)
TOK = json.loads((ROOT / "assets/tokenizer.json").read_text(encoding="utf8"))
SPECIAL = set(TOK["special"])


def session(path, gpu, threads=4):
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = threads
    opts.log_severity_level = 3
    opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
    provider = "CUDAExecutionProvider" if gpu else "CPUExecutionProvider"
    try:
        s = ort.InferenceSession(str(path), sess_options=opts, providers=[provider])
    except Exception as exc:
        if gpu:
            raise RuntimeError(
                "CUDAExecutionProvider unavailable. Install CUDA libraries "
                "(for Scoop: `scoop install phonomill-cuda`) or choose CPU."
            ) from exc
        raise
    if provider not in s.get_providers():
        if gpu:
            raise RuntimeError(
                "CUDAExecutionProvider unavailable. Install CUDA libraries "
                "(for Scoop: `scoop install phonomill-cuda`) or choose CPU."
            )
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
    def __init__(self, model, gpu, half, decoder_gpu, threads=4):
        if model not in SPEECH:
            raise ValueError("Unknown speech model")
        root = MODELS / model
        self.encoder_file = "encoder-fp16.onnx" if gpu and half else "encoder.onnx"
        self.encoder = session(root / self.encoder_file, gpu, threads)
        self.decoder = session(root / "decoder.onnx", gpu and decoder_gpu, threads)
        self.align = session(root / "align.onnx", False, threads)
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
            target = alignment.targets(text, out, language, TOK)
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
                timed = alignment.align(target, *arrays, frames)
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
