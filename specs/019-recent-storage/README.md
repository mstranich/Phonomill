---
status: complete
created: 2026-12-19
priority: medium
depends_on:
- '008'
- '011'
created_at: 2026-12-19T17:07:45.000000Z
updated_at: 2026-12-25T20:22:30.000000Z
---

# Store recent files and projects on disk

Phonomill is primarily a desktop application. Persist the recent files/projects index and related client state on disk in the OS-appropriate application data directory instead of relying on browser-only IndexedDB.

## Acceptance criteria

- [x] Store the recent files and projects index in the OS-appropriate user data/config directory, written atomically.
- [x] Expose the index through the local server so both the desktop app and browser sessions share the same recent list.
- [x] Handle moved, renamed, or missing media and project files gracefully without removing entries silently.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
