"""Self-contained ONNX runner for Supertone/supertonic-3 (pure numpy + onnxruntime)."""

from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Callable
from pathlib import Path

import numpy as np

from .strategy import DeviceStrategy

AVAILABLE_LANGS = {
    "en", "ko", "ja", "ar", "bg", "cs", "da", "de", "el", "es", "et", "fi",
    "fr", "hi", "hr", "hu", "id", "it", "lt", "lv", "nl", "pl", "pt", "ro",
    "ru", "sk", "sl", "sv", "tr", "uk", "vi",
}
VOICES = ("F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5")


def _length_to_mask(lengths: np.ndarray, max_len: int | None = None) -> np.ndarray:
    max_len = int(max_len or lengths.max())
    ids = np.arange(0, max_len, dtype=lengths.dtype)
    mask = (ids < np.expand_dims(lengths, axis=1)).astype(np.float32)
    return mask.reshape(-1, 1, max_len)


def _preprocess_text(text: str, lang: str) -> str:
    text = unicodedata.normalize("NFKD", text)
    text = re.sub(r"\s+", " ", text).strip()
    if text and not re.search(r"[.!?;:,\"'’)\]}…。」』】〉》›»]$", text):
        text += "."
    lang = lang if lang in AVAILABLE_LANGS else "en"
    return f"<{lang}>{text}</{lang}>"


class Supertonic3Engine:
    """ONNX Runtime engine for Supertone/supertonic-3 (44.1 kHz, 31 languages)."""

    model_key = "supertonic-3"

    def __init__(self, model_dir: Path, strategy: DeviceStrategy):
        self.model_dir = Path(model_dir)
        onnx_dir = self.model_dir / "onnx"
        self.cfg = json.loads((onnx_dir / "tts.json").read_text(encoding="utf-8"))
        self.sample_rate = int(self.cfg["ae"]["sample_rate"])
        self.base_chunk_size = int(self.cfg["ae"]["base_chunk_size"])
        self.chunk_compress = int(self.cfg["ttl"]["chunk_compress_factor"])
        self.ldim = int(self.cfg["ttl"]["latent_dim"])
        self.indexer = json.loads((onnx_dir / "unicode_indexer.json").read_text(encoding="utf-8"))
        self.dp = strategy.create_session(onnx_dir / "duration_predictor.onnx")
        self.text_enc = strategy.create_session(onnx_dir / "text_encoder.onnx")
        self.vector_est = strategy.create_session(onnx_dir / "vector_estimator.onnx")
        self.vocoder = strategy.create_session(onnx_dir / "vocoder.onnx")
        self._styles: dict[str, tuple[np.ndarray, np.ndarray]] = {}

    def _load_style(self, voice: str) -> tuple[np.ndarray, np.ndarray]:
        key = voice if voice in VOICES else "F1"
        if key not in self._styles:
            data = json.loads((self.model_dir / "voice_styles" / f"{key}.json").read_text(encoding="utf-8"))
            ttl = np.asarray(data["style_ttl"]["data"], dtype=np.float32).reshape(data["style_ttl"]["dims"])
            dp = np.asarray(data["style_dp"]["data"], dtype=np.float32).reshape(data["style_dp"]["dims"])
            self._styles[key] = (ttl, dp)
        return self._styles[key]

    def _encode_text(self, text: str, lang: str) -> tuple[np.ndarray, np.ndarray]:
        norm = _preprocess_text(text, lang)
        ids = [self.indexer[ord(ch)] if ord(ch) < len(self.indexer) else -1 for ch in norm]
        ids = [i for i in ids if i >= 0] or [0]
        arr = np.asarray([ids], dtype=np.int64)
        mask = _length_to_mask(np.asarray([len(ids)], dtype=np.int64))
        return arr, mask

    def synthesize(
        self,
        text: str,
        *,
        voice: str = "F1",
        language: str = "en",
        speed: float = 1.0,
        steps: int = 5,
        cancel_check: Callable[[], bool] | None = None,
        on_chunk: Callable[[np.ndarray], None] | None = None,
    ) -> np.ndarray:
        if not text or not text.strip():
            return np.zeros(0, dtype=np.float32)
        speed = float(np.clip(speed, 0.5, 2.0))
        steps = max(2, min(16, int(steps)))
        style_ttl, style_dp = self._load_style(voice)
        text_ids, text_mask = self._encode_text(text, language)

        dur_out = self.dp.run(None, {"text_ids": text_ids, "style_dp": style_dp, "text_mask": text_mask})[0]
        if cancel_check and cancel_check():
            return np.zeros(0, dtype=np.float32)
        dur = dur_out / speed
        text_emb = self.text_enc.run(
            None, {"text_ids": text_ids, "style_ttl": style_ttl, "text_mask": text_mask}
        )[0]

        wav_len_max = max(1, int(float(dur.max()) * self.sample_rate))
        chunk_size = self.base_chunk_size * self.chunk_compress
        latent_len = (wav_len_max + chunk_size - 1) // chunk_size
        latent_dim = self.ldim * self.chunk_compress
        rng = np.random.default_rng(42)
        xt = rng.standard_normal((1, latent_dim, latent_len)).astype(np.float32)
        latent_mask = _length_to_mask(np.asarray([latent_len], dtype=np.int64), latent_len)
        xt = xt * latent_mask

        total_step = np.asarray([steps], dtype=np.float32)
        for step in range(steps):
            if cancel_check and cancel_check():
                return np.zeros(0, dtype=np.float32)
            cur_step = np.asarray([step], dtype=np.float32)
            xt = self.vector_est.run(
                None,
                {
                    "noisy_latent": xt,
                    "text_emb": text_emb,
                    "style_ttl": style_ttl,
                    "text_mask": text_mask,
                    "latent_mask": latent_mask,
                    "current_step": cur_step,
                    "total_step": total_step,
                },
            )[0]

        if cancel_check and cancel_check():
            return np.zeros(0, dtype=np.float32)
        wav = self.vocoder.run(None, {"latent": xt})[0]
        audio = np.asarray(wav, dtype=np.float32).reshape(-1)
        target_len = min(len(audio), wav_len_max)
        return np.clip(audio[:target_len], -1.0, 1.0)
