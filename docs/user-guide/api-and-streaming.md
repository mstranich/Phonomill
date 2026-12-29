# API and Streaming

Phonomill exposes a loopback HTTP and WebSocket API compatible with OpenAI Whisper file transcription, OpenAI Realtime transcription, OpenAI Text-To-Speech, ElevenLabs `stream-input`, and Deepgram Aura.

![Phonomill API view](assets/screenshots/api.png)

## Service controls and access scopes

Open **API** (`/api`) in the Desktop app to enable the HTTP/WebSocket service (default port `8232`), choose a fixed port, and optionally allow **LAN** or **Internet** access.

Phonomill enforces a 3-tier trust model across every HTTP and WebSocket request:

| Area | Desktop | Localhost (WebUI) | Remote · LAN / Internet (WebUI) |
|---|---|---|---|
| **API service (`/api`, `/api/service`)** | Full control (on/off, port, LAN, Internet) | Port, LAN & Internet (cannot disable API) | Read-only status when LAN is enabled |
| **Models, device & autostart** | Full control | Full control | Blocked (`HTTP 403`) / read-only |
| **Online sources, Batch & Watch folders** | Full control | Read-only status | Read-only status (Online hidden if disabled) |
| **Server local paths (`/api/media/*`, `/api/recent/*`)** | Full control | Allowed (same machine) | Blocked (`HTTP 403`) |
| **STT Editor, dictation, translation, `TTS Gen`, browser preferences** | Yes | Yes | Yes |

## Whisper-compatible file transcription

Send audio or video files to `POST http://127.0.0.1:8232/v1/audio/transcriptions` (adjust the port to match your launcher).

### PowerShell (`curl.exe`)

~~~powershell
$media = (Resolve-Path -LiteralPath '.\assets\bench.wav' -ErrorAction Stop).Path
$output = Join-Path $PWD ([IO.Path]::GetFileNameWithoutExtension($media) + '.srt')

curl.exe --fail -sS http://127.0.0.1:8232/v1/audio/transcriptions `
  -F "file=@$media" -F "model=nano" -F "response_format=srt" `
  -o "$output"
~~~

### Python (OpenAI SDK)

~~~python
from openai import OpenAI

with OpenAI(base_url="http://127.0.0.1:8232/v1", api_key="local", timeout=3600, max_retries=0) as client:
    with open("assets/bench.wav", "rb") as audio:
        result = client.audio.transcriptions.create(model="nano", file=audio, language="en")
    print(result.text)
~~~

### Supported fields

| Field | Values |
|---|---|
| `file` | Audio or video file (up to 2 GiB multipart request). FFmpeg decodes the first audio track. |
| `model` | Required. `nano` / `q4`, `transcribe` / `large-q4`, or `whisper-1` (uses Settings selection). |
| `language` | Optional: `ar de el en es fr it ja ko nl pl pt vi zh`. Omit for detection. |
| `response_format` | `json` (default), `text`, `srt`, `vtt`, or `verbose_json`. |
| `timestamp_granularities[]` | `segment` (default) or `word` (requires `verbose_json`). |
| `prompt`, `temperature` | Accepted for compatibility and ignored (`temperature` must be 0–1). |

## Custom streaming WebSocket (STT)

Connect to `ws://127.0.0.1:8232/v1/audio/transcriptions`:

~~~powershell
uv run --locked python examples/stream.py --model nano --language en
~~~

Send `{"type":"start","model":"nano","language":"en"}`, stream mono float32 PCM (16 kHz) binary frames, and receive `partial` and `final` JSON events. Send `{"type":"end"}` to flush and finish.

## OpenAI Realtime transcription (`WS /v1/realtime`)

Connect to `ws://127.0.0.1:8232/v1/realtime?intent=transcription` using the OpenAI Python SDK or a compatible WebSocket client.

- **Client events**: `session.update`, `input_audio_buffer.append`, `input_audio_buffer.commit`, `input_audio_buffer.clear`.
- **Server events**: `session.created`, `session.updated`, `input_audio_buffer.speech_started`, `input_audio_buffer.speech_stopped`, `input_audio_buffer.committed`, `input_audio_buffer.cleared`, `conversation.item.input_audio_transcription.delta`, `.completed`, `.failed`, and `error`.
- **Audio**: base64 mono PCM16 little-endian at `24000` Hz (default) or `16000` Hz.
- **Turn detection**: `server_vad` (default; `silence_duration_ms` configurable `150`–`5000` ms, default `990` ms via `session.update`) or `null` (manual commit).

~~~powershell
uv run --locked python examples/realtime_mic.py --url ws://127.0.0.1:8232/v1 --model whisper-1
~~~

## OpenAI-compatible Text-To-Speech (`POST /v1/audio/speech`)

Phonomill exposes local ONNX Text-To-Speech synthesis compatible with the OpenAI Speech API, plus voice and model discovery:

- `POST /v1/audio/speech` — synthesize text to `pcm`, `wav`, `mp3`, or `opus` (supports `stream_format: "audio"` or `"sse"`).
- `GET /v1/audio/voices` — list available built-in and registered voices.
- `GET /v1/models` — list installed STT (`kind: "stt"`) and TTS (`kind: "tts"`) models and aliases.

### PowerShell (`curl.exe`)

~~~powershell
curl.exe --fail -sS http://127.0.0.1:8232/v1/audio/speech `
  -H "Content-Type: application/json" `
  -d '{"model":"supertonic-3","voice":"F1","language":"en","input":"Hello from Phonomill.","response_format":"wav"}' `
  -o speech.wav
~~~

### Python (OpenAI SDK)

~~~python
from openai import OpenAI

with OpenAI(base_url="http://127.0.0.1:8232/v1", api_key="local") as client:
    with client.audio.speech.with_streaming_response.create(
        model="supertonic-3",
        voice="F1",
        input="Hello from Phonomill.",
        response_format="wav",
    ) as response:
        response.stream_to_file("speech.wav")
~~~

### Supported parameters

| Field | Values |
|---|---|
| `input` | Non-empty pronounceable text (up to `4096` characters). Markdown and emojis are stripped automatically. |
| `model` | `supertonic-3` (44.1 kHz, fast CPU realtime), `libra-tts` (24 kHz, high quality), `audio8-int4` (44.1 kHz, zero-shot voice cloning), or OpenAI aliases `tts-1`, `tts-1-hd`, `gpt-4o-mini-tts`. |
| `voice` | Model voice name (`F1`–`F5`/`M1`–`M5` for `supertonic-3`, `sofia`/`jon`/`nina`/etc. for `libra-tts`, or registered voice name for `audio8-int4`). OpenAI aliases map to the configured default. |
| `language` | Valid ISO code for the selected model, or `auto` for per-clause EN/ES detection. |
| `speed` | Number in `0.5`–`2.0` (default `1.0`). |
| `response_format` | `mp3` (default), `wav`, `pcm`, or `opus`. Streaming `pcm` returns `Content-Type: audio/pcm; rate=<sr>; channels=1` plus `X-Audio-Sample-Rate`, `X-Audio-Channels`, and `X-Audio-Format`. |
| `stream_format` | `audio` (default) or `sse`. |

## Realtime TTS WebSockets

- **Deepgram Aura compatible (`WS /v1/speak`)**: connect with `?model=supertonic-3&voice=F1&language=es&speed=1.0`. Receives `Metadata` on connect, accepts JSON commands (`{"type":"Speak","text":"Hola mundo."}`, `{"type":"Flush"}`, `{"type":"Clear"}`, `{"type":"Close"}`), and emits `Utterance`, raw binary PCM16 little-endian frames, `UtteranceEnd`, `Flushed`, and `Cleared`.
- **ElevenLabs `stream-input` compatible (`WS /v1/text-to-speech/{voice_id}/stream-input`)**: connect with `?model_id=supertonic-3&language_code=es&speed=1.0`. Accepts JSON `{"text":"Hola mundo.","flush":true}`, `{"cancel":true}`, and `{"text":""}` (end-of-stream). Returns JSON chunks with base64 PCM16 `audio`, `sampleRate`, `utteranceId`, `text`, `language`, `samples`, `durationMs`, `utteranceFinal`, and `isFinal`.
