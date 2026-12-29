# Troubleshooting

| Symptom | What to check |
|---|---|
| Connection refused or HTTP 404 | Confirm the API service is enabled and check the port (default `8232`). Use the full endpoint URL for `curl` and only the base URL (`/v1`) for the OpenAI SDK. |
| Browser cannot read the media file | Use the HTTP file API or extract a mono 16 kHz WAV with FFmpeg first. |
| HTTP 400 | Empty file, missing audio track, unsupported format, unknown field, invalid language/voice/speed, or input over `4,096` characters for TTS. |
| HTTP 403 | Confirm the API service is enabled in **API**, LAN/Internet access is enabled for remote clients, and you are not calling a Desktop/localhost-restricted endpoint from a remote WebUI session. |
| HTTP 413 | Extract audio or split the source to stay under the 2 GiB multipart request limit. |
| HTTP 422 | Retry a shorter recording around the problematic passage. |
| HTTP 503 | Verify the selected model is installed (`phonomill models list`) and FFmpeg is on `PATH`. Restart the server after changing `PATH`. |
| GPU option disabled on an NVIDIA PC | Install CUDA libraries (`scoop install phonomill-cuda`) and confirm an NVIDIA driver supporting CUDA 12 is installed. |
| iGPU (OpenVINO) option not shown | Requires an Intel integrated GPU, `Supertonic 3`, and `scoop install phonomill-openvino` (or `uv pip install openvino` from source). |
| Audio8 error: requires a registered reference voice | Register a voice under **API → Registered Voices (Audio8)** or pick **Reference audio file…** in **TTS Gen**. |
| TTS MP3 or Opus export fails | Verify `ffmpeg` is on `PATH` (installed automatically with Scoop). |
| Empty or inaccurate transcript | Check the first audio track, verify the spoken language, and review the passage in **STT Editor**. |

## Useful diagnostic commands

Check Phonomill version and installed models:

~~~powershell
phonomill --version
phonomill models list
~~~

Check FFmpeg `fd` protocol support:

~~~powershell
ffmpeg -hide_banner -protocols | Select-String '^\s+fd$'
~~~

Extract the first audio track as a mono 16 kHz WAV without modifying the source video:

~~~powershell
ffmpeg -n -i "video.mp4" -map 0:a:0 -ac 1 -ar 16000 -c:a pcm_s16le "audio.wav"
~~~
