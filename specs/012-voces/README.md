---
status: archived
created: 2026-12-16
priority: high
depends_on:
- '009'
created_at: 2026-12-16T15:40:55.068890800Z
updated_at: 2026-12-28T15:46:00Z
---

# Configure diarization and correct speaker assignments

Preserve speaker labels in exports from the server and WebUI.

## Acceptance criteria

- [x] Group words using WeSpeaker and expose the similarity threshold in the WebUI. Default to 0.42. Regroup without rerunning speech recognition and preserve manual corrections.
- [x] Assign and merge speakers in Tracks by mouse and keyboard.
- [x] Test speaker changes, manual naming, merging and short turns. Mark inherited labels.
- [x] Export JSON with speaker IDs and optional speaker labels in SRT. Split cues at speaker changes and test unlabeled exports.

[Design](../../docs/design/README.md) Â· [Research](../../docs/research/README.md)
