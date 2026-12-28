---
status: planned
created: 2026-12-28
priority: high
tags:
- bug
- security
- webui
depends_on:
- '007'
- '008'
- '015'
created_at: 2026-12-28T15:46:00Z
updated_at: 2026-12-28T15:46:00Z
---

# Restrict and secure permissive server actions in the WebUI

The browser WebUI currently exposes administrative and host-level controls that are only appropriate for the local Desktop app. When Phonomill is accessed over the network (or from an untrusted browser context), WebUI users can trigger direct actions on the server host—such as modifying OS autostart, changing service/network settings, managing watched folders on the server filesystem, downloading or deleting models, or triggering server-side downloads and proxies.

Disable and hide these privileged controls in the WebUI, and enforce the restriction on the backend so they cannot be invoked remotely.

## Acceptance criteria

- [ ] Audit all `/api/*` endpoints and WebUI views to classify every action as **safe for WebUI** (e.g., client-initiated transcription, dictation, translation, playback) vs **Desktop/local-only** (host administration and filesystem control).
- [ ] Backend enforces Desktop/local-only authorization (e.g., Desktop session token / loopback-only guard) on privileged endpoints, including `/api/autostart`, `/api/service`, `/api/settings` (mutations), `/api/models/{key}` (download/delete), `/api/watch` (CRUD), `/api/load` & `/api/unload`, server-side `/api/online/*` proxy/downloads, and host-path operations in `/api/recent`, `/api/batch`, and `/api/media/*`.
- [ ] Unauthorized WebUI calls to restricted endpoints return `403 Forbidden` with a clear error message rather than executing the action.
- [ ] The Angular WebUI detects its runtime capability mode (Desktop vs WebUI) and hides or disables restricted controls (Settings mutations, Autostart, Service/Network toggles, Watched Folders, Model install/delete, host-path actions) with clear UX feedback instead of showing broken or dangerous controls.
- [ ] Desktop mode continues to work without regressions across all administrative, filesystem, tray, and service controls.
- [ ] Security and regression tests verify that restricted endpoints reject non-Desktop/remote requests while allowing authorized Desktop requests, and that WebUI-safe workflows remain functional.

## Design

- **Defense in depth:** Never rely solely on hiding buttons in the Angular frontend. Enforce capability checks in `phonomill/app.py` (and relevant routers) as the source of truth.
- **Capability discovery:** Expose a read-only capability/mode flag (or dedicated endpoint) so the Angular WebUI knows which features are permitted in the current session and renders accordingly.
- **Desktop authentication:** Distinguish the embedded Desktop webview from external browser clients (e.g., via an ephemeral per-launch token injected by the Desktop host or strict origin/host checks) so remote LAN clients cannot spoof Desktop privileges.

## Plan

- [ ] Inventory all endpoints in `phonomill/app.py` and UI controls in `frontend/` and classify their privilege level.
- [ ] Implement backend guard/middleware for Desktop-only endpoints and expose session capabilities.
- [ ] Update the Angular WebUI to conditionally hide/disable privileged views and actions when running in WebUI mode.
- [ ] Add automated backend tests covering `403` enforcement for WebUI/remote requests and `200` access for Desktop sessions.
- [ ] Verify Desktop and WebUI flows end-to-end and update documentation.

[Design](../../docs/design/README.md) · [User guide](../../docs/user-guide/README.md)
