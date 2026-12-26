---
status: complete
created: 2026-12-21
priority: medium
depends_on:
- '018'
- '020'
created_at: 2026-12-21T19:00:00.000000Z
updated_at: 2026-12-26T16:40:00.000000Z
---

# Retranscribe a selected range

Models fail in different places of the same recording. Let the user mark a start and end in the Editor and transcribe only that range with another model.

## Acceptance criteria

- [x] Mark the start and end of a range on the waveform or timeline, by mouse and keyboard.
- [x] Transcribe the range with a chosen model and replace only its words. Keep edited subtitles and speakers outside the range.
- [x] Undo the replacement and record the model of the new words.

[Design](../../docs/design/projects.md) · [Research](../../docs/research/README.md)
