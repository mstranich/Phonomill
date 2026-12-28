# Frontend design · 006

[Card](../../specs/006-frontend-design/README.md) · [PlantUML](frontend.puml) · [Existing browser checks](../../tests/browser.py)

![Shared application with browser and desktop providers](frontend.svg)

## Current workflow review

Chrome at 1240 × 780, installed Nano and 2B, CPU server, fresh browser profile. The workspace keeps source, playback, transcript and export together. Preserve that continuity and the ability to change the engine without losing an edit.

| Observed | Proposed change | Review check |
|---|---|---|
| The media selector displays an example title. Opening a local file is inside it. | Open files from Home. Retain drop. Move podcasts to Online and retire the examples. | A first-time user can open media without knowing the example title is a menu. |
| Empty transcript space is large while inactive exports compete with source controls. | Use empty space for starting work. Keep view controls stable when words arrive. | No layout jump on first partial. Only committed text can be exported. |
| Disabled CUDA options take vertical space on CPU. The sticky footer overlaps the precision section at this height. | Show device-specific fields on demand. Keep draft choices and scroll the body independently of the footer. | At 780 px and 200% zoom keyboard focus remains visible through the last field. |
| Installed size, model selection and live residency have different meanings. | Label disk state and the running worker separately. Show deferred unload as pending. | A refresh after Unload shows the saved choice without creating a worker. |

## Interaction brief

[Product goals](../../PRODUCT.md) · [User flow](user-flow.puml) · Operate mode for frequent transcription and editing.

Evolve the existing identity. The [design system](../../DESIGN.md) documents it. Open the [prototype](prototype/index.html) in a browser to review every view, state and theme. It needs no server.

### First run and return

![From Home to a saved project](user-flow.svg)

Home has no setup wizard. On first run it shows **Open file**, **Record live** and the model that will be used, with its download size. Later it adds an unsaved recording, if there is one, and recent projects with **Resume** for interrupted work.

- Start with Nano on the CPU and automatic language detection. Mention a detected NVIDIA GPU next to **Change**.
- If the model is missing, ask once before downloading. Open the file immediately, allow playback and start transcription when the model is ready.
- Request capture permission from the click. If the model is missing, record and transcribe afterwards.
- After a live recording ask whether to save or discard it. Keep a recoverable copy until the user decides.

### Navigation

A fixed side bar shows an icon and a name for each area. Switching areas never interrupts recording, playback or the queue. Narrow windows collapse it into a menu.

| Area | Purpose | Card |
|---|---|---|
| Home | Open, record, recover and continue | 007, 011 |
| Editor | Review and correct the current recording or project. Disabled until there is one. A red dot pulses over its icon while recording. | 007, 018 |
| Online | Podcasts, RSS, YouTube and Spotify links | 017 |
| Batch | Queue that can be reordered, progress, retry and **Open in Editor** | 013 |
| Watch folders | Rules per folder. Jobs enter the Batch queue. | 014 |
| API | Whisper-compatible access for external clients, address, port and startup | 015 |
| Settings | Model, memory, downloads, storage, Benchmark and credits | 009 |

In 007, ship the reordered areas in the shell with simple "coming soon" alerts or placeholders (fake doors) for areas that are not yet implemented, while keeping all existing functionality working.

### Editor

From top to bottom:

1. Project name, length and **Options**. For live audio, the source, **Record** or **Stop**, elapsed time and input level replace the name and length, in that order.
2. Video, when present, beside the active subtitle in large text. The video can be hidden or floated in picture-in-picture.
3. Tape with the whole waveform, time scale and one color per speaker, followed by playback controls.
4. **Script**, **Timeline** and **Tracks**. Script is for reading and correcting. Timeline places each word in time. Tracks assigns speakers and replaces Who's who.

All parts share one playhead and selection. **Export** offers SRT and JSON. Copy text from the context menu or with the keyboard.

### Status bar

Every area shares a bar with the model and device, RAM, VRAM, speed and CPU load. Hover or focus reveals the details: worker and total memory, stage timings, tokens, **Change** and **Unload**. Keep actions reachable by keyboard and touch, so open them in a popover on activation. The bar replaces the Measurements panel.

### Retired from the current WebUI

| Control | Replacement |
|---|---|
| Play along and Run ahead | Implied by the source: live audio or an existing file |
| Bundled examples | None. The short clip remains for Benchmark. |
| Copy link and settings in the address | None |
| Tagline and footer credits | Licenses and credits in Settings |
| Measurements | Status bar. Benchmark moves to Settings. |
| Who's who | Tracks |

### States

| Surface | Idle | Busy | Error and recovery |
|---|---|---|---|
| File workspace | Pick a file or drop media. Cancelling preserves the open document. | Keep playback and seeking available. Show completed duration and total. Save finalized segments as they arrive. | On disconnect retain committed words and playback position. Offer resume from saved blocks. For an unreadable file offer another source. |
| Live recording | Start using the last input. Expose device choice separately. | Show recording state, elapsed time, input activity, tentative text and Stop. Show that Batch is paused. On stop, distinguish finalizing from recording. | Permission denied returns to input selection. On interruption stop capture, keep confirmed turns and explain any missing tail. |
| Model dialog | Separate installed size, active worker and editable choices. Reveal advanced controls as needed. | Show download bytes or load progress and distinguish pending release. Keep dismissal available without cancelling a job. | Keep draft on conflict. Offer CPU on CUDA failure. If the disk is full, retain installed files and allow retry. |

| Prototype view | States |
|---|---|
| Home | [First run](prototype/index.html#home-first) · [On return](prototype/index.html#home-return) |
| Transcription | [Idle](prototype/index.html#file-idle) · [Getting the model](prototype/index.html#file-download) · [Busy](prototype/index.html#file-busy) · [Error](prototype/index.html#file-error) · [With video](prototype/index.html#editor-video) |
| Live recording | [Idle](prototype/index.html#live-idle) · [Busy](prototype/index.html#live-busy) · [Error](prototype/index.html#live-error) · [Finished](prototype/index.html#live-save) |
| Model dialog | [Idle](prototype/index.html#model-idle) · [Busy](prototype/index.html#model-busy) · [Error](prototype/index.html#model-error) |
| Other areas | [Online](prototype/index.html#online) · [Batch](prototype/index.html#batch) · [Watch folders](prototype/index.html#folders) · [API](prototype/index.html#api) · [Settings](prototype/index.html#settings) |

Test an empty workspace, short utterance and two-hour file. Check keyboard order, permission prompts, resize, zoom, reduced motion and loss of focus. Announce starts, stops, final results and failures once. Avoid screen-reader announcements for each token or memory sample.

## Application boundaries for 007

One Angular workspace, strict TypeScript and standalone components. Use Signals for observable UI state, computed values for action availability and CDK for focus, overlays and keyboard navigation. Keep custom presentation. A dialog owns a draft until confirmation. Restore focus on dismissal and never replace the current media element when applying engine settings.

| Owner | Reuse from current client | Regression evidence required before cutover |
|---|---|---|
| SourcePicker and MediaSession | picker.js, podcasts.js, decode.js, asr.js | File, drop, video playback, podcast, cancel picker. Check that video bytes are never posted. |
| Dictation and CapturePort | live.js, loudness.js, fakemic.js | Select mic, deny permission, stop tab sharing, disconnect, flush final text and replay recording. Run synthetic input plus manual physical capture. |
| Transport, Tape and TimelineHost | overview.js, silence.js, transcript.js | Seek during recognition, change speed, skip pauses, switch Script/Timeline, waveform, full screen and follow current word. |
| TranscriptEditor and SpeakerTracks | transcript.js, who.js, speakers.js, voicemap.js | Drag and Shift-select words, rename and reassign speakers. Retain edits after engine changes and reopening saved media. |
| Translation and Export | translation.js, mt.js, words.js, export handlers in main.js | Offline direct and pivot translation, missing package, copy text/link, SRT cue order and JSON speaker map. |
| EngineDialog, StatusBar, Storage and Benchmark | engine.js, modelstore.js, downloads.js, meters.js, benchmark.js | Installed versus loaded, idle release, switch model, download failure, busy worker, memory unknown, benchmark. |
| Home, SessionStore and Help | store.js, walk.js, preference handlers in main.js | Read existing IndexedDB transcripts at the same origin, resume partial work, retain user preferences, replay the tour. |

Start with wrappers around existing renderers. Give each host an isolated DOM subtree. Run audio sampling, meter painting, scroll tracking and animation frames outside Angular change detection. Keep PCM buffers, canvas geometry and per-frame time in the renderer. Publish discrete seek, selection, final segment and transport events. Coalesce partial previews and never drop final events. Release listeners, frames, streams, object URLs and sockets on teardown. Test repeated open/close cycles and profile a long recording while selecting text.

## Server ownership

| Client | Existing contract | State rules |
|---|---|---|
| EngineClient | GET /api/engine and /api/usage, POST /api/load and /api/unload | Keep selected options, loaded worker and dialog draft separate. Ignore stale polls. On 409 retain the draft and report active jobs. An unavailable reading differs from zero. |
| PackageClient | GET /api/models, POST or DELETE /api/models/{key} | Read NDJSON progress, refresh inventory after completion or error. Confirm file removal separately from unloading. |
| SpeechSession | WebSocket /v1/audio/transcriptions | Wait for ready. Use live for dictation and chunks for scheduled file blocks. Keep one socket per job. Add block offsets once. Replace tentative text by turn ID. Send end to flush, cancel to abort. Keep committed work on failure. |
| LanguageClient | POST /api/voice and /api/translate | Keep speaker assignments when translation fails. Reject late results from a previous document. |
| BatchClient | GET /api/batch, /api/batch/{id}/{action}, PUT /api/batch/order and /api/batch/open | Poll the queue only while the page is visible, reorder waiting jobs, pause, resume, cancel, retry, replace, remove and open finished jobs in the Editor. Files enter from the desktop app, never through HTTP. Ignore stale polls and keep the running job first. |

Use the existing same-origin transport and X-Phonomill header for internal mutations. The multipart HTTP endpoint remains available for external clients. Browser playback uses local media and sends PCM. The server owns inference and model memory. Persistent engine preferences belong to 009. The WebUI transcribes through `/v1/audio/transcriptions`, so the API switch in 015 must only reject external clients.

## Build targets

Build one application with two named Angular CLI configurations. Replace only the platform provider entry at build time. Emit separate directories and package the compiled browser output with FastAPI. Node is a development dependency. Test both builds offline and check that the browser bundle excludes the native bridge.

| Contract | Browser | Desktop |
|---|---|---|
| OpenMedia | User-selected File or drop in 007. 010 adds the explorer of authorized folders, which supplies a server-side reference. Revoke Blob URLs on release. | Owned picker returns an opaque reference to authorized media. Resolve locally for playback, seeking and inference in 008. |
| Capture | Request microphone or tab access in the user gesture. | Probe host capabilities and request supported inputs. Explain unavailable capture and offer another source. |
| Save | Browser download. From 011, save next to media opened through the explorer. | Owned save dialog and explicit overwrite consent. Cancellation leaves the document unchanged. |

Use a test provider in 007. Card 008 evaluated pywebview and chose it with the system WebView2 on Windows; Linux is not verified. Expose narrowly scoped operations only to the packaged app. Reject arbitrary paths, expired references and foreign origins. If the bridge is unavailable, preserve the current document and offer browser-compatible operations. Closing a window must leave the independent service running. Batch files enter only through the packaged app's pickers; the browser bundle carries no native-bridge words and shows one sentence pointing to the desktop app.
