"""Self-contained ONNX runner for Ekam/Libra-TTS (0.3B multilingual, 24 kHz, Apache-2.0)."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path

import numpy as np
from tokenizers import Tokenizer

from .strategy import DeviceStrategy

VOICES = ("sofia", "jon", "nina", "bob", "aliya", "maya", "sam", "omar")
SAMPLE_RATE = 24000
CHUNK = 8


def _sample_logits(
    logits: np.ndarray,
    temperature: float,
    top_p: float,
    top_k: int,
    rng: np.random.Generator,
) -> int:
    v = np.asarray(logits, dtype=np.float64).reshape(-1)
    if temperature <= 1e-5:
        return int(np.argmax(v))
    v = v / float(temperature)
    if 0 < top_k < v.size:
        idx = np.argpartition(v, -top_k)[-top_k:]
        mask = np.full(v.size, -np.inf, dtype=np.float64)
        mask[idx] = v[idx]
        v = mask
    v = v - np.max(v)
    probs = np.exp(v)
    probs /= probs.sum()
    if 0.0 < top_p < 1.0:
        order = np.argsort(probs)[::-1]
        csum = np.cumsum(probs[order])
        drop = csum > top_p
        drop[0] = False
        probs[order[drop]] = 0.0
        probs /= probs.sum()
    return int(rng.choice(probs.size, p=probs))


class LibraTtsEngine:
    """ONNX Runtime engine for Ekam/Libra-TTS (talker + predictor + decoder)."""

    model_key = "libra-tts"
    sample_rate = SAMPLE_RATE

    def __init__(self, model_dir: Path, strategy: DeviceStrategy):
        self.model_dir = Path(model_dir)
        self.cfg = json.loads((self.model_dir / "config.json").read_text(encoding="utf-8"))
        self.tokenizer = Tokenizer.from_file(str(self.model_dir / "tokenizer.json"))
        onnx_dir = self.model_dir / "onnx"
        self.talker = strategy.create_session(onnx_dir / "talker.onnx")
        self.predictor = strategy.create_session(onnx_dir / "predictor.onnx")
        self.decoder = strategy.create_session(onnx_dir / "decoder.onnx")

        t = self.cfg["talker"]
        p = self.cfg["predictor"]
        self.num_groups = int(self.cfg.get("num_code_groups", 16))
        self.kv_talker = (int(t["layers"]), 1, int(t["kv_heads"]), 0, int(t["head_dim"]))
        self.kv_pred = (int(p["layers"]), 1, int(p["kv_heads"]), 0, int(p["head_dim"]))
        self.codec_ids = self.cfg["codec_ids"]
        self.eos = int(self.codec_ids["eos"])
        self.dec_state = [
            (i.name, [int(d) if isinstance(d, int) else 1 for d in i.shape])
            for i in self.decoder.get_inputs()
            if i.name not in ("codes", "start")
        ]

    def _build_prompt(self, text: str, voice: str, language: str) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        enc = self.tokenizer.encode(
            f"<|im_start|>assistant\n{text.strip()}<|im_end|>\n<|im_start|>assistant\n",
            add_special_tokens=False,
        )
        a = list(enc.ids)
        T = self.cfg.get("tokens", {})
        C = self.codec_ids

        spk_id = 3062
        voices_cfg = self.cfg.get("voices")
        if isinstance(voices_cfg, list):
            for entry in voices_cfg:
                if isinstance(entry, dict) and str(entry.get("name", "")).lower() == voice.lower():
                    spk_id = int(entry["id"])
                    break
            else:
                if voices_cfg and isinstance(voices_cfg[0], dict) and "id" in voices_cfg[0]:
                    spk_id = int(voices_cfg[0]["id"])
        elif isinstance(self.cfg.get("speakers"), dict):
            speakers = self.cfg["speakers"]
            raw = speakers.get(voice.lower(), next(iter(speakers.values()), 0))
            spk_id = int(raw["id"]) if isinstance(raw, dict) else int(raw)

        langs = self.cfg.get("languages", {})
        lang_id = 2050
        if isinstance(langs, dict) and langs:
            raw_lang = langs.get(language.lower(), next(iter(langs.values()), 2050))
            lang_id = int(raw_lang["id"]) if isinstance(raw_lang, dict) else int(raw_lang)

        role, text_toks = a[:3], a[3:-5]
        codec_ctrl = [
            int(C["think"]),
            int(C["think_bos"]),
            lang_id,
            int(C["think_eos"]),
            spk_id,
            int(C["pad"]),
        ]
        text_ctrl = [int(T["tts_pad"])] * (len(codec_ctrl) - 1) + [int(T["tts_bos"])]
        t_ids = role + text_ctrl + text_toks + [int(T["tts_eos"]), int(T["tts_pad"])]
        c_ids = [0] * len(role) + codec_ctrl + [int(C["pad"])] * (len(text_toks) + 1) + [int(C["bos"])]
        c_mask = [0.0] * len(role) + [1.0] * (len(c_ids) - len(role))

        text_ids = np.asarray(t_ids, dtype=np.int64)
        text_mask = np.ones(len(t_ids), dtype=np.float32)
        codec_ids = np.asarray(c_ids, dtype=np.int64)
        codec_mask = np.asarray(c_mask, dtype=np.float32)
        return text_ids, text_mask, codec_ids, codec_mask

    def _talker(
        self,
        prompt: tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray] | None,
        codes: np.ndarray | None,
        k: np.ndarray,
        v: np.ndarray,
    ):
        if prompt is not None:
            t_ids, t_mask, c_ids, c_mask = prompt
        else:
            t_ids = np.zeros(0, dtype=np.int64)
            t_mask = np.zeros(0, dtype=np.float32)
            c_ids = np.zeros(0, dtype=np.int64)
            c_mask = np.zeros(0, dtype=np.float32)
        feed = {
            "text_ids": t_ids[None],
            "text_mask": t_mask[None],
            "codec_ids": c_ids[None],
            "codec_mask": c_mask[None],
            "codes": (
                codes if codes is not None else np.zeros((0, self.num_groups), dtype=np.int64)
            ).astype(np.int64)[None],
            "past_k": k,
            "past_v": v,
        }
        return self.talker.run(None, feed)

    def _residuals(self, h: np.ndarray, c0: int, rng: np.random.Generator) -> list[int]:
        k = np.zeros(self.kv_pred, dtype=np.float32)
        v = np.zeros(self.kv_pred, dtype=np.float32)
        _, k, v = self.predictor.run(
            None, {"h": h, "code": np.array([c0], dtype=np.int64), "past_k": k, "past_v": v}
        )
        codes = [c0]
        code = c0
        for _g in range(1, self.num_groups):
            lg, k, v = self.predictor.run(
                None, {"h": h, "code": np.array([code], dtype=np.int64), "past_k": k, "past_v": v}
            )
            code = _sample_logits(lg[0], temperature=0.7, top_p=0.9, top_k=50, rng=rng)
            codes.append(code)
        return codes

    def synthesize(
        self,
        text: str,
        *,
        voice: str = "sofia",
        language: str = "en",
        speed: float = 1.0,
        cancel_check: Callable[[], bool] | None = None,
        on_chunk: Callable[[np.ndarray], None] | None = None,
    ) -> np.ndarray:
        if not text or not text.strip():
            return np.zeros(0, dtype=np.float32)

        voice_key = voice.lower() if voice and voice.lower() in VOICES else "sofia"
        prompt = self._build_prompt(text, voice_key, language)
        max_frames = min(384, max(48, len(prompt[0]) * 6))
        rng = np.random.default_rng(7)

        stream_inline = on_chunk is not None and abs(speed - 1.0) <= 0.02
        state = {n: np.zeros(shape, dtype=np.float32) for n, shape in self.dec_state}
        names = ["wave"] + ["new_" + n for n, _ in self.dec_state]
        decoded_up_to = 0
        out: list[np.ndarray] = []

        def _decode_slice(frame_list: list[list[int]], start_idx: int) -> np.ndarray:
            c_arr = np.clip(np.asarray(frame_list, dtype=np.int64), 0, None)
            r = self.decoder.run(
                names,
                {"codes": c_arr[None, :, :], "start": np.array([start_idx], dtype=np.int64), **state},
            )
            wave = np.clip(np.asarray(r[0], dtype=np.float32).reshape(-1), -1.0, 1.0)
            for idx, (n, _) in enumerate(self.dec_state):
                state[n] = r[idx + 1]
            return wave

        z = np.zeros(self.kv_talker, dtype=np.float32)
        h, lg, k, v = self._talker(prompt, None, z, z)
        frames: list[list[int]] = []
        for f in range(max_frames):
            if cancel_check and cancel_check():
                return np.zeros(0, dtype=np.float32)
            c0 = _sample_logits(lg[0], temperature=0.7, top_p=0.9, top_k=50, rng=rng)
            if c0 == self.eos:
                break
            codes = self._residuals(h, c0, rng)
            frames.append(codes)
            if stream_inline and len(frames) - decoded_up_to >= CHUNK:
                if cancel_check and cancel_check():
                    return np.zeros(0, dtype=np.float32)
                wave = _decode_slice(frames[decoded_up_to:], decoded_up_to)
                decoded_up_to = len(frames)
                if wave.size:
                    out.append(wave)
                    on_chunk(wave)
            if f + 1 < max_frames:
                h, lg, k, v = self._talker(None, np.array([codes], dtype=np.int64), k, v)

        if not frames or (cancel_check and cancel_check()):
            return np.zeros(0, dtype=np.float32)

        if stream_inline:
            if decoded_up_to < len(frames):
                wave = _decode_slice(frames[decoded_up_to:], decoded_up_to)
                if wave.size:
                    out.append(wave)
                    on_chunk(wave)
            return np.concatenate(out) if out else np.zeros(0, dtype=np.float32)

        c = np.clip(np.asarray(frames, dtype=np.int64), 0, None)
        for s in range(0, c.shape[0], CHUNK):
            if cancel_check and cancel_check():
                return np.zeros(0, dtype=np.float32)
            r = self.decoder.run(
                names,
                {"codes": c[None, s : s + CHUNK], "start": np.array([s], dtype=np.int64), **state},
            )
            out.append(np.asarray(r[0], dtype=np.float32).reshape(-1))
            for idx, (n, _) in enumerate(self.dec_state):
                state[n] = r[idx + 1]

        audio = np.concatenate(out) if out else np.zeros(0, dtype=np.float32)
        if abs(speed - 1.0) > 0.02 and audio.size > 16:
            from scipy.signal import resample

            new_len = max(1, round(audio.size / float(np.clip(speed, 0.5, 2.0))))
            audio = resample(audio, new_len).astype(np.float32)
        return np.clip(audio, -1.0, 1.0)
