---
status: complete
created: 2026-12-16
priority: medium
depends_on:
- '013'
created_at: 2026-12-16T15:40:55.304954800Z
updated_at: 2026-12-17T19:15:40.388077Z
---

# Automate watched folders

Configure per-folder policies in the Watch folders area. Jobs enter the [Batch queue](../013-lotes/README.md).

## Acceptance criteria

- [x] Select extensions, recursion, profiles, formats and output locations. Distinguish new files from existing files.
- [x] Wait for synchronization to finish. Test partial writes, cloud-only files, renames and restarts without duplicating output.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
