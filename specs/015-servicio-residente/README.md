---
status: planned
created: 2026-12-16
priority: medium
depends_on:
- '008'
created_at: 2026-12-16T17:23:47.771587100Z
updated_at: 2026-12-17T19:15:40.388077Z
---

# Run a background service with optional startup at sign-in

Keep the server running when clients close. Retain manual startup from 001. Manage it in the API area.

## Acceptance criteria

- [ ] Enable or disable the Whisper-compatible HTTP and WebSocket API for external clients. Keep the WebUI working when it is off, since it uses the same WebSocket. Show the address and a tested example. Stay bound to loopback.
- [ ] Configure a stable port from the WebUI. Report conflicts without changing the URL and prevent duplicate instances.
- [ ] Enable and disable automatic startup at sign-in through a Windows scheduled task running as the current user without elevation or a visible console.
- [ ] Query status and start, stop and restart the process independently of the tray. Verify graceful worker shutdown.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
