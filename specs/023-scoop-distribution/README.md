---
status: planned
created: 2026-12-26
priority: medium
depends_on:
- '009'
- '016'
created_at: 2026-12-27T01:26:12Z
updated_at: 2026-12-27T01:26:12Z
---

# Install Earforge with Scoop as a prebuilt Windows app

Install, update and remove Earforge without cloning the repository or having Python, uv or Node.js. The app stays in Python and ships as a self-contained Windows x64 build.

## Acceptance criteria

- [ ] `scoop bucket add earforge <repository>` and `scoop install earforge` work on a clean Windows 11 x64 user account without elevation. The manifest lives in `bucket/earforge.json`.
- [ ] The build contains the interpreter, dependencies, both Angular builds, the legacy WebUI and all required assets. It never writes inside its own directory.
- [ ] `earforge.exe` provides the command line, including `models list`, `models install` and `--no-open`. `earforge-gui.exe` opens Desktop from the Start menu and supports `--tray`. Neither the GUI nor its FFmpeg and yt-dlp child processes flash a console.
- [ ] Models move to `%LOCALAPPDATA%\Earforge\models` for installed builds, with an environment override. Source checkouts keep using `models/`, so nothing is downloaded again.
- [ ] CPU transcription works after installing only the base app. CUDA works with the pinned libraries and an NVIDIA driver, and a machine without CUDA libraries reports a clear error when GPU is selected.
- [ ] FFmpeg is resolved as a Scoop dependency and passes the `fd` protocol check used by the file API.
- [ ] Startup at sign-in registers the stable Scoop `current` path and still works after `scoop update`. Models, settings, projects and recent files survive update and uninstall.
- [ ] A `v*` tag builds the archive, runs a smoke test on the packaged app, and publishes it with `SHA256SUMS`. The manifest's version, URL and hash update from that release through `checkver` and `autoupdate`.
- [ ] The archive includes the licenses of redistributed components. Document install, update, removal and disk usage in the user guide.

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

- [ ] Prove a packaged build with CPU transcription, Desktop and the spawned worker. Record size and startup time.
- [ ] Separate assets, models and executable paths, with tests for source and packaged modes.
- [ ] Prove the CUDA package and record the libraries it needs.
- [ ] Add the manifest and test install, update and uninstall from a local bucket.
- [ ] Add the release workflow and documentation.

## Prerequisites

The repository needs a remote with public releases before the final install test. Choosing its location and publishing it is a separate decision. Local bucket tests do not depend on it.

## Out of scope

Code signing, an MSI or MSIX installer, WinGet, and macOS or Linux packages. Models are not bundled.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
