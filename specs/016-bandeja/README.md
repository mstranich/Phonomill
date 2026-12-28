---
status: archived
created: 2026-12-16
priority: medium
depends_on:
- '008'
- '015'
created_at: 2026-12-16T15:40:55.381848400Z
updated_at: 2026-12-28T15:46:00Z
---

# Control Phonomill from the system tray

Manage the single-process Phonomill app from the system tray without a console.

## Acceptance criteria

- [x] Show status (HTTP server and loaded model), open the desktop app, open the WebUI when HTTP is enabled, unload the model, and exit cleanly.
- [x] When closing the desktop window, prompt with a unified in-app modal offering **Minimize to tray** (primary) or **Quit**. Warn and require confirmation before quitting if work or services would be interrupted, prioritizing warnings in order: active transcription or batch processing first, then active HTTP service.
- [x] Start directly in the system tray with `--tray` (no window or console), running the configured HTTP server and background tasks.
- [x] Keep the internal desktop channel private so no WebUI is exposed on a random port; the WebUI and Whisper-compatible API share only the configured fixed-port HTTP listener.
- [x] Expose an automatic startup toggle in Settings (user-space sign-in, no elevation) that launches Phonomill with `--tray`.

[Design](../../docs/design/README.md) Â· [Research](../../docs/research/README.md)
