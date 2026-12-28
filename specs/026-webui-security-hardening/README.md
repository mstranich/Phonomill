---
status: complete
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
updated_at: 2026-12-28T16:11:30Z
---

# Restrict and secure permissive server actions in the WebUI

The browser WebUI currently exposes administrative and host-level controls that are only safe for the local Desktop app (or, for selected server settings, a local `localhost` fallback). When Phonomill is accessed over the LAN or Internet, remote WebUI users can trigger direct actions on the server host—such as turning off the WebUI/API, modifying OS autostart, downloading or deleting models, changing processor/device settings, loading/unloading models from the status bar, pasting arbitrary URLs into Online Sources to fill the disk, or manipulating server-side Batch and Watch Folder queues.

Enforce a 3-tier trust model (`desktop`, `localhost`, `remote`) in the backend and adapt the Angular WebUI to match.

## Trust scopes

- **`desktop`**: Requests from the embedded Desktop webview over the internal listener (`_internal_port` / `/desktop/`), authenticated with a per-launch ephemeral Desktop session token so remote or browser clients cannot spoof Desktop privileges.
- **`localhost`**: Requests from loopback (`127.0.0.1` / `::1`) to the public listener. Allowed as a local fallback for server administration when the Desktop UI is unavailable, while keeping Desktop-only filesystem/download workflows restricted.
- **`remote` (LAN / Internet)**: Requests from any non-loopback IP when `lanEnabled` (or `internetEnabled`) is active. Strictly limited to client-safe workflows and read-only status views.

## Capability matrix

| Area / Action | Desktop | Localhost (WebUI) | Remote · LAN / Internet (WebUI) |
|---|---|---|---|
| **API (`/api`, `/api/service`)** | Full control (on/off, port, LAN/Internet) | Port, LAN & Internet (cannot disable API from WebUI) | **Read-only informational** (visible only when LAN is enabled: status and port; no toggles) |
| **Autostart (`/api/autostart`)** | Full control | Full control | **Blocked (`403`) / hidden** |
| **Models (`/api/models/{key}` download/delete)** | Full control | Full control | **Blocked (`403`) / hidden** (read-only list of available models) |
| **Device & engine (`/api/settings` device, `/api/load`, `/api/unload`, status bar)** | Full control | Full control | **Blocked (`403`) / read-only** (no CPU/CUDA switch, no load/unload from status bar) |
| **Online Sources (`/api/online/*`, `yt-dlp` toggle, download folder)** | Full control | Read-only active download status (no URL submit, no proxy, no `yt-dlp` toggle or download folder) | **Read-only active download status** (hidden when Online is disabled; no URL submit, no proxy, no cancel/open/clear/delete, no `yt-dlp` toggle or download folder) |
| **Batch (`/api/batch/*`)** | Full control | Read-only job status (no `open`, `replace`, `clear`, `delete`, `reorder`) | **Read-only job status** (no `open`, `replace`, `clear`, `delete`, `reorder`) |
| **Watch Folders (`/api/watch/*`)** | Full control | Read-only status | **Read-only status** (no create/edit/delete of server paths) |
| **Server local paths (`/api/media/*`, `/api/recent/*` on disk)** | Full control | Allowed (same machine) | **Blocked (`403`)** |
| **Browser-local preferences** (range selection behavior, browser-side recordings cleanup, browser recent files, browser authorized folders) | Yes (local) | Yes (per-browser) | **Yes (per-browser)** |
| **Transcription, dictation, translation, editor** | Yes | Yes | **Yes** |

## Acceptance criteria

- [x] Backend classifies every HTTP/WebSocket request into `desktop`, `localhost`, or `remote` using the internal listener + per-launch Desktop session token for `desktop`, loopback IP for `localhost`, and non-loopback IP for `remote`.
- [x] Backend exposes session capabilities (e.g. `GET /api/capabilities` or within `/api/engine`) reporting the effective scope and permission flags.
- [x] Every restricted endpoint in `phonomill/app.py` enforces the capability matrix above and returns `403 Forbidden` with a clear error message when called outside its allowed scope.
- [x] Angular WebUI consumes the capabilities on startup and adapts `api`, `online`, `batch`, `watch-folders`, `settings`, and `status-bar`:
  - `api` is read-only and informational in `remote` mode (shown when LAN is enabled, without toggles), and disabling the API service is Desktop-only.
  - `online` hides URL input, proxy, `yt-dlp` toggle, download folder, and mutating actions outside `desktop`; hides the section in `remote` when Online is disabled.
  - `batch` and `watch-folders` show read-only status outside `desktop` (no `open`, `replace`, `clear`, `delete`, `reorder`, or rule CRUD).
  - `settings` and `status-bar` hide/disable model downloads/deletions, processor/device selection, autostart, and load/unload controls in `remote` mode.
- [x] Browser-local preferences (range selection behavior, clearing browser recordings, browser recent files, browser authorized folders) remain editable per-browser across all scopes without mutating server state.
- [x] Desktop mode continues to work without regressions across all administrative, filesystem, tray, and service controls.
- [x] Automated backend tests verify `403` vs `200` enforcement across `desktop`, `localhost`, and `remote` scopes, and Angular `browser` + `desktop` builds pass.

## Plan

- [x] Add scope classification (`desktop` / `localhost` / `remote`) and ephemeral Desktop session token in `phonomill/service.py`, `phonomill/desktop.py`, and `phonomill/app.py`.
- [x] Enforce `403 Forbidden` guards on all privileged endpoints in `phonomill/app.py` and expose session capabilities.
- [x] Update Angular services and views (`api`, `online`, `batch`, `watch-folders`, `settings`, `status-bar`) to adapt to session capabilities and keep browser-local preferences strictly client-side.
- [x] Add automated backend tests for all 3 scopes and verify Angular `browser` and `desktop` builds.
- [ ] Update documentation to reflect the 3-tier WebUI security model.

[Design](../../docs/design/README.md) · [User guide](../../docs/user-guide/README.md)
