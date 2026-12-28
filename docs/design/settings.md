# Persistent Settings

Phonomill stores server-owned engine preferences in a single TOML file so browser and desktop clients share the same configuration.

## Location

- Environment override: `PHONOMILL_SETTINGS`
- Windows: `%APPDATA%\Phonomill\settings.toml`
- Other platforms: `$XDG_CONFIG_HOME/phonomill/settings.toml` (defaults to `~/.config/phonomill/settings.toml`)

## Schema and defaults

```toml
[engine]
model = "q4"          # "q4" | "large-q4"
gpu = false           # boolean
half = true           # boolean (fp16 encoder when gpu = true)
decoder_gpu = false   # boolean (GPU decoder when gpu = true)
threads = 4           # integer, 1..64 (intra_op_num_threads)
idle_seconds = 600    # integer, 0..86400 (0 disables auto-unload)
```

## API

- `GET /api/settings` returns `{ settings, path, requiresReload, error }`.
- `PUT /api/settings` merges and validates a partial or full settings object, writes atomically via a temporary file + `os.replace`, and returns the updated payload with `requiresReload`.
  - Invalid values return HTTP `422`.
  - Unwritable paths return HTTP `503` without altering the last valid in-memory configuration.

## Server vs browser-local data

- **Server (`settings.toml`):** speech model, CPU/GPU profile, encoder precision, decoder device, thread count, and idle unload timeout.
- **Browser-local (`localStorage` / IndexedDB):** UI-only preferences (e.g. ask-before-download toggle, subtitle layout limits) and live recordings pending keep/discard (`phonomill-live`).
