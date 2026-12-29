---
status: archived
created: 2026-12-28
priority: high
tags:
- feature
- tts
- realtime
depends_on:
- '005'
- '009'
- '024'
created_at: 2026-12-28T15:46:00Z
updated_at: 2026-12-29T16:20:00Z
---

# Implement Text-To-Speech with realtime streaming support

Add local Text-To-Speech (TTS) synthesis to Phonomill with low-latency realtime audio streaming, completing Phonomill's bidirectional speech pipeline alongside STT and realtime transcription so both desktop users and external LLM harnesses can use Phonomill for hearing and speech.

## Acceptance criteria

- [x] Integrate ONNX-native local TTS models (`Supertone/supertonic-3` for fast CPU realtime, `Ekam/Libra-TTS` for highest quality, and `Edge0/Audio8-TTS-Preview-0.6B-ONNX-INT4` for high quality + zero-shot voice cloning) into Phonomill's catalog, lazy loading, and memory management (`phonomill/runtime.py`, `phonomill/catalog.py`) without requiring PyTorch.
- [x] Run TTS in an independent resident worker with independent device selection (`CPU`, `CUDA` when available, and optional `iGPU` where supported) so STT and TTS can stay resident concurrently without turn-taking reload latency, support barge-in, and leave dGPU VRAM free for an external local LLM.
- [x] Provide an OpenAI/Speaches-compatible HTTP synthesis endpoint (`POST /v1/audio/speech`) supporting model, voice, input text, speed, and output formats (`pcm`, `wav`, `mp3`, `opus`), including chunked HTTP streaming (and optional `stream_format="sse"`), plus voice/model discovery (`GET /v1/audio/voices`, `GET /v1/models`).
- [x] Provide realtime streaming TTS WebSocket adapters over a single internal incremental synthesis pipeline (incremental text input → clause buffering → low-latency PCM16 audio chunks out, with instant cancellation/barge-in and end-of-stream signaling):
  - ElevenLabs `stream-input` compatible (`WS /v1/text-to-speech/{voice_id}/stream-input`) for broad external voice-harness and SDK compatibility.
  - Deepgram Aura compatible (`WS /v1/speak`) with `Speak` / `Flush` / `Clear` / `Close` control events and raw binary PCM16 frames without base64 overhead.
- [x] Support multiple voices, languages (at minimum English and Spanish, including single-turn ES+EN code-switching), quality/model selection, and speech speed, exposed via API and selectable in the UI.
- [x] Respect existing API switch, network scope, origin checks, worker reservation, and bounded buffers/timeouts.
- [x] Replace `Settings > Speech model` with a dedicated **`/settings/models`** Model Manager page separating **Transcription Models** (STT) and **Speech Models** (TTS), where each model offers **`Load` / `Unload` | `Remove` | `Benchmark`** (with hardware-aware device choice and guidance in `Benchmark`).
- [x] Split `Settings > Processing` into **`Speech-To-Text Processing`** and **`Text-To-Speech Processing`** with independent device, thread, idle-unload, and default model/voice/speed controls.
- [x] Rename sidebar **`Editor`** to **`STT Editor`** and add **`TTS Gen`** (`/tts`) directly below it with a live status LED indicating active speech generation.
- [x] Build the **`TTS Gen`** workspace with text input, voice, language, quality/model, speech speed, primary **`Generate Speech`** (switching to red **`Stop`** while running), and a scrubbable tape playback strip (`<app-tape>`) with **`Play`** and **`Save as…`**.
- [x] Support **voice cloning** for cloning-capable models (`Audio8-0.6B-ONNX-INT4`) via a `Clone voice` dialog with reference file selection, duration validation (`0.5–30 s`, with interactive `<app-tape>` trim window and explicit notice when `> 30 s`), optional one-click STT auto-transcription of the reference clip, and voice profile management.
- [x] List all TTS model licenses (`Apache-2.0`, `BigScience Open RAIL-M` with Attachment A notice) in `Settings > About` (`Licenses and credits`) and create/update the repository `LICENSE` file accordingly.
- [x] Automated tests cover HTTP synthesis, both realtime WebSocket adapters, cancellation/barge-in, per-model benchmark endpoint, error handling, and memory/worker cleanup. Record empirical TTFB/RTF findings in `docs/research/tts.md`.
- [x] Document supported TTS models, voices, API usage, realtime WebSocket protocols, and examples in `docs/`.

## Design

### Backend & Streaming Architecture

- **Candidate models (empirically validated in [docs/research/tts.md](../../docs/research/tts.md)):**
  - **`Supertone/supertonic-3`** (ONNX, OpenRAIL-M): default **Fast CPU Realtime** engine (RTF ~0.28–0.30 on CPU, ~515 MiB RAM, 0.9 s load, 44.1 kHz, 31 languages, ES+EN code-switching, 0 MB dGPU VRAM).
  - **`Ekam/Libra-TTS`** (ONNX, Apache-2.0): **High Quality** engine (RTF ~1.07 on warm CPU, ~0.81 on CUDA ONNX, 24 kHz, 16 languages, ES+EN code-switching).
  - **`Edge0/Audio8-TTS-Preview-0.6B-ONNX-INT4`** (ONNX INT4, Apache-2.0): **High Quality + Zero-Shot Voice Cloning** engine (RTF ~1.22 on CPU, ~1.85 GiB RAM, 44.1 kHz, native PCM streaming, ES+EN code-switching).
- **Runtime & memory:** Register TTS models in the existing catalog and run them in a dedicated resident TTS worker alongside the STT worker, with independent device selection (`cpu`, `cuda`, optional `igpu` via `DeviceStrategy`—shipping `CPU` and `CUDA` active out of the box and exposing `iGPU` only when an optional OpenVINO runtime is detected), idle unloading, and bounded RAM/VRAM usage so both STT and TTS can remain loaded concurrently while an external local LLM uses the dGPU.
- **Self-contained ONNX runners:** Implement thin, self-contained ONNX runners in `phonomill/tts/` (adding only lightweight `tokenizers` and `scipy` to `pyproject.toml`, zero PyTorch) so Phonomill controls SHA-256 catalog downloads, cooperative cancellation, and avoids upstream `onnxruntime` CPU/GPU package collisions.
- **Streaming pipeline:** Implement one internal incremental TTS pipeline that buffers incoming text tokens up to short natural clause/sentence boundaries, starts synthesis before the full text arrives, streams PCM16 audio frames as soon as they are generated, and supports immediate cancellation (`clear` / `cancel`) for barge-in.
- **API compatibility:** Expose thin protocol adapters over the shared streaming pipeline:
  - **HTTP (OpenAI / Speaches compatible):** `POST /v1/audio/speech`, `GET /v1/audio/voices`, `GET /v1/models` (drop-in for OpenAI SDK clients by changing only base URL, key, and model/voice; OpenAI aliases `tts-1`, `tts-1-hd`, `gpt-4o-mini-tts` and `alloy`/`echo`/`nova`/etc. resolve to the default TTS model/voice configured in Settings, mirroring `whisper-1` in STT).
  - **WebSocket (ElevenLabs `stream-input` compatible):** `WS /v1/text-to-speech/{voice_id}/stream-input` for incremental JSON text chunks (`text`, `try_trigger_generation`, `flush`) returning base64 audio chunks (`audio`, `isFinal`).
  - **WebSocket (Deepgram Aura compatible):** `WS /v1/speak` for `Speak` / `Flush` / `Clear` / `Close` JSON commands returning raw binary PCM16 frames and status events (`Flushed`, `Cleared`).
- **Voice cloning storage:** Store encoded `Audio8` voice profiles under `PHONOMILL_MODELS_DIR/tts_voices/<name>/` (codec codes + metadata only) and discard the raw reference WAV after encoding for privacy and disk hygiene.
- **Delivery scope:** Implement all 3 TTS engines (`supertonic-3`, `libra-tts`, `audio8-0.6b-int4` + Voice Cloning), HTTP/WS APIs, `/settings/models`, Settings split, `TTS Gen` (with auto-play on first audio chunk while streaming onto `<app-tape>`), and `LICENSE` together in one complete deliverable.

### UX & UI Shape (Operate mode · "The Tape and the Page")

1. **Job & audience:** Local desktop/browser users and voice-agent builders who need to test, generate, and save speech locally, configure STT and TTS hardware independently, and audit model licenses and real hardware speed without leaving Phonomill. Mode: **Operate** (precision, restraint, scanability; adheres strictly to [DESIGN.md](../../DESIGN.md) flat Paper/Card surfaces, Recursive typography, and Named Color / Red Means Now or Wrong rules).
2. **Navigation (`app.html` & `app.routes.ts`):**
   - Rename **`Editor`** → **`STT Editor`** (route `/editor` unchanged; keeps its two LEDs for transcribing + recording).
   - Add **`TTS Gen`** (route `/tts`) directly below **`STT Editor`**, always enabled, with **one status LED** (`led`) that lights up whenever TTS synthesis is active (from UI or API/WebSocket), paired with screen-reader state text.
   - Add **`/settings/models`** route for the unified Model Manager, linked prominently from `/settings`.
3. **`TTS Gen` workspace (`/tts`):**
   - **Focal moment:** writing/pasting text on the page and hearing/scrubbing the resulting audio on the tape in one quiet view.
   - **Composer card (The Page):** large text area (`transcript`/`body` scale per *The Speech Is Larger Rule*), followed by a compact 10px-spaced control bar: **Model / Quality**, **Voice**, **Language**, and **Speech speed** (`0.5×`–`2.0×`, tabular numbers). Single primary action button **`Generate Speech`** (Tape Blue), switching in place at the same width to Signal Red **`Stop`** while generating so the user can cancel immediately.
   - **Playback strip (The Tape):** appears below the composer once audio is generated (and remains visible if a subsequent run fails). Reuses `<app-tape>` with an Ink playhead for click/drag seeking to choose where to listen from, tabular time readout, **`Play` / `Pause`**, and **`Save as…`** (WAV/MP3/Opus via browser download or desktop native save dialog).
   - **Voice cloning dialog (progressive disclosure):** shown via **`+ Clone voice…`** next to the Voice selector only when the active model supports cloning (`Audio8-0.6B-ONNX-INT4`). Lets the user pick a reference audio file, inspect/trim it on `<app-tape>` (rejects `< 0.5 s` with inline error; when `> 30 s`, auto-selects a trim window up to 30 s with an explicit notice that only the selected range is used), auto-fill or edit the required reference transcript using Phonomill's own STT (`Transcribe with STT`), name the voice, and register it (temporarily unloading the TTS session while encoding if needed, then selecting the new voice).
   - **States:**
     - *No TTS model installed:* text area remains editable; clicking `Generate Speech` prompts on-demand model download (never blocks entry).
     - *Empty input:* `Generate Speech` disabled with a quiet hint.
     - *Generating:* sidebar LED active, `Generate Speech` → red `Stop`, live progress/status bar reflects active TTS model, device, and memory.
     - *Error / cancelled:* inline error message inside card; preserves typed text and any existing audio on the tape.
4. **Model Manager (`/settings/models`):**
   - Replaces the inline `Speech model` and standalone `Benchmark` cards in `/settings`.
   - Two flat cards (no nested cards): **Transcription Models** (STT: Cohere Nano, Cohere 2B, WeSpeaker) and **Speech Models** (TTS: `Libra-TTS`, `Audio8-0.6B-INT4`, `Supertonic 3`).
   - Each model row displays name, disk size, license label, install/loaded status (with active device), inline download progress bar, and actions: **`Install`** (when missing) or **`Load` / `Unload` | `Remove` | `Benchmark`** (when installed; `Remove` uses neutral styling + confirmation, never Signal Red).
   - **`Benchmark` action:** opens a focused dialog/panel for that specific model allowing the user to pick **where to run** among hardware postures supported by both the model and the detected machine (e.g., CPU with thread count, CUDA GPU if available), displays hardware guidance (e.g., keeping dGPU free for a local LLM vs. CUDA VRAM needed), and reports **Load time, TTFA/Total, RTF, RAM/VRAM**, plus a plain-language realtime verdict.
5. **Settings split & Licensing (`/settings` + `LICENSE`):**
   - Split `Processing` into **`Speech-To-Text Processing`** and **`Text-To-Speech Processing`** (each with independent `Run on` device selector, threads, idle unload, and TTS defaults for model/voice/speed).
   - Update `Settings > About` (`Licenses and credits`) to list all TTS models with their exact licenses (`Apache-2.0` for `Libra-TTS` and `Audio8-0.6B-ONNX-INT4`, `BigScience Open RAIL-M` with Attachment A use-based restrictions notice for `Supertone/supertonic-3`), and create/update the repository `LICENSE` file.
6. **Boundaries & responsive behavior:**
   - Keep existing `/editor`, `/batch`, `/folders`, `/online`, and `/api` workflows intact; status bar continues showing model, device, and memory across all areas.
   - At `<= 860px`, sidebar collapses to menu, composer controls stack to 44px touch targets, and model action rows wrap cleanly without hiding actions behind hover.

## Plan

- [x] Evaluate candidate local TTS models/engines for Spanish/English quality, code-switching, latency (TTFB/RTF), licensing, and CPU/iGPU/CUDA execution; recorded in [docs/research/tts.md](../../docs/research/tts.md).
- [x] Integrate TTS model catalog entries (`supertonic-3`, `libra-tts`, `audio8-0.6b-int4`), download/management, per-model benchmark API, and dedicated TTS worker lifecycle with independent device selection.
- [x] Implement shared incremental text-to-PCM streaming pipeline with clause buffering and cancellation/barge-in.
- [x] Implement `POST /v1/audio/speech`, `GET /v1/audio/voices`, and `GET /v1/models`.
- [x] Implement realtime WebSocket adapters (`WS /v1/text-to-speech/{voice_id}/stream-input` and `WS /v1/speak`).
- [x] Build `/settings/models` Model Manager (Transcription Models + Speech Models with Load/Unload, Remove, and hardware-aware Benchmark), split Settings Processing into STT & TTS cards, and update `Settings > About` + repository `LICENSE`.
- [x] Rename `Editor` → `STT Editor`, add `TTS Gen` (`/tts`) with live LED below it, and implement the composer + scrubbable `<app-tape>` playback and `Save as…` flow.
- [x] Add automated tests, latency benchmarks, and user/API documentation.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
