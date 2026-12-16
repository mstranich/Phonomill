---
status: planned
created: 2026-12-16
priority: medium
depends_on:
- '006'
created_at: 2026-12-16T15:40:55.464245600Z
updated_at: 2026-12-16T15:40:55.464245600Z
---

# Open local media in the desktop app

Reuse the WebUI in a native application window.

## Acceptance criteria

- [ ] Compare WebView and Electron on Windows and Linux. Test playback, microphone input, capture, focus and resource use. Record the decision.
- [ ] Make the active window own the file dialog. Read authorized local files directly on the server without uploading or copying them. Test seeking and saving.
- [ ] Keep the manually started HTTP server and independent browser access available after the window closes.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
