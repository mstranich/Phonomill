# Local Text-to-Speech (TTS) realtime spike

Card [027-realtime-tts](../../specs/027-realtime-tts/README.md) · December 28, 2026

This spike empirically evaluates seven Hugging Face TTS models (four PyTorch candidates + three ONNX-native lightweight candidates) across CPU, Intel iGPU (OpenVINO), and NVIDIA dGPU (CUDA) postures using the Strategy-based harnesses in [tts_spike.py](tts_spike.py) and [tts_onnx_spike.py](tts_onnx_spike.py). Phonomill's core `.venv` stayed untouched via isolated `uv` environments under `artifacts/tts-spike/`.

## Test setup

- **Hardware:** Windows 11, 13th Gen Intel Core i9-13900K (8 threads for CPU runs), Intel UHD Graphics 770 (iGPU, OpenVINO `GPU.0`), NVIDIA GeForce RTX 3080 Ti 12 GB (dGPU, CUDA 12.6).
- **Prompts:**
  - `en`: English streaming latency sentence.
  - `es`: Spanish streaming latency sentence.
  - `es_en`: Single-turn Spanish + English code-switching sentence (*"El servicio usa WebSocket streaming para bajar la latency y mantener el pipeline de speech to text siempre activo."*).
- **Generated artifacts (local, gitignored):** `docs/research/tts_*.wav`, `docs/research/tts_spike_results.json`, and `docs/research/tts_onnx_spike_results.json`.

## Empirical results — ONNX-native models (0 MB dGPU VRAM)

| Model (HF Repo) | License | Posture | Status | Load (s) | Total (s) | Audio (s) | RTF ↓ | SR (Hz) | RAM (MiB) | Notes |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---|
| **`sahilmahendrakar/Paradee-8M-v1.3`** (`fp32`, 33 MB) | **Apache-2.0** | **`cpu-8t`** | **OK** | **0.27** | **0.10–0.11** | 7.50–7.73 | **0.013–0.015** | 24,000 | **323** | ~70× realtime on CPU; Kokoro-distilled (`espeakng-loader`) |
| **`sahilmahendrakar/Paradee-8M-v1.3`** (`int8`, 8.1 MB) | **Apache-2.0** | **`cpu-8t`** | **OK** | **0.42** | **0.12–0.30** | 7.55–7.73 | **0.015–0.040** | 24,000 | **300** | 8.1 MB ONNX; Kokoro-distilled |
| **`KittenML/kitten-tts-2-pico`** (`int8`, 7.6 MB/lang) | **Apache-2.0** | **`cpu-8t`** | **OK** | 0.80 | **0.15** *(warm)* | 6.50–6.88 | **0.023** *(warm)* | 24,000 | 770 | Separate ONNX per language |
| **`Seedyai/Vac-2.0`** (`vac_int8.onnx`, 10.3 MB) | **Apache-2.0** | **`cpu-8t`** | **OK** | **0.37** | **0.17–0.30** | 6.53–7.53 | **0.027–0.040** | 24,000 | **195** | 25–37× realtime on CPU; EN/ES/FR/HI; Kokoro-distilled |
| **`Seedyai/Vac-2.0`** (`vac.onnx`, 42.2 MB) | **Apache-2.0** | **`cpu-8t`** | **OK** | **0.35** | **0.17–0.29** (1.08 cold) | 6.50–7.50 | **0.027–0.042** | 24,000 | **215** | Same warm speed; ~20 MiB more RAM than int8 |
| `Seedyai/Vac-2.0` (`fp32` / `int8`) | Apache-2.0 | `igpu-openvino` (`GPU.0`) | **Error** | — | — | — | — | — | 201–228 | OpenVINO GPU f16 auto-cast mismatch (`f16` vs `f32` in `l_sin_gen/Add_1`) |
| **`KittenML/kitten-tts-2-nano`** (`int8`, 16.6 MB/lang) | **Apache-2.0** | **`cpu-8t`** | **OK** | 0.80 | **0.36** *(warm)* | 7.03–7.30 | **0.052** *(warm)* | 24,000 | 992 | Separate ONNX per language |
| **`KittenML/kitten-tts-2-mini`** (`int8` 79 MB / `int4` 45 MB) | **Apache-2.0** | **`cpu-8t`** | **OK** | **0.43–0.45** | **1.16–1.47** *(warm)* | 6.38–6.95 | **0.18–0.23** *(warm)* | 24,000 | 832–905 | 16 languages, 118 voices in 1 ONNX model; independent of Kokoro |
| **`Supertone/supertonic-3`** | OpenRAIL | **`cpu-8t`** | **OK** | **0.91** | **2.39–2.47** | 8.22–8.78 | **0.28–0.30** | 44,100 | **515** | 31 languages, no external phonemizer; ~3.5× realtime on CPU |
| `Supertone/supertonic-3` | OpenRAIL | `igpu-openvino` (`GPU.0`) | **OK** | 54.04 | 16.14–29.84 | 8.15–8.78 | 1.84–3.66 | 44,100 | 1,331 | Ran without `cl.exe`, but Intel UHD 770 was 6–10× slower than CPU |
| **`onnx-community/Kokoro-82M-v1.0-ONNX`** | **Apache-2.0** | **`cpu-8t`** | **OK** | **1.63** | 4.63–6.48 | 6.44–7.04 | **0.71–0.92** | 24,000 | **617** | Realtime on CPU; bundles `espeakng-loader` |
| `onnx-community/Kokoro-82M-v1.0-ONNX` | Apache-2.0 | `igpu-openvino` (`GPU.0`) | **Error** | — | — | — | — | — | 507 | OpenVINO GPU plugin lacks 1D/3D `linear_onnx` `Interpolate` op |
| **`loudreader/loudr-1`** (ONNX, `loudkit`) | **Apache-2.0** | **`cpu-8t`** | **OK** | 50.73 | 6.34–10.12 | 6.76–8.64 | **0.82–1.17** | 24,000 | 3,153 | End-to-end multilingual (no fixed lang param); borderline realtime on CPU |
| `loudreader/loudr-1-turbo` (ONNX, `loudkit`) | Apache-2.0 | `cpu-8t` | **OK** | 128.70 | 9.10–11.35 | 7.32–9.88 | 1.15–1.24 | 24,000 | 2,996 | End-to-end multilingual; slower load and RTF > 1.0 on CPU |
| `OpenMOSS-Team/MOSS-TTS-Nano-100M-ONNX` | Apache-2.0 | `cpu-8t` | **OK** | 3.87 | 8.91–10.50 | 6.48–8.56 | 1.23–1.38 | 48,000 | 2,048 | Native streaming decode, stereo 48 kHz; fp32 ONNX > 1.0 RTF on CPU |
| `Edge0/Audio8-TTS-Preview-0.6B-ONNX-INT4` | Apache-2.0 | `cpu-8t` | **OK** | 2.71 | 9.08–12.95 | 7.29–7.85 | 1.25–1.65 | 44,100 | 1,859 | End-to-end multilingual + zero-shot cloning (INT4 ONNX); > 1.0 RTF on CPU |
| `Ekam/Libra-TTS` (0.3B Qwen3-TTS ONNX) | Apache-2.0 | `cpu-8t` | **OK** | 4.15 | 15.77–25.97 | 8.40–9.20 | 1.88–2.82 | 24,000 | 2,087 | Distilled Qwen3-TTS; not realtime on CPU |

## Empirical results — PyTorch models

| Model (HF Repo) | License | Posture | Status | Load (s) | TTFA (ms) | Audio (s) | RTF ↓ | RAM (MiB) | VRAM (MiB) | Notes |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---|
| **`microsoft/VibeVoice-Realtime-0.5B`** | MIT | **`dgpu-cuda`** (bf16) | **OK** | 4.17 | **56.6–61.4** (935.7 cold) | 7.33–8.53 | **0.50–0.68** | 1,643 | **2,692** | True streaming (`AudioStreamer`), 24 kHz; `en`, `es`, `es_en` WAVs |
| `microsoft/VibeVoice-Realtime-0.5B` | MIT | `cpu-8t` (fp32) | **OK** | 5.26 | 160.5–165.6 | 7.07–7.60 | 1.37–1.72 | 5,712 | 0 | Too slow for realtime on CPU (underruns after first chunks) |
| `microsoft/VibeVoice-Realtime-0.5B` | MIT | `igpu-openvino` (`torch.compile`) | **Error** | — | — | — | — | 6,130 | 0 | `InductorError: Compiler: cl is not found` (MSVC required) |
| `OpenMOSS-Team/MOSS-TTS-Realtime` | Apache-2.0 | `dgpu-cuda` (bf16 + CPU codec) | **OK** | 12.50 | 26,822–29,143 | 7.28–8.32 | 3.50–3.68 | 5,293 | 4,477 | Fits 12 GB only with CPU codec; slow without `torch.compile`/Triton |
| `OpenMOSS-Team/MOSS-TTS-Realtime` | Apache-2.0 | `dgpu-cuda` (full CUDA) | **Error** | — | — | — | — | 3,125 | 11,223 | `CUDA out of memory` on 12 GB GPU |
| `OpenMOSS-Team/MOSS-TTS-Realtime` | Apache-2.0 | `cpu-8t` (fp32) | **OK** | 14.04 | 55,143 | 6.32 | 8.73 | 9,984 | 0 | ~9× slower than realtime on CPU (`es` prompt) |
| `realtime-speech/s2tlarge` (SeamlessM4T) | CC-BY-NC-4.0 | `dgpu-cuda` (bf16) | **OK** | 14.83 | 1,721–3,984 | 6.84–10.14 | 0.25–0.39 | 1,858 | 4,592 | Non-streaming (`TTFA == total`), 16 kHz |
| `realtime-speech/s2tlarge` (SeamlessM4T) | CC-BY-NC-4.0 | `cpu-8t` (fp32) | **OK** | 201.02 | 8,588–12,088 | 6.84–10.14 | 1.19–1.30 | 7,410 | 0 | Non-streaming, not realtime on CPU |
| `realtime-speech/s2tmedium` (SeamlessM4T) | CC-BY-NC-4.0 | `cpu` / `igpu` / `dgpu` | **Error** | — | — | — | — | 843–2,013 | 0–2,051 | Broken `model.safetensors` (`Cannot copy out of meta tensor`) |

## Key engineering conclusions

1. **Best engine when dGPU VRAM is reserved for a local LLM (0 MB VRAM):**
   - **`Supertone/supertonic-3` (ONNX on CPU)** won decisively: **0.91 s** load, **~515 MiB RAM**, **0.28–0.30 RTF** at **44.1 kHz**, 31 languages, zero external phonemizers, and pure ONNX Runtime (matches Phonomill's existing stack). A 1.5 s first clause synthesizes in ~420 ms on CPU.
   - **`Kokoro-82M-v1.0-ONNX` (ONNX on CPU)** is a strong **Apache-2.0** runner-up (**1.63 s** load, **~617 MiB RAM**, **0.71–0.92 RTF**), suitable if OpenRAIL licensing on Supertonic-3 is a concern.
2. **Best engine if ~2.7 GB dGPU VRAM is available:**
   - **`microsoft/VibeVoice-Realtime-0.5B`** delivered **56–61 ms** warm TTFA and **0.50–0.54 RTF** on CUDA with native streaming, though it requires PyTorch (or a ~7.1 GB community ONNX export whose Python example is out of date) and is not realtime on CPU.
3. **Intel UHD 770 iGPU vs. modern desktop CPU:**
   - OpenVINO ran `supertonic-3` directly on `GPU.0` without MSVC (`cl.exe`), proving the Strategy path works for ONNX. However, on an i9-13900K + UHD 770 (32 EUs), **CPU was 6–10× faster than the iGPU** (0.28 vs 1.84–3.66 RTF) and loaded 60× faster (0.9 s vs 54 s shader compilation). iGPU should remain an optional Strategy (useful on laptops with stronger Arc/Xe iGPUs and smaller CPUs), **not** the default on high-core desktop CPUs.
4. **Python dependency & DLL isolation:**
   - Confirmed empirically: `VibeVoice` (`transformers==4.51.3`) vs `MOSS-TTS-Realtime` (`transformers==5.0.0`), `onnxruntime-gpu` vs `onnxruntime-directml`, and `torch.compile(backend="openvino")` requiring MSVC `cl.exe`.
   - Keeping Phonomill's core TTS backend **ONNX-native** (`onnxruntime-gpu` for CPU + CUDA, plus optional `openvino` for Intel iGPU) avoids all DLL/package collisions inside Phonomill's existing worker architecture.
