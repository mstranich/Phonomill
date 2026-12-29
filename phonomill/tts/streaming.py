"""Incremental clause buffering and audio format encoding for realtime TTS streaming."""

from __future__ import annotations

import io
import os
import re
import subprocess
import unicodedata
import wave

import numpy as np

_NO_WINDOW = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}

SUPPORTED_FORMATS = ("pcm", "wav", "mp3", "opus")
MEDIA_TYPES = {
    "pcm": "audio/pcm",
    "wav": "audio/wav",
    "mp3": "audio/mpeg",
    "opus": "audio/ogg",
}

_SENTENCE_RE = re.compile(r"([.!?…]+[\"')\]]*\s+|\n+)")
_SOFT_CLAUSE_RE = re.compile(r"([,;:]\s+)")
_CONJUNCTION_RE = re.compile(
    r"\s+((?:y|e|o|u|pero|aunque|sino|porque|mientras|and|or|but|because|while)\s+)",
    flags=re.IGNORECASE,
)
_ABBREVIATIONS = frozenset({
    # Spanish
    "sr", "sra", "srta", "sres", "sras", "dr", "dra", "drs", "dras",
    "ud", "uds", "vd", "vds", "prof", "profa", "ing", "lic", "arq",
    "gral", "cnl", "cap", "tte", "st", "sta", "sto", "av", "avda",
    "pág", "pag", "págs", "pags", "núm", "num", "nro", "art",
    "fig", "vol", "ed", "etc", "aprox", "tel", "depto", "dpto",
    "cia", "cía", "s.a", "s.r.l", "ee", "uu", "p", "ej", "p.ej",
    # English
    "mr", "mrs", "ms", "mx", "jr", "rev", "gen", "col",
    "maj", "capt", "lt", "sgt", "ave", "blvd", "rd",
    "mt", "ft", "dept", "est", "inc", "ltd", "corp", "co", "vs", "v",
    "no", "nos", "pp", "al", "et", "e.g", "i.e", "eg", "ie",
})


def _find_sentence_end(buf: str) -> int | None:
    """Find the first real sentence boundary, skipping abbreviations and initials."""
    for m in _SENTENCE_RE.finditer(buf):
        matched = m.group(0)
        if "\n" in matched or any(ch in matched for ch in "!?…"):
            return m.end()
        stripped = matched.lstrip()
        if len(stripped) - len(stripped.lstrip(".")) >= 3:
            return m.end()
        prev_match = re.search(
            r"([A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+(?:\.[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+)*)$",
            buf[: m.start()],
        )
        if prev_match:
            word = prev_match.group(1)
            if word.lower() in _ABBREVIATIONS:
                continue
            if len(word) == 1 and word.isupper():
                continue
        return m.end()
    return None
_MD_CODE_BLOCK_RE = re.compile(r"```[\s\S]*?```")
_MD_INLINE_CODE_RE = re.compile(r"`([^`]+)`")
_MD_IMAGE_RE = re.compile(r"!\[([^\]]*)\]\([^)]+\)")
_MD_LINK_RE = re.compile(r"\[([^\]]+)\]\([^)]+\)")
_MD_HEADING_RE = re.compile(r"(?m)^\s{0,3}#{1,6}\s+")
_MD_QUOTE_RE = re.compile(r"(?m)^\s*>\s?")
_MD_BULLET_RE = re.compile(r"(?m)^\s*[-*+]\s+")
_MD_EMPH_RE = re.compile(r"(\*\*|__|\*|_|~~)")
_EMOJI_RE = re.compile(
    "["
    "\U0001F300-\U0001FAFF"
    "\U00002600-\U000027BF"
    "\U0000FE00-\U0000FE0F"
    "\U0001F1E0-\U0001F1FF"
    "\u200d"
    "]+",
    flags=re.UNICODE,
)


def clean_tts_text(text: str) -> str:
    """Strip Markdown formatting and emojis while preserving natural spoken punctuation."""
    s = str(text or "")
    s = _MD_CODE_BLOCK_RE.sub(" ", s)
    s = _MD_IMAGE_RE.sub(r"\1", s)
    s = _MD_LINK_RE.sub(r"\1", s)
    s = _MD_INLINE_CODE_RE.sub(r"\1", s)
    s = _MD_HEADING_RE.sub("", s)
    s = _MD_QUOTE_RE.sub("", s)
    s = _MD_BULLET_RE.sub("", s)
    s = _MD_EMPH_RE.sub("", s)
    s = _EMOJI_RE.sub("", s)
    s = "".join(ch for ch in s if unicodedata.category(ch) != "So")
    return re.sub(r"[ \t]+", " ", s).strip()


_ES_STOPWORDS = frozenset({
    "el", "la", "los", "las", "un", "una", "de", "del", "que", "y", "en", "es",
    "son", "por", "para", "con", "no", "se", "al", "como", "mas", "pero", "su",
    "sus", "este", "esta", "esto", "hola", "gracias", "muy", "ya", "todo",
    "estoy", "puede", "hacer", "cuando", "donde", "porque",
})
_EN_STOPWORDS = frozenset({
    "the", "and", "of", "to", "in", "is", "are", "was", "were", "you", "that",
    "it", "for", "on", "with", "as", "this", "be", "at", "have", "has", "from",
    "or", "by", "not", "but", "what", "all", "when", "we", "there", "can",
    "will", "would", "should", "hello", "thanks", "please", "your",
})
_ES_CHARS = frozenset("¿¡ñÑáéíóúüÁÉÍÓÚÜ")


def detect_clause_language(text: str, fallback: str = "es") -> str:
    """Lightweight heuristic EN/ES detector for single-turn code-switching clauses."""
    s = str(text or "")
    words = re.findall(r"[a-záéíóúüñ]+", s.lower())
    es_score = 2 if any(ch in _ES_CHARS for ch in s) else 0
    en_score = 0
    for w in words:
        if w in _ES_STOPWORDS:
            es_score += 1
        if w in _EN_STOPWORDS:
            en_score += 1
    if es_score > en_score:
        return "es"
    if en_score > es_score:
        return "en"
    return fallback if fallback and fallback != "auto" else "es"


class ClauseBuffer:
    """Buffers incremental text tokens and emits natural clauses for low-latency TTS."""

    def __init__(
        self,
        *,
        first_clause_chars: int = 12,
        min_clause_chars: int = 28,
        max_clause_chars: int = 180,
    ):
        self.first_clause_chars = first_clause_chars
        self.min_clause_chars = min_clause_chars
        self.max_clause_chars = max_clause_chars
        self._buf = ""
        self._in_code_fence = False
        self._fence_carry = ""
        self._skip_fence_lang = False
        self._first_emitted = False

    def clear(self) -> None:
        self._buf = ""
        self._in_code_fence = False
        self._fence_carry = ""
        self._skip_fence_lang = False
        self._first_emitted = False

    def reset_turn(self) -> None:
        self._first_emitted = False

    @property
    def buffered_chars(self) -> int:
        return len(self._buf)

    def _strip_streaming_fences(self, chunk: str, *, final: bool = False) -> str:
        data = self._fence_carry + chunk
        self._fence_carry = ""
        if not final:
            # Hold 1–2 trailing backticks so a ``` fence split across tokens is caught.
            if data.endswith("``") and not data.endswith("```"):
                self._fence_carry = "``"
                data = data[:-2]
            elif data.endswith("`") and not data.endswith("``"):
                self._fence_carry = "`"
                data = data[:-1]

        out: list[str] = []
        pos = 0
        while pos < len(data):
            idx = data.find("```", pos)
            if idx == -1:
                if not self._in_code_fence:
                    out.append(data[pos:])
                break
            if not self._in_code_fence:
                if idx > pos:
                    out.append(data[pos:idx])
                out.append(" ")
                self._in_code_fence = True
            else:
                self._in_code_fence = False
            pos = idx + 3
        return "".join(out)

    def _emit_clean(self, raw_clause: str, out: list[str]) -> None:
        cleaned = clean_tts_text(raw_clause)
        if cleaned and any(c.isalnum() for c in cleaned):
            out.append(cleaned)
            self._first_emitted = True

    def push(self, text: str) -> list[str]:
        if not text:
            return []
        filtered = self._strip_streaming_fences(text, final=False)
        if not filtered:
            return []
        self._buf += filtered
        out: list[str] = []

        # 1. Always split on hard sentence/newline boundaries (never on trailing EOF or abbreviations).
        while True:
            end = _find_sentence_end(self._buf)
            if end is None:
                break
            chunk = self._buf[:end].strip()
            self._buf = self._buf[end:]
            if chunk:
                self._emit_clean(chunk, out)

        # 2. Split on soft clause boundaries; use shorter threshold for the first clause.
        while True:
            threshold = self.first_clause_chars if not self._first_emitted else self.min_clause_chars
            if len(self._buf) < threshold:
                break
            m = _SOFT_CLAUSE_RE.search(self._buf, pos=max(4, threshold // 2))
            if not m:
                break
            end = m.end()
            chunk = self._buf[:end].strip()
            self._buf = self._buf[end:]
            if chunk:
                self._emit_clean(chunk, out)

        # 3. For a long opening without punctuation, split before a coordinating conjunction (never mid-phrase).
        if not self._first_emitted and len(self._buf) >= 36:
            m = _CONJUNCTION_RE.search(self._buf, pos=20)
            if m and m.start() >= 20:
                chunk = self._buf[: m.start()].strip()
                self._buf = self._buf[m.start() :].lstrip()
                if chunk:
                    self._emit_clean(chunk, out)

        # 4. Hard cap to bound latency on punctuation-free streams.
        while len(self._buf) >= self.max_clause_chars:
            cut = self._buf.rfind(" ", 0, self.max_clause_chars)
            if cut <= 0:
                cut = self.max_clause_chars
            chunk = self._buf[:cut].strip()
            self._buf = self._buf[cut:].lstrip()
            if chunk:
                self._emit_clean(chunk, out)

        return out

    def flush(self) -> list[str]:
        self._buf += self._strip_streaming_fences("", final=True)
        raw = self._buf
        self._buf = ""
        self._first_emitted = False
        out: list[str] = []
        if raw.strip():
            self._emit_clean(raw, out)
        return out


def split_text_clauses(text: str, *, max_clause_chars: int = 180) -> list[str]:
    cleaned = clean_tts_text(text)
    if not cleaned:
        return []
    buf = ClauseBuffer(min_clause_chars=40, max_clause_chars=max_clause_chars)
    parts = buf.push(cleaned)
    parts.extend(buf.flush())
    return parts


def pcm16_bytes(audio_f32: np.ndarray) -> bytes:
    """Convert mono float32 waveform [-1, 1] to little-endian signed 16-bit PCM bytes."""
    arr = np.asarray(audio_f32, dtype=np.float32).reshape(-1)
    if arr.size == 0:
        return b""
    clipped = np.clip(arr, -1.0, 1.0)
    return (clipped * 32767.0).astype("<i2").tobytes()


def wav_bytes(audio_f32: np.ndarray, sample_rate: int) -> bytes:
    pcm = pcm16_bytes(audio_f32)
    bio = io.BytesIO()
    with wave.open(bio, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(int(sample_rate))
        wf.writeframes(pcm)
    return bio.getvalue()


def encode_audio(audio_f32: np.ndarray, sample_rate: int, fmt: str = "wav") -> bytes:
    fmt = (fmt or "wav").strip().lower()
    if fmt not in SUPPORTED_FORMATS:
        raise ValueError(f"Unsupported response_format: {fmt!r}. Choose one of {SUPPORTED_FORMATS}.")
    if fmt == "pcm":
        return pcm16_bytes(audio_f32)
    if fmt == "wav":
        return wav_bytes(audio_f32, sample_rate)

    pcm = pcm16_bytes(audio_f32)
    if fmt == "mp3":
        cmd = [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "s16le",
            "-ar",
            str(int(sample_rate)),
            "-ac",
            "1",
            "-i",
            "pipe:0",
            "-f",
            "mp3",
            "-b:a",
            "128k",
            "pipe:1",
        ]
    else:  # opus
        cmd = [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "s16le",
            "-ar",
            str(int(sample_rate)),
            "-ac",
            "1",
            "-i",
            "pipe:0",
            "-c:a",
            "libopus",
            "-f",
            "ogg",
            "pipe:1",
        ]
    try:
        proc = subprocess.run(cmd, input=pcm, capture_output=True, check=True, **_NO_WINDOW)
        return proc.stdout
    except FileNotFoundError as exc:
        raise RuntimeError(f"FFmpeg is required to encode '{fmt}' audio.") from exc
    except subprocess.CalledProcessError as exc:
        err = exc.stderr.decode(errors="replace").strip()
        raise RuntimeError(f"FFmpeg failed encoding '{fmt}': {err}") from exc
