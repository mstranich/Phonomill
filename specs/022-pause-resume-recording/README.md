---
status: complete
created: 2026-12-26
priority: medium
depends_on:
- '002'
- '007'
created_at: 2026-12-26T16:12:47.000000Z
updated_at: 2026-12-26T19:16:36.000000Z
completed_at: 2026-12-26T19:16:36.000000Z
---

# Pause and resume an unsaved live recording

Live dictation sessions sometimes need brief interruptions (for example, confidential remarks or short breaks) without ending the session or saving partial files. Separate Pause from Stop so the user can interrupt capture and resume the same unsaved recording in one action.

## Acceptance criteria

- [x] Separate **Pause** from **Stop** during live recording: Pause releases the microphone, stops the red recording indicator, shows an explicit Paused state (color and label), freezes the elapsed clock, and offers **Resume** and **Stop**.
- [x] Keep already-committed text editable and recorded audio playable while paused.
- [x] **Resume** appends new audio cleanly to the end of the current recording (without recording intermediate silence), continues the elapsed clock from the accumulated duration, starts a new paragraph/segment in the transcript, and preserves prior manual edits.
- [x] Support multiple Pause/Resume cycles within the same unsaved session; **Stop** finalizes the session so the concatenated audio and transcript save as a single recording, and unsaved progress remains protected against unexpected close or failure.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
