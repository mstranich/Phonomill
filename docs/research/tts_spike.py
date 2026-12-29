"""Empirical TTS spike harness for card 027-realtime-tts.

Evaluates candidate Hugging Face TTS models across hardware postures
(CPU, iGPU via OpenVINO, dGPU via CUDA) using a Strategy abstraction.
Generated WAV and JSON outputs stay in docs/research/ (gitignored).
"""

from __future__ import annotations

import argparse
import copy
import gc
import json
import os
import sys
import threading
import time
import traceback
from abc import ABC, abstractmethod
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
RESULTS_PATH = RESEARCH_DIR / "tts_spike_results.json"

os.environ.setdefault("HF_HOME", str(HF_CACHE))
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

PROMPTS: dict[str, dict[str, str]] = {
    "en": {
        "lang": "en",
        "seamless_lang": "eng",
        "vibevoice_speaker": "en-carter_man",
        "text": (
            "Hello, this is a real-time speech synthesis test. "
            "Streaming audio should begin before the full sentence is complete."
        ),
    },
    "es": {
        "lang": "es",
        "seamless_lang": "spa",
        "vibevoice_speaker": "sp-spk0_woman",
        "text": (
            "Hola, esta es una prueba de síntesis de voz en tiempo real. "
            "El audio debe comenzar antes de terminar la respuesta."
        ),
    },
    "es_en": {
        "lang": "es",
        "seamless_lang": "spa",
        "vibevoice_speaker": "sp-spk0_woman",
        "text": (
            "El servicio usa WebSocket streaming para bajar la latency y mantener "
            "el pipeline de speech to text siempre activo."
        ),
    },
}


@dataclass
class RunMetrics:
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
    vram_mib: float | None = None
    wav_file: str | None = None
    notes: str | None = None
    error: str | None = None


def rss_mib() -> float:
    return round(psutil.Process(os.getpid()).memory_info().rss / (1024 * 1024), 1)


def cuda_vram_mib() -> float | None:
    try:
        import torch

        if torch.cuda.is_available():
            return round(torch.cuda.max_memory_allocated() / (1024 * 1024), 1)
    except Exception:
        pass
    return None


def reset_cuda_peak() -> None:
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.reset_peak_memory_stats()
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Hardware Execution Strategies
# ---------------------------------------------------------------------------


class DeviceStrategy(ABC):
    name: str

    @abstractmethod
    def torch_device(self) -> str: ...

    @abstractmethod
    def torch_dtype(self) -> Any: ...

    def prepare_model(self, model: Any) -> Any:
        return model

    def describe(self) -> str:
        return self.name


class CpuStrategy(DeviceStrategy):
    def __init__(self, threads: int = 8):
        self.name = f"cpu-{threads}t"
        self.threads = threads

    def torch_device(self) -> str:
        import torch

        torch.set_num_threads(self.threads)
        return "cpu"

    def torch_dtype(self) -> Any:
        import torch

        return torch.float32


class IgpuOpenVinoStrategy(DeviceStrategy):
    """Uses OpenVINO backend via torch.compile targeting Intel iGPU ('GPU')."""

    name = "igpu-openvino"

    def torch_device(self) -> str:
        return "cpu"

    def torch_dtype(self) -> Any:
        import torch

        return torch.float32

    def prepare_model(self, model: Any) -> Any:
        import openvino as ov
        import torch

        core = ov.Core()
        devices = core.available_devices
        if not any(d.startswith("GPU") for d in devices):
            raise RuntimeError(f"No OpenVINO GPU device available (found: {devices})")
        return torch.compile(model, backend="openvino", options={"device": "GPU"})


class CudaStrategy(DeviceStrategy):
    name = "dgpu-cuda"

    def torch_device(self) -> str:
        import torch

        if not torch.cuda.is_available():
            raise RuntimeError("CUDA is not available in this Python environment.")
        return "cuda"

    def torch_dtype(self) -> Any:
        import torch

        return torch.bfloat16


def build_strategy(posture: str, threads: int = 8) -> DeviceStrategy:
    if posture == "cpu":
        return CpuStrategy(threads=threads)
    if posture == "igpu":
        return IgpuOpenVinoStrategy()
    if posture == "dgpu":
        return CudaStrategy()
    raise ValueError(f"Unknown posture: {posture}")


# ---------------------------------------------------------------------------
# Model Runners
# ---------------------------------------------------------------------------


def run_vibevoice(strategy: DeviceStrategy, prompt_keys: list[str]) -> list[RunMetrics]:
    import torch
    from transformers.cache_utils import DynamicCache
    from transformers.modeling_outputs import BaseModelOutputWithPast
    from vibevoice.modular.modeling_vibevoice_streaming_inference import (
        VibeVoiceStreamingForConditionalGenerationInference,
    )
    from vibevoice.modular.streamer import AudioStreamer
    from vibevoice.processor.vibevoice_streaming_processor import VibeVoiceStreamingProcessor

    repo_id = "microsoft/VibeVoice-Realtime-0.5B"
    voices_dir = SPIKE_ROOT / "VibeVoice" / "demo" / "voices" / "streaming_model"
    device = strategy.torch_device()
    dtype = strategy.torch_dtype()
    reset_cuda_peak()

    t0 = time.perf_counter()
    processor = VibeVoiceStreamingProcessor.from_pretrained(repo_id)
    model = VibeVoiceStreamingForConditionalGenerationInference.from_pretrained(
        repo_id,
        torch_dtype=dtype,
        device_map=device,
        attn_implementation="sdpa",
    )
    model.eval()
    model.set_ddpm_inference_steps(num_steps=5)
    if isinstance(strategy, IgpuOpenVinoStrategy):
        # Compile the core submodules with OpenVINO GPU backend
        model.model.language_model = strategy.prepare_model(model.model.language_model)
        model.model.tts_language_model = strategy.prepare_model(model.model.tts_language_model)
        model.model.prediction_head = strategy.prepare_model(model.model.prediction_head)
    load_s = round(time.perf_counter() - t0, 3)

    results: list[RunMetrics] = []
    sr = 24000
    for key in prompt_keys:
        p = PROMPTS[key]
        voice_path = voices_dir / f"{p['vibevoice_speaker']}.pt"
        if not voice_path.is_file():
            # Case-insensitive fallback
            matches = [f for f in voices_dir.glob("*.pt") if f.stem.lower() == p["vibevoice_speaker"]]
            if not matches:
                raise FileNotFoundError(f"Voice preset not found: {p['vibevoice_speaker']} in {voices_dir}")
            voice_path = matches[0]

        cached = torch.load(str(voice_path), map_location=device, weights_only=False)

        inputs = processor.process_input_with_cached_prompt(
            text=p["text"],
            cached_prompt=cached,
            padding=True,
            return_tensors="pt",
            return_attention_mask=True,
        )
        for k, v in inputs.items():
            if torch.is_tensor(v):
                inputs[k] = v.to(device)

        streamer = AudioStreamer(batch_size=1, stop_signal=None, timeout=180.0)
        gen_error: list[BaseException] = []

        def _worker():
            try:
                with torch.no_grad():
                    model.generate(
                        **inputs,
                        max_new_tokens=None,
                        cfg_scale=1.5,
                        tokenizer=processor.tokenizer,
                        generation_config={"do_sample": False},
                        audio_streamer=streamer,
                        verbose=False,
                        all_prefilled_outputs=copy.deepcopy(cached),
                    )
            except BaseException as exc:
                gen_error.append(exc)
                streamer.end()

        t_start = time.perf_counter()
        ttfa_ms: float | None = None
        chunks: list[np.ndarray] = []
        th = threading.Thread(target=_worker, daemon=True)
        th.start()
        for chunk in streamer.get_stream(0):
            if ttfa_ms is None:
                ttfa_ms = round((time.perf_counter() - t_start) * 1000.0, 1)
            arr = chunk.float().cpu().numpy().reshape(-1)
            if arr.size:
                chunks.append(arr)
        th.join()
        total_s = round(time.perf_counter() - t_start, 3)

        if gen_error:
            raise gen_error[0]

        audio = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)
        audio_s = round(len(audio) / sr, 3) if len(audio) else 0.0
        rtf = round(total_s / audio_s, 3) if audio_s > 0 else None
        wav_name = f"tts_vibevoice_{strategy.name}_{key}.wav"
        if len(audio):
            sf.write(str(RESEARCH_DIR / wav_name), audio, sr)
        results.append(
            RunMetrics(
                model="vibevoice",
                repo_id=repo_id,
                posture=strategy.name,
                prompt_key=key,
                status="ok",
                load_s=load_s,
                ttfa_ms=ttfa_ms,
                total_s=total_s,
                audio_s=audio_s,
                rtf=rtf,
                sample_rate=sr,
                rss_mib=rss_mib(),
                vram_mib=cuda_vram_mib(),
                wav_file=wav_name if len(audio) else None,
                notes=f"voice={voice_path.stem}, ddpm_steps=5, chunks={len(chunks)}",
            )
        )
    return results


def run_seamless(model_key: str, repo_id: str, strategy: DeviceStrategy, prompt_keys: list[str]) -> list[RunMetrics]:
    import torch
    from transformers import AutoProcessor, SeamlessM4TModel

    device = strategy.torch_device()
    dtype = strategy.torch_dtype()
    reset_cuda_peak()

    t0 = time.perf_counter()
    processor = AutoProcessor.from_pretrained(repo_id)
    model = SeamlessM4TModel.from_pretrained(repo_id, torch_dtype=dtype, low_cpu_mem_usage=False)
    model = model.to(device).eval()
    model = strategy.prepare_model(model)
    load_s = round(time.perf_counter() - t0, 3)

    sr = int(getattr(model.config, "sampling_rate", 16000))
    results: list[RunMetrics] = []
    for key in prompt_keys:
        p = PROMPTS[key]
        inputs = processor(text=p["text"], src_lang=p["seamless_lang"], return_tensors="pt")
        inputs = {k: v.to(device) for k, v in inputs.items()}
        t_start = time.perf_counter()
        with torch.no_grad():
            out = model.generate(**inputs, tgt_lang=p["seamless_lang"])
        total_s = round(time.perf_counter() - t_start, 3)
        audio = out[0].float().cpu().numpy().squeeze()
        audio_s = round(len(audio) / sr, 3) if len(audio) else 0.0
        rtf = round(total_s / audio_s, 3) if audio_s > 0 else None
        wav_name = f"tts_{model_key}_{strategy.name}_{key}.wav"
        if len(audio):
            sf.write(str(RESEARCH_DIR / wav_name), audio, sr)
        results.append(
            RunMetrics(
                model=model_key,
                repo_id=repo_id,
                posture=strategy.name,
                prompt_key=key,
                status="ok",
                load_s=load_s,
                ttfa_ms=round(total_s * 1000.0, 1),
                total_s=total_s,
                audio_s=audio_s,
                rtf=rtf,
                sample_rate=sr,
                rss_mib=rss_mib(),
                vram_mib=cuda_vram_mib(),
                wav_file=wav_name if len(audio) else None,
                notes="non-streaming SeamlessM4T (TTFA == total)",
            )
        )
    return results


def run_moss_realtime(strategy: DeviceStrategy, prompt_keys: list[str]) -> list[RunMetrics]:
    import torch
    from transformers import AutoModel, AutoTokenizer

    moss_root = SPIKE_ROOT / "MOSS-TTS"
    moss_rt = moss_root / "moss_tts_realtime"
    for p in (moss_root, moss_rt):
        if p.is_dir() and str(p) not in sys.path:
            sys.path.insert(0, str(p))
    from inferencer import MossTTSRealtimeInference  # type: ignore
    from mossttsrealtime.modeling_mossttsrealtime import MossTTSRealtime  # type: ignore

    repo_id = "OpenMOSS-Team/MOSS-TTS-Realtime"
    codec_id = "OpenMOSS-Team/MOSS-Audio-Tokenizer"
    device = strategy.torch_device()
    dtype = strategy.torch_dtype()
    reset_cuda_peak()

    t0 = time.perf_counter()
    tokenizer = AutoTokenizer.from_pretrained(repo_id, trust_remote_code=True)
    model = MossTTSRealtime.from_pretrained(
        repo_id,
        dtype=dtype,
        attn_implementation="sdpa" if device == "cuda" else "eager",
    ).to(device=device, dtype=dtype).eval()
    codec_device = "cpu"
    codec = AutoModel.from_pretrained(codec_id, trust_remote_code=True).to(codec_device).eval()
    if isinstance(strategy, IgpuOpenVinoStrategy):
        model = strategy.prepare_model(model)
    load_s = round(time.perf_counter() - t0, 3)

    sr = 24000
    inferencer = MossTTSRealtimeInference(
        model,
        tokenizer,
        max_length=2048,
        codec=codec,
        codec_sample_rate=sr,
        codec_encode_kwargs={"chunk_duration": 8},
    )

    results: list[RunMetrics] = []
    for key in prompt_keys:
        p = PROMPTS[key]
        t_start = time.perf_counter()
        out_gen = inferencer.generate(
            text=[p["text"]],
            reference_audio_path=[None],
            temperature=0.8,
            top_p=0.6,
            top_k=30,
            repetition_penalty=1.1,
            repetition_window=50,
            device=device,
        )
        generated_tokens = out_gen[0]
        tok_tensor = torch.tensor(generated_tokens).to(codec_device)
        decode_result = codec.decode(tok_tensor.permute(1, 0), chunk_duration=8)
        audio = decode_result["audio"][0].float().cpu().detach().numpy().squeeze()
        total_s = round(time.perf_counter() - t_start, 3)
        audio_s = round(len(audio) / sr, 3) if len(audio) else 0.0
        rtf = round(total_s / audio_s, 3) if audio_s > 0 else None
        wav_name = f"tts_moss_realtime_{strategy.name}_{key}.wav"
        if len(audio):
            sf.write(str(RESEARCH_DIR / wav_name), audio, sr)
        results.append(
            RunMetrics(
                model="moss_realtime",
                repo_id=repo_id,
                posture=strategy.name,
                prompt_key=key,
                status="ok",
                load_s=load_s,
                ttfa_ms=round(total_s * 1000.0, 1),
                total_s=total_s,
                audio_s=audio_s,
                rtf=rtf,
                sample_rate=sr,
                rss_mib=rss_mib(),
                vram_mib=cuda_vram_mib(),
                wav_file=wav_name if len(audio) else None,
                notes="batch generate + codec decode",
            )
        )
    return results


def append_results(rows: list[RunMetrics]) -> None:
    existing: list[dict[str, Any]] = []
    if RESULTS_PATH.is_file():
        try:
            existing = json.loads(RESULTS_PATH.read_text(encoding="utf-8"))
        except Exception:
            existing = []
    existing.extend(asdict(r) for r in rows)
    RESULTS_PATH.write_text(json.dumps(existing, indent=2, ensure_ascii=False), encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Run TTS model spike on a single posture.")
    parser.add_argument(
        "--model",
        required=True,
        choices=["vibevoice", "s2tmedium", "s2tlarge", "moss_realtime"],
    )
    parser.add_argument("--posture", required=True, choices=["cpu", "igpu", "dgpu"])
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--prompts", nargs="+", default=["en", "es", "es_en"], choices=list(PROMPTS))
    args = parser.parse_args()

    strategy = build_strategy(args.posture, threads=args.threads)
    repo_map = {
        "vibevoice": "microsoft/VibeVoice-Realtime-0.5B",
        "s2tmedium": "realtime-speech/s2tmedium",
        "s2tlarge": "realtime-speech/s2tlarge",
        "moss_realtime": "OpenMOSS-Team/MOSS-TTS-Realtime",
    }
    try:
        if args.model == "vibevoice":
            rows = run_vibevoice(strategy, args.prompts)
        elif args.model == "s2tmedium":
            rows = run_seamless("s2tmedium", repo_map["s2tmedium"], strategy, args.prompts)
        elif args.model == "s2tlarge":
            rows = run_seamless("s2tlarge", repo_map["s2tlarge"], strategy, args.prompts)
        elif args.model == "moss_realtime":
            rows = run_moss_realtime(strategy, args.prompts)
        else:
            raise ValueError(args.model)
    except Exception as exc:
        err = f"{type(exc).__name__}: {exc}"
        tb = traceback.format_exc()
        print(f"[FAIL] {args.model} @ {strategy.name}: {err}\n{tb}", file=sys.stderr)
        rows = [
            RunMetrics(
                model=args.model,
                repo_id=repo_map[args.model],
                posture=strategy.name,
                prompt_key=",".join(args.prompts),
                status="error",
                rss_mib=rss_mib(),
                vram_mib=cuda_vram_mib(),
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
