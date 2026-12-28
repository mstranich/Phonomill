---
status: planned
created: 2026-12-28
priority: high
tags:
- feature
- tts
- realtime
depends_on:
- '005'
- '009'
- '024'
created_at: 2026-12-28T15:46:00Z
updated_at: 2026-12-28T15:46:00Z
---

# Implement Text-To-Speech with realtime streaming support

Add local Text-To-Speech (TTS) synthesis to Phonomill with low-latency realtime audio streaming, completing Phonomill's bidirectional speech pipeline alongside STT and realtime transcription.

## Acceptance criteria

- [ ] Select and integrate a local TTS engine/runtime (CPU and CUDA/GPU compatible) that fits Phonomill's model catalog, lazy loading, and memory management (`phonomill/runtime.py`, `phonomill/catalog.py`).
- [ ] Provide an OpenAI-compatible HTTP synthesis endpoint (`POST /v1/audio/speech`) supporting model, voice, input text, speed, and output formats (e.g., `pcm`, `wav`, `mp3`/`opus`), including chunked HTTP streaming.
- [ ] Provide a realtime streaming TTS WebSocket interface (e.g., incremental text input → low-latency PCM audio chunks out, with cancellation/barge-in and end-of-stream signaling).
- [ ] Support multiple voices and languages (at minimum English and Spanish), with voice listing exposed via the API and selectable in Settings/UI.
- [ ] Respect existing API switch, network scope, origin checks, worker reservation, and bounded buffers/timeouts.
- [ ] Add TTS model management (download, status, unload/delete) in the model catalog and Settings, and expose a basic TTS test/playback experience in the UI.
- [ ] Automated tests cover HTTP synthesis, streaming/realtime WebSocket synthesis, cancellation, error handling, and memory/worker cleanup. Measure and record time-to-first-audio-byte (TTFB) on CPU and CUDA.
- [ ] Document supported TTS models, voices, API usage, realtime protocol, and examples in `docs/`.

## Design

- **Runtime & memory:** Register TTS models in the existing catalog and runtime manager so they share device selection, idle unloading, and VRAM/RAM limits with STT models.
- **Streaming pipeline:** Split incoming text incrementally (sentence/clause boundary buffering) so synthesis starts before the full text finishes arriving, streaming PCM16 audio frames as soon as they are generated.
- **API compatibility:** Keep `POST /v1/audio/speech` compatible with OpenAI SDK clients (changing only base URL, key, and model/voice). Design the realtime WebSocket protocol cleanly alongside `phonomill/realtime.py`.

## Plan

- [ ] Evaluate candidate local TTS models/engines for quality, latency (TTFB), multilingual support, and Windows/CUDA packaging; record findings in `docs/research/`.
- [ ] Integrate TTS model catalog entries, download/management, and runtime lifecycle.
- [ ] Implement `POST /v1/audio/speech` with batch and streaming audio responses.
- [ ] Implement realtime streaming TTS over WebSocket with incremental text input and cancellation.
- [ ] Add UI controls for TTS voice/model selection and quick synthesis playback.
- [ ] Add automated tests, latency benchmarks, and user/API documentation.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
