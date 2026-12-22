---
status: complete
created: 2026-12-16
priority: medium
depends_on:
- '009'
created_at: 2026-12-16T17:23:47.771587100Z
updated_at: 2026-12-17T19:15:40.388077Z
---

# Run a background service with optional startup at sign-in

Keep the server running when clients close. Retain manual startup from 001. Manage it in the API area.

## Acceptance criteria

- [x] Enable or disable the Whisper-compatible HTTP and WebSocket API & WebUI on a dedicated hot-swappable listener sharing the single Runtime and loaded model. Show the address and a tested example.
- [x] Configure a stable port (default `8232`) and network scope (Local loopback, LAN RFC1918, or Internet) from the WebUI, rebinding in place without unloading the model and reporting port conflicts cleanly.
- [x] Warn clearly that closing Desktop also stops the service until the system tray ([016](../016-bandeja/README.md)) is available.
- [x] Shut down the public listener and speech worker cleanly on exit without leaving zombie processes.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
