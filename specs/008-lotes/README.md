---
status: planned
created: 2026-12-16
priority: medium
depends_on:
- '005'
created_at: 2026-12-16T15:40:55.228275300Z
updated_at: 2026-12-16T15:40:55.228275300Z
---

# Process batches with a recoverable queue

Run jobs without keeping a client open.

## Acceptance criteria

- [ ] Add files and folders, show progress and support pause, resume and cancellation. Yield to dictation between chunks.
- [ ] Recover after restart using atomic local state updates. Invalidate checkpoints when the input file or settings change. Preserve the originals.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
