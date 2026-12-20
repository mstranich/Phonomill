---
status: in-progress
created: 2026-12-16
priority: medium
depends_on:
- '009'
- '011'
created_at: 2026-12-16T15:40:55.228275300Z
updated_at: 2026-12-17T19:15:40.388077Z
---

# Process batches with a recoverable queue

Run jobs without keeping a client open. Manage them in the Batch area.

## Acceptance criteria

- [x] Add files and folders, show progress and support pause, resume and cancellation. Pause between chunks while live audio is transcribed, then continue.
- [x] Reorder waiting files by dragging or with the keyboard. Keep the running file first and preserve the order after a restart. Show finished files separately.
- [x] Write the project and SRT when a job finishes. Skip an existing output not created by Earforge and offer to replace it. Open finished jobs in the Editor.
- [x] Recover after restart using atomic local state updates. Invalidate checkpoints when the input file or settings change. Preserve the originals.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
