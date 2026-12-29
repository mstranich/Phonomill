"""OpenAI-compatible HTTP TTS and realtime WebSocket TTS adapters (ElevenLabs & Deepgram)."""

from __future__ import annotations

import asyncio
import base64
import json
import math
import uuid
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, Response, StreamingResponse
from starlette.concurrency import run_in_threadpool

from . import catalog
from .tts import (
    MEDIA_TYPES,
    SUPPORTED_FORMATS,
    ClauseBuffer,
    detect_clause_language,
    encode_audio,
    pcm16_bytes,
    resolve_model_and_voice,
    split_text_clauses,
)
from .tts_runtime import TtsRuntime

SPEECH_PATH = "/v1/audio/speech"
VOICES_PATH = "/v1/audio/voices"
MODELS_PATH = "/v1/models"
ELEVENLABS_WS_PATH = "/v1/text-to-speech/{voice_id}/stream-input"
DEEPGRAM_WS_PATH = "/v1/speak"
MAX_TTS_INPUT_CHARS = 4096
MAX_WS_PENDING_CHARS = 100_000

PUBLIC_TTS_POST_PATHS = frozenset({SPEECH_PATH})


def _openai_error(message: str, status: int = 400, param: str | None = None) -> JSONResponse:
    return JSONResponse(
        {"error": {"message": message, "type": "invalid_request_error", "param": param, "code": None}},
        status_code=status,
    )


_OPENAI_VOICE_ALIASES = frozenset({
    "alloy", "ash", "ballad", "coral", "echo", "fable",
    "marin", "nova", "onyx", "sage", "shimmer", "verse",
})


def _parse_speed(raw: Any, default: float = 1.0, *, model: str = "supertonic-3") -> float:
    lo, hi = catalog.TTS_META.get(model, {}).get("speedRange", [0.5, 2.0])
    lo, hi = float(lo), float(hi)
    if raw is None or raw == "":
        return max(lo, min(hi, float(default)))
    if isinstance(raw, bool):
        raise ValueError(f"'speed' for model {model!r} must be between {lo} and {hi}.")
    try:
        val = float(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"'speed' for model {model!r} must be between {lo} and {hi}.") from exc
    if not math.isfinite(val) or not lo <= val <= hi:
        raise ValueError(f"'speed' for model {model!r} must be between {lo} and {hi}.")
    return val


def _validate_language_for_model(model: str, raw_lang: Any, default_lang: str = "es") -> str:
    valid = list(catalog.TTS_META.get(model, {}).get("languages", ("en", "es")))
    valid_set = {x.lower() for x in valid} | {"auto"}
    if raw_lang is None or (isinstance(raw_lang, str) and not raw_lang.strip()):
        cand = str(default_lang or "es").strip().lower()
        return cand if cand in valid_set else valid[0]
    if not isinstance(raw_lang, str):
        raise ValueError(
            f"Unsupported language {raw_lang!r} for model {model!r}. "
            f"Valid languages: {', '.join(valid)}, auto."
        )
    cand = raw_lang.strip().lower()
    if cand not in valid_set:
        raise ValueError(
            f"Unsupported language {raw_lang!r} for model {model!r}. "
            f"Valid languages: {', '.join(valid)}, auto."
        )
    return cand


def _validate_voice_for_model(
    model: str,
    voice: str,
    raw_voice: str | None,
    tts_runtime: TtsRuntime,
) -> str:
    if voice == "_tmp_session":
        return voice
    known_voices: list[str] = []
    known_set: set[str] = set()
    for v in tts_runtime.list_voices():
        if v.get("model") == model:
            vid = str(v.get("id") or v.get("name") or "")
            if vid:
                known_voices.append(vid)
                known_set.add(vid.lower())
            if v.get("name"):
                known_set.add(str(v["name"]).lower())
    raw_clean = str(raw_voice or "").strip().lower()
    is_alias_or_default = not raw_clean or raw_clean in _OPENAI_VOICE_ALIASES
    if known_set and voice.lower() not in known_set:
        if is_alias_or_default and known_voices:
            return known_voices[0]
        raise ValueError(f"Unknown voice {voice!r} for model {model!r}.")
    return voice


async def handle_openai_speech(body: dict[str, Any], tts_runtime: TtsRuntime, request: Any = None) -> Response:
    if not isinstance(body, dict):
        return _openai_error("Request body must be a JSON object.")
    text = body.get("input")
    if not isinstance(text, str) or not text.strip():
        return _openai_error("'input' must be a non-empty string.", param="input")
    if len(text) > MAX_TTS_INPUT_CHARS:
        return _openai_error(
            f"'input' exceeds maximum length of {MAX_TTS_INPUT_CHARS} characters.",
            status=400,
            param="input",
        )
    if not split_text_clauses(text):
        return _openai_error(
            "'input' contains no pronounceable text.",
            status=400,
            param="input",
        )

    saved = tts_runtime.settings.get()
    try:
        model, voice = resolve_model_and_voice(
            body.get("model"),
            body.get("voice"),
            default_model=str(saved.get("ttsModel", "supertonic-3")),
            default_voice=str(saved.get("ttsVoice", "F1")),
        )
    except ValueError as exc:
        return _openai_error(str(exc), param="model")

    try:
        voice = _validate_voice_for_model(model, voice, body.get("voice"), tts_runtime)
    except ValueError as exc:
        return _openai_error(str(exc), status=400, param="voice")

    fmt = str(body.get("response_format") or "mp3").strip().lower()
    if fmt not in SUPPORTED_FORMATS:
        return _openai_error(
            f"Unsupported response_format: {fmt!r}. Choose one of {SUPPORTED_FORMATS}.",
            param="response_format",
        )
    try:
        speed = _parse_speed(body.get("speed"), float(saved.get("ttsSpeed", 1.0)), model=model)
    except ValueError as exc:
        return _openai_error(str(exc), status=400, param="speed")
    try:
        language = _validate_language_for_model(model, body.get("language"), str(saved.get("ttsLanguage", "es")))
    except ValueError as exc:
        return _openai_error(str(exc), status=400, param="language")
    stream_format = str(body.get("stream_format") or "audio").strip().lower()
    if stream_format not in ("audio", "sse"):
        return _openai_error("stream_format must be 'audio' or 'sse'.", param="stream_format")

    if fmt == "pcm" and stream_format == "audio":
        req_id = uuid.uuid4().hex
        sr_hint = int(catalog.TTS_META.get(model, {}).get("sampleRate", 24000))
        queue: asyncio.Queue[bytes | None | Exception] = asyncio.Queue()
        loop = asyncio.get_running_loop()

        def _on_chunk(arr, _sr):
            raw = pcm16_bytes(arr)
            if raw:
                loop.call_soon_threadsafe(queue.put_nowait, raw)

        async def _producer():
            try:
                await run_in_threadpool(
                    tts_runtime.synthesize_stream,
                    text,
                    model=model,
                    voice=voice,
                    language=language,
                    speed=float(speed),
                    req_id=req_id,
                    on_chunk=_on_chunk,
                )
            except Exception as exc:  # noqa: BLE001
                await queue.put(exc)
            finally:
                await queue.put(None)

        task = asyncio.create_task(_producer())

        async def _iter_pcm():
            try:
                while True:
                    item = await queue.get()
                    if item is None:
                        break
                    if isinstance(item, Exception):
                        raise item
                    yield item
            finally:
                if not task.done():
                    tts_runtime.cancel(req_id)
                    task.cancel()

        return StreamingResponse(
            _iter_pcm(),
            media_type=f"audio/pcm; rate={sr_hint}; channels=1",
            headers={
                "X-Audio-Sample-Rate": str(sr_hint),
                "X-Audio-Channels": "1",
                "X-Audio-Format": "s16le",
            },
        )

    if stream_format == "sse":
        req_id = uuid.uuid4().hex
        queue_sse: asyncio.Queue[dict | None | Exception] = asyncio.Queue()
        loop = asyncio.get_running_loop()

        def _on_sse_chunk(arr, sr):
            encoded = encode_audio(arr, sr, fmt)
            if encoded:
                evt = {
                    "type": "speech.audio.delta",
                    "audio": base64.b64encode(encoded).decode("ascii"),
                }
                loop.call_soon_threadsafe(queue_sse.put_nowait, evt)

        async def _sse_producer():
            try:
                _audio, _sr, metrics = await run_in_threadpool(
                    tts_runtime.synthesize_stream,
                    text,
                    model=model,
                    voice=voice,
                    language=language,
                    speed=float(speed),
                    req_id=req_id,
                    on_chunk=_on_sse_chunk,
                )
                await queue_sse.put({"type": "speech.audio.done", "usage": metrics})
            except Exception as exc:  # noqa: BLE001
                await queue_sse.put(exc)
            finally:
                await queue_sse.put(None)

        task = asyncio.create_task(_sse_producer())

        async def _iter_sse():
            try:
                while True:
                    item = await queue_sse.get()
                    if item is None:
                        break
                    if isinstance(item, Exception):
                        err_evt = {"type": "speech.audio.error", "error": {"message": str(item)}}
                        yield f"data: {json.dumps(err_evt)}\n\n"
                        break
                    yield f"data: {json.dumps(item)}\n\n"
            finally:
                if not task.done():
                    tts_runtime.cancel(req_id)
                    task.cancel()

        return StreamingResponse(_iter_sse(), media_type="text/event-stream")

    req_id = uuid.uuid4().hex
    synth_task = asyncio.create_task(
        run_in_threadpool(
            tts_runtime.synthesize_stream,
            text,
            model=model,
            voice=voice,
            language=language,
            speed=float(speed),
            req_id=req_id,
        )
    )

    async def _watch_disconnect():
        if request is None:
            return
        while not synth_task.done():
            if await request.is_disconnected():
                tts_runtime.cancel(req_id)
                return
            await asyncio.sleep(0.02)

    watch_task = asyncio.create_task(_watch_disconnect()) if request is not None else None
    try:
        audio, sr, metrics = await synth_task
        encoded = await run_in_threadpool(encode_audio, audio, sr, fmt)
    except asyncio.CancelledError:
        tts_runtime.cancel(req_id)
        raise
    except (ValueError, FileNotFoundError) as exc:
        return _openai_error(str(exc), status=400)
    except Exception as exc:  # noqa: BLE001
        return _openai_error(str(exc), status=500)
    finally:
        if watch_task is not None and not watch_task.done():
            watch_task.cancel()

    return Response(
        content=encoded,
        media_type=MEDIA_TYPES[fmt],
        headers={"X-Phonomill-Metrics": json.dumps(metrics)},
    )


def handle_list_models() -> JSONResponse:
    inv = catalog.inventory()
    data: list[dict[str, Any]] = []
    for alias in ("whisper-1", "tts-1", "tts-1-hd", "gpt-4o-mini-tts"):
        data.append({"id": alias, "object": "model", "owned_by": "phonomill"})
    for key in (*catalog.SPEECH, *catalog.TTS_MODELS):
        entry = inv.get(key, {})
        installed = bool(entry.get("size")) and entry.get("have") == entry.get("size")
        data.append(
            {
                "id": key,
                "object": "model",
                "owned_by": "phonomill",
                "installed": installed,
                "kind": "tts" if key in catalog.TTS_MODELS else "stt",
            }
        )
    return JSONResponse({"object": "list", "data": data})


async def _safe_close(ws: WebSocket, code: int = 1000) -> None:
    try:
        await ws.close(code=code)
    except Exception:  # noqa: BLE001
        pass


async def handle_elevenlabs_ws(ws: WebSocket, voice_id: str, tts_runtime: TtsRuntime) -> None:
    """ElevenLabs stream-input compatible WebSocket: JSON text in -> base64 PCM16 JSON out."""
    await ws.accept()
    saved = tts_runtime.settings.get()
    q_model = ws.query_params.get("model_id")
    raw_q_lang = ws.query_params.get("language_code")
    try:
        model, voice = resolve_model_and_voice(
            q_model,
            voice_id,
            default_model=str(saved.get("ttsModel", "supertonic-3")),
            default_voice=str(saved.get("ttsVoice", "F1")),
        )
        q_speed = _parse_speed(ws.query_params.get("speed"), float(saved.get("ttsSpeed", 1.0)), model=model)
        q_lang = _validate_language_for_model(model, raw_q_lang, str(saved.get("ttsLanguage", "es")))
        voice = _validate_voice_for_model(model, voice, voice_id, tts_runtime)
    except ValueError as exc:
        await ws.send_json({"error": str(exc), "isFinal": True})
        await _safe_close(ws, code=1008)
        return

    sr_default = int(catalog.TTS_META.get(model, {}).get("sampleRate", 24000))
    epoch = 0
    utterance_seq = 0
    queued_chars = 0
    active_req_ids: set[str] = set()
    work_q: asyncio.Queue[tuple[int, str, Any]] = asyncio.Queue()
    send_lock = asyncio.Lock()
    buf = ClauseBuffer()
    buf_lang = q_lang
    loop = asyncio.get_running_loop()

    def _cancel_own() -> None:
        nonlocal queued_chars
        queued_chars = 0
        while not work_q.empty():
            try:
                work_q.get_nowait()
            except asyncio.QueueEmpty:
                break
        for rid in list(active_req_ids):
            tts_runtime.cancel(rid)

    async def _synth_loop() -> None:
        nonlocal queued_chars
        while True:
            item_epoch, kind, payload = await work_q.get()
            if kind == "stop":
                return
            if item_epoch != epoch:
                continue
            if kind == "eof":
                async with send_lock:
                    await ws.send_json({"audio": "", "isFinal": True})
                return
            if kind == "clause":
                uid, clause, lang_override = payload
                queued_chars = max(0, queued_chars - len(clause))
                eff_lang = (
                    detect_clause_language(clause, fallback=q_lang)
                    if lang_override == "auto"
                    else lang_override
                )
                rid = uuid.uuid4().hex
                active_req_ids.add(rid)
                chunk_q: asyncio.Queue[tuple[Any, int] | None | Exception] = asyncio.Queue()

                def _on_chunk(arr, chunk_sr) -> None:
                    if item_epoch == epoch:
                        loop.call_soon_threadsafe(chunk_q.put_nowait, (arr, int(chunk_sr)))

                async def _producer() -> None:
                    try:
                        await run_in_threadpool(
                            tts_runtime.synthesize_stream,
                            clause,
                            model=model,
                            voice=voice,
                            language=eff_lang,
                            speed=q_speed,
                            req_id=rid,
                            priority=0,
                            on_chunk=_on_chunk,
                        )
                    except Exception as exc:  # noqa: BLE001
                        await chunk_q.put(exc)
                    finally:
                        await chunk_q.put(None)

                prod = asyncio.create_task(_producer())
                try:
                    pending: tuple[Any, int] | None = None
                    while True:
                        item = await chunk_q.get()
                        if item is None:
                            if pending is not None and item_epoch == epoch:
                                arr, sr = pending
                                pcm = pcm16_bytes(arr)
                                if pcm:
                                    samples = int(len(pcm) // 2)
                                    async with send_lock:
                                        await ws.send_json({
                                            "audio": base64.b64encode(pcm).decode("ascii"),
                                            "isFinal": False,
                                            "sampleRate": sr or sr_default,
                                            "utteranceId": uid,
                                            "text": clause,
                                            "language": eff_lang,
                                            "samples": samples,
                                            "durationMs": round(samples * 1000.0 / (sr or sr_default), 1),
                                            "utteranceFinal": True,
                                        })
                            break
                        if isinstance(item, Exception):
                            if item_epoch == epoch:
                                async with send_lock:
                                    await ws.send_json({"error": str(item), "isFinal": False})
                            break
                        if pending is not None and item_epoch == epoch:
                            arr, sr = pending
                            pcm = pcm16_bytes(arr)
                            if pcm:
                                samples = int(len(pcm) // 2)
                                async with send_lock:
                                    await ws.send_json({
                                        "audio": base64.b64encode(pcm).decode("ascii"),
                                        "isFinal": False,
                                        "sampleRate": sr or sr_default,
                                        "utteranceId": uid,
                                        "text": clause,
                                        "language": eff_lang,
                                        "samples": samples,
                                        "durationMs": round(samples * 1000.0 / (sr or sr_default), 1),
                                        "utteranceFinal": False,
                                    })
                        pending = item
                finally:
                    if not prod.done():
                        tts_runtime.cancel(rid)
                    await prod
                    active_req_ids.discard(rid)

    synth_task = asyncio.create_task(_synth_loop())
    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                async with send_lock:
                    await ws.send_json({"error": "Invalid JSON payload.", "isFinal": False})
                continue
            if not isinstance(msg, dict):
                async with send_lock:
                    await ws.send_json({"error": "Expected a JSON object.", "isFinal": False})
                continue
            if msg.get("cancel"):
                epoch += 1
                buf.clear()
                _cancel_own()
                async with send_lock:
                    await ws.send_json({"audio": "", "isFinal": False, "cancelled": True})
                continue

            msg_lang = msg.get("language_code") or msg.get("language")
            if msg_lang is not None and str(msg_lang).strip():
                try:
                    next_lang = _validate_language_for_model(model, msg_lang, buf_lang)
                except ValueError as exc:
                    async with send_lock:
                        await ws.send_json({"error": str(exc), "isFinal": False})
                    continue
                if next_lang != buf_lang:
                    for cl in buf.flush():
                        await work_q.put((epoch, "clause", (utterance_seq, cl, buf_lang)))
                        utterance_seq += 1
                    buf_lang = next_lang

            text = msg.get("text", "")
            if isinstance(text, str) and (
                buf.buffered_chars + queued_chars + len(text) > MAX_WS_PENDING_CHARS
            ):
                async with send_lock:
                    await ws.send_json({
                        "error": f"Pending input exceeds limit of {MAX_WS_PENDING_CHARS} characters.",
                        "isFinal": False,
                    })
                continue
            flush = bool(msg.get("flush")) or text == ""
            clauses = buf.push(text) if isinstance(text, str) and text else []
            if flush:
                clauses.extend(buf.flush())

            for cl in clauses:
                queued_chars += len(cl)
                await work_q.put((epoch, "clause", (utterance_seq, cl, buf_lang)))
                utterance_seq += 1

            if text == "":
                await work_q.put((epoch, "eof", None))
                await synth_task
                await _safe_close(ws, code=1000)
                break
    except WebSocketDisconnect:
        epoch += 1
        _cancel_own()
    except Exception as exc:  # noqa: BLE001
        epoch += 1
        _cancel_own()
        try:
            async with send_lock:
                await ws.send_json({"error": str(exc), "isFinal": True})
        except Exception:  # noqa: BLE001
            pass
        await _safe_close(ws, code=1011)
    finally:
        if not synth_task.done():
            epoch += 1
            _cancel_own()
            await work_q.put((epoch, "stop", None))
            synth_task.cancel()
            try:
                await synth_task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass


async def handle_deepgram_ws(ws: WebSocket, tts_runtime: TtsRuntime) -> None:
    """Deepgram Aura compatible WebSocket: Speak/Flush/Clear/Close -> raw binary PCM16 frames."""
    await ws.accept()
    saved = tts_runtime.settings.get()
    q_model = ws.query_params.get("model")
    q_voice = ws.query_params.get("voice")
    raw_q_lang = ws.query_params.get("language")
    emit_events = str(ws.query_params.get("events", "true")).lower() not in ("0", "false", "no")
    try:
        model, voice = resolve_model_and_voice(
            q_model,
            q_voice,
            default_model=str(saved.get("ttsModel", "supertonic-3")),
            default_voice=str(saved.get("ttsVoice", "F1")),
        )
        q_speed = _parse_speed(ws.query_params.get("speed"), float(saved.get("ttsSpeed", 1.0)), model=model)
        q_lang = _validate_language_for_model(model, raw_q_lang, str(saved.get("ttsLanguage", "es")))
        voice = _validate_voice_for_model(model, voice, q_voice, tts_runtime)
    except ValueError as exc:
        await ws.send_json({"type": "Error", "description": str(exc)})
        await _safe_close(ws, code=1008)
        return

    sr = int(catalog.TTS_META.get(model, {}).get("sampleRate", 24000))
    session_id = uuid.uuid4().hex
    await ws.send_json({
        "type": "Metadata",
        "request_id": session_id,
        "model_name": model,
        "voice": voice,
        "sample_rate": sr,
        "encoding": "linear16",
        "channels": 1,
    })

    epoch = 0
    utterance_seq = 0
    queued_chars = 0
    active_req_ids: set[str] = set()
    work_q: asyncio.Queue[tuple[int, str, Any]] = asyncio.Queue()
    send_lock = asyncio.Lock()
    buf = ClauseBuffer()
    buf_lang = q_lang
    loop = asyncio.get_running_loop()

    def _cancel_own() -> None:
        nonlocal queued_chars
        queued_chars = 0
        while not work_q.empty():
            try:
                work_q.get_nowait()
            except asyncio.QueueEmpty:
                break
        for rid in list(active_req_ids):
            tts_runtime.cancel(rid)

    async def _synth_loop() -> None:
        nonlocal queued_chars
        while True:
            item_epoch, kind, payload = await work_q.get()
            if kind == "stop":
                return
            if item_epoch != epoch:
                continue
            if kind == "flush_ack":
                async with send_lock:
                    await ws.send_json({"type": "Flushed"})
                continue
            if kind == "close_ack":
                async with send_lock:
                    await ws.send_json({"type": "Flushed"})
                return
            if kind == "clause":
                uid, clause, lang_override = payload
                queued_chars = max(0, queued_chars - len(clause))
                eff_lang = (
                    detect_clause_language(clause, fallback=q_lang)
                    if lang_override == "auto"
                    else lang_override
                )
                rid = uuid.uuid4().hex
                active_req_ids.add(rid)
                chunk_q: asyncio.Queue[tuple[Any, int] | None | Exception] = asyncio.Queue()

                def _on_chunk(arr, chunk_sr) -> None:
                    if item_epoch == epoch:
                        loop.call_soon_threadsafe(chunk_q.put_nowait, (arr, int(chunk_sr)))

                async def _producer() -> None:
                    try:
                        await run_in_threadpool(
                            tts_runtime.synthesize_stream,
                            clause,
                            model=model,
                            voice=voice,
                            language=eff_lang,
                            speed=q_speed,
                            req_id=rid,
                            priority=0,
                            on_chunk=_on_chunk,
                        )
                    except Exception as exc:  # noqa: BLE001
                        await chunk_q.put(exc)
                    finally:
                        await chunk_q.put(None)

                prod = asyncio.create_task(_producer())
                sent_any = False
                total_samples = 0
                total_bytes = 0
                eff_sr = sr
                try:
                    while True:
                        item = await chunk_q.get()
                        if item is None:
                            break
                        if isinstance(item, Exception):
                            if item_epoch == epoch:
                                async with send_lock:
                                    await ws.send_json({"type": "Warning", "description": str(item)})
                            break
                        if item_epoch != epoch:
                            continue
                        arr, chunk_sr = item
                        eff_sr = chunk_sr or sr
                        pcm = pcm16_bytes(arr)
                        if not pcm:
                            continue
                        if not sent_any and emit_events:
                            async with send_lock:
                                await ws.send_json({
                                    "type": "Utterance",
                                    "utterance_id": uid,
                                    "text": clause,
                                    "language": eff_lang,
                                    "sample_rate": eff_sr,
                                })
                        sent_any = True
                        total_bytes += len(pcm)
                        total_samples += len(pcm) // 2
                        async with send_lock:
                            await ws.send_bytes(pcm)
                    if sent_any and emit_events and item_epoch == epoch:
                        async with send_lock:
                            await ws.send_json({
                                "type": "UtteranceEnd",
                                "utterance_id": uid,
                                "text": clause,
                                "samples": total_samples,
                                "audio_bytes": total_bytes,
                                "duration_ms": round(total_samples * 1000.0 / eff_sr, 1),
                            })
                finally:
                    if not prod.done():
                        tts_runtime.cancel(rid)
                    await prod
                    active_req_ids.discard(rid)

    synth_task = asyncio.create_task(_synth_loop())
    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                async with send_lock:
                    await ws.send_json({"type": "Warning", "description": "Invalid JSON payload."})
                continue
            if not isinstance(msg, dict):
                async with send_lock:
                    await ws.send_json({"type": "Warning", "description": "Expected a JSON object."})
                continue
            mtype = str(msg.get("type") or "").strip()
            if mtype == "Clear":
                epoch += 1
                buf.clear()
                _cancel_own()
                async with send_lock:
                    await ws.send_json({"type": "Cleared"})
                continue
            if mtype == "Speak":
                msg_lang = msg.get("language")
                if msg_lang is not None and str(msg_lang).strip():
                    try:
                        next_lang = _validate_language_for_model(model, msg_lang, buf_lang)
                    except ValueError as exc:
                        async with send_lock:
                            await ws.send_json({"type": "Warning", "description": str(exc)})
                        continue
                    if next_lang != buf_lang:
                        for cl in buf.flush():
                            await work_q.put((epoch, "clause", (utterance_seq, cl, buf_lang)))
                            utterance_seq += 1
                        buf_lang = next_lang
                speak_text = str(msg.get("text") or "")
                if buf.buffered_chars + queued_chars + len(speak_text) > MAX_WS_PENDING_CHARS:
                    async with send_lock:
                        await ws.send_json({
                            "type": "Warning",
                            "description": f"Pending input exceeds limit of {MAX_WS_PENDING_CHARS} characters.",
                        })
                    continue
                for cl in buf.push(speak_text):
                    queued_chars += len(cl)
                    await work_q.put((epoch, "clause", (utterance_seq, cl, buf_lang)))
                    utterance_seq += 1
            elif mtype in ("Flush", "Close"):
                for cl in buf.flush():
                    await work_q.put((epoch, "clause", (utterance_seq, cl, buf_lang)))
                    utterance_seq += 1
                if mtype == "Flush":
                    await work_q.put((epoch, "flush_ack", None))
                else:
                    await work_q.put((epoch, "close_ack", None))
                    await synth_task
                    await _safe_close(ws, code=1000)
                    break
    except WebSocketDisconnect:
        epoch += 1
        _cancel_own()
    except Exception as exc:  # noqa: BLE001
        epoch += 1
        _cancel_own()
        try:
            async with send_lock:
                await ws.send_json({"type": "Warning", "description": str(exc)})
        except Exception:  # noqa: BLE001
            pass
        await _safe_close(ws, code=1011)
    finally:
        if not synth_task.done():
            epoch += 1
            _cancel_own()
            await work_q.put((epoch, "stop", None))
            synth_task.cancel()
            try:
                await synth_task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass
