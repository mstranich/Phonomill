# Phonomill

Phonomill is a local-first speech studio and OpenAI-compatible API server. Transcribe audio and video files, dictate in real time, edit subtitles, label speakers, translate transcripts, and process batches — all on your own hardware with offline models. A companion realtime TTS API is planned so Phonomill can serve both speech-to-text and text-to-speech workflows from a single local engine.

![Phonomill Home screen](assets/screenshots/home.png)

## What you can do

| Task | Guide |
|---|---|
| Install Phonomill on Windows (Scoop) or from source | [Getting started](getting-started.md) |
| Transcribe files, dictate live, edit subtitles and export | [Desktop app and Editor](desktop-and-editor.md) |
| Queue folders and files with crash-safe recovery | [Batch and Watch folders](batch-and-folders.md) |
| Call the Whisper-compatible HTTP API or Realtime WebSocket | [API and Streaming](api-and-streaming.md) |
| Manage local models, CPU/CUDA devices and memory | [Models and Settings](models-and-settings.md) |
| Diagnose common setup or HTTP issues | [Troubleshooting](troubleshooting.md) |

## Key principles

- **Local and private**: Audio, transcripts, speaker maps and models stay on your machine. Installed models load from disk without remote manifest requests.
- **Desktop and WebUI parity**: The Windows desktop window and the browser interface share the same Angular app and local Python server.
- **Flexible hardware**: Run recognition on CPU to leave the GPU free for other applications, or enable NVIDIA CUDA 12 acceleration for faster batch and live inference.
- **Standard APIs**: Use the OpenAI Python SDK or `curl` against `/v1/audio/transcriptions` and `WS /v1/realtime`, or connect directly via Phonomill's streaming WebSocket.
