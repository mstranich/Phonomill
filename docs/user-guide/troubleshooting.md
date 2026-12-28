# Troubleshooting

| Symptom | What to check |
|---|---|
| Connection refused or HTTP 404 | Confirm the launcher's port. Use the full endpoint URL for `curl` and only the base URL (`/v1`) for the OpenAI SDK. |
| Browser cannot read the media file | Use the HTTP file API or extract a mono 16 kHz WAV with FFmpeg first. |
| HTTP 400 | Empty file, missing audio track, unsupported format, unknown field, or invalid language code. |
| HTTP 403 | Use a loopback client or open Phonomill at its own origin. Browser requests from other origins are rejected. |
| HTTP 413 | Extract audio or split the source to stay under the 2 GiB multipart request limit. |
| HTTP 422 | Retry a shorter recording around the problematic passage. |
| HTTP 503 | Verify the selected model is installed (`phonomill models list`) and FFmpeg is on `PATH`. Restart the server after changing `PATH`. |
| Empty or inaccurate transcript | Check the first audio track, verify the spoken language, and review the passage in the Editor. |

## Useful diagnostic commands

Check FFmpeg `fd` protocol support:

~~~powershell
ffmpeg -hide_banner -protocols | Select-String '^\s+fd$'
~~~

Extract the first audio track as a mono 16 kHz WAV without modifying the source video:

~~~powershell
ffmpeg -n -i "video.mp4" -map 0:a:0 -ac 1 -ar 16000 -c:a pcm_s16le "audio.wav"
~~~
