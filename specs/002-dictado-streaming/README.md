---
status: complete
created: 2026-12-16
priority: high
depends_on:
- '001'
created_at: 2026-12-16T15:39:56.238429400Z
updated_at: 2026-12-16T19:54:36.266941900Z
completed_at: 2026-12-16T19:54:36.266941900Z
transitions:
- status: complete
  at: 2026-12-16T19:54:36.266941900Z
---
# Stream dictation over WebSocket

Provide incremental dictation for external clients and the WebUI using the same local engine.

## Acceptance criteria

- [x] Define a WebSocket session with start, PCM chunks, end and cancellation. Use IDs to distinguish replaceable partial results from ordered final results.
- [x] Test pauses and over 70 seconds of continuous audio for omissions and duplicates. Flush the last fragment on completion and release the session on disconnect.
- [x] Provide a minimal client and measure first partial and final result latency on CPU. Keep the existing WebSocket available during migration.

[Spike 003](../003-backend-python/README.md) · [Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)

## Verification

- [WebSocket contract](../../README.md#continuous-dictation) and [sample client](../../examples/stream.py).
- [Session tests](../../tests/test_streaming.py) use a deterministic recognizer to compare every PCM sample across forced cuts over 75 seconds. They check offsets, ordered IDs, pause detection, flushing and cancellation. Recognition accuracy is separate.
- [Browser regression](../../tests/browser.py) checks that media and dictation use the public API and that microphone capture uses a single socket.
- On December 16, 2026, streaming three consecutive copies of assets/bench.wav at playback speed (77.04 seconds) with Nano on CPU produced six ordered finals. The first partial arrived 5.322 seconds after streaming started, including initial load and leading silence. The first final arrived after 24.262 seconds, 3.862 seconds after its audio boundary. The last final lagged its boundary by 0.777 seconds. This single run used a recorded source, without a physical microphone.

## Follow-up from [spike 003](../../docs/research/backend.md)

Keep turn detection and session flushing in Python. The CPU replay retained the last 20 ms and the final turn. All three variants duplicated a word at the same forced cut. Treat boundary reconciliation separately from the choice of runtime.
