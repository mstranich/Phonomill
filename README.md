# Earforge

Earforge is a local speech transcription and video subtitling tool under development. Planned features include a desktop app and batch processing.

[User guide](docs/user-guide/README.md) · [Visual design](docs/design/README.md) · [LeanSpec board](specs/README.md) · [Research](docs/research/README.md)

## Current features

The Earshot-based WebUI connects to a local server. Transcribe files, microphone input or tab audio, follow words during playback, label speakers, translate transcripts and export text or subtitles.

## Run on Windows

The tested setup uses uv, Python 3.12, Node.js 26 and Chrome. GPU inference requires a CUDA 12 compatible NVIDIA driver. uv.lock pins CUDA and cuDNN libraries. Node runs alignment and Bergamot without installing npm packages.

```powershell
.\serve.ps1
```

The launcher opens the browser and prints the URL. It selects the first free port from 8000 through 8009. Use a fixed port to keep the same origin. Transcripts, speaker names and preferences belong to each browser profile and origin, including the port. All ports share the models on disk.

```powershell
.\serve.ps1 --port 8001 --no-open
```

Select **Change**, choose Nano or Transcribe 2.0 (2B), select CPU or GPU, then press **Load**. CUDA supports CPU or GPU decoding and FP16 or FP32 encoding. Switching engines reloads the page. **Measurements** shows timings, engine activity, Python memory and total VRAM usage across the GPU. **On this device** manages installed models and browser data.

## Set up a new installation

With uv and Node on PATH, run these commands from the repository root.

```powershell
uv sync --locked
uv run earforge models list
uv run earforge models install q4 large-q4 voice rt en-es es-en
uv run --locked --offline earforge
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
| `model` | Required. `nano` aliases local Cohere Nano Q4 (`q4`). Use `transcribe` or `large-q4` for Cohere 2B. Install the selected model first. |
| `language` | Omit for detection per chunk or supply ar, de, el, en, es, fr, it, ja, ko, nl, pl, pt, vi or zh. |
| `response_format` | Default `json` returns an object with `text`. Use `srt` for numbered UTF-8 subtitles with absolute times. |

This endpoint implements a subset of the Whisper file API. Recognition runs in verbatim mode on CPU. The current engine shares one active configuration across clients. Switching between API and WebUI settings can reload the model. SRT uses word alignment when available and falls back to chunk times if alignment fails. The multipart response omits speaker labels. A missing model or `whisper-1` returns HTTP 400. The API follows the Whisper file request format and runs Cohere.

- Only use the loopback server. Local clients can submit requests without authentication. Other browser origins are rejected. The internal WebUI API retains its header checks.
- The entire multipart request must fit within 2 GiB. Allow temporary disk space for one upload. FFmpeg reads the seekable temporary file directly and decodes progressively to 16 kHz mono PCM. No decoded audio file is written. The upload closes after processing. Disconnects are checked between chunks, so an in-progress inference may finish first.
- The server returns the complete result after processing. Allow enough client timeout for long recordings. Quiet cuts use windows up to 35 seconds. Consecutive chunks do not share decoder context.
- Errors use an `error` object. Check input fields or media for HTTP 400, request size for 413, decoder limits for 422 and local dependencies for 503. Unknown fields are rejected.

## Architecture

- `serve.py` starts FastAPI and exposes the CLI. `earforge/app.py` serves only the WebUI, public assets and API. Models, Python sources and the repository remain private.
- `js/engine.js` implements Speech and Voice. The browser captures and decodes media, schedules chunks around playback, handles pauses and retries, and displays partial results. Each chunk travels to `/api/speech` over WebSocket as 16 kHz mono float32 PCM. The server keeps incoming audio in memory.
- `earforge/engine.py` computes log-Mel features, runs ONNX inference and KV-cached decoding, checks repetitions, detects language, aligns words with ONNX and computes WeSpeaker embeddings. The server keeps one active recognition configuration and serializes inference to limit memory use. Alignment and WeSpeaker run on CPU. The browser groups and names speakers.
- Python manages Node subprocesses through standard input and output for word timing and Mozilla translation models. Bergamot runs in WASM on the server. The UI requests translations over HTTP and preserves sentence order.
- `earforge/catalog.py` manages installation and local inventory. Cohere catalogs pin model revisions. The translation registry, Recursive font and examples ship locally.

[Reproducible CPU experiments](docs/research/README.md) cover ONNX contracts, speaker attribution and Nano and 2B performance.

## Tests

```powershell
uv run --offline --locked python -m pytest -q tests
uv run --offline --locked ruff check earforge tests serve.py
```

The file API integration test uses curl, FFmpeg and the OpenAI SDK against a temporary loopback server. Install q4 to run it.

For browser testing, use an isolated local server with the packages above, Chrome and a temporary Playwright profile. Set the URL to match your port.

```powershell
$env:EARFORGE_TEST_URL = "http://localhost:8001"
uv run --offline --locked python -X utf8 tests/browser.py
```

The test blocks external page requests, exercises the benchmark, inventory and settings dialog, transcribes a sample, checks SRT, JSON, Timeline, translation and simulated dictation, then switches to 2B on CPU. Physical capture and screen selection require interactive testing.

## Credits

Earforge builds on the UI and JavaScript modules from the [Earshot](https://github.com/rjwittams/earshot) Space under [Apache 2.0](LICENSE). Audio samples come from the upstream repository and were checked against Git LFS hashes. Models retain their original licenses, including Cohere Transcribe 2 and WeSpeaker ResNet34 (CC BY 4.0). See also [Bergamot](vendor/bergamot/LICENSE) and [Recursive](assets/recursive-OFL.txt).
