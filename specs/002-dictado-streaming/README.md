---
status: planned
created: 2026-12-16
priority: high
depends_on:
- '001'
created_at: 2026-12-16T15:39:56.238429400Z
updated_at: 2026-12-16T15:39:56.238429400Z
---

# Stream dictation over WebSocket

Provide incremental dictation for external clients and the WebUI using the same local engine.

## Acceptance criteria

- [ ] Define a WebSocket session with start, PCM chunks, end and cancellation. Use IDs to distinguish replaceable partial results from ordered final results.
- [ ] Test pauses and over 70 seconds of continuous audio for omissions and duplicates. Flush the last fragment on completion and release the session on disconnect.
- [ ] Provide a minimal client and measure first partial and final result latency on CPU. Keep the existing WebSocket available during migration.

[Spike 003](../003-backend-python/README.md) · [Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
