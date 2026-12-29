# Phonomill

Phonomill is a local-first bidirectional speech studio and OpenAI-compatible API server. Transcribe audio and video files, dictate in real time, edit subtitles, label speakers, translate transcripts, process batches, synthesize speech with local ONNX Text-To-Speech (`TTS Gen`), clone voices with zero-shot reference audio, and stream realtime TTS over WebSockets — all on your own hardware with offline models.

![Phonomill Home screen](assets/screenshots/home.png)

## What you can do

| Task | Guide |
|---|---|
| Install Phonomill on Windows (Scoop) or from source | [Getting started](getting-started.md) |
| Transcribe files, dictate live, edit subtitles and export | [Desktop app and Editor](desktop-and-editor.md) |
| Synthesize local speech, clone voices and save audio | [Text-To-Speech and Voices](tts-and-voices.md) |
| Queue folders and files with crash-safe recovery | [Batch and Watch folders](batch-and-folders.md) |
| Call the Whisper, Speech and Realtime HTTP/WebSocket APIs | [API and Streaming](api-and-streaming.md) |
| Manage local models, CPU/CUDA/iGPU devices and memory | [Models and Settings](models-and-settings.md) |
| Diagnose common setup or HTTP issues | [Troubleshooting](troubleshooting.md) |

## Key principles

- **Local and private**: Audio, transcripts, speaker maps, cloned voice profiles and models stay on your machine. Installed models load from disk without remote manifest requests.
- **Desktop, localhost, and remote scopes**: The Windows desktop app has full host and filesystem control. Local browser sessions (`localhost`) provide a fallback for server administration, while remote LAN/Internet WebUI sessions are hardened for safe client-side use.
- **Independent STT and TTS workers**: Run transcription and speech synthesis concurrently on CPU, NVIDIA CUDA 12 (`phonomill-cuda`), or optional Intel iGPU (`phonomill-openvino`) so both can stay resident without reloading or starving a local LLM of VRAM.
- **Standard APIs**: Use the OpenAI Python SDK or `curl` against `/v1/audio/transcriptions`, `WS /v1/realtime`, `/v1/audio/speech`, `/v1/audio/voices`, and `/v1/models`, or connect realtime TTS clients via ElevenLabs `stream-input` and Deepgram Aura `WS /v1/speak`.
