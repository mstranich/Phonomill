---
status: complete
created: 2026-12-16
priority: high
depends_on:
- '004'
created_at: 2026-12-16T15:40:54.991212200Z
updated_at: 2026-12-17T18:47:49.425017Z
completed_at: 2026-12-17T18:47:49.425017Z
transitions:
- status: complete
  at: 2026-12-17T18:47:49.425017Z
---

# Manage models and inference memory

Start the HTTP server manually and configure the running engine from the existing WebUI. Keep runtime settings in server memory. [009](../009-model-settings/README.md) defines how and where settings persist across restarts.

## Acceptance criteria

- [x] Open the existing engine dialog, choose a model and CPU (RAM) or GPU (VRAM), and set the idle timeout. Preserve the decoder and precision controls and existing WebUI workflows.
- [x] Provide explicit Load and Unload actions in the WebUI. Show the actual loaded model, device and memory usage from the server, including after a page refresh.
- [x] When idle, unload immediately and verify that the worker exits and releases its memory. Switching devices on Load releases the previous worker. Keep installed files intact and leave the model unloaded until an explicit load or inference request.
- [x] Isolate inference in worker processes. Support a CPU profile that leaves CUDA uninitialized and an independent GPU profile. Measure RAM and VRAM per process.
- [x] Support on-demand loading, manual unloading and configurable idle timeouts. Verify that active and queued jobs retain their model and that the next request reloads an unloaded model.

## Verification

Run from the repository root with the local models installed.

~~~powershell
$env:CUDA_VISIBLE_DEVICES = "-1"
uv run --offline --locked python -X utf8 -m pytest tests -q
uv run --offline --locked python -X utf8 -m docs.research.standalone
~~~

[Lifecycle tests](../../tests/test_runtime.py) check CPU isolation, process exit, idle timeout, queued requests, profile reservations and reload. [Browser tests](../../tests/browser.py) exercise both speech models, refresh, unloading during a multi-block file and the existing editing and dictation workflows. CUDA execution and physical VRAM release require a separate GPU run. Windows per-process accounting uses NVML with a dedicated-memory counter fallback. Missing readings are displayed as unavailable.

[User guide](../../docs/user-guide/README.md#control-speech-memory) · [Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
