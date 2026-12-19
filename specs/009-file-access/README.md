---
status: planned
created: 2026-12-19
priority: high
depends_on:
- '007'
created_at: 2026-12-19T12:00:00.000000Z
updated_at: 2026-12-19T12:00:00.000000Z
---

# Browse authorized folders from the browser

Browsers do not reveal the path of a selected file. Give the browser build server-side references so that it can save beside the media, process folders and resume work.

## Acceptance criteria

- [ ] Let the user authorize and revoke folders. List only supported media, projects and subfolders inside them. Start with no authorized folders.
- [ ] Resolve links and relative paths before checking access. Reject paths outside the authorized folders, foreign origins and external API clients. Test traversal, symbolic links, junctions and network paths.
- [ ] Use opaque references shared with the [desktop picker](../012-desktop/README.md). Stream media with range requests for playback and seeking, without copying it.
- [ ] Report missing, moved and read-only files. Keep drop and the browser file picker available for files outside authorized folders.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
