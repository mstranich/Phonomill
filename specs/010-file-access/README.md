---
status: complete
created: 2026-12-19
priority: high
depends_on:
- '007'
created_at: 2026-12-19T12:00:00.000000Z
updated_at: 2026-12-24T00:35:35.000000Z
---

# Work on local folders from the browser

In a client-server setup, the browser works on files stored on the client machine. Use the File System Access API (`showDirectoryPicker`) in secure contexts (`localhost` or behind an external HTTPS reverse proxy/gateway) so the browser Editor can open media and save projects and SRT exports directly in the user's chosen folder.

## Acceptance criteria

- [x] Let the user authorize a client-side working folder with `showDirectoryPicker({ mode: 'readwrite' })` and list supported media, `.phonomill.json` projects and subfolders inside it to open in the Editor.
- [x] Follow the same local-file behavior as Desktop: auto-save `name.phonomill.json` beside the media in the authorized folder as the user edits, and export `.srt` only on explicit user request using the native save picker (`showSaveFilePicker` starting in the folder) or browser download so filename selection and overwrite confirmation are handled natively.
- [x] Persist folder handles in IndexedDB to resume recent work across sessions, checking and re-requesting read/write permission (`queryPermission` / `requestPermission`) and reporting missing, moved or read-only files cleanly.
- [x] Fall back transparently to `<input type="file">`, drag & drop, and browser downloads (or `showSaveFilePicker` with `startIn` for single-file opens) when File System Access API is unavailable or outside a secure context. Keep TLS/HTTPS termination external to this card.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
