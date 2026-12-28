# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

People who frequently transcribe recordings, dictate, subtitle video and process files in bulk. They want technical controls available when needed while keeping their attention on speech and words.

## Product Purpose

Turn local audio, video and live speech into accurate, reviewable text and subtitles. Opening a file and starting dictation have equal priority. Each should take one action from Home, subject to device permission and model availability.

Phonomill has six areas beside Home: Editor, Online, Batch, Watch folders, API and Settings. The same Editor serves live recordings and existing files.

## Operating Context

The browser client and external HTTP and WebSocket clients share a local Python server. Users may reserve the GPU for another application and dictate on CPU. Downloaded models remain available offline. The planned Angular client shares its workflows with a future desktop build for Windows and Linux.

## Capabilities and Constraints

- Preserve synchronized playback, timeline, waveform, speaker correction, translation, transcript recovery and text, SRT and JSON exports.
- Keep capture from microphone, application, tab and screen alongside local media and online sources, where the host supports it. Avoid copying an entire video to the server.
- Process existing files as fast as the device allows. Transcribe live audio as it arrives and pause batch work while it runs.
- Treat the JSON project as the source of truth. It links the media, words, timings, speakers and corrections. SRT is an output.
- Offer the same features in the browser and desktop builds. Use an explorer of authorized folders in the browser and the native picker on the desktop.
- Keep install, load, unload and remove distinct. Report actual worker state. Protect active and queued work and keep the transcript available when releasing memory.
- Keep the API usable without a client window. The desktop host remains open for evaluation, with pywebview preferred.

## Product Principles

- Make the two primary actions equally easy to find. Offer recovery and recent projects as soon as they exist.
- Start on the CPU with automatic language detection. Ask for a download or a permission only when an action needs it.
- Preserve the current recording and committed text through changes and failures.
- Keep technical details within reach without making configuration a prerequisite.
- Distinguish tentative words from committed text and automatic labels from manual corrections.

## Evidence on Hand

[Current workflows](docs/user-guide/README.md) · [Architecture and regression map](docs/design/frontend.md) · [Browser checks](tests/browser.py)
