# Models and Settings

Use **Settings** and **Settings → Models** (`/settings/models`) to manage installed Transcription (STT) and Speech (TTS) models, choose CPU or NVIDIA CUDA GPU execution independently in **Speech-To-Text Processing** and **Text-To-Speech Processing**, benchmark models on your hardware, and control worker memory.

![Phonomill Settings view](assets/screenshots/settings.png)

## Manage speech memory

- **CPU** uses system RAM and leaves your GPU free for other applications.
- **GPU** uses NVIDIA CUDA 12 and VRAM. When CUDA is active, you can choose encoder precision (`FP16` or `FP32`) and decoder device (`CPU` or `GPU`).
- **Load** starts or replaces the speech worker with the selected configuration while keeping the current transcript open.
- **Unload** releases speech and voice memory once active and queued jobs finish. Installed files stay on disk.
- **Automatic unload** defaults to `600` seconds after the last job. Set it to `0` to keep the worker resident.
- **Remove** deletes installed model files from disk.

## Disk usage

| Component | Approximate size |
|---|---|
| Base app (`phonomill`) | ~146 MB installed (~65 MB download) |
| CUDA 12 libraries + provider (`phonomill-cuda`, optional) | ~2.7 GB installed (~1.8 GB download) |
| Cohere Nano Q4 (`q4`) | ~522 MB |
| Cohere Transcribe 2B (`large-q4`) | ~2.55 GB |
| Speaker embedding (`voice`) | ~27 MB |
| Translation runtime (`rt`) + one language pair | ~5–55 MB |
| Supertonic 3 (`supertonic-3`, TTS) | ~383 MB |
| Libra-TTS 0.3B (`libra-tts`, TTS) | ~1.63 GB |
| Audio8 0.6B INT4 (`audio8-int4`, TTS) | ~968 MB |

## Model inventory via CLI

~~~powershell
phonomill models list
phonomill models install q4 large-q4 voice rt en-es es-en
~~~

Installed models load from disk without remote manifest requests.
