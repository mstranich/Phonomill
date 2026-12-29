"""OpenAI Realtime-compatible transcription WebSocket adapter."""

from __future__ import annotations

import base64
import binascii
import json
import re
import uuid
from time import perf_counter

import numpy as np
from starlette.concurrency import run_in_threadpool
from starlette.websockets import WebSocketDisconnect

from .streaming import FRAME, MAX_TURN, Turns
from .transcriptions import LANGUAGES, MODELS, RATE, WHISPER, RequestError, recognize

PATH = "/v1/realtime"
DEFAULT_RATE = 24000
SUPPORTED_RATES = (16000, 24000)
MAX_MESSAGE_BYTES = 2 * 1024 * 1024
MAX_BUFFER_SECONDS = 120
MAX_QUEUE = 64
CJK_LANGUAGES = {"zh", "ja"}
CLIENT_EVENTS = {
    "session.update",
    "input_audio_buffer.append",
    "input_audio_buffer.commit",
    "input_audio_buffer.clear",
}

MIN_SILENCE_MS = 150
MAX_SILENCE_MS = 5000

# Effective default parameters of phonomill.streaming.Turns.
EFFECTIVE_VAD = {
    "type": "server_vad",
    "threshold": 0.5,
    "prefix_padding_ms": 17 * FRAME * 1000 // RATE,  # 510 ms
    "silence_duration_ms": 33 * FRAME * 1000 // RATE,  # 990 ms
}


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:24]}"


def _error_event(
    message: str,
    *,
    code: str = "invalid_request_error",
    error_type: str = "invalid_request_error",
    param: str | None = None,
    event_id: str | None = None,
) -> dict:
    return {
        "type": "error",
        "event_id": _new_id("event"),
        "error": {
            "type": error_type,
            "code": code,
            "message": message,
            "param": param,
            "event_id": event_id,
        },
    }


def _join_texts(texts: list[str], language: str | None) -> str:
    return ("" if language in CJK_LANGUAGES else " ").join(t for t in texts if t)


class Resampler:
    """Stateful 24 kHz -> 16 kHz (2:3) linear resampler preserving phase across chunks."""

    def __init__(self, rate: int):
        self.rate = rate
        self._carry = np.empty(0, dtype=np.float32)
        self._pos = 0.0  # fractional sample index into _carry

    def reset(self) -> None:
        self._carry = np.empty(0, dtype=np.float32)
        self._pos = 0.0

    def process(self, samples: np.ndarray) -> np.ndarray:
        if len(samples) == 0:
            return np.empty(0, dtype=np.float32)
        if self.rate == RATE:
            return samples.astype(np.float32, copy=False)
        # rate == 24000 -> RATE == 16000, step = 1.5
        step = self.rate / RATE
        buf = np.concatenate((self._carry, samples.astype(np.float32, copy=False)))
        if len(buf) < 2:
            self._carry = buf
            return np.empty(0, dtype=np.float32)
        max_idx = len(buf) - 1
        positions = np.arange(self._pos, max_idx, step, dtype=np.float64)
        if len(positions) == 0:
            self._carry = buf
            return np.empty(0, dtype=np.float32)
        i0 = positions.astype(np.int64)
        frac = (positions - i0).astype(np.float32)
        out = buf[i0] * (1.0 - frac) + buf[i0 + 1] * frac
        next_pos = float(positions[-1]) + step
        drop = int(next_pos)
        self._pos = next_pos - drop
        self._carry = buf[drop:].copy()
        return out.astype(np.float32, copy=False)


class StableDeltaTracker:
    """Emit only text agreed upon by two consecutive partials, never going back."""

    def __init__(self, language: str | None = None):
        self.language = language
        self._prev_tokens: list[str] | None = None
        self._emitted_count = 0

    def reset(self, language: str | None = None) -> None:
        self.language = language
        self._prev_tokens = None
        self._emitted_count = 0

    def _tokenize(self, text: str) -> list[str]:
        if self.language in CJK_LANGUAGES:
            return list(text)
        return text.split()

    def _norm(self, token: str) -> str:
        if self.language in CJK_LANGUAGES:
            return token
        stripped = re.sub(r"^\W+|\W+$", "", token, flags=re.UNICODE).lower()
        return stripped or token.lower()

    def feed_partial(self, text: str) -> str:
        tokens = self._tokenize(text)
        if self._prev_tokens is None:
            self._prev_tokens = tokens
            return ""
        limit = min(len(self._prev_tokens), len(tokens))
        common = 0
        while common < limit and self._norm(self._prev_tokens[common]) == self._norm(tokens[common]):
            common += 1
        self._prev_tokens = tokens
        if common <= self._emitted_count:
            return ""
        new_tokens = tokens[self._emitted_count : common]
        sep = "" if self.language in CJK_LANGUAGES else " "
        prefix = sep if self._emitted_count > 0 else ""
        self._emitted_count = common
        return prefix + sep.join(new_tokens)


class RealtimeSession:
    """Per-connection state machine for WS /v1/realtime."""

    def __init__(self, ws, infer, reserve, get_settings):
        self.ws = ws
        self.infer = infer
        self.reserve = reserve
        self.get_settings = get_settings
        self.session_id = _new_id("sess")
        self.cfg, self._init_errors = self._initial_config()
        self.resampler = Resampler(self.cfg["rate"])
        self.turns = self._new_turns()
        self.manual_buffer: list[np.ndarray] = []
        self.manual_samples = 0
        self.previous_item_id: str | None = None
        self.active_vad_item_id: str | None = None
        self.vad_start_sample: int = 0
        self.vad_total_samples: int = 0
        self.processing = False
        self.last_partial_size = 0
        self.next_partial_at = 0.0
        self.tracker = StableDeltaTracker(self.cfg["language"])
        self.continuing = False
        self._reserved_ctx = None
        self._reserved_model: str | None = None

    def _initial_config(self) -> tuple[dict, list[dict]]:
        settings = self.get_settings()
        default_model = str(settings.get("model", "q4"))
        cfg = {
            "model_name": default_model,
            "model_id": MODELS.get(default_model, default_model),
            "language": None,
            "rate": DEFAULT_RATE,
            "turn_detection": dict(EFFECTIVE_VAD),
        }
        errors: list[dict] = []
        params = getattr(self.ws, "query_params", None) or {}
        q_model = params.get("model")
        if q_model:
            try:
                cfg["model_name"], cfg["model_id"] = self._resolve_model(q_model)
            except ValueError as exc:
                errors.append(_error_event(str(exc), param="model"))
        q_lang = params.get("language")
        if q_lang:
            if q_lang in LANGUAGES:
                cfg["language"] = q_lang
            else:
                errors.append(_error_event(f"Unsupported language: {q_lang!r}.", param="language"))
        return cfg, errors

    def _session_payload(self) -> dict:
        td = self.cfg["turn_detection"]
        return {
            "id": self.session_id,
            "object": "realtime.transcription_session",
            "type": "transcription",
            "audio": {
                "input": {
                    "format": {"type": "audio/pcm", "rate": self.cfg["rate"]},
                    "transcription": {
                        "model": self.cfg["model_name"],
                        "language": self.cfg["language"],
                    },
                    "turn_detection": dict(td) if td is not None else None,
                }
            },
        }

    def _new_turns(self) -> Turns:
        td = self.cfg.get("turn_detection")
        ms = int(td["silence_duration_ms"]) if isinstance(td, dict) and "silence_duration_ms" in td else 990
        return Turns(silence_ms=ms)

    def _infer_opts(self) -> dict:
        settings = self.get_settings()
        return {
            "model": self.cfg["model_id"],
            "language": self.cfg["language"],
            "mode": "verbatim",
            "timestamps": False,
            "gpu": bool(settings.get("gpu", False)),
            "half": bool(settings.get("half", True)),
            "decoderGpu": bool(settings.get("decoderGpu", False)),
        }

    async def _ensure_reserved(self) -> None:
        model_id = self.cfg["model_id"]
        if self._reserved_ctx is not None and self._reserved_model == model_id:
            return
        await self._release_reservation()
        ctx = self.reserve(self._infer_opts())
        await ctx.__aenter__()
        self._reserved_ctx = ctx
        self._reserved_model = model_id

    async def _release_reservation(self) -> None:
        if self._reserved_ctx is not None:
            ctx = self._reserved_ctx
            self._reserved_ctx = None
            self._reserved_model = None
            await ctx.__aexit__(None, None, None)

    def _has_buffered_audio(self) -> bool:
        return self.manual_samples > 0 or bool(self.turns.frames) or len(self.turns.carry) > 0

    def _resolve_model(self, name: str) -> tuple[str, str]:
        if name == WHISPER:
            configured = str(self.get_settings().get("model", "q4"))
            return WHISPER, MODELS.get(configured, configured)
        if name in MODELS:
            return name, MODELS[name]
        raise ValueError(f"Unsupported model: {name!r}. Choose whisper-1, nano, transcribe, q4 or large-q4.")

    async def _send(self, event: dict) -> None:
        await self.ws.send_json(event)

    async def _handle_session_update(self, msg: dict, event_id: str | None) -> None:
        session_obj = msg.get("session")
        if not isinstance(session_obj, dict):
            await self._send(
                _error_event(
                    "session.update requires a 'session' object.",
                    param="session",
                    event_id=event_id,
                )
            )
            return
        if "type" in session_obj and session_obj["type"] != "transcription":
            await self._send(
                _error_event(
                    "Only session.type='transcription' is supported.",
                    code="unsupported_session_type",
                    param="session.type",
                    event_id=event_id,
                )
            )
            return

        new_model_name = self.cfg["model_name"]
        new_model_id = self.cfg["model_id"]
        new_language = self.cfg["language"]
        new_rate = self.cfg["rate"]
        new_td = self.cfg["turn_detection"]

        audio = session_obj.get("audio")
        if audio is not None:
            if not isinstance(audio, dict):
                await self._send(
                    _error_event("session.audio must be an object.", param="session.audio", event_id=event_id)
                )
                return
            audio_input = audio.get("input")
            if audio_input is not None:
                if not isinstance(audio_input, dict):
                    await self._send(
                        _error_event(
                            "session.audio.input must be an object.",
                            param="session.audio.input",
                            event_id=event_id,
                        )
                    )
                    return

                if "format" in audio_input and audio_input["format"] is not None:
                    fmt = audio_input["format"]
                    if not isinstance(fmt, dict) or fmt.get("type") != "audio/pcm":
                        await self._send(
                            _error_event(
                                "Only format.type='audio/pcm' is supported.",
                                param="session.audio.input.format",
                                event_id=event_id,
                            )
                        )
                        return
                    rate = fmt.get("rate", DEFAULT_RATE)
                    if rate not in SUPPORTED_RATES:
                        await self._send(
                            _error_event(
                                "Only 24000 Hz or 16000 Hz PCM16 is supported.",
                                param="session.audio.input.format.rate",
                                event_id=event_id,
                            )
                        )
                        return
                    new_rate = int(rate)

                if "transcription" in audio_input and audio_input["transcription"] is not None:
                    tr = audio_input["transcription"]
                    if not isinstance(tr, dict):
                        await self._send(
                            _error_event(
                                "session.audio.input.transcription must be an object.",
                                param="session.audio.input.transcription",
                                event_id=event_id,
                            )
                        )
                        return
                    if "model" in tr and tr["model"] is not None:
                        if not isinstance(tr["model"], str):
                            await self._send(
                                _error_event(
                                    "transcription.model must be a string.",
                                    param="session.audio.input.transcription.model",
                                    event_id=event_id,
                                )
                            )
                            return
                        try:
                            new_model_name, new_model_id = self._resolve_model(tr["model"])
                        except ValueError as exc:
                            await self._send(
                                _error_event(
                                    str(exc),
                                    param="session.audio.input.transcription.model",
                                    event_id=event_id,
                                )
                            )
                            return
                    if "language" in tr:
                        lang = tr["language"]
                        if lang is not None and lang not in LANGUAGES:
                            await self._send(
                                _error_event(
                                    f"Unsupported language: {lang!r}.",
                                    param="session.audio.input.transcription.language",
                                    event_id=event_id,
                                )
                            )
                            return
                        new_language = lang
                    # prompt is accepted and ignored by design.

                if "turn_detection" in audio_input:
                    td = audio_input["turn_detection"]
                    if td is None:
                        new_td = None
                    elif isinstance(td, dict):
                        td_type = td.get("type")
                        if td_type != "server_vad":
                            await self._send(
                                _error_event(
                                    f"Unsupported turn_detection type: {td_type!r}. "
                                    "Only 'server_vad' or null is supported.",
                                    param="session.audio.input.turn_detection.type",
                                    event_id=event_id,
                                )
                            )
                            return
                        base_td = dict(self.cfg["turn_detection"] or EFFECTIVE_VAD)
                        if "silence_duration_ms" in td and td["silence_duration_ms"] is not None:
                            s_ms = td["silence_duration_ms"]
                            if (
                                isinstance(s_ms, bool)
                                or not isinstance(s_ms, (int, float))
                                or not MIN_SILENCE_MS <= float(s_ms) <= MAX_SILENCE_MS
                            ):
                                await self._send(
                                    _error_event(
                                        f"silence_duration_ms must be between {MIN_SILENCE_MS} and {MAX_SILENCE_MS}.",
                                        param="session.audio.input.turn_detection.silence_duration_ms",
                                        event_id=event_id,
                                    )
                                )
                                return
                            eff_ms = max(5, round(float(s_ms) * RATE / (1000 * FRAME))) * FRAME * 1000 // RATE
                            base_td["silence_duration_ms"] = eff_ms
                        new_td = base_td
                    else:
                        await self._send(
                            _error_event(
                                "turn_detection must be an object or null.",
                                param="session.audio.input.turn_detection",
                                event_id=event_id,
                            )
                        )
                        return

        model_changed = new_model_id != self.cfg["model_id"]
        rate_changed = new_rate != self.cfg["rate"]
        if (model_changed or rate_changed) and (self._has_buffered_audio() or self.processing):
            await self._send(
                _error_event(
                    "Model and audio format cannot change while audio is buffered or processing.",
                    code="invalid_state",
                    event_id=event_id,
                )
            )
            return

        self.cfg["model_name"] = new_model_name
        self.cfg["model_id"] = new_model_id
        self.cfg["language"] = new_language
        if rate_changed:
            self.cfg["rate"] = new_rate
            self.resampler = Resampler(new_rate)
        self.cfg["turn_detection"] = new_td
        if new_td is not None:
            self.turns.set_silence_ms(new_td["silence_duration_ms"])

        await self._send(
            {
                "type": "session.updated",
                "event_id": _new_id("event"),
                "session": self._session_payload(),
            }
        )

    def _decode_audio(self, b64_audio: object) -> np.ndarray:
        if not isinstance(b64_audio, str) or not b64_audio:
            raise ValueError("audio must be a non-empty base64 string.")
        try:
            raw = base64.b64decode(b64_audio, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("Invalid base64 audio payload.") from exc
        if len(raw) == 0 or len(raw) % 2 != 0:
            raise ValueError("PCM16 audio byte length must be a positive even number.")
        samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
        return self.resampler.process(samples)

    async def _run_turn(self, item_id: str, audio: np.ndarray, *, forced: bool = False) -> None:
        self.processing = True
        language = self.cfg["language"]
        opts = self._infer_opts()
        duration = float(len(audio)) / RATE
        try:
            await self._ensure_reserved()
            texts: list[str] = []

            async def run(block: np.ndarray):
                return await run_in_threadpool(self.infer, opts, block, None)

            async for _pos, _end, result in recognize(0, audio, run, strict=False):
                language = language or result.get("language")
                texts.append(result["text"])
            transcript = _join_texts(texts, language)
            if self.continuing and transcript[:1].isupper() and transcript[1:2].islower():
                transcript = transcript[:1].lower() + transcript[1:]
            self.continuing = forced and not re.search(r"[.!?。！？]$", transcript)
            await self._send(
                {
                    "type": "conversation.item.input_audio_transcription.completed",
                    "event_id": _new_id("event"),
                    "item_id": item_id,
                    "content_index": 0,
                    "transcript": transcript,
                    "usage": {"type": "duration", "seconds": round(duration, 4)},
                }
            )
        except (RequestError, ValueError, RuntimeError, OSError) as exc:
            await self._send(
                {
                    "type": "conversation.item.input_audio_transcription.failed",
                    "event_id": _new_id("event"),
                    "item_id": item_id,
                    "content_index": 0,
                    "error": {
                        "type": "server_error",
                        "code": "transcription_failed",
                        "message": str(exc),
                        "param": None,
                    },
                }
            )
        finally:
            self.processing = False

    async def _run_partial(self, item_id: str, audio: np.ndarray) -> None:
        opts = self._infer_opts()
        started = perf_counter()
        try:
            await self._ensure_reserved()
            texts: list[str] = []
            language = self.cfg["language"]

            async def run(block: np.ndarray):
                return await run_in_threadpool(self.infer, opts, block, None)

            async for _pos, _end, result in recognize(0, audio, run, strict=False):
                language = language or result.get("language")
                texts.append(result["text"])
            text = _join_texts(texts, language)
            delta = self.tracker.feed_partial(text)
            if delta:
                await self._send(
                    {
                        "type": "conversation.item.input_audio_transcription.delta",
                        "event_id": _new_id("event"),
                        "item_id": item_id,
                        "content_index": 0,
                        "delta": delta,
                    }
                )
        except (RequestError, ValueError, RuntimeError, OSError):
            pass
        finally:
            elapsed = perf_counter() - started
            self.last_partial_size = len(audio)
            self.next_partial_at = perf_counter() + elapsed * 2 / 3

    async def _commit_item(self, item_id: str, audio: np.ndarray, *, forced: bool = False) -> None:
        await self._send(
            {
                "type": "input_audio_buffer.committed",
                "event_id": _new_id("event"),
                "previous_item_id": self.previous_item_id,
                "item_id": item_id,
            }
        )
        self.previous_item_id = item_id
        await self._run_turn(item_id, audio, forced=forced)

    async def _handle_append(self, msg: dict, event_id: str | None) -> None:
        try:
            resampled = self._decode_audio(msg.get("audio"))
        except ValueError as exc:
            await self._send(_error_event(str(exc), param="audio", event_id=event_id))
            return
        if len(resampled) == 0:
            return

        if self.cfg["turn_detection"] is None:
            if self.manual_samples + len(resampled) > MAX_BUFFER_SECONDS * RATE:
                await self._send(
                    _error_event(
                        f"Audio buffer exceeds {MAX_BUFFER_SECONDS} seconds.",
                        code="buffer_overflow",
                        event_id=event_id,
                    )
                )
                return
            self.manual_buffer.append(resampled)
            self.manual_samples += len(resampled)
            return

        # server_vad mode
        if len(self.turns.frames) * FRAME + len(resampled) > MAX_TURN + MAX_BUFFER_SECONDS * RATE:
            await self._send(
                _error_event(
                    "Audio buffer limit exceeded.",
                    code="buffer_overflow",
                    event_id=event_id,
                )
            )
            return

        was_in_speech = bool(self.turns.frames)
        for offset, block, forced in self.turns.feed(resampled):
            item_id = self.active_vad_item_id or _new_id("item")
            if not was_in_speech:
                self.vad_start_sample = offset
                await self._send(
                    {
                        "type": "input_audio_buffer.speech_started",
                        "event_id": _new_id("event"),
                        "audio_start_ms": offset * 1000 // RATE,
                        "item_id": item_id,
                    }
                )
            end_ms = (offset + len(block)) * 1000 // RATE
            await self._send(
                {
                    "type": "input_audio_buffer.speech_stopped",
                    "event_id": _new_id("event"),
                    "audio_end_ms": end_ms,
                    "item_id": item_id,
                }
            )
            self.active_vad_item_id = None
            self.last_partial_size = 0
            self.next_partial_at = 0.0
            self.tracker.reset(self.cfg["language"])
            await self._commit_item(item_id, block, forced=forced)
            was_in_speech = False

        if self.turns.frames and not self.active_vad_item_id:
            self.active_vad_item_id = _new_id("item")
            self.vad_start_sample = max(0, self.turns.total - len(self.turns.frames) * FRAME)
            self.tracker.reset(self.cfg["language"])
            await self._send(
                {
                    "type": "input_audio_buffer.speech_started",
                    "event_id": _new_id("event"),
                    "audio_start_ms": self.vad_start_sample * 1000 // RATE,
                    "item_id": self.active_vad_item_id,
                }
            )

        if (
            self.active_vad_item_id
            and self.turns.voiced >= 9
            and len(self.turns.frames) * FRAME - self.last_partial_size >= 4800
            and perf_counter() >= self.next_partial_at
        ):
            _offset, block = self.turns.current()
            await self._run_partial(self.active_vad_item_id, block)

    async def _handle_commit(self, event_id: str | None) -> None:
        if self.cfg["turn_detection"] is None:
            if self.manual_samples == 0:
                await self._send(
                    _error_event(
                        "Cannot commit an empty audio buffer.",
                        code="input_audio_buffer_commit_empty",
                        event_id=event_id,
                    )
                )
                return
            audio = np.concatenate(self.manual_buffer)
            self.manual_buffer.clear()
            self.manual_samples = 0
            self.resampler.reset()
            item_id = _new_id("item")
            await self._commit_item(item_id, audio, forced=False)
            return

        # In server_vad mode, commit flushes any active speech buffer.
        tail = self.turns.flush()
        if tail is None:
            await self._send(
                _error_event(
                    "Cannot commit an empty audio buffer.",
                    code="input_audio_buffer_commit_empty",
                    event_id=event_id,
                )
            )
            return
        offset, audio = tail
        item_id = self.active_vad_item_id or _new_id("item")
        self.turns = self._new_turns()
        self.active_vad_item_id = None
        self.last_partial_size = 0
        self.next_partial_at = 0.0
        self.tracker.reset(self.cfg["language"])
        await self._send(
            {
                "type": "input_audio_buffer.speech_stopped",
                "event_id": _new_id("event"),
                "audio_end_ms": (offset + len(audio)) * 1000 // RATE,
                "item_id": item_id,
            }
        )
        await self._commit_item(item_id, audio, forced=False)

    async def _handle_clear(self) -> None:
        self.manual_buffer.clear()
        self.manual_samples = 0
        self.resampler.reset()
        self.turns = self._new_turns()
        self.active_vad_item_id = None
        self.last_partial_size = 0
        self.next_partial_at = 0.0
        self.tracker.reset(self.cfg["language"])
        await self._send({"type": "input_audio_buffer.cleared", "event_id": _new_id("event")})

    async def run(self) -> None:
        await self.ws.accept()
        await self._send(
            {
                "type": "session.created",
                "event_id": _new_id("event"),
                "session": self._session_payload(),
            }
        )
        for err in self._init_errors:
            await self._send(err)
        try:
            while True:
                raw_msg = await self.ws.receive()
                if raw_msg["type"] == "websocket.disconnect":
                    return
                text = raw_msg.get("text")
                if text is None:
                    await self._send(_error_event("Expected JSON text message."))
                    continue
                if len(text.encode("utf-8")) > MAX_MESSAGE_BYTES:
                    await self._send(
                        _error_event(
                            f"Message exceeds {MAX_MESSAGE_BYTES} bytes.",
                            code="message_too_large",
                        )
                    )
                    continue
                try:
                    msg = json.loads(text)
                except json.JSONDecodeError:
                    await self._send(_error_event("Invalid JSON payload."))
                    continue
                if not isinstance(msg, dict):
                    await self._send(_error_event("Expected a JSON object."))
                    continue
                event_id = msg.get("event_id") if isinstance(msg.get("event_id"), str) else None
                msg_type = msg.get("type")
                if msg_type not in CLIENT_EVENTS:
                    await self._send(
                        _error_event(
                            f"Unsupported event type: {msg_type!r}.",
                            code="unknown_event_type",
                            event_id=event_id,
                        )
                    )
                    continue
                if msg_type == "session.update":
                    await self._handle_session_update(msg, event_id)
                elif msg_type == "input_audio_buffer.append":
                    await self._handle_append(msg, event_id)
                elif msg_type == "input_audio_buffer.commit":
                    await self._handle_commit(event_id)
                elif msg_type == "input_audio_buffer.clear":
                    await self._handle_clear()
        except WebSocketDisconnect:
            return
        finally:
            await self._release_reservation()


async def session(ws, infer, reserve, get_settings) -> None:
    handler = RealtimeSession(ws, infer, reserve, get_settings)
    await handler.run()
