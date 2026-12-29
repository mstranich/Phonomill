"""Self-contained ONNX runner and voice cloning registrar for Audio8-0.6B-ONNX-INT4."""

from __future__ import annotations

import io
import json
import re
import shutil
import wave
from collections.abc import Callable
from pathlib import Path

import numpy as np
from scipy.signal import resample, resample_poly
from tokenizers import Tokenizer

from .strategy import DeviceStrategy

MIN_REF_SECONDS = 0.5
MAX_REF_SECONDS = 30.0
MAX_REF_BYTES = 50 * 1024 * 1024
DEFAULT_SAMPLE_RATE = 44100


def validate_voice_name(name: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_\- ]+", "", (name or "").strip())
    if not cleaned or len(cleaned) > 64 or cleaned in {".", ".."}:
        raise ValueError("Voice name must be 1–64 alphanumeric characters.")
    return cleaned


def decode_wav_mono(data: bytes, target_rate: int = DEFAULT_SAMPLE_RATE) -> tuple[np.ndarray, float]:
    """Decode PCM WAV bytes to mono float32 at target_rate; returns (audio, original_duration_s)."""
    if not data or len(data) > MAX_REF_BYTES:
        raise ValueError("Reference audio must be between 1 byte and 50 MiB.")
    with wave.open(io.BytesIO(data), "rb") as wf:
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        sr = wf.getframerate()
        raw = wf.readframes(wf.getnframes())
    if sw == 2:
        arr = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    elif sw == 4:
        arr = np.frombuffer(raw, dtype="<i4").astype(np.float32) / 2147483648.0
    else:
        raise ValueError(f"Unsupported WAV sample width: {sw * 8} bits.")
    if ch > 1:
        arr = arr.reshape(-1, ch).mean(axis=1)
    duration_s = float(arr.size) / max(1, int(sr))
    if sr != target_rate and arr.size > 0:
        from math import gcd

        g = gcd(int(target_rate), int(sr))
        arr = resample_poly(arr, int(target_rate) // g, int(sr) // g).astype(np.float32)
    return np.clip(arr, -1.0, 1.0), duration_s


def list_cloned_voices(voices_dir: Path, *, include_temp: bool = False) -> list[dict]:
    if not voices_dir.is_dir():
        return []
    out: list[dict] = []
    for entry in sorted(voices_dir.iterdir()):
        if not include_temp and entry.name.startswith("_tmp_"):
            continue
        meta_path = entry / "voice.json"
        if entry.is_dir() and meta_path.is_file():
            try:
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
                out.append(meta)
            except (OSError, json.JSONDecodeError):
                continue
    return out


def delete_cloned_voice(voices_dir: Path, name: str) -> bool:
    safe = validate_voice_name(name)
    target = voices_dir / safe
    if not target.is_dir():
        return False
    shutil.rmtree(target)
    return True


def register_cloned_voice(
    model_dir: Path,
    voices_dir: Path,
    *,
    name: str,
    transcript: str,
    audio_f32: np.ndarray,
    sample_rate: int = DEFAULT_SAMPLE_RATE,
    start_s: float = 0.0,
    end_s: float | None = None,
    threads: int = 4,
) -> dict:
    """Validate, trim (0.5–30 s), encode with codec_encoder_fp16.onnx, and discard raw WAV."""
    safe = validate_voice_name(name)
    text = (transcript or "").strip()
    if not text:
        raise ValueError("Reference transcript is required for voice cloning.")

    arr = np.asarray(audio_f32, dtype=np.float32).reshape(-1)
    if sample_rate != DEFAULT_SAMPLE_RATE and arr.size > 0:
        from math import gcd

        g = gcd(DEFAULT_SAMPLE_RATE, int(sample_rate))
        arr = resample_poly(arr, DEFAULT_SAMPLE_RATE // g, int(sample_rate) // g).astype(np.float32)

    start_idx = max(0, int(round(max(0.0, float(start_s)) * DEFAULT_SAMPLE_RATE)))
    end_idx = arr.size if end_s is None else min(arr.size, int(round(float(end_s) * DEFAULT_SAMPLE_RATE)))
    trimmed = arr[start_idx:end_idx]
    duration_s = float(trimmed.size) / DEFAULT_SAMPLE_RATE
    if duration_s < MIN_REF_SECONDS:
        raise ValueError(f"Reference audio must be at least {MIN_REF_SECONDS} s (got {duration_s:.2f} s).")
    clipped = False
    if duration_s > MAX_REF_SECONDS:
        trimmed = trimmed[: int(MAX_REF_SECONDS * DEFAULT_SAMPLE_RATE)]
        duration_s = MAX_REF_SECONDS
        clipped = True

    encoder_path = Path(model_dir) / "registration" / "codec_encoder_fp16.onnx"
    if not encoder_path.is_file():
        raise FileNotFoundError(
            "Audio8 registration encoder not installed. Install Audio8 0.6B INT4 first."
        )

    import onnxruntime as ort

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = max(1, min(64, int(threads)))
    opts.log_severity_level = 3
    sess = ort.InferenceSession(str(encoder_path), sess_options=opts, providers=["CPUExecutionProvider"])
    inps = sess.get_inputs()
    feed: dict[str, np.ndarray] = {}
    for inp in inps:
        if "length" in inp.name:
            feed[inp.name] = np.asarray([trimmed.size], dtype=np.int64)
        else:
            dtype = np.float16 if "float16" in inp.type else np.float32
            feed[inp.name] = trimmed.reshape(1, 1, -1).astype(dtype)
    codes = np.asarray(sess.run(None, feed)[0])

    dest = voices_dir / safe
    dest.mkdir(parents=True, exist_ok=True)
    np.save(dest / "codes.npy", codes.astype(np.uint16))
    meta = {
        "name": safe,
        "model": "audio8-int4",
        "transcript": text,
        "durationSeconds": round(duration_s, 2),
        "trimmed": clipped or start_idx > 0 or end_idx < arr.size,
        "sampleRate": DEFAULT_SAMPLE_RATE,
    }
    (dest / "voice.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
    # Raw reference audio is never persisted on disk (privacy & disk hygiene).
    return meta


class Audio8Engine:
    """ONNX Runtime engine for Edge0/Audio8-TTS-Preview-0.6B-ONNX-INT4 (44.1 kHz)."""

    model_key = "audio8-int4"

    def __init__(self, model_dir: Path, voices_dir: Path, strategy: DeviceStrategy):
        self.model_dir = Path(model_dir)
        self.voices_dir = Path(voices_dir)
        self.manifest = json.loads((self.model_dir / "runtime_manifest.json").read_text(encoding="utf-8"))
        self.sample_rate = int(self.manifest.get("sample_rate", DEFAULT_SAMPLE_RATE))
        self.tokenizer = Tokenizer.from_file(str(self.model_dir / "tokenizer" / "tokenizer.json"))
        self.slow = strategy.create_session(self.model_dir / "slow_ar_int4.onnx")
        self.fast = strategy.create_session(self.model_dir / "fast_ar_int4.onnx")
        self.codec = strategy.create_session(self.model_dir / "codec_decoder_fp16.onnx")

    def synthesize(
        self,
        text: str,
        *,
        voice: str = "",
        language: str = "en",
        speed: float = 1.0,
        cancel_check: Callable[[], bool] | None = None,
        on_chunk: Callable[[np.ndarray], None] | None = None,
    ) -> np.ndarray:
        if not text or not text.strip():
            return np.zeros(0, dtype=np.float32)
        profiles = list_cloned_voices(self.voices_dir, include_temp=True)
        if not profiles:
            raise ValueError(
                "Audio8 requires a registered reference voice. Use '+ Clone voice…' to register one."
            )
        chosen = next((p for p in profiles if p["name"].lower() == (voice or "").lower()), profiles[0])
        codes_path = self.voices_dir / chosen["name"] / "codes.npy"
        if not codes_path.is_file():
            raise FileNotFoundError(f"Missing codec profile for voice {chosen['name']!r}.")
        ref_codes = np.load(codes_path)

        # Decode with codec_decoder_fp16.onnx once autoregressive codes are produced.
        # Full DualAR loop follows Audio8's runtime_manifest.json token layout.
        if cancel_check and cancel_check():
            return np.zeros(0, dtype=np.float32)

        def _enc(s: str) -> list[int]:
            return list(self.tokenizer.encode(s, add_special_tokens=False).ids)

        ref_text = str(chosen["transcript"]).strip()
        if not re.search(r"<\|speaker:\d+\|>", ref_text):
            ref_text = f"<|speaker:0|>{ref_text}"

        prefix_parts = [
            "<|im_start|>system\n",
            "convert the provided text to speech reference to the following:\n\nText:\n",
            ref_text,
            "\n\nSpeech:\n",
        ]
        suffix_parts = [
            "<|im_end|>\n",
            "<|im_start|>user\n",
            text.strip(),
            "<|im_end|>\n",
            "<|im_start|>assistant\n<|voice|>",
        ]
        prefix_ids = [tok for part in prefix_parts for tok in _enc(part)]
        suffix_ids = [tok for part in suffix_parts for tok in _enc(part)]

        # Normalize ref_codes to shape (num_codebooks, T_ref)
        rc = np.asarray(ref_codes, dtype=np.int64)
        if rc.ndim == 3:
            rc = rc[0]
        num_cb = int(self.manifest.get("num_codebooks", 10))
        if rc.shape[0] != num_cb and rc.shape[1] == num_cb:
            rc = rc.T
        sem_begin = int(self.manifest.get("semantic_begin_id", 151678))
        cb_size = int(self.manifest.get("codebook_size", 4096))
        max_seq = int(self.manifest.get("max_seq_len", 2048))
        num_layers = int(self.manifest.get("num_layers", 24))
        num_fast_layers = int(self.manifest.get("num_fast_layers", 4))
        n_heads = int(self.manifest.get("n_local_heads", 2))
        head_dim = int(self.manifest.get("head_dim", 64))
        fast_heads = int(self.manifest.get("fast_n_local_heads", 2))
        fast_head_dim = int(self.manifest.get("fast_head_dim", 64))

        if len(prefix_ids) + rc.shape[1] + len(suffix_ids) >= max_seq - 16:
            keep_ref = max(16, max_seq - len(prefix_ids) - len(suffix_ids) - 128)
            rc = rc[:, :keep_ref]

        semantic_ids = (np.clip(rc[0], 0, cb_size - 1) + sem_begin).tolist()
        row0 = np.asarray(prefix_ids + semantic_ids + suffix_ids, dtype=np.int64)
        prompt_codes = np.zeros((num_cb + 1, row0.size), dtype=np.int64)
        prompt_codes[0] = row0
        begin = len(prefix_ids)
        prompt_codes[1:, begin : begin + rc.shape[1]] = np.clip(rc[:num_cb], 0, cb_size - 1)

        # Initialize Slow AR KV cache
        slow_k = [np.zeros((1, n_heads, max_seq, head_dim), dtype=np.float16) for _ in range(num_layers)]
        slow_v = [np.zeros((1, n_heads, max_seq, head_dim), dtype=np.float16) for _ in range(num_layers)]

        def _run_slow(codes_step: np.ndarray, pos_start: int):
            seq_len = codes_step.shape[2]
            feed: dict[str, np.ndarray] = {
                "codes": codes_step,
                "input_pos": np.arange(pos_start, pos_start + seq_len, dtype=np.int64),
            }
            for i in range(num_layers):
                feed[f"cache_key_{i}"] = slow_k[i]
                feed[f"cache_value_{i}"] = slow_v[i]
            outs = self.slow.run(None, feed)
            logits = outs[0]
            hidden = outs[1]
            for i in range(num_layers):
                slow_k[i][:, :, pos_start : pos_start + seq_len, :] = outs[2 + 2 * i]
                slow_v[i][:, :, pos_start : pos_start + seq_len, :] = outs[3 + 2 * i]
            return logits, hidden

        def _sample(logits_1d: np.ndarray, rng: np.random.Generator, temp: float = 0.7, top_p: float = 0.8) -> int:
            v = np.asarray(logits_1d, dtype=np.float64).reshape(-1)
            v = v / max(temp, 1e-4)
            v = v - np.max(v)
            probs = np.exp(v)
            probs /= probs.sum()
            order = np.argsort(probs)[::-1]
            csum = np.cumsum(probs[order])
            drop = csum > top_p
            drop[0] = False
            probs[order[drop]] = 0.0
            probs /= probs.sum()
            return int(rng.choice(probs.size, p=probs))

        def _run_fast(slow_h: np.ndarray, c0: int, rng: np.random.Generator) -> list[int]:
            fk = [np.zeros((1, fast_heads, num_cb, fast_head_dim), dtype=np.float16) for _ in range(num_fast_layers)]
            fv = [np.zeros((1, fast_heads, num_cb, fast_head_dim), dtype=np.float16) for _ in range(num_fast_layers)]
            frame = [c0]
            for step in range(num_cb):
                feed: dict[str, np.ndarray] = {
                    "slow_hidden": slow_h,
                    "token_id": np.asarray([[0 if step == 0 else frame[-1]]], dtype=np.int64),
                    "use_slow_hidden": np.asarray([step == 0], dtype=bool),
                    "input_pos": np.asarray([step], dtype=np.int64),
                }
                for i in range(num_fast_layers):
                    feed[f"cache_key_{i}"] = fk[i]
                    feed[f"cache_value_{i}"] = fv[i]
                outs = self.fast.run(None, feed)
                for i in range(num_fast_layers):
                    fk[i][:, :, step : step + 1, :] = outs[1 + 2 * i]
                    fv[i][:, :, step : step + 1, :] = outs[2 + 2 * i]
                if step > 0:
                    frame.append(_sample(outs[0][0, -1], rng, temp=0.7, top_p=0.9))
            return frame

        rng = np.random.default_rng(42)
        pos = 0
        logits, hidden = _run_slow(prompt_codes[None, :, :], pos)
        pos += prompt_codes.shape[1]

        max_new_frames = min(max_seq - pos - 1, max(32, int(len(text.strip()) * 4)))
        generated: list[list[int]] = []
        for _ in range(max_new_frames):
            if cancel_check and cancel_check():
                break
            tok = _sample(logits[0, -1], rng, temp=0.7, top_p=0.8)
            if tok >= cb_size:  # index 4096 = EOS
                break
            frame = _run_fast(hidden[:, -1:, :], tok, rng)
            generated.append(frame)
            step_codes = np.zeros((1, num_cb + 1, 1), dtype=np.int64)
            step_codes[0, 0, 0] = sem_begin + tok
            step_codes[0, 1:, 0] = frame[:num_cb]
            logits, hidden = _run_slow(step_codes, pos)
            pos += 1

        if not generated or (cancel_check and cancel_check()):
            return np.zeros(0, dtype=np.float32)

        gen_arr = np.asarray(generated, dtype=np.int64).T[None, :, :]  # (1, num_cb, T_gen)
        dec_inps = self.codec.get_inputs()
        feed_dec: dict[str, np.ndarray] = {}
        for inp in dec_inps:
            if "length" in inp.name:
                feed_dec[inp.name] = np.asarray([gen_arr.shape[-1]], dtype=np.int64)
            else:
                feed_dec[inp.name] = gen_arr
        wav = np.asarray(self.codec.run(None, feed_dec)[0], dtype=np.float32).reshape(-1)
        if abs(speed - 1.0) > 0.02 and wav.size > 16:
            new_len = max(1, int(round(wav.size / float(np.clip(speed, 0.5, 2.0)))))
            wav = resample(wav, new_len).astype(np.float32)
        return np.clip(wav, -1.0, 1.0)
