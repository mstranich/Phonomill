"""Local multipart transcription using the existing speech engine."""

import html
import os
import re
import subprocess
import unicodedata
import zlib
from collections import Counter
from contextlib import closing

_NO_WINDOW = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}

import numpy as np
from fastapi.responses import JSONResponse, PlainTextResponse, Response
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from .features import SAMPLE_RATE as RATE

PATH = "/v1/audio/transcriptions"
MAX_BYTES = 2 * 1024**3
MODELS = {"nano": "q4", "q4": "q4", "transcribe": "large-q4", "large-q4": "large-q4"}
WHISPER = "whisper-1"  # Resolves to the model selected in Settings.
LANGUAGES = {
    "ar": "arabic",
    "de": "german",
    "el": "greek",
    "en": "english",
    "es": "spanish",
    "fr": "french",
    "it": "italian",
    "ja": "japanese",
    "ko": "korean",
    "nl": "dutch",
    "pl": "polish",
    "pt": "portuguese",
    "vi": "vietnamese",
    "zh": "chinese",
}
FORMATS = ("json", "text", "srt", "vtt", "verbose_json")
GRANULARITIES = ("timestamp_granularities[]", "timestamp_granularities")
# prompt and temperature are accepted for compatibility and have no effect.
FIELDS = ("file", "model", "language", "response_format", "prompt", "temperature", "stream")
FIELDS += GRANULARITIES


class RequestError(Exception):
    def __init__(self, message, status=400, param="file"):
        super().__init__(message)
        self.status = status
        self.param = param


async def limited_body(request):
    received = 0
    async for part in request.stream():
        received += len(part)
        if received > MAX_BYTES:
            raise RequestError("Multipart request exceeds 2 GiB.", 413)
        yield part


def chunks(file):
    """Keep at most one 35 s window plus one lookahead sample in PCM."""
    args = [
        "ffmpeg",
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-protocol_whitelist",
        "fd",
        "-i",
        "fd:",
        "-map",
        "0:a:0",
        "-ar",
        str(RATE),
        "-ac",
        "1",
        "-f",
        "f32le",
        "pipe:1",
    ]
    try:
        proc = subprocess.Popen(
            args, stdin=file, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, **_NO_WINDOW
        )
    except FileNotFoundError as exc:
        raise RequestError("Install FFmpeg with the fd protocol on PATH.", 503, None) from exc
    with proc:
        try:
            offset = 0
            tail = b""
            while True:
                buf = tail + proc.stdout.read((35 * RATE + 1) * 4 - len(tail))
                samples = np.frombuffer(buf, dtype="<f4")
                if not np.isfinite(samples).all():
                    raise RequestError("Invalid audio samples.")
                if len(samples) <= 35 * RATE:
                    if proc.wait() or len(samples) < 320:
                        raise RequestError("Cannot decode audio. Check the file, audio track and codec.")
                    yield offset, samples
                    return
                window = samples[30 * RATE : 35 * RATE].reshape(-1, RATE // 10)
                cut = 30 * RATE + int(np.argmin(np.sum(window**2, axis=1))) * (RATE // 10)
                yield offset, samples[:cut]
                tail = buf[cut * 4 :]
                offset += cut
        finally:
            if proc.poll() is None:
                proc.kill()


def timestamp(ms):
    seconds, millis = divmod(ms, 1000)
    minutes, s = divmod(seconds, 60)
    h, m = divmod(minutes, 60)
    return f"{h:02}:{m:02}:{s:02},{millis:03}"


def cues(result, duration):
    """Keep punctuation from the transcript even if alignment stripped it."""
    text = unicodedata.normalize("NFKC", result["text"]).strip()
    if not text:
        return
    words = result.get("words", [])
    positions = []
    at = 0
    for word in words:
        pos = text.find(word["text"], at)
        if pos < 0:
            break
        positions.append(pos)
        at = pos + len(word["text"])
    if not positions or len(positions) != len(words) or result.get("alignmentError"):
        yield 0, duration, text
        return
    positions[0] = 0
    positions.append(len(text))
    first = 0
    for i, word in enumerate(words):
        start, end = words[first]["start"], word["end"]
        line = text[positions[first] : positions[i + 1]].strip()
        if (
            i + 1 == len(words)
            or words[i + 1]["start"] - end > 1
            or words[i + 1]["end"] - start > 6
            or positions[i + 2] - positions[first] > 84
            or (end - start > 1.5 and re.search(r'[.!?。！？]["”’)]?$', line))
        ):
            yield start, end, line
            first = i + 1


def retry_cut(audio):
    """Find a quiet 100 ms window within two seconds of the midpoint."""
    mid = len(audio) // 2
    width = RATE // 10
    windows = audio[mid - 2 * RATE : mid + 2 * RATE].reshape(-1, width)
    return mid - 2 * RATE + int(np.argmin(np.sum(windows**2, axis=1))) * width + width // 2


def repeating(text):
    words = re.findall(r"[\w']+", text.lower())
    if len(words) < 10:
        return False
    return any(
        words[i : i + n] * 5 == words[i : i + n * 5]
        for n in range(1, 5)
        for i in range(len(words) - n * 5 + 1)
    )


async def recognize(offset, audio, run, disconnected=None, *, strict=True):
    """Retry failed windows in temporal order for both HTTP and WebSocket."""
    pending = [(offset, audio, 0)]
    while pending:
        offset, audio, depth = pending.pop()
        if disconnected and await disconnected():
            raise RequestError("Client disconnected.", 499, None)
        if np.max(np.abs(audio)) < 1e-3:
            continue
        result = await run(audio)
        if result["capped"] or result["looped"] or repeating(result["text"]):
            if depth < 2 and len(audio) >= 8 * RATE:
                cut = retry_cut(audio)
                pending.append((offset + cut, audio[cut:], depth + 1))
                pending.append((offset, audio[:cut], depth + 1))
                continue
            if strict and (result["capped"] or result["looped"]):
                raise RequestError("Decoder could not complete a segment.", 422)
        yield offset, audio, result


def segment(number, start, end, text, offset):
    """Whisper segment. The engine exposes no token probabilities, so those fields are neutral."""
    data = text.encode()
    return {
        "id": number,
        "seek": offset * 100 // RATE,
        "start": start / 1000,
        "end": end / 1000,
        "text": text,
        "tokens": [],
        "temperature": 0.0,
        "avg_logprob": 0.0,
        "compression_ratio": len(data) / len(zlib.compress(data)),
        "no_speech_prob": 0.0,
    }


async def transcribe(request, file, model, language, fmt, granularities, infer):
    timed = fmt in ("srt", "vtt", "verbose_json")

    async def run(audio):
        return await run_in_threadpool(infer, model, audio, language, timed)

    texts = []
    segments = []
    words = []
    spoken = Counter()
    last = 0
    samples = 0
    with closing(chunks(file)) as stream:
        while (item := await run_in_threadpool(next, stream, None)) is not None:
            samples = item[0] + len(item[1])
            async for offset, audio, result in recognize(*item, run, request.is_disconnected):
                if result["text"]:
                    sep = "" if result.get("language") in ("zh", "ja") else " "
                    texts.append((sep if texts else "") + result["text"])
                    spoken[result.get("language")] += len(audio)
                if not timed:
                    continue
                for a, b, text in cues(result, len(audio) / RATE):
                    start = max(last, round((offset / RATE + a) * 1000))
                    last = max(start + 1, round((offset / RATE + b) * 1000))
                    segments.append(segment(len(segments), start, last, text, offset))
                if not result.get("alignmentError"):
                    words += [
                        {
                            "word": word["text"],
                            "start": round(offset / RATE + word["start"], 3),
                            "end": round(offset / RATE + word["end"], 3),
                        }
                        for word in result.get("words", [])
                    ]
    text = "".join(texts)
    if fmt == "text":
        return PlainTextResponse(text + "\n")
    if fmt in ("srt", "vtt"):
        return subtitles(segments, fmt)
    if fmt == "json":
        return {"text": text}
    code = language or (spoken.most_common(1)[0][0] if spoken else None)
    out = {
        "task": "transcribe",
        "language": LANGUAGES.get(code, code or ""),
        "duration": round(samples / RATE, 3),
        "text": text,
    }
    if "segment" in granularities:
        out["segments"] = segments
    if "word" in granularities:
        out["words"] = words
    return out


def subtitles(segments, fmt):
    lines = []
    for item in segments:
        start, end = (timestamp(round(item[k] * 1000)) for k in ("start", "end"))
        if fmt == "srt":
            lines.append(f"{item['id'] + 1}\n{start} --> {end}\n{item['text']}\n")
        else:
            start, end = start.replace(",", "."), end.replace(",", ".")
            lines.append(f"{start} --> {end}\n{html.escape(item['text'], quote=False)}\n")
    if fmt == "srt":
        return Response("\n".join(lines), media_type="application/x-subrip; charset=utf-8")
    return Response("\n".join(["WEBVTT\n", *lines]), media_type="text/vtt; charset=utf-8")


def model_list(inventory, configured):
    """Describe installed models by their public names, in OpenAI format."""
    names = {**MODELS, WHISPER: configured}
    return {
        name: {"id": name, "object": "model", "created": 0, "owned_by": "phonomill"}
        for name, key in names.items()
        if inventory[key]["have"] == inventory[key]["size"]
    }


def check_options(form):
    """Validate optional fields. Return the format and timestamp granularities."""
    for key in form:
        if key not in FIELDS:
            raise RequestError("Unsupported parameter.", 400, key)
        if key not in GRANULARITIES and len(form.getlist(key)) != 1:
            raise RequestError("Repeated parameter.", 400, key)
        if key != "file" and not all(isinstance(value, str) for value in form.getlist(key)):
            raise RequestError("Expected a text field.", 400, key)
    fmt = form.get("response_format", "json")
    if fmt not in FORMATS:
        raise RequestError(f"Choose {', '.join(FORMATS)}.", 400, "response_format")
    try:
        valid = 0 <= float(form.get("temperature", "0")) <= 1
    except ValueError:
        valid = False
    if not valid:
        raise RequestError("Expected a number from 0 to 1.", 400, "temperature")
    if form.get("stream", "false").lower() not in ("false", "0"):
        raise RequestError("Streaming responses are unavailable. Use the WebSocket API.", 400, "stream")
    granularities = {value for key in GRANULARITIES for value in form.getlist(key)}
    if granularities and fmt != "verbose_json":
        raise RequestError("Requires response_format=verbose_json.", 400, GRANULARITIES[0])
    if not granularities <= {"word", "segment"}:
        raise RequestError("Choose word or segment.", 400, GRANULARITIES[0])
    return fmt, granularities or {"segment"}


async def handle(request, infer, reserve, configured):
    try:
        if request.headers.get("content-type", "").partition(";")[0].lower() != "multipart/form-data":
            raise RequestError("Expected multipart/form-data.")
        if int(request.headers.get("content-length", "0")) > MAX_BYTES:
            raise RequestError("Multipart request exceeds 2 GiB.", 413)
        form = await MultiPartParser(
            request.headers, limited_body(request), max_files=1, max_fields=12, max_part_size=4096
        ).parse()
        try:
            fmt, granularities = check_options(form)
            file = form.get("file")
            if not isinstance(file, UploadFile) or not file.size:
                raise RequestError("A non-empty audio or video file is required.")
            model = form.get("model")
            key = configured if model == WHISPER else MODELS.get(model)
            if key is None:
                raise RequestError("Choose nano, transcribe, q4, large-q4 or whisper-1.", 400, "model")
            language = form.get("language")
            if language is not None and language not in LANGUAGES:
                raise RequestError("Unsupported language code.", 400, "language")
            async with reserve({"model": key}):
                return await transcribe(request, file.file, key, language, fmt, granularities, infer)
        finally:
            await form.close()
    except MultiPartException as exc:
        error = RequestError(exc.message)
    except RequestError as exc:
        error = exc
    return error_response(error)


def error_response(error, code=None):
    return JSONResponse(
        {
            "error": {
                "message": str(error),
                "type": "invalid_request_error" if error.status < 500 else "server_error",
                "param": error.param,
                "code": code,
            }
        },
        status_code=error.status,
    )
