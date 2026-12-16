---
status: complete
created: 2026-12-16
priority: critical
created_at: 2026-12-16T15:39:47.467032700Z
updated_at: 2026-12-16T18:14:55.108207300Z
completed_at: 2026-12-16T18:14:55.108207300Z
transitions:
- status: complete
  at: 2026-12-16T18:14:55.108207300Z
---
# Add a Whisper-compatible API to the Python backend

Extend FastAPI to transcribe audio and video without opening a browser. Keep the current WebUI unchanged and reuse Cohere and the existing aligner. Evaluate consolidation later.

## Acceptance criteria

- [x] Accept multipart requests at `POST /v1/audio/transcriptions` with `file`, `model=nano`, optional `language`, and `response_format=json` or `srt`. Return `text` in JSON responses. Document both Cohere aliases and reject missing or unknown models with HTTP 400 and test curl and an OpenAI client.
- [x] Decode progressively with FFmpeg to 16 kHz mono PCM. Reuse the engine, start with quiet cuts in windows of up to 35 seconds, and restore absolute timestamps. Test multi-chunk WAV and MP4 files for duplicate words at boundaries.
- [x] Check UTF-8 SRT numbering and increasing timestamps. Test empty files, invalid formats and temporary file cleanup on cancellation. Bind to loopback and preserve existing protections on `/api`.
- [x] Preserve the `/api` and `/api/speech` contracts. Verify file selection, playback, editing and export in the WebUI. Test offline on CPU and document size and codec limits.
- [x] Provide a [user guide](../../docs/user-guide/README.md) covering setup, WebUI exports, PowerShell, the Python SDK, file limits and troubleshooting.

[Spike 003](../003-backend-python/README.md) · [Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)

## Verification

- [HTTP integration tests](../../tests/test_transcriptions.py) exercise curl and the OpenAI SDK against WAV and MP4 inputs spanning two windows, plus error handling, model selection, retries and simulated disconnect cleanup.
- [Browser regression](../../tests/browser.py) covers CPU inference, playback, speaker reassignment, exports, translation and simulated dictation with external requests blocked.
- [Usage and limits](../../README.md#whisper-compatible-file-transcription)

## Follow-up from [spike 003](../../docs/research/backend.md)

Keep Python segmentation, retries and the Node aligner. The controlled replay found duplicate words at forced boundaries even when subtitle timestamps stayed ordered. The browser can still prioritize playback.
