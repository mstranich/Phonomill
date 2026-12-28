# Phonomill

Phonomill is a local speech transcription and video subtitling tool under development. A desktop window hosts the same app. The Batch area queues files and folders, transcribes them in order and recovers after a restart.

[User guide](docs/user-guide/README.md) · [Visual design](docs/design/README.md) · [LeanSpec board](specs/README.md) · [Research](docs/research/README.md)

## Current features

The server has two WebUIs. The Angular one opens at `/` and needs a [build](frontend/README.md). The original one, based on Earshot, remains at `/legacy/` until the [migration](specs/007-angular-webui/README.md) reaches parity. On Windows the launcher opens a desktop window that hosts the same Angular build.

Transcribe files, microphone input or tab audio, follow words during playback, label speakers, translate transcripts and export text or subtitles.

## Run on Windows

The tested setup uses uv, Python 3.12 and Chrome. GPU inference requires a CUDA 12 compatible NVIDIA driver. uv.lock pins CUDA and cuDNN libraries. The server runs without Node.js. The locked environment includes NumPy and Wasmtime for word alignment and offline translation.

```powershell
.\serve.ps1
```

The launcher opens the desktop window by default and selects the first free port from 8000 through 8009. `--webui` opens the browser and prints the URL. `--no-open` starts only the server. Closing the window leaves the server running until Ctrl+C. Use a fixed port to keep the same origin. Transcripts, speaker names and preferences belong to each browser profile and origin, including the port. All ports share the models on disk.

```powershell
.\serve.ps1 --port 8001 --no-open
```

In the original WebUI, select **Change**, choose Nano or Transcribe 2.0 (2B), select CPU or GPU, then press **Load**. CUDA supports CPU or GPU decoding and FP16 or FP32 encoding. **Unload** releases the speech worker and keeps the current file, transcript and installed models. The next transcription loads the worker on demand. The default idle timeout is 600 seconds. Set it to 0 to disable automatic unloading. **Measurements** shows timings, engine activity, Python memory and total VRAM usage across the GPU. **On this device** manages installed models and browser data.

## Set up a new installation

With uv on PATH, run these commands from the repository root.

```powershell
uv sync --locked
uv run phonomill models list
uv run phonomill models install q4 large-q4 voice rt en-es es-en
uv run --locked --offline phonomill
```

The listed models use about 3.2 GB in addition to the Python environment. You can install packages individually. Each Cohere speech package includes both encoders, the decoder and the aligner. The installer reuses matching revisions in the Hugging Face cache when available. It downloads missing files to temporary storage and checks file size and hashes when supplied by the catalog.

Installed models load from `models/` without remote manifest requests. The uv `--offline` flag applies to package management. Podcast search, remote media and new language downloads require a connection. Translation between two non-English languages goes through English and needs both translation directions along that route.

## Whisper-compatible file transcription

Start the server with `./serve.ps1 --port 8001 --no-open`. Use the port printed at startup. Install FFmpeg on PATH with the `fd` input protocol (tested with FFmpeg 9.0.2). Run `ffmpeg -protocols` to check. The existing WebUI does not require this executable.

~~~powershell
curl.exe --fail-with-body -sS http://127.0.0.1:8001/v1/audio/transcriptions `
  -F "file=@video.mp4" -F "model=nano" -F "response_format=srt" `
  -o video.srt
~~~

The same endpoint accepts the OpenAI Python SDK. Set the base URL to the local instance. The SDK requires a key value but the server ignores it.

~~~python
from openai import OpenAI

with OpenAI(base_url="http://127.0.0.1:8001/v1", api_key="local", timeout=3600, max_retries=0) as client:
    with open("audio.wav", "rb") as audio:
        result = client.audio.transcriptions.create(model="nano", file=audio, language="en")
        print(result.text)
~~~

| Multipart field | Values |
|---|---|
| `file` | One audio or video file. FFmpeg decodes the first audio track. Tested with PCM WAV and AAC in MP4. Other containers and codecs depend on the installed FFmpeg build. |
| `model` | Required. `nano` aliases local Cohere Nano Q4 (`q4`). Use `transcribe` or `large-q4` for Cohere 2B. `whisper-1` uses the model selected in Settings. Install the selected model first. |
| `language` | Omit for detection per chunk or supply ar, de, el, en, es, fr, it, ja, ko, nl, pl, pt, vi or zh. |
| `response_format` | Default `json` returns an object with `text`. `text` returns plain text. `srt` and `vtt` return UTF-8 subtitles with absolute times. `verbose_json` adds language, duration and timestamps. |
| `timestamp_granularities[]` | `segment` (default) or `word`, repeatable. Requires `verbose_json`. |
| `prompt`, `temperature` | Accepted for compatibility and ignored. Temperature must be from 0 to 1. |
| `stream` | Only `false`. |

`GET /v1/models` lists the installed speech models by the names above, and `GET /v1/models/{name}` returns one of them.

In `verbose_json`, the engine provides no token probabilities. `avg_logprob` and `no_speech_prob` are always 0 and `tokens` is empty, so do not use them to filter segments. Words from a chunk whose alignment failed are omitted, while its segment falls back to chunk times. When the language is detected, `language` is the one that covers the most audio.

This endpoint implements a subset of the Whisper file API. Recognition runs in verbatim mode on CPU. The current engine shares one active configuration across clients. Switching between API and WebUI settings can reload the model. Subtitles use word alignment when available and fall back to chunk times if alignment fails. The multipart response omits speaker labels. Use WebSocket for streaming. A missing or unknown model returns HTTP 400. The API follows the Whisper file request format and runs Cohere.

- Only use the loopback server. Local clients can submit requests without authentication. Other browser origins are rejected. The internal WebUI API retains its header checks.
- The entire multipart request must fit within 2 GiB. Allow temporary disk space for one upload. FFmpeg reads the seekable temporary file directly and decodes progressively to 16 kHz mono PCM. No decoded audio file is written. The upload closes after processing. Disconnects are checked between chunks, so an in-progress inference may finish first.
- The server returns the complete result after processing. Allow enough client timeout for long recordings. Quiet cuts use windows up to 35 seconds. Consecutive chunks do not share decoder context.
- Errors use an `error` object. Check input fields or media for HTTP 400, request size for 413, decoder limits for 422 and local dependencies for 503. Unknown fields are rejected.

## Continuous dictation

Run `uv run --locked python examples/stream.py --language en` with the server on port 8001. The [example client](examples/stream.py) streams the bundled WAV at playback speed. See the [user guide](docs/user-guide/README.md#stream-audio) for setup.

Connect to `ws://127.0.0.1:8001/v1/audio/transcriptions`. This is an Phonomill WebSocket protocol. The multipart HTTP endpoint at the same path remains compatible with file clients.

| Direction | Message |
|---|---|
| Client → server | `{"type":"start","model":"nano","language":"en"}`. Model is required. Optional language uses the file API codes. Default settings are CPU, verbatim mode, word timestamps and partial updates. |
| Server → client | `{"type":"ready","model":"q4"}` acknowledges the session. The first inference may load weights. |
| Client → server | Binary mono float32 PCM, little endian, 16 kHz. Send up to one second per frame. The example uses 100 ms. |
| Server → client | `partial` replaces the previous text for the same integer `id`. Commit `final` once per ID. Read `text`, `start`, `end` and `words` in session seconds. A partial can change completely. |
| Client → server | `{"type":"end"}` flushes remaining audio. Keep reading until `done`. Alternatively send `{"type":"cancel"}` to discard pending work and receive `cancelled`. |
| Server → client | `error` carries a `message` and ends the session. A native inference already running may finish after cancellation. |

Read and send concurrently. Silence or a forced quiet cut commits a turn. The server bounds queued input and skips tentative work when behind. Send `"partial":false` for finals only or `"timestamps":false` to skip word alignment. Use `"input":"chunk"` for a single preselected PCM block up to 36 seconds. Browser file playback uses `"input":"chunks"` to send successive blocks in playback priority order on one socket. Each final has block-relative times. Send `{"type":"end"}` after the last final. Both modes send text-only partials.

## Architecture

- `serve.py` starts FastAPI and exposes the CLI. `phonomill/app.py` serves only the WebUIs, public assets and API. Models, Python sources and the repository remain private.
- The WebUI uses the public WebSocket API for files, microphone and tab audio. The browser keeps capture, resampling, local playback, file scheduling, saved segments and rendering. It sends PCM without uploading a second copy of the video. The legacy `/api/speech` route remains available.
- `phonomill/streaming.py` handles live voice activity, turn boundaries, partial revisions and final timestamps. File HTTP and WebSocket requests share inference and the retry policy in `phonomill/transcriptions.py`.
- `phonomill/runtime.py` owns the speech process. The WebUI reads `GET /api/engine` and sends `POST /api/load` (for example `{"model":"q4","gpu":false,"idleSeconds":600}`) or `POST /api/unload` with `X-Phonomill: 1`. Status distinguishes the selected settings from the loaded worker and reports its PID, RSS and VRAM in bytes when available. A busy worker defers unloading until all reservations finish. Explicit Load returns 409 during active jobs.
- `phonomill/batch.py` owns the recoverable queue: ordered jobs, one worker, atomic state, checkpointed resume and per-job project and SRT output.
- `phonomill/engine.py` computes log-Mel features, runs ONNX inference and KV-cached decoding, checks repetitions, detects language, aligns words with ONNX and computes WeSpeaker embeddings. The server keeps one active recognition configuration and serializes inference to limit memory use. Alignment and WeSpeaker run on CPU. The browser groups and names speakers.
- `phonomill/alignment.py` aligns words directly on NumPy tensors. `phonomill/bergamot.py` hosts the pinned Bergamot WebAssembly module in Wasmtime and uses the existing Mozilla translation packages. The UI requests translations over HTTP and preserves sentence order.
- `phonomill/catalog.py` manages installation and local inventory. Cohere catalogs pin model revisions. The translation registry, Recursive font and examples ship locally.

[Reproducible CPU experiments](docs/research/README.md) cover ONNX contracts, speaker attribution and Nano and 2B performance.

## Tests

```powershell
uv run --offline --locked python -m pytest -q tests
uv run --offline --locked ruff check phonomill tests serve.py
```

[CPU migration tests](docs/research/migration.md) cover the isolated server, translation models and WebUI. The file API integration test uses curl, FFmpeg and the OpenAI SDK against a temporary loopback server. Install q4 to run it.

For browser testing, use an isolated local server with the packages above, Chrome and a temporary Playwright profile. Set the URL to match your port.

```powershell
$env:PHONOMILL_TEST_URL = "http://localhost:8001"
uv run --offline --locked python -X utf8 tests/browser.py
```

The test blocks external page requests, exercises the benchmark, inventory and settings dialog, transcribes a sample, checks SRT, JSON, Timeline, translation and simulated dictation, then switches to 2B on CPU. Physical capture and screen selection require interactive testing.

## Credits

Phonomill builds on the UI and JavaScript modules from the [Earshot](https://github.com/rjwittams/earshot) Space under [Apache 2.0](LICENSE). Audio samples come from the upstream repository and were checked against Git LFS hashes. Models retain their original licenses, including Cohere Transcribe 2 and WeSpeaker ResNet34 (CC BY 4.0). See also [Bergamot](vendor/bergamot/LICENSE) and [Recursive](assets/recursive-OFL.txt).
