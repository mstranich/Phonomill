---
status: complete
created: 2026-12-16
priority: high
depends_on:
- '005'
created_at: 2026-12-16T15:40:55.151599Z
updated_at: 2026-12-19T14:07:56.831705Z
completed_at: 2026-12-19T14:07:56.831705Z
transitions:
- status: in-progress
  at: 2026-12-17T22:04:46.033137Z
- status: complete
  at: 2026-12-19T14:07:56.831705Z
---

# Frontend architecture and UX design

Plan the Angular migration around the working WebUI and the [005 engine controls](../005-modelos-memoria/README.md). Deliver the design for review before implementation.

## Acceptance criteria

- [x] Use Impeccable to capture product goals, review existing workflows and propose a visual design. Document the design system and show the transcription workspace, live recording and model dialog in idle, busy and error states. Add Home on first run and on return, the Editor with video, and one view each for Online, Batch, Watch folders, API and Settings.
- [x] Define the user flow from first run to a saved project, the navigation and the controls retired from the current WebUI.
- [x] Map existing interactions to components and regression checks. Identify reusable audio, playback, timeline, speaker and editing code. Document where high-frequency rendering stays outside Angular state updates.
- [x] Diagram the Angular architecture in PlantUML and SVG. Use strict TypeScript, Signals for UI state, Angular CDK for accessible interactions and custom styles. Define the HTTP and WebSocket services.
- [x] Specify browser and desktop build configurations in one Angular workspace. Share views and application logic. Define platform adapters for opening files, capture and saving, including unavailable capabilities. Keep native access out of the browser build.

[Design system](../../DESIGN.md) · [Prototype](../../docs/design/prototype/index.html) · [Architecture and workflow review](../../docs/design/frontend.md) · [Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
