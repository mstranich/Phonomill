# Getting started

Phonomill runs on Windows 11 x64 as a standalone desktop app or from source using `uv` and Python 3.12.

## Install with Scoop (Windows)

Install Phonomill without Python, `uv`, Node.js, or administrator elevation. Scoop also installs FFmpeg from the `main` bucket as a dependency.

~~~powershell
scoop bucket add phonomill https://github.com/mstranich/Phonomill
scoop install phonomill
~~~

For NVIDIA GPU acceleration (CUDA 12), install the companion CUDA package:

~~~powershell
scoop install phonomill-cuda
~~~

### Launch, update and remove

- **Desktop app**: Open **Phonomill** from the Start menu (`phonomill.exe`), or run `phonomill --tray` to start minimized in the system tray.
- **Command line**: Run `phonomill models list`, `phonomill models install q4`, or `phonomill --no-open`.
- **Update**: `scoop update phonomill` (and `scoop update phonomill-cuda` if installed).
- **Remove**: `scoop uninstall phonomill` (and `scoop uninstall phonomill-cuda`).

Models are stored in `%LOCALAPPDATA%\Phonomill\models` (override with `PHONOMILL_MODELS_DIR`). Models, settings, projects, batch queues and recent files are kept outside the Scoop app directory and survive both updates and uninstallation.

## Run from source

Install `uv` and make sure it is on `PATH`. The file API also needs FFmpeg with the `fd` input protocol. Chrome is the tested browser.

~~~powershell
uv --version
ffmpeg -hide_banner -protocols | Select-String '^\s+fd$'
uv sync --locked
uv run --locked phonomill models install q4
uv run --locked phonomill models list
~~~

Once installed, local file transcription works offline. Optional packages:

| Optional feature | Install from PowerShell |
|---|---|
| Cohere Transcribe 2B | `uv run --locked phonomill models install large-q4` |
| Speaker grouping in the WebUI | `uv run --locked phonomill models install voice` |
| English and Spanish translation | `uv run --locked phonomill models install rt en-es es-en` |

### Start and stop

~~~powershell
.\serve.ps1 --port 8001
~~~

Keep this terminal open. The desktop window opens by default and hosts the same Angular app. Use `--webui` to open the browser at `http://localhost:8001/` instead, or `--no-open` to start only the server. Closing the window leaves the server running until you press **Ctrl+C**.

Use a fixed port and browser profile so saved transcripts, speaker names and preferences stay on the same origin.
