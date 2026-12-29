"""Self-contained ONNX Text-to-Speech engines and streaming utilities for Phonomill."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .. import catalog
from .audio8 import (
    MAX_REF_SECONDS,
    MIN_REF_SECONDS,
    Audio8Engine,
    decode_wav_mono,
    delete_cloned_voice,
    list_cloned_voices,
    register_cloned_voice,
)
from .libra import LibraTtsEngine
from .strategy import (
    CpuStrategy,
    CudaStrategy,
    DeviceStrategy,
    OpenVinoIgpuStrategy,
    build_device_strategy,
    openvino_available,
)
from .streaming import (
    MEDIA_TYPES,
    SUPPORTED_FORMATS,
    ClauseBuffer,
    clean_tts_text,
    detect_clause_language,
    encode_audio,
    pcm16_bytes,
    split_text_clauses,
    wav_bytes,
)
from .supertonic import Supertonic3Engine

OPENAI_MODEL_ALIASES = frozenset({"tts-1", "tts-1-hd", "gpt-4o-mini-tts"})
OPENAI_VOICE_ALIASES = frozenset(
    {"alloy", "ash", "ballad", "coral", "echo", "fable", "marin", "nova", "onyx", "sage", "shimmer", "verse"}
)


def create_tts_engine(
    model_key: str,
    device: str = "cpu",
    threads: int = 4,
    *,
    models_dir: Path | None = None,
    voices_dir: Path | None = None,
) -> Any:
    if model_key not in catalog.TTS_MODELS:
        raise ValueError(f"Unknown TTS model: {model_key!r}. Choose one of {catalog.TTS_MODELS}.")
    root = (models_dir or catalog.MODELS) / model_key
    if not root.is_dir():
        raise FileNotFoundError(f"TTS model {model_key!r} is not installed.")
    strategy = build_device_strategy(device, threads=threads)
    if model_key == "supertonic-3":
        return Supertonic3Engine(root, strategy)
    if model_key == "libra-tts":
        return LibraTtsEngine(root, strategy)
    if model_key == "audio8-int4":
        return Audio8Engine(root, voices_dir or catalog.tts_voices_dir(), strategy)
    raise ValueError(f"Unsupported TTS model: {model_key!r}")


def resolve_model_and_voice(
    model_name: str | None,
    voice_name: str | None,
    *,
    default_model: str = "supertonic-3",
    default_voice: str = "F1",
) -> tuple[str, str]:
    raw_model = (model_name or "").strip()
    if not raw_model or raw_model.lower() in OPENAI_MODEL_ALIASES:
        resolved_model = default_model if default_model in catalog.TTS_MODELS else "supertonic-3"
    elif raw_model in catalog.TTS_MODELS:
        resolved_model = raw_model
    else:
        raise ValueError(
            f"Unsupported TTS model: {raw_model!r}. Choose one of {catalog.TTS_MODELS} or an OpenAI alias."
        )

    meta = catalog.TTS_META[resolved_model]
    raw_voice = (voice_name or "").strip()
    if not raw_voice or raw_voice.lower() in OPENAI_VOICE_ALIASES:
        resolved_voice = default_voice if default_voice else meta["defaultVoice"]
    else:
        resolved_voice = raw_voice
    return resolved_model, resolved_voice


def list_all_voices(voices_dir: Path | None = None) -> list[dict]:
    vdir = voices_dir or catalog.tts_voices_dir()
    cloned = list_cloned_voices(vdir)
    out: list[dict] = []
    for key in catalog.TTS_MODELS:
        meta = catalog.TTS_META[key]
        for v in meta["voices"]:
            out.append({"id": v, "name": v, "model": key, "cloned": False, "languages": meta["languages"]})
        if meta["supportsCloning"]:
            for c in cloned:
                out.append(
                    {
                        "id": c["name"],
                        "name": c["name"],
                        "model": key,
                        "cloned": True,
                        "durationSeconds": c.get("durationSeconds"),
                        "languages": meta["languages"],
                    }
                )
    return out


__all__ = [
    "MAX_REF_SECONDS",
    "MEDIA_TYPES",
    "MIN_REF_SECONDS",
    "OPENAI_MODEL_ALIASES",
    "OPENAI_VOICE_ALIASES",
    "SUPPORTED_FORMATS",
    "Audio8Engine",
    "ClauseBuffer",
    "CpuStrategy",
    "CudaStrategy",
    "DeviceStrategy",
    "LibraTtsEngine",
    "OpenVinoIgpuStrategy",
    "Supertonic3Engine",
    "build_device_strategy",
    "create_tts_engine",
    "decode_wav_mono",
    "delete_cloned_voice",
    "encode_audio",
    "list_all_voices",
    "list_cloned_voices",
    "openvino_available",
    "pcm16_bytes",
    "register_cloned_voice",
    "resolve_model_and_voice",
    "split_text_clauses",
    "wav_bytes",
]
