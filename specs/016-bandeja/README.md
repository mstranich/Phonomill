---
status: planned
created: 2026-12-16
priority: medium
depends_on:
- '008'
- '015'
created_at: 2026-12-16T15:40:55.381848400Z
updated_at: 2026-12-17T19:15:40.388077Z
---

# Control Earforge from the system tray

Manage the background process without a console.

## Acceptance criteria

- [ ] Show status, open the WebUI or desktop app, unload the model and stop the service. Keep client exit separate from server shutdown.
- [ ] Reflect state changes and reconnect after service restarts. Keep the service running when the tray app exits.
- [ ] Install and remove automatic startup at sign-in (Windows service / scheduled task with on-demand elevation).

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
