---
status: in-progress
created: 2026-12-16
priority: medium
depends_on:
- '007'
created_at: 2026-12-16T15:40:55.464245600Z
updated_at: 2026-12-17T19:15:40.388077Z
---

# Open local media in the desktop app

Host the [shared Angular desktop build](../007-angular-webui/README.md) in a native window. Prefer pywebview to limit additional dependencies.

## Acceptance criteria

- [ ] Evaluate pywebview first on Windows and Linux. Verify runtime dependencies, playback, microphone input, capture, focus and resource use. Compare Electron if required capabilities are missing and record the decision.
- [x] Connect the desktop adapter to a narrowly scoped native bridge for authorized files. Verify the browser build works independently and cannot invoke the bridge.
- [x] Make the active window own the file dialog. Read authorized local files directly on the server without uploading or copying them. Test seeking and saving.
- [x] Keep the manually started HTTP server and independent browser access available after the window closes.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
