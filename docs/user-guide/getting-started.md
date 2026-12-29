# Getting started

Phonomill runs on Windows 11 x64 as a standalone desktop app or from source using `uv` and Python 3.12.

## Install with Scoop (Windows)

Install Phonomill without Python, `uv`, Node.js, or administrator elevation. Scoop also installs FFmpeg from the `main` bucket as a dependency.

~~~powershell
scoop bucket add phonomill https://github.com/mstranich/Phonomill
scoop install phonomill
~~~

### Optional companion packages

| Package | Command | Purpose |
|---|---|---|
| CUDA 12 acceleration | `scoop install phonomill-cuda` | Enables NVIDIA GPU acceleration for both STT and TTS. |
| Intel iGPU (OpenVINO) | `scoop install phonomill-openvino` | Optional Intel integrated GPU runtime for `Supertonic 3` TTS. Mainly useful on laptops with Intel Arc/Xe iGPUs; high-core desktop CPUs are typically faster on CPU. |
| YouTube downloads | `scoop install yt-dlp` | Optional `main/yt-dlp` binary used by **Online** when YouTube downloads are enabled in **Settings**. |

### Launch, update and remove

- **Desktop app**: Open **Phonomill** from the Start menu (`phonomill.exe`), or run `phonomill --tray` to start minimized in the system tray.
- **Command line**: Run `phonomill --version`, `phonomill models list`, `phonomill models install q4 supertonic-3`, or `phonomill --no-open`.
- **Update**: `scoop update phonomill` (and `scoop update phonomill-cuda` / `phonomill-openvino` if installed).
- **Remove**: `scoop uninstall phonomill` (and any optional companion packages).

Models are stored in `%LOCALAPPDATA%\Phonomill\models` (override with `PHONOMILL_MODELS_DIR`). Models, cloned voice profiles, settings, projects, batch queues and recent files are kept outside the Scoop app directory and survive both updates and uninstallation.

## Run from source

Install `uv` and make sure it is on `PATH`. The file API and MP3/Opus TTS export also need FFmpeg with the `fd` input protocol. Chrome is the tested browser.

~~~powershell
uv --version
ffmpeg -hide_banner -protocols | Select-String '^\s+fd$'
uv sync --locked
uv run --locked phonomill models install q4 supertonic-3
uv run --locked phonomill models list
~~~

Once installed, local transcription and TTS work offline. Optional model packages:

| Optional feature | Install from PowerShell |
|---|---|
| Cohere Transcribe 2B (STT) | `uv run --locked phonomill models install large-q4` |
| Speaker grouping (diarization) | `uv run --locked phonomill models install voice` |
| English and Spanish translation | `uv run --locked phonomill models install rt en-es es-en` |
| Supertonic 3 (fast CPU TTS) | `uv run --locked phonomill models install supertonic-3` |
| Libra-TTS 0.3B (high-quality TTS) | `uv run --locked phonomill models install libra-tts` |
| Audio8 0.6B INT4 (TTS + voice cloning) | `uv run --locked phonomill models install audio8-int4` |

### Start and stop

~~~powershell
.\serve.ps1 --port 8001
~~~

Keep this terminal open. The desktop window opens by default (using an internal loopback port starting at `18232`) and starts the API & WebUI listener on the configured port (default `8232`). Use `--webui` to open the browser instead, or `--no-open` to start only the server. Closing the window leaves the server running until you press **Ctrl+C**.

Use a fixed port and browser profile so saved transcripts, speaker names and preferences stay on the same origin.
