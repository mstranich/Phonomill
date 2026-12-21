---
status: in-progress
created: 2026-12-21
priority: high
depends_on:
- '011'
created_at: 2026-12-21T19:00:00.000000Z
updated_at: 2026-12-21T19:00:00.000000Z
---

# Track the speech model behind each word

A transcript can mix models when a file is resumed or retranscribed with another one. Record which model produced each part so the Editor can show it, continue safely and support troubleshooting.

## Acceptance criteria

- [x] Store each model used in the project with a stable identity built from its repository, revision and file hashes. Link every word and completed block to its model. Keep projects without this data readable.
- [x] Continue an unfinished file only with the model that started it. Before transcribing with another model, ask whether to switch back or retranscribe the whole file.
- [ ] Show the model name when the pointer rests on a subtitle in Script, Timeline and Tracks. Keep identifiers out of the interface.
- [ ] Retranscribe the whole file or only the missing parts with a chosen model.

[Design](../../docs/design/projects.md) · [Research](../../docs/research/README.md)
