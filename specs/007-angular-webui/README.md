---
status: planned
created: 2026-12-17
priority: high
depends_on:
- '006'
created_at: 2026-12-17T19:15:40.388077Z
updated_at: 2026-12-17T19:15:40.388077Z
---

# Angular WebUI migration

Implement the [reviewed design](../006-frontend-design/README.md) incrementally. Preserve the existing WebUI workflows and engine controls throughout the migration.

## Acceptance criteria

- [ ] Build shared Angular components and services with strict TypeScript, Signals and CDK. Encapsulate existing media and transcript rendering where appropriate. Keep one source of truth for runtime status from the Python API.
- [ ] Produce browser and desktop builds from the same workspace with platform-specific providers. Test the desktop adapter contract with a stand-in until [010](../010-desktop/README.md). Serve compiled browser assets from FastAPI offline without requiring Node.js at runtime.
- [ ] Integrate file transcription and live dictation over the existing API with progress, cancellation and recoverable errors. Keep local video playback in the browser and send audio blocks without uploading a copy of the video.
- [ ] Verify parity with the existing WebUI before switching over. Cover microphone and tab capture, media selection, podcasts, synchronized playback, timeline, editing, speakers, translation, exports, saved transcripts, engine controls, storage and measurements. Document manual checks where automation is unavailable.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
