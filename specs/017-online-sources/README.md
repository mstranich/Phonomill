---
status: archived
created: 2026-12-19
priority: medium
depends_on:
- '011'
created_at: 2026-12-19T12:00:00.000000Z
updated_at: 2026-12-28T15:46:00Z
---

# Transcribe online sources

Move podcasts into an Online area and add links from other services. Contact external hosts only after the user searches or adds a link.

## Acceptance criteria

- [x] Keep podcast search in the Apple/iTunes directory with a source selector before clicking **Search**, recover podcast details, icons and cover artwork lost during the Angular migration, and keep direct RSS or audio addresses. Download through the local server when a host blocks the browser. Reject private network addresses, including after redirects, and limit size and time.
- [x] Support YouTube links through an optional `yt-dlp` installation, off by default (explicit toggle in Settings and accessible from Online). Explain that it is for content the user owns or may download. Detect the Python `yt_dlp` library first, then `yt-dlp` on `PATH` or a manual path in Settings, with a brief setup guide when missing. Show a compact `yt_dlp` status indicator with a click-to-open detail popover in the status bar only when there is status to report. Report failures and offer tab capture instead.
- [x] Use the flow: paste link â†’ preview metadata â†’ choose format and options (audio-only by default, with an option to include video) â†’ choose destination â†’ open in Editor or send to Batch â†’ download and transcribe. If a YouTube URL includes `&list=`, ask whether to treat it as a single video or a full playlist.
- [x] Avoid hidden temporary folders: opening a single item in the Editor prompts for an explicit Save As destination before downloading and creates `name.phonomill.json` beside it with `sourceUrl`. Multi-item results (such as playlists) go to Batch only (no Editor option) and ask once for a single destination folder for all resulting files. Batch uses a configurable destination folder (editable inline and defaulted in Settings).
- [x] When adding a single item (file or link) or multiple items (files, folders or a playlist) to Batch, offer options to generate `.srt`, identify speakers, and select the model and sensitivity.
- [x] For a Spotify link, find the matching episode in public RSS feeds and ask the user to confirm it. Offer tab capture when there is no match. Do not bypass DRM.
- [x] Show convenient download progress (percent, bytes and current item for playlists), cancellation and storage used. Save downloads with their project and source address.

[Design](../../docs/design/README.md) Â· [Research](../../docs/research/README.md)
