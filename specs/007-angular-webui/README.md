---
status: in-progress
created: 2026-12-17
priority: high
depends_on:
- '006'
created_at: 2026-12-17T19:15:40.388077Z
updated_at: 2026-12-17T19:15:40.388077Z
---

# Angular WebUI migration

Implement the [reviewed design](../006-frontend-design/README.md) incrementally. Preserve the existing WebUI workflows and engine controls, except for the [controls retired by the design](../../docs/design/frontend.md#retired-from-the-current-webui).

## Acceptance criteria

- [ ] Build shared Angular components and services with strict TypeScript, Signals, RxJS and CDK. Encapsulate existing media and transcript rendering where appropriate. Keep one source of truth for runtime status from the Python API.
- [ ] Produce browser and desktop builds from the same workspace with platform-specific providers. Test the desktop adapter contract with a stand-in until [008](../008-desktop/README.md). Serve compiled browser assets from FastAPI offline without requiring Node.js at runtime.
- [ ] Build the side navigation with all reordered areas. Keep Home, Editor and the existing settings working, and show simple "coming soon" alerts or placeholders (fake doors) for unbuilt areas. Enable Editor when a recording or project is open.
- [ ] Follow the [first-run flow](../../docs/design/frontend.md#first-run-and-return). Start on the CPU, open media while the model downloads and record without an installed model. List the transcripts saved by the current browser on Home. Recovery and saving of live recordings belong to [011](../011-projects/README.md).
- [ ] Show local video with a subtitle overlay. Support hiding and picture-in-picture. Build the speaker-colored tape and the Script, Timeline and Tracks views around one playhead.
- [ ] Replace Measurements with the status bar. Run files at full speed and live audio in real time, without a pace selector.
- [ ] Integrate file transcription and live dictation over the existing API with progress, cancellation and recoverable errors. Keep local video playback in the browser and send audio blocks without uploading a copy of the video.
- [ ] Serve Angular at `/` and keep the original WebUI at `/legacy/`. Verify parity before retiring it. Keep podcasts available until [017](../017-online-sources/README.md) replaces them. Cover microphone and tab capture, media selection, podcasts, synchronized playback, timeline, editing, speakers, translation, exports, saved transcripts, engine controls, storage and measurements. Document manual checks where automation is unavailable.

[Review](review.md) · [Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
