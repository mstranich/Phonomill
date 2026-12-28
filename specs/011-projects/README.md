---
status: complete
created: 2026-12-19
priority: high
depends_on:
- '010'
created_at: 2026-12-19T12:00:00.000000Z
updated_at: 2026-12-19T12:00:00.000000Z
---

# Save projects as JSON linked to their media

Make the JSON project the source of truth for a transcript. Treat SRT as an output.

## Acceptance criteria

- [x] Define a versioned schema for the media link and fingerprint, words, timings, speakers, corrections, translation and progress. Document it and migrate or reject other versions without changing the file.
- [x] Save `name.phonomill.json` next to the media as the user edits. Write atomically. Use the Phonomill folder when the location is unknown or read-only. Detect changes made by another client.
- [x] Relink moved media by fingerprint. Open a project without its media for reading and text export.
- [x] Export SRT on request in the Editor. Ask before replacing an SRT that Phonomill did not create.
- [x] After a live recording offer to save or discard the audio and project. Store saved recordings in a configurable folder. Offer an undecided recording on Home, also after a crash.
- [x] List recent projects on Home with their status and resume interrupted work. Import transcripts stored by the current browser and existing JSON exports.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
