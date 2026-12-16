---
status: planned
created: 2026-12-16
priority: high
depends_on:
- '003'
created_at: 2026-12-16T15:40:54.991212200Z
updated_at: 2026-12-16T15:40:54.991212200Z
---

# Manage models and inference memory

Control RAM and VRAM use from the manually started HTTP server.

## Acceptance criteria

- [ ] Expose model status and distinguish unloading a model from deleting its files.
- [ ] Isolate inference in worker processes. Support a CPU profile that leaves CUDA uninitialized and an independent GPU profile. Measure RAM and VRAM per process.
- [ ] Support on-demand loading, manual unloading and configurable idle timeouts. Verify that active and queued jobs retain their model and that the next request reloads an unloaded model.

[Design](../../docs/design/README.md) · [Research](../../docs/research/README.md)
