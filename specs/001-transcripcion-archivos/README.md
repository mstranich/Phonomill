---
status: planned
created: 2026-12-16
priority: critical
created_at: 2026-12-16T15:39:47.467032700Z
updated_at: 2026-12-16T15:39:47.467032700Z
---

# Add a Whisper-compatible API to the Python backend

Extend FastAPI to transcribe audio and video without opening a browser. Keep the current WebUI unchanged and reuse Cohere and the existing aligner. Evaluate consolidation later.

## Acceptance criteria

- [ ] Accept multipart requests at `POST /v1/audio/transcriptions` with `file`, `model=whisper-1`, optional `language`, and `response_format=json` or `srt`. Return `text` in JSON responses. Document the alias and test curl and an OpenAI client.
- [ ] Decode progressively with FFmpeg to 16 kHz mono PCM. Reuse the engine, start with quiet cuts in windows of up to 35 seconds, and restore absolute timestamps. Test multi-chunk WAV and MP4 files for duplicate words at boundaries.
- [ ] Check UTF-8 SRT numbering and increasing timestamps. Test empty files, invalid formats and temporary file cleanup on cancellation. Bind to loopback and preserve existing protections on `/api`.
- [ ] Preserve the `/api` and `/api/speech` contracts. Verify file selection, playback, editing and export in the WebUI. Test offline on CPU and document size and codec limits.

[Spike 003](../003-backend-python/README.md) · [Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
