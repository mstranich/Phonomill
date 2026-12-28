---
status: complete
created: 2026-12-16
priority: high
depends_on:
- '003'
created_at: 2026-12-16T21:21:04.797308Z
updated_at: 2026-12-16T21:36:50.639690Z
completed_at: 2026-12-16T21:36:50.639690Z
transitions:
- status: complete
  at: 2026-12-16T21:36:50.639690Z
---

# Migrate the entire backend to Python

Run Phonomill from the locked uv environment without a Node.js runtime. Preserve the existing WebUI and local workflows. Python may use native libraries such as ONNX Runtime and FFmpeg. Browser JavaScript continues to handle capture, playback priority, editing and presentation.

[Spike 003](../003-backend-python/README.md) established a baseline. The [prototype](../../docs/research/prototype.py) covers a limited English vocabulary. Keep the existing cut and retry policy fixed during migration. Evaluate [additional context](../../docs/research/boundaries.md) independently.

## Acceptance criteria

- [x] Inventory server-side JavaScript and all entry points. Move backend logic into Python modules shared by HTTP, WebSocket and legacy routes. Remove Node startup checks, worker processes, server-side JS execution and base64 tensor transfers.
- [x] Port normalization, CTC tokenization, forced alignment and word boundary placement. Compare identical decoder tokens and ONNX tensors against the pre-migration implementation for every supported language. Cover decimals, Unicode, byte fallback, repeated labels, Chinese and Japanese grouping, short input, ties and alignment errors. Match labels, word order, frame boundaries and fallback behavior.
- [x] Replace the Bergamot Node bridge with a Python-callable offline translation runtime. Verify model installation and removal, direct and pivot translation, sentence order, missing models and error reporting. Preserve translation in the WebUI.
- [x] Verify the existing HTTP and WebSocket contracts, model aliases, JSON, SRT, tentative and final events, cancellation and session flushing. Exercise legacy endpoints and speaker embeddings. Keep current UI settings, microphone, playback, seeking, speaker edits and exports working.
- [x] Start and exercise the installed server in a clean CPU environment without Node. Test translation and timestamped transcription offline with local models. Check child processes and dependencies. Keep historical comparison tooling isolated from runtime requirements.
- [x] Publish repeatable parity tests, startup and warm timings, first partial and final latency, peak process memory and known limitations. Update launchers, dependencies, user guide and design diagrams. Preserve a reproducible reference to the old worker in Git.

[Design](../../docs/design/README.md) · [CPU evidence](../../docs/research/backend.md)

## Verification

[Reproduction steps and CPU measurements](../../docs/research/migration.md) · [Runtime diagram](../../docs/design/backend.svg)

The old worker is available in Git at `7452156`. Only historical comparisons need Node. The production backend hosts the same Bergamot binary through Wasmtime. The existing segmentation and retry policies remain unchanged.
