---
status: planned
created: 2026-12-16
priority: high
depends_on:
- '005'
created_at: 2026-12-16T15:40:55.151599Z
updated_at: 2026-12-16T21:21:04.797308Z
---

# Integrate files, dictation and settings into the WebUI

Preserve the current workflows and the engine controls from [005](../005-modelos-memoria/README.md). A frontend framework migration remains an open option.

## Acceptance criteria

- [ ] Define and document the on-disk location and format for model, profile, thread and idle timeout preferences. Restore them across server restarts independently of model residency.
- [ ] Provide distinct actions to install, load, unload and remove models.
- [ ] Integrate files and dictation with progress and error reporting. Avoid duplicating local video files on disk.
- [ ] Run regression tests for microphone input, timeline, synchronized playback, editing, speakers, translation and export.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
