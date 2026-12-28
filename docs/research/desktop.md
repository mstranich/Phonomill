# Desktop host evaluation

Card 008. Ran `uv run docs/research/desktop_probe.py --out <path.json>` on Windows 11 on December 20, 2026. The probe opens a pywebview window on the built desktop bundle, measures the browser capabilities the app needs and writes a JSON report. The report and generated media stay outside Git.

## Findings

Probe results on WebView2 159 (Edge/Chromium 159):

| Capability | Result |
|---|---|
| Secure context and focus | yes |
| getUserMedia, getDisplayMedia | present; microphone stays pending on the permission prompt |
| documentPictureInPicture | present |
| IndexedDB session storage | ok |
| MP4 H.264, VP9, MP3, FLAC | probably (OGG maybe) |
| Audio playback in the probe | blocked by the autoplay policy (NotAllowedError); the app starts playback from a click |
| Video playback and seek in the probe | advanced and seeked |

Memory: the app process about 105 MiB, eight WebView2 child processes about 506 MiB, about 611 MiB combined. WebView2 reuses the Edge runtime already present on Windows 11 instead of bundling Chromium.

## Decision

Use pywebview with the system WebView2 on Windows. It exposes the file dialog, media, capture and storage the desktop build needs, keeps the Python app small and avoids shipping a second Chromium runtime. Electron would bundle Chromium and duplicate the UI without a capability the desktop build requires here.

Linux is NOT verified. The probe and the desktop build ran on Windows only; pywebview needs a GTK or Qt backend there, which was not tested.

## Sources

- docs/research/desktop_probe.py — probe and capability table
- phonomill/desktop.py — pywebview host, native bridge and storage
- frontend/src/app/platform/desktop-platform.adapter.ts — bridge and browser fallback
- specs/008-desktop/README.md — acceptance criteria
- docs/design/frontend.md — build targets

Caveats: the probe audio playback was blocked by the autoplay policy, so it did not prove gesture-driven playback; the microphone permission prompt was not granted and needs a manual check.