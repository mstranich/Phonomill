# API and Streaming

Phonomill exposes a loopback HTTP and WebSocket API compatible with OpenAI Whisper file transcription, OpenAI Realtime transcription, and a custom low-latency streaming protocol.

![Phonomill API view](assets/screenshots/api.png)

## Whisper-compatible file transcription

Send audio or video files to `POST http://127.0.0.1:8001/v1/audio/transcriptions` (adjust the port to match your launcher).

### PowerShell (`curl.exe`)

~~~powershell
$media = (Resolve-Path -LiteralPath '.\assets\bench.wav' -ErrorAction Stop).Path
$output = Join-Path $PWD ([IO.Path]::GetFileNameWithoutExtension($media) + '.srt')

curl.exe --fail -sS http://127.0.0.1:8001/v1/audio/transcriptions `
  -F "file=@$media" -F "model=nano" -F "response_format=srt" `
  -o "$output"
~~~

### Python (OpenAI SDK)

~~~python
from openai import OpenAI

with OpenAI(base_url="http://127.0.0.1:8001/v1", api_key="local", timeout=3600, max_retries=0) as client:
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

## Custom streaming WebSocket

Connect to `ws://127.0.0.1:8001/v1/audio/transcriptions`:

~~~powershell
uv run --locked python examples/stream.py --model nano --language en
~~~

Send `{"type":"start","model":"nano","language":"en"}`, stream mono float32 PCM (16 kHz) binary frames, and receive `partial` and `final` JSON events. Send `{"type":"end"}` to flush and finish.

## OpenAI Realtime transcription (`WS /v1/realtime`)

Connect to `ws://127.0.0.1:8001/v1/realtime?intent=transcription` using the OpenAI Python SDK or a compatible WebSocket client.

- **Client events**: `session.update`, `input_audio_buffer.append`, `input_audio_buffer.commit`, `input_audio_buffer.clear`.
- **Server events**: `session.created`, `session.updated`, `input_audio_buffer.speech_started`, `input_audio_buffer.speech_stopped`, `input_audio_buffer.committed`, `input_audio_buffer.cleared`, `conversation.item.input_audio_transcription.delta`, `.completed`, `.failed`, and `error`.
- **Audio**: base64 mono PCM16 little-endian at `24000` Hz (default) or `16000` Hz.
- **Turn detection**: `server_vad` (default, fixed thresholds) or `null` (manual commit).

~~~powershell
uv run --locked python examples/realtime_mic.py --url ws://127.0.0.1:8001/v1 --model whisper-1
~~~
