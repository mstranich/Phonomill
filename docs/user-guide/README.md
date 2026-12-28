# Earforge user guide

Turn a local audio or video file into a transcript or a subtitle file. For a first run, try the bundled `assets/bench.wav` recording.

| I want to… | Start here |
|---|---|
| Listen, review words and correct speaker labels | [Use the WebUI](#use-the-webui) |
| Create subtitles without opening a browser | [Save an SRT with PowerShell](#save-an-srt-with-powershell) |
| Get plain transcript text from another application | [Use the Python SDK](#use-the-python-sdk) |
| Connect an existing transcription client | [Configure a compatible client](#configure-a-compatible-client) |
| Receive text while audio is playing | [Stream audio](#stream-audio) |
| Process many files without watching each one | [Process a batch](#process-a-batch) |
| Fix a failed request | [Troubleshooting](#troubleshooting) |

## Install with Scoop (Windows)

Install Earforge on Windows 11 x64 without Python, uv, Node.js or elevation. Scoop also installs FFmpeg from the `main` bucket as a dependency.

~~~powershell
scoop bucket add earforge https://github.com/earforge/earforge
scoop install earforge
~~~

For NVIDIA GPU acceleration (CUDA 12), install the companion CUDA package:

~~~powershell
scoop install earforge-cuda
~~~

### Launch, update and remove

- **Desktop app**: Open **Earforge** from the Start menu (`earforge.exe`), or run `earforge --tray` to start minimized in the system tray.
- **Command line**: Run `earforge models list`, `earforge models install q4`, or `earforge --no-open`.
- **Update**: `scoop update earforge` (and `scoop update earforge-cuda` if installed).
- **Remove**: `scoop uninstall earforge` (and `scoop uninstall earforge-cuda`).

Models are stored in `%LOCALAPPDATA%\Earforge\models` (override with `EARFORGE_MODELS_DIR`). Models, settings, projects, batch queues and recent files are kept outside the Scoop app directory and survive both updates and uninstallation.

### Disk usage

| Component | Approximate size |
|---|---|
| Base app (`earforge`) | ~146 MB installed (~65 MB download) |
| CUDA 12 libraries + provider (`earforge-cuda`, optional) | ~2.7 GB installed (~1.8 GB download) |
| Cohere Nano Q4 (`q4`) | ~522 MB |
| Cohere Transcribe 2B (`large-q4`) | ~2.55 GB |
| Speaker embedding (`voice`) | ~27 MB |
| Translation runtime (`rt`) + one language pair | ~5–55 MB |

## Start Earforge on Windows (from source)

Run commands from the Earforge project folder in PowerShell. If Earforge is already running, use the address printed by its launcher and skip to your task.

### First run

Install uv and make sure it is on PATH. Earforge runs without Node.js. Existing translation packages stay on disk when you upgrade. The file API also needs FFmpeg with the `fd` input protocol. Chrome is the tested browser. CPU recognition works without a GPU.

~~~powershell
uv --version
ffmpeg -hide_banner -protocols | Select-String '^\s+fd$'
uv sync --locked
uv run --locked earforge models install q4
uv run --locked earforge models list
~~~

The FFmpeg check should print `fd` under the supported protocols. The model list shows installed and total sizes. Matching values for `q4` mean Nano is installed. The first setup may download dependencies and weights. Once installed, local file transcription works offline.

| Optional feature | Install from PowerShell |
|---|---|
| Cohere Transcribe 2B | `uv run --locked earforge models install large-q4` |
| Speaker grouping in the WebUI | `uv run --locked earforge models install voice` |
| English and Spanish translation in the WebUI | `uv run --locked earforge models install rt en-es es-en` |

### Start and stop

~~~powershell
.\serve.ps1 --port 8001
~~~

Keep this terminal open. The desktop window opens by default and hosts the same app. Use `--webui` to open the browser at [localhost:8001](http://localhost:8001/) instead, or `--no-open` to start only the server. Closing the window leaves the server running until you press **Ctrl+C** in this terminal. Use a second terminal for API requests.

If you change the port, replace `8001` in all examples. Open the same browser profile, hostname and port each time to access saved transcripts, names and preferences.

## Control speech memory

Open **Change** to choose the speech model and device. **CPU** uses system RAM. **GPU** uses NVIDIA CUDA and VRAM, with some work still in RAM. Select the encoder precision and decoder device when using CUDA. Click **Load** to apply changes. Selecting a different model or device replaces the previous speech process.

- **Unload** is available in the header and in **Change**. It releases speech and voice memory as soon as active and queued jobs finish. Stop live dictation to release its reservation. The server, translation packages and installed files remain available.
- **Automatic unload** defaults to 600 seconds after the last job. Set it to 0 to keep the worker resident. Refreshing the page shows the current state without loading an unloaded model. The next transcription starts it automatically.
- The status line shows the actual worker and its RAM and VRAM. Some Windows drivers cannot report per-process VRAM. **Measurements** also shows total GPU use across applications.
- **Remove** deletes installed files. Use **Unload** to free memory without having to download them again.

The server remembers engine choices until it stops. Other clients can use another model or device. Incompatible jobs wait for the current session to finish.

## Use the WebUI

The desktop window (the default launcher) and the browser show the same WebUI.

1. Select **Change**, choose **Nano** and **CPU**, then **Load**. Wait for the ready message. Changing the engine keeps the current media and transcript open.
2. Select **Media** and **Run ahead** to process the full file as quickly as possible. Choose **Play along** instead to listen as the transcript appears.
3. Under **Options**, set **Language** to **Detect** or choose the spoken language. **Verbatim** aims to preserve repetitions and fillers. **Clean** may still retain some fillers. Enable **Tell speakers apart** before opening the file if you need speaker labels.
4. Open the media picker and choose **Open a file…** or drop the file onto the page. Wait for **Done** before exporting the full transcript.
5. Use **Play** to listen and **Timeline** to inspect timing. In **Script**, click a speaker label to name it. To reassign words, drag across them or click the first word and Shift-click the last. Choose a speaker or **Someone new**.
6. Select **Subtitles (SRT)**, **JSON** or **Copy text**. Find downloads in the location selected by your browser.

If a file stops before **Done**, open it again and select **Resume** to transcribe only the missing parts. Resume continues with the model that started the file. When another model is selected, Earforge asks whether to continue with the original model or retranscribe the whole file with the selected one, so a transcript never mixes models by accident.

**Keep the WebUI JSON if speaker labels matter.** It includes segments, timed words and the speaker map when enabled. The current SRT export contains timed text only. Check short replies and similar voices manually before relying on assignments.

### Edit subtitles in the Timeline

Open **Timeline** with a loaded project to edit cue text, timing and layout. Click a cue bar to select it, then type in the subtitle box (commit on blur or **Ctrl+Enter**). Drag a cue's edges to move its start and end. **S** splits the selected cue, **M** merges it with the next, **[** and **]** move the start, `,` and `.` move the end, and **Ctrl+Z** / **Ctrl+Shift+Z** undo and redo. These shortcuts work only in the Timeline view. The **Subtitle limits** panel sets the warning thresholds; defaults are 42 characters per line over at most 2 lines, 0.8–7 seconds per cue, and 17 characters per second, stored in your browser with a **Reset** button.

To use subtitles in a media player, put `video.srt` beside `video.mp4`. If the player does not load it automatically, select the SRT from its subtitle menu.

## Save an SRT with PowerShell

This example uses the bundled recording and writes `bench.srt` to your current directory. Replace the input path with your audio or video file. The command refuses to overwrite an existing subtitle file.

~~~powershell
$media = (Resolve-Path -LiteralPath '.\assets\bench.wav' -ErrorAction Stop).Path
$output = Join-Path $PWD ([IO.Path]::GetFileNameWithoutExtension($media) + '.srt')
if (Test-Path -LiteralPath $output) { throw "File already exists: $output" }

curl.exe --fail -sS http://127.0.0.1:8001/v1/audio/transcriptions `
  -F "file=@$media" -F "model=nano" -F "response_format=srt" `
  -o "$output"
if ($LASTEXITCODE -ne 0) { throw "Transcription failed" }
Get-Content -LiteralPath $output -Encoding utf8 -TotalCount 4
~~~

The output uses the input filename and the current working directory. To specify Spanish, add `-F "language=es"` before `-o`. Omit the language for automatic detection. The first subtitle should contain a number, a time range and text.

~~~text
1
00:00:01,240 --> 00:00:05,990
Appropriate use of blogs can empower students to become more analytical and
~~~

To inspect a JSON response or read a server error, run this shorter request.

~~~powershell
curl.exe -sS http://127.0.0.1:8001/v1/audio/transcriptions `
  -F "file=@assets/bench.wav" -F "model=nano"
~~~

## Use the Python SDK

The project development environment includes the OpenAI SDK. Save this example as `transcribe.py` in the project root and run `uv run --locked python transcribe.py`. Replace the input filename as needed.

~~~python
from openai import OpenAI

with OpenAI(base_url="http://127.0.0.1:8001/v1", api_key="local", timeout=3600, max_retries=0) as client:
    with open("assets/bench.wav", "rb") as audio:
        result = client.audio.transcriptions.create(model="nano", file=audio, language="en")
    print(result.text)
~~~

For subtitles, add `response_format="srt"` to the request. The SDK then returns a string. Replace `print(result.text)` with `print(result)` or save the string as UTF-8.

## Configure a compatible client

| Setting | Value |
|---|---|
| API base URL | `http://127.0.0.1:8001/v1` |
| Full endpoint for clients that take a URL | `POST http://127.0.0.1:8001/v1/audio/transcriptions` |
| API key | Use `local` if required. Earforge ignores the key. |
| Model | `nano` or `q4` selects Cohere Nano Q4. `transcribe` or `large-q4` selects Cohere 2B Q4. `whisper-1` uses the model selected in Settings. |
| Input | Multipart `file` and `model`. Send one file per request. |
| Optional output | `response_format=json` returns a `text` field. `text` returns plain text, `srt` and `vtt` return UTF-8 subtitles, and `verbose_json` adds segment or word timestamps. |
| Optional language | `ar de el en es fr it ja ko nl pl pt vi zh`. Omit the field to detect language per chunk. |

For HTTP clients, choose file transcription and select a model from `/v1/models` or enter its name manually. The model is required. Clients locked to `whisper-1` use the model selected in Settings. `prompt` and `temperature` are accepted and ignored. This endpoint uses the Whisper request format with local Cohere models. It returns one complete response without speaker labels. File uploads use CPU and verbatim mode even if the WebUI uses CUDA. The server shares one recognition configuration, so switching clients may reload a model.

### Files, privacy and limits

- The server listens on the local machine. Other local programs can call it without a password. Keep the endpoint on loopback.
- The WebUI decodes a selected file in the browser and sends audio chunks locally. The file API accepts the full upload and needs temporary disk space for it. The complete multipart request must fit within **2 GiB**.
- FFmpeg reads the first audio track. PCM WAV and AAC in MP4 have been tested. Other formats depend on the installed codecs. For large video files, extract audio first to reduce upload size.
- Allow enough time for the full recording. If you cancel, the current inference may finish before the server detects the disconnect and releases the temporary file.

To extract the first audio track without changing the source video, run the following command. It creates a mono 16 kHz WAV and refuses to overwrite an existing file.

~~~powershell
ffmpeg -n -i "video.mp4" -map 0:a:0 -ac 1 -ar 16000 -c:a pcm_s16le "audio.wav"
~~~

## Stream audio

In the WebUI, select **Microphone** and press **Start listening**. Allow microphone access. Text may change while you speak. Pause to let Earforge finish a turn, or stop listening to flush the last words. The browser also supports **Tab or screen** when the browser offers audio sharing.

To try the same service from Python, start Earforge on port 8001 and run the following in a second PowerShell window.

~~~powershell
uv run --locked python examples/stream.py --model nano --language en
~~~

The example sends the bundled recording at playback speed. To use another file, supply a mono 16 kHz PCM16 WAV after the script name. The client converts it to float32 before sending. Use `--model transcribe` for the installed 2B model.

Read each **partial** as a replacement for the current turn. Keep only **final** lines for a transcript. The number after # identifies the turn. Times in parentheses show delay relative to the audio position.

For integration, use the [Earforge WebSocket protocol](../../README.md#continuous-dictation). A client that only supports multipart HTTP can use file transcription.

## OpenAI Realtime transcription (`WS /v1/realtime`)

Earforge also exposes `WS /v1/realtime?intent=transcription` compatible with the OpenAI Python SDK for live transcription. The custom `/v1/audio/transcriptions` WebSocket stays unchanged.

### Supported subset

- **Client events**: `session.update`, `input_audio_buffer.append`, `input_audio_buffer.commit`, `input_audio_buffer.clear`.
- **Server events**: `session.created`, `session.updated`, `input_audio_buffer.speech_started`, `input_audio_buffer.speech_stopped`, `input_audio_buffer.committed`, `input_audio_buffer.cleared`, `conversation.item.input_audio_transcription.delta`, `.completed`, `.failed`, and `error`.
- **Audio**: base64 mono PCM16 little-endian at `24000` Hz (default) or `16000` Hz (extension). Stateful resampling keeps output invariant to chunk splitting.
- **Models & language**: same names as the file API (`nano`, `q4`, `transcribe`, `large-q4`, and `whisper-1` for the model selected in Settings). `prompt` is accepted and ignored.
- **Turn detection**: `server_vad` (default) or `null` (manual commit). `semantic_vad` is rejected.

### Differences from OpenAI

- Only `session.type="transcription"` is supported.
- Uses the device configured in Settings (CPU or CUDA), unlike the file API which always runs on CPU.
- `server_vad` uses fixed thresholds from `earforge.streaming.Turns` (`prefix_padding_ms=510`, `silence_duration_ms=990`, `threshold=0.5`) and always reports these effective values in `session.updated`.
- Deltas are emitted only after two consecutive partials agree on a word prefix, so text never repeats or retracts. If the final transcript differs, `completed` carries the authoritative text.
- Model and audio format can change only while no audio is buffered or processing; language changes apply from the next turn.
- API keys are ignored. Access follows the same `apiEnabled`, network scope, and origin checks as the other endpoints.

### Example

~~~powershell
uv run --locked python examples/realtime_mic.py --url ws://127.0.0.1:8001/v1 --model whisper-1
~~~

## Process a batch

Open **Batch** in the side bar to queue files. **Add files** and **Add folder** pick from the desktop app; a browser shows one sentence that files are added from the desktop app. A progress bar shows the percentage done. **Pause** a job between chunks, **Resume** to continue and **Cancel** to drop it. Finished, failed and cancelled jobs collect in a **Finished** section with **Open in Editor**, **Retry**, **Replace** and **Remove**. Drag a row or focus it and press Alt+Up or Alt+Down to reorder waiting files; the running file stays first.

The queue keeps its state in a local file, so an interrupted run resumes where it stopped without repeating words. Existing projects and subtitle files are kept; **Replace** is the explicit approval to overwrite output whatever its origin.

## Troubleshooting

| Symptom | What to check |
|---|---|
| Connection refused or HTTP 404 | Check the launcher's port. Use the full endpoint for curl and only the base URL for the SDK. |
| Browser cannot read the file | Try the file API or extract a WAV using the command above. |
| HTTP 400 | Check for an empty file, missing audio track, unsupported format, unknown parameter or invalid language. |
| HTTP 403 | Use a local client or open Earforge at its own address. The server rejects browser requests from other origins. |
| HTTP 413 | Extract audio or split the source to stay below the multipart limit. |
| HTTP 422 | Retry a shorter recording around the problematic passage. |
| HTTP 503 | Verify the selected model is installed and FFmpeg is on PATH. Restart the server after changing PATH. |
| Empty transcript or inaccurate subtitles | Listen to the first audio track, check the spoken language and review the affected passage in the WebUI. |

[Project overview](../../README.md) · [File API reference](../../README.md#whisper-compatible-file-transcription)
