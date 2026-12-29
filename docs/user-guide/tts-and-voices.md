# Text-To-Speech and Voices

Use **TTS Gen** (`/tts`) to synthesize speech locally with ONNX models, preview and scrub the generated audio on the tape strip, save audio files, and clone voices without sending audio to external services.

## Local ONNX TTS models

Install any of these models from **Settings → Models** (`/settings/models`) or via `phonomill models install <key>`.

| Model | Key | Disk size | Sample rate | Languages | Voices | License | Recommended device |
|---|---|---:|---:|---|---|---|---|
| **Supertonic 3** | `supertonic-3` | ~383 MB | 44.1 kHz | 31 languages (incl. ES+EN) | `F1`–`F5`, `M1`–`M5` | BigScience Open RAIL-M (Attachment A restrictions) | **CPU** (fast realtime, 0 MB VRAM; also CUDA & optional Intel iGPU) |
| **Libra-TTS 0.3B** | `libra-tts` | ~1.63 GB | 24 kHz | 16 languages (incl. ES+EN) | `sofia`, `jon`, `nina`, `bob`, `aliya`, `maya`, `sam`, `omar` | Apache-2.0 | **GPU (CUDA)** (also runs on CPU) |
| **Audio8 0.6B INT4** | `audio8-int4` | ~968 MB | 44.1 kHz | 13 languages (incl. ES+EN) | Zero-shot voice cloning | Apache-2.0 | **CPU** or **GPU (CUDA)** |

All three engines support English, Spanish, and single-turn Spanish + English code-switching. Markdown formatting and emojis are cleaned automatically, and inputs up to `4,096` characters are accepted per request.

## Generate speech in `TTS Gen`

1. Open **TTS Gen** in the sidebar. Its status LED lights up whenever speech generation is active (from the UI or from API/WebSocket clients).
2. Type or paste text into the composer area.
3. Choose **Model / Quality**, **Voice**, **Language**, and **Speech speed** (`0.5×`–`2.0×`; double-click the slider to reset to `1.00×`).
4. Click **Generate Speech**. While generating, the button switches to **Stop** so you can cancel immediately.
5. Once generated, the **Generated tape** strip displays the waveform, duration, and measured real-time factor (**RTF**):
   - Click anywhere on the tape to seek.
   - Click **Play** / **Pause** to listen.
   - Choose `WAV`, `MP3`, or `Opus` and click **Save as…** to download the audio. (`MP3` and `Opus` encoding use FFmpeg.)

## Zero-shot voice cloning (`Audio8 0.6B INT4`)

`Audio8 0.6B INT4` synthesizes speech in the voice of a short `.wav` reference clip (`0.5–30 s`, recommended `3–15 s`) paired with the exact transcript of the words spoken in that clip.

### Option 1: One-shot reference audio in `TTS Gen`

1. Select **Audio8 0.6B INT4** in **Model / Quality**.
2. In **Voice**, select **Reference audio file…** and click **Choose file…** to pick a `.wav` recording.
3. If the clip is longer than `30 s`, adjust **Start (s)** and **End (s)** to select a window up to `30 s`.
4. Click **Transcribe** to auto-fill the reference transcript using Phonomill's STT engine, or type/edit the exact spoken words manually.
5. Enter your target text and click **Generate Speech**.

### Option 2: Register reusable voices in `API`

To reuse a cloned voice by name across `TTS Gen` and API/WebSocket clients:

1. Open **API** (`/api`) in the sidebar and locate **Registered Voices (Audio8)**.
2. Click **+ Register voice…**, choose a `.wav` file, trim if over `30 s`, and transcribe or enter the exact reference transcript.
3. Enter a **Voice name** (`1–64` alphanumeric characters) and click **Register voice**.
4. Use that name as `voice` in `POST /v1/audio/speech` or as `voice_id` in WebSocket TTS requests.

> **Privacy and storage**: Phonomill stores only the encoded codec tokens (`codes.npy` and `voice.json`) under `%LOCALAPPDATA%\Phonomill\models\tts_voices\<name>\` (or `models/tts_voices/<name>/` when running from source). The raw reference `.wav` file is discarded immediately after encoding.
