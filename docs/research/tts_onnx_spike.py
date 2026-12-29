"""Empirical ONNX-native TTS spike for card 027-realtime-tts.

Benchmarks lightweight ONNX TTS engines (0 MB dGPU VRAM) on:
- CPU (ONNX Runtime CPUExecutionProvider, 8 threads)
- Intel iGPU (OpenVINO native Core().compile_model(..., "GPU.0"), no C++ compiler)

Evaluates:
- Supertone/supertonic-3 (31 languages, no external phonemizer)
- OpenMOSS-Team/MOSS-TTS-Nano-100M-ONNX (20 languages, Apache-2.0, native streaming)
- onnx-community/Kokoro-82M-v1.0-ONNX via kokoro-onnx (Apache-2.0, EN + ES)

Generated WAVs and JSON results are written to docs/research/ (gitignored).
"""

from __future__ import annotations

import argparse
import gc
import json
import os
import sys
import time
import traceback
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import numpy as np
import psutil
import soundfile as sf

ROOT = Path(__file__).resolve().parents[2]
RESEARCH_DIR = Path(__file__).resolve().parent
SPIKE_ROOT = ROOT / "artifacts" / "tts-spike"
HF_CACHE = SPIKE_ROOT / "hf_cache"
RESULTS_PATH = RESEARCH_DIR / "tts_onnx_spike_results.json"

os.environ.setdefault("HF_HOME", str(HF_CACHE))
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

PROMPTS: dict[str, dict[str, str]] = {
    "en": {
        "lang": "en",
        "kokoro_lang": "en-us",
        "kokoro_voice": "af_heart",
        "text": (
            "Hello, this is a real-time speech synthesis test. "
            "Streaming audio should begin before the full sentence is complete."
        ),
    },
    "es": {
        "lang": "es",
        "kokoro_lang": "es",
        "kokoro_voice": "ef_dora",
        "text": (
            "Hola, esta es una prueba de síntesis de voz en tiempo real. "
            "El audio debe comenzar antes de terminar la respuesta."
        ),
    },
    "es_en": {
        "lang": "es",
        "kokoro_lang": "es",
        "kokoro_voice": "ef_dora",
        "text": (
            "El servicio usa WebSocket streaming para bajar la latency y mantener "
            "el pipeline de speech to text siempre activo."
        ),
    },
}


@dataclass
class OnnxMetrics:
    model: str
    repo_id: str
    posture: str
    prompt_key: str
    status: str
    load_s: float | None = None
    ttfa_ms: float | None = None
    total_s: float | None = None
    audio_s: float | None = None
    rtf: float | None = None
    sample_rate: int | None = None
    rss_mib: float | None = None
    wav_file: str | None = None
    notes: str | None = None
    error: str | None = None


def rss_mib() -> float:
    return round(psutil.Process(os.getpid()).memory_info().rss / (1024 * 1024), 1)


class OpenVinoSessionAdapter:
    """Drop-in adapter mimicking onnxruntime.InferenceSession backed by OpenVINO GPU.0."""

    def __init__(self, onnx_path: str | Path, device: str = "GPU.0"):
        import openvino as ov

        core = ov.Core()
        ov_model = core.read_model(str(onnx_path))
        self._compiled = core.compile_model(ov_model, device)
        self._input_names = [inp.get_any_name() for inp in self._compiled.inputs]
        self._output_names = [out.get_any_name() for out in self._compiled.outputs]

    def get_inputs(self):
        class _Node:
            def __init__(self, name: str):
                self.name = name

        return [_Node(n) for n in self._input_names]

    def get_outputs(self):
        class _Node:
            def __init__(self, name: str):
                self.name = name

        return [_Node(n) for n in self._output_names]

    def run(self, output_names: list[str] | None, feed: dict[str, np.ndarray]) -> list[np.ndarray]:
        req = self._compiled.create_infer_request()
        res = req.infer(feed)
        if output_names is None:
            return [np.asarray(res[out]) for out in self._compiled.outputs]
        out_map = {out.get_any_name(): np.asarray(res[out]) for out in self._compiled.outputs}
        return [out_map[n] for n in output_names]


def run_supertonic(posture: str, threads: int, prompt_keys: list[str]) -> list[OnnxMetrics]:
    from supertonic import TTS

    repo_id = "Supertone/supertonic-3"
    t0 = time.perf_counter()
    tts = TTS(
        model="supertonic-3",
        auto_download=True,
        intra_op_num_threads=threads,
        inter_op_num_threads=1,
    )
    if posture == "igpu":
        # Swap the 4 ONNX Runtime sessions inside supertonic's pipeline for OpenVINO GPU.0
        onnx_dir = Path(tts.model_dir) / "onnx"
        pipe = tts._pipeline if hasattr(tts, "_pipeline") else tts.model
        for attr, fname in (
            ("dp_ort", "duration_predictor.onnx"),
            ("text_enc_ort", "text_encoder.onnx"),
            ("vector_est_ort", "vector_estimator.onnx"),
            ("vocoder_ort", "vocoder.onnx"),
        ):
            if hasattr(pipe, attr):
                setattr(pipe, attr, OpenVinoSessionAdapter(onnx_dir / fname, "GPU.0"))
            elif hasattr(tts, attr):
                setattr(tts, attr, OpenVinoSessionAdapter(onnx_dir / fname, "GPU.0"))
            else:
                raise RuntimeError(f"Could not locate Supertonic ONNX session attr '{attr}'")
    load_s = round(time.perf_counter() - t0, 3)

    style = tts.get_voice_style("F1")
    sr = int(getattr(tts, "sample_rate", 44100))
    rows: list[OnnxMetrics] = []
    for key in prompt_keys:
        p = PROMPTS[key]
        t_start = time.perf_counter()
        wav, _dur = tts.synthesize(p["text"], voice_style=style, total_steps=5, speed=1.0, lang=p["lang"])
        total_s = round(time.perf_counter() - t_start, 3)
        audio = np.asarray(wav, dtype=np.float32).reshape(-1)
        audio_s = round(len(audio) / sr, 3) if len(audio) else 0.0
        rtf = round(total_s / audio_s, 3) if audio_s > 0 else None
        posture_name = f"cpu-{threads}t" if posture == "cpu" else "igpu-openvino"
        wav_name = f"tts_supertonic3_{posture_name}_{key}.wav"
        if len(audio):
            sf.write(str(RESEARCH_DIR / wav_name), audio, sr)
        rows.append(
            OnnxMetrics(
                model="supertonic3",
                repo_id=repo_id,
                posture=posture_name,
                prompt_key=key,
                status="ok",
                load_s=load_s,
                ttfa_ms=round(total_s * 1000.0, 1),
                total_s=total_s,
                audio_s=audio_s,
                rtf=rtf,
                sample_rate=sr,
                rss_mib=rss_mib(),
                wav_file=wav_name if len(audio) else None,
                notes="voice=F1, steps=5, clause-level streaming ready",
            )
        )
    return rows


def run_kokoro(posture: str, threads: int, prompt_keys: list[str]) -> list[OnnxMetrics]:
    from huggingface_hub import hf_hub_download
    from kokoro_onnx import Kokoro

    repo_id = "onnx-community/Kokoro-82M-v1.0-ONNX"
    # kokoro-onnx expects the release kokoro-v1.0.onnx + voices-v1.0.bin from thewh1teagle/kokoro-onnx
    kokoro_dir = SPIKE_ROOT / "kokoro-onnx"
    kokoro_dir.mkdir(parents=True, exist_ok=True)
    model_file = kokoro_dir / "kokoro-v1.0.onnx"
    voices_file = kokoro_dir / "voices-v1.0.bin"

    import urllib.request

    base = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
    for dest, name in ((model_file, "kokoro-v1.0.onnx"), (voices_file, "voices-v1.0.bin")):
        if not dest.is_file():
            urllib.request.urlretrieve(f"{base}/{name}", str(dest))

    os.environ["ONNX_PROVIDER"] = "CPUExecutionProvider"
    t0 = time.perf_counter()
    kokoro = Kokoro(str(model_file), str(voices_file))
    if posture == "igpu":
        kokoro.sess = OpenVinoSessionAdapter(model_file, "GPU.0")
    load_s = round(time.perf_counter() - t0, 3)

    rows: list[OnnxMetrics] = []
    for key in prompt_keys:
        p = PROMPTS[key]
        t_start = time.perf_counter()
        audio, sr = kokoro.create(p["text"], voice=p["kokoro_voice"], speed=1.0, lang=p["kokoro_lang"])
        total_s = round(time.perf_counter() - t_start, 3)
        audio = np.asarray(audio, dtype=np.float32).reshape(-1)
        audio_s = round(len(audio) / sr, 3) if len(audio) else 0.0
        rtf = round(total_s / audio_s, 3) if audio_s > 0 else None
        posture_name = f"cpu-{threads}t" if posture == "cpu" else "igpu-openvino"
        wav_name = f"tts_kokoro82m_{posture_name}_{key}.wav"
        if len(audio):
            sf.write(str(RESEARCH_DIR / wav_name), audio, sr)
        rows.append(
            OnnxMetrics(
                model="kokoro82m",
                repo_id=repo_id,
                posture=posture_name,
                prompt_key=key,
                status="ok",
                load_s=load_s,
                ttfa_ms=round(total_s * 1000.0, 1),
                total_s=total_s,
                audio_s=audio_s,
                rtf=rtf,
                sample_rate=int(sr),
                rss_mib=rss_mib(),
                wav_file=wav_name if len(audio) else None,
                notes=f"voice={p['kokoro_voice']}, lang={p['kokoro_lang']}",
            )
        )
    return rows


def run_moss_nano(posture: str, threads: int, prompt_keys: list[str]) -> list[OnnxMetrics]:
    nano_repo = SPIKE_ROOT / "MOSS-TTS-Nano"
    if str(nano_repo) not in sys.path:
        sys.path.insert(0, str(nano_repo))
    from onnx_tts_runtime import OnnxTtsRuntime  # type: ignore

    repo_id = "OpenMOSS-Team/MOSS-TTS-Nano-100M-ONNX"
    if posture != "cpu":
        raise RuntimeError("MOSS-TTS-Nano OnnxTtsRuntime only supports onnxruntime cpu/cuda providers directly.")

    t0 = time.perf_counter()
    rt = OnnxTtsRuntime(thread_count=threads, execution_provider="cpu")
    load_s = round(time.perf_counter() - t0, 3)

    rows: list[OnnxMetrics] = []
    posture_name = f"cpu-{threads}t"
    for key in prompt_keys:
        p = PROMPTS[key]
        wav_name = f"tts_moss_nano_{posture_name}_{key}.wav"
        wav_path = RESEARCH_DIR / wav_name
        t_start = time.perf_counter()
        result = rt.synthesize(
            text=p["text"],
            output_audio_path=str(wav_path),
            streaming=True,
            enable_wetext=False,
            enable_normalize_tts_text=False,
        )
        total_s = round(time.perf_counter() - t_start, 3)
        audio, sr = sf.read(str(wav_path), dtype="float32")
        audio_s = round(len(audio) / sr, 3) if len(audio) else 0.0
        rtf = round(total_s / audio_s, 3) if audio_s > 0 else None
        ttfa_ms = None
        if isinstance(result, dict):
            for k in ("ttfa_ms", "first_chunk_ms", "ttfb_ms"):
                if k in result and result[k] is not None:
                    ttfa_ms = round(float(result[k]), 1)
                    break
        rows.append(
            OnnxMetrics(
                model="moss_nano",
                repo_id=repo_id,
                posture=posture_name,
                prompt_key=key,
                status="ok",
                load_s=load_s,
                ttfa_ms=ttfa_ms,
                total_s=total_s,
                audio_s=audio_s,
                rtf=rtf,
                sample_rate=int(sr),
                rss_mib=rss_mib(),
                wav_file=wav_name,
                notes=f"native streaming decode, info={result if isinstance(result, dict) else ''}",
            )
        )
    return rows


def run_vac2(variant: str, posture: str, threads: int, prompt_keys: list[str]) -> list[OnnxMetrics]:
    import onnxruntime as ort
    from huggingface_hub import hf_hub_download
    from kokoro_onnx import Tokenizer

    repo_id = "Seedyai/Vac-2.0"
    filename = "vac_int8.onnx" if variant == "vac2_int8" else "vac.onnx"
    model_path = hf_hub_download(repo_id=repo_id, filename=filename)

    t0 = time.perf_counter()
    tokenizer = Tokenizer()
    if posture == "igpu":
        sess = OpenVinoSessionAdapter(model_path, "GPU.0")
    else:
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = threads
        opts.inter_op_num_threads = 1
        sess = ort.InferenceSession(model_path, sess_options=opts, providers=["CPUExecutionProvider"])
    load_s = round(time.perf_counter() - t0, 3)

    # Voice IDs from Seedyai/Vac-2.0: 0=af_heart (en), 6=ef_dora (es)
    voice_map = {"en": (0, "af_heart", "en-us"), "es": (6, "ef_dora", "es"), "es_en": (6, "ef_dora", "es")}
    sr = 24000
    posture_name = f"cpu-{threads}t" if posture == "cpu" else "igpu-openvino"
    rows: list[OnnxMetrics] = []
    for key in prompt_keys:
        p = PROMPTS[key]
        vid, vname, lang = voice_map[key]
        t_start = time.perf_counter()
        phonemes = tokenizer.phonemize(p["text"], lang=lang)
        ids = [0, *tokenizer.tokenize(phonemes), 0]
        wav = sess.run(
            None,
            {
                "input_ids": np.array([ids], dtype=np.int64),
                "speed": np.array([1.0], dtype=np.float32),
                "voice_id": np.array([vid], dtype=np.int64),
            },
        )[0]
        audio = np.clip(np.asarray(wav, dtype=np.float32).reshape(-1), -1.0, 1.0)
        total_s = round(time.perf_counter() - t_start, 3)
        audio_s = round(len(audio) / sr, 3) if len(audio) else 0.0
        rtf = round(total_s / audio_s, 3) if audio_s > 0 else None
        wav_name = f"tts_{variant}_{posture_name}_{key}.wav"
        if len(audio):
            sf.write(str(RESEARCH_DIR / wav_name), audio, sr, subtype="PCM_16")
        rows.append(
            OnnxMetrics(
                model=variant,
                repo_id=repo_id,
                posture=posture_name,
                prompt_key=key,
                status="ok",
                load_s=load_s,
                ttfa_ms=round(total_s * 1000.0, 1),
                total_s=total_s,
                audio_s=audio_s,
                rtf=rtf,
                sample_rate=sr,
                rss_mib=rss_mib(),
                wav_file=wav_name if len(audio) else None,
                notes=f"file={filename}, voice={vname} (id={vid}), lang={lang}",
            )
        )
    return rows


def append_results(rows: list[OnnxMetrics]) -> None:
    existing: list[dict[str, Any]] = []
    if RESULTS_PATH.is_file():
        try:
            existing = json.loads(RESULTS_PATH.read_text(encoding="utf-8"))
        except Exception:
            existing = []
    existing.extend(asdict(r) for r in rows)
    RESULTS_PATH.write_text(json.dumps(existing, indent=2, ensure_ascii=False), encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Run ONNX-native TTS spike.")
    parser.add_argument(
        "--model",
        required=True,
        choices=["supertonic3", "kokoro82m", "moss_nano", "vac2_fp32", "vac2_int8"],
    )
    parser.add_argument("--posture", required=True, choices=["cpu", "igpu"])
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--prompts", nargs="+", default=["en", "es", "es_en"], choices=list(PROMPTS))
    args = parser.parse_args()

    repo_map = {
        "supertonic3": "Supertone/supertonic-3",
        "kokoro82m": "onnx-community/Kokoro-82M-v1.0-ONNX",
        "moss_nano": "OpenMOSS-Team/MOSS-TTS-Nano-100M-ONNX",
        "vac2_fp32": "Seedyai/Vac-2.0",
        "vac2_int8": "Seedyai/Vac-2.0",
    }
    try:
        if args.model == "supertonic3":
            rows = run_supertonic(args.posture, args.threads, args.prompts)
        elif args.model == "kokoro82m":
            rows = run_kokoro(args.posture, args.threads, args.prompts)
        elif args.model == "moss_nano":
            rows = run_moss_nano(args.posture, args.threads, args.prompts)
        elif args.model in ("vac2_fp32", "vac2_int8"):
            rows = run_vac2(args.model, args.posture, args.threads, args.prompts)
        else:
            raise ValueError(args.model)
    except Exception as exc:
        err = f"{type(exc).__name__}: {exc}"
        print(f"[FAIL] {args.model} @ {args.posture}: {err}\n{traceback.format_exc()}", file=sys.stderr)
        rows = [
            OnnxMetrics(
                model=args.model,
                repo_id=repo_map[args.model],
                posture=f"cpu-{args.threads}t" if args.posture == "cpu" else "igpu-openvino",
                prompt_key=",".join(args.prompts),
                status="error",
                rss_mib=rss_mib(),
                error=err,
            )
        ]
    finally:
        gc.collect()

    append_results(rows)
    for r in rows:
        print(json.dumps(asdict(r), ensure_ascii=False))
    return 0 if all(r.status == "ok" for r in rows) else 1


if __name__ == "__main__":
    raise SystemExit(main())
