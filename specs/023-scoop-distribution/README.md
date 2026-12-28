---
status: complete
created: 2026-12-26
priority: medium
depends_on:
- '009'
- '016'
created_at: 2026-12-27T01:26:12Z
updated_at: 2026-12-28T14:05:00Z
---

# Install Earforge with Scoop as a prebuilt Windows app

Install, update and remove Earforge without cloning the repository or having Python, uv or Node.js. The app stays in Python and ships as a self-contained Windows x64 build.

## Acceptance criteria

- [x] `scoop bucket add earforge <repository>` and `scoop install earforge` work on a clean Windows 11 x64 user account without elevation. The manifest lives in `bucket/earforge.json`. (Verified locally; remote bucket test awaits public repository release.)
- [x] The build contains the interpreter, dependencies, both Angular builds, the legacy WebUI and all required assets. It never writes inside its own directory.
- [x] Single `earforge.exe` provides both the command line (`models list`, `models install`, `--no-open`) and Desktop/Start menu (`--tray`) without flashing a console, and FFmpeg/yt-dlp child processes run without a console.
- [x] Models move to `%LOCALAPPDATA%\Earforge\models` for installed builds, with an environment override. Source checkouts keep using `models/`, so nothing is downloaded again.
- [x] CPU transcription works after installing only the base app. CUDA works with the pinned libraries (`earforge-cuda`) and an NVIDIA driver, and a machine without CUDA libraries reports a clear error and UI notice when GPU is detected.
- [x] FFmpeg is resolved as a Scoop dependency and passes the `fd` protocol check used by the file API.
- [x] Startup at sign-in registers the stable Scoop `current` path and still works after `scoop update`. Models, settings, projects and recent files survive update and uninstall.
- [x] A `v*` tag builds the archive, runs a smoke test on the packaged app, and publishes it with `SHA256SUMS`. The manifest's version, URL and hash update from that release through `checkver` and `autoupdate`.
- [x] The archive includes the licenses of redistributed components. Document install, update, removal and disk usage in the user guide.

## Design

**Packaging.** Start with a PyInstaller one-directory build. One-file builds unpack on every launch, which is unsuitable at this size. If ONNX Runtime, pywebview or the spawned worker cannot be made reliable, fall back to a relocatable Python with small launchers. The manifest and data layout stay the same.

**CUDA size.** The locked environment has about 2.4 GB of NVIDIA libraries and a 299 MB ONNX Runtime CUDA provider. Keep the NVIDIA libraries out of the release archive. Evaluate first a separate `earforge-cuda` manifest that downloads the pinned NVIDIA wheels directly from PyPI, since wheels are ZIP files and Scoop accepts several URLs with hashes. This avoids republishing NVIDIA binaries and the release asset size limit. Measure which libraries inference actually loads before including all of them.

**Code that assumes a checkout.**

| Location | Change |
|---|---|
| [catalog.py](../../earforge/catalog.py) | `ROOT` mixes read-only assets with writable `models/`. Separate them. |
| [autostart.py](../../earforge/autostart.py) | The command runs `pythonw.exe serve.py`. Packaged builds need the GUI executable under `current`, without resolving the junction to a versioned directory. |
| [engine.py](../../earforge/engine.py) | CUDA libraries are located under `sys.prefix`. Add the installed CUDA package location. |
| [runtime.py](../../earforge/runtime.py), [serve.py](../../serve.py) | The worker uses `spawn`. Call `multiprocessing.freeze_support()` before parsing arguments. |
| [serve.py](../../serve.py) | A windowed build has no standard output. Protect `print` and Uvicorn logging. |
| [transcriptions.py](../../earforge/transcriptions.py), [batch.py](../../earforge/batch.py), [online.py](../../earforge/online.py) | Start child processes without a console window. |
| [pyproject.toml](../../pyproject.toml) | The current wheel omits the JSON catalogs, assets and WebUI files. Collect them explicitly in the build. |

## Plan

- [x] Prove a packaged build with CPU transcription, Desktop and the spawned worker. Record size and startup time.
  - PyInstaller one-dir build (`packaging/earforge.spec`, single `earforge.exe`): 146.0 MB uncompressed (64.5 MB zip, 103 collected third-party license files).
  - Measured timings (`packaging/smoke_test.py`): CLI `models list` ~1.09 s, server startup ~574 ms, spawned CPU worker loading `q4` ~1.72 s.
- [x] Separate assets, models and executable paths, with tests for source and packaged modes (`tests/test_packaging.py`).
- [x] Prove the CUDA package and record the libraries it needs (`bucket/earforge-cuda.json`, generated from `uv.lock`: `onnxruntime-gpu` + 6 pinned `nvidia-*-cu12` wheels, 1.81 GB download; `post_install` copies `onnxruntime_providers_cuda.dll` into Earforge's `onnxruntime/capi/`; verified GPU load with `EARFORGE_CUDA_DIR` and clear 422 error without CUDA libraries).
- [x] Add the manifest (`bucket/earforge.json`) and test install, update and uninstall from a local bucket (verified `main/ffmpeg` dependency with `fd` protocol, `earforge` shim, `Earforge` Start menu shortcut, and clean uninstall).
- [x] Add the release workflow (`.github/workflows/release.yml`) and documentation (`docs/user-guide/README.md`).

## Prerequisites

The repository needs a remote with public releases before the final install test. Choosing its location and publishing it is a separate decision. Local bucket tests do not depend on it.

## Out of scope

Code signing, an MSI or MSIX installer, WinGet, and macOS or Linux packages. Models are not bundled.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
