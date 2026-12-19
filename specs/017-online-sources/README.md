---
status: planned
created: 2026-12-19
priority: medium
depends_on:
- '010'
created_at: 2026-12-19T12:00:00.000000Z
updated_at: 2026-12-19T12:00:00.000000Z
---

# Transcribe online sources

Move podcasts into an Online area and add links from other services. Contact external hosts only after the user searches or adds a link.

## Acceptance criteria

- [ ] Keep podcast search in the Apple directory and direct RSS or audio addresses. Download through the local server when a host blocks the browser. Reject private network addresses, including after redirects, and limit size and time.
- [ ] Support YouTube links through an optional yt-dlp installation, off by default. Explain that it is for content the user owns or may download. Report failures and offer tab capture instead.
- [ ] For a Spotify link, find the matching episode in public RSS feeds and ask the user to confirm it. Offer tab capture when there is no match. Do not bypass DRM.
- [ ] Show progress, cancellation and storage used. Save downloads with their project and source address.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
