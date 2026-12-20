---
status: in-progress
created: 2026-12-19
priority: medium
depends_on:
- '011'
- '012'
created_at: 2026-12-19T12:00:00.000000Z
updated_at: 2026-12-19T12:00:00.000000Z
---

# Edit subtitle timing and layout

Prepare subtitles for video in the Editor. Until this card, Timeline and Tracks navigate and assign speakers without changing timings.

## Acceptance criteria

- [x] Move the start and end of a subtitle, split it and merge it with its neighbor, by mouse and keyboard. Preserve word timings and support undo.
- [x] Warn about overlaps, long lines, short durations and fast reading speed. Make the limits configurable and document the defaults.
- [x] Preview changes over the video. Export the same line breaks and timings to SRT and test the round trip.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
