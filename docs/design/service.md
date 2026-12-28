# Single-Process Server and Public API Listener

Phonomill runs **one** Python server process with **one** `Runtime` and **one** ONNX speech worker so the model is never loaded twice in RAM or VRAM. All requests (Desktop, WebUI, Batch, and external Whisper API clients) share the same serialized inference queue.

## Listeners

- **Desktop internal listener (`127.0.0.1:0`):** an ephemeral loopback port bound by `serve.py` for the Desktop `pywebview` window. Never exposed to the network.
- **Public API + WebUI listener (`<host>:<port>`, default port `8232`):** managed in-place by `PublicListener` inside the same process, serving the exact same FastAPI `app` and `Runtime`.
  - When disabled (`apiEnabled = false`), no socket is bound on the configured port.
  - When enabled (`apiEnabled = true`), the socket opens in-place without restarting Desktop or unloading the speech model.
  - Changing port or network scope rebinds the public listener in-place while keeping the loaded model warm.

## Network scope

1. **Local only (default):** binds `127.0.0.1` and accepts loopback clients only.
2. **LAN (`lanEnabled = true`):** binds `0.0.0.0` and accepts loopback + RFC1918 private/link-local addresses.
3. **Internet (`internetEnabled = true`, requires `lanEnabled = true`):** binds `0.0.0.0` and accepts any client IP.

## Lifecycle

Until the system tray (`016-bandeja`) is implemented, closing the Desktop window shuts down the process cleanly (including the public listener and speech worker). Windows service / sign-in startup is deferred to `016-bandeja`.
