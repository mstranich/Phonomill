---
status: complete
created: 2026-12-17
priority: high
depends_on:
- '007'
created_at: 2026-12-17T19:15:40.388077Z
updated_at: 2026-12-17T19:15:40.388077Z
---

# Persistent settings and model management

Manage preferences in the [Angular WebUI](../007-angular-webui/README.md). The Python server owns the settings shared by browser and desktop clients.

## Acceptance criteria

- [x] Define and document the TOML location, schema, defaults and validation for model, CPU or GPU profile, decoder, precision, thread count and idle timeout. Distinguish server preferences from browser-local data.
- [x] Read and update preferences through the API and settings dialog. Apply the thread count to inference. Explain when a change requires reloading the worker. Write atomically and handle invalid or unwritable settings without losing the last valid configuration.
- [x] Provide the Settings area with model, memory, downloads, storage, Benchmark, recordings folder, licenses and credits. The quick engine dialog edits the same values.
- [x] Restore preferences across server restarts independently of model residency. Test missing models and unavailable devices. Refreshing the UI must preserve the [005](../005-modelos-memoria/README.md) unload behavior.
- [x] Offer separate Install, Load, Unload and Remove actions with progress, error recovery and clear disk versus memory status. Verify that unloading keeps installed files and that removal requires explicit intent.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
