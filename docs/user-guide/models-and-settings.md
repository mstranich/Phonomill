# Models and Settings

Use **Settings** and **Settings → Models** (`/settings/models`) to manage installed **Transcription Models** (STT) and **Speech Models** (TTS), configure CPU, NVIDIA CUDA GPU, or optional Intel iGPU execution independently, benchmark models on your hardware, and control worker memory.

![Phonomill Settings view](assets/screenshots/settings.png)

## Model Manager (`/settings/models`)

The **Models** page separates installed and downloadable packages into two sections:

- **Transcription Models**: Cohere Nano (`q4`), Cohere 2B (`large-q4`), and WeSpeaker (`voice`).
- **Speech Models**: Supertonic 3 (`supertonic-3`), Libra-TTS 0.3B (`libra-tts`), and Audio8 0.6B INT4 (`audio8-int4`).

Each model row shows disk size, license, install/load status, inline download progress, and actions: **Install** (when missing), or **Load** / **Unload**, **Benchmark**, and **Remove** (when installed).

### Hardware-aware Benchmark

Click **Benchmark** on any installed STT or TTS model to pick a supported device (`CPU`, `GPU` when CUDA is available, or `iGPU (OpenVINO)` for supported models when installed) and thread count (`1–64`). The benchmark reports load time, throughput / real-time factor (**RTF**), RAM/VRAM usage, and a plain-language realtime verdict.

## Independent STT and TTS Processing

**Settings** splits execution into **Speech-To-Text Processing** and **Text-To-Speech Processing**, each with its own resident worker and status bar controls:

- **CPU** uses system RAM and leaves your GPU free for other applications (such as a local LLM).
- **GPU** uses NVIDIA CUDA 12 and VRAM (`scoop install phonomill-cuda`). For STT on CUDA, you can choose encoder precision (`FP16` or `FP32`) and decoder device (`CPU` or `GPU`).
- **iGPU (OpenVINO)** is shown for supported TTS models (`Supertonic 3`) when `phonomill-openvino` (or `openvino` from source) is installed on a machine with an Intel integrated GPU.
- **Threads** sets ONNX Runtime intra-op threads (`1–64`). Changes apply after reloading the worker.
- **Unload when idle** defaults to `600` seconds after the last job. Set it to `0` to keep a worker resident, or `1` to unload immediately.

## Disk usage

| Component | Approximate size |
|---|---|
| Base app (`phonomill`) | ~146 MB installed (~65 MB download) |
| CUDA 12 libraries + provider (`phonomill-cuda`, optional) | ~2.7 GB installed (~1.8 GB download) |
| Intel iGPU runtime (`phonomill-openvino`, optional) | ~230 MB installed (~84 MB download) |
| Cohere Nano Q4 (`q4`) | ~522 MB |
| Cohere Transcribe 2B (`large-q4`) | ~2.55 GB |
| Speaker embedding (`voice`) | ~27 MB |
| Translation runtime (`rt`) + one language pair | ~5–55 MB |
| Supertonic 3 (`supertonic-3`, TTS) | ~383 MB |
| Libra-TTS 0.3B (`libra-tts`, TTS) | ~1.63 GB |
| Audio8 0.6B INT4 (`audio8-int4`, TTS) | ~968 MB |
| Registered cloned voices (`tts_voices/`) | A few KB per voice |

## Model inventory via CLI

~~~powershell
phonomill models list
phonomill models install q4 large-q4 voice rt en-es es-en supertonic-3 libra-tts audio8-int4
~~~

Installed models load from disk without remote manifest requests.
