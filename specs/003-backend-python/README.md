---
status: complete
created: 2026-12-16
priority: high
depends_on:
- '002'
tags:
- spike
- arquitectura
created_at: 2026-12-16T15:49:09.082439400Z
updated_at: 2026-12-16T20:53:37.509327Z
completed_at: 2026-12-16T20:53:37.509327Z
transitions:
- status: complete
  at: 2026-12-16T20:53:37.509327Z
---

# Spike · Evaluate a Python transcription backend

Which parts of transcription should move to Python so file processing and dictation can run without a browser?

[Experiment diagram](../../docs/design/spike.svg) · [001 Files](../001-transcripcion-archivos/README.md) · [002 Dictation](../002-dictado-streaming/README.md)

## Controlled comparison

| Variant | Segmentation and retries | Recognition | Word alignment |
|---|---|---|---|
| A · Original | Browser | Python ONNX | ONNX + Node |
| B · Standalone server | Python | Python ONNX | ONNX + Node |
| C · Python | Python | Python ONNX | ONNX + Python |

1. Reproduce A using js/asr.js, js/guard.js and js/live.js from commit `3ab119d`. The current WebUI already delegates live segmentation and retries to the server. Save cuts, output and timings locally. Use identical 16 kHz mono PCM, model, thread count, language and mode across variants.
2. Prototype B without a browser. Keep A's rules and compare cuts, retries and text. Separate player scheduling from audio processing requirements.
3. Compare B and C with the same encoder outputs and tokens. Compare CTC labels, word boundaries and errors against [align.js](../../js/align.js). Measure copies, base64 overhead and Node communication time.
4. In a separate test, vary only the cutting strategy. Compare the 35-second baseline with overlapping audio and boundary reconciliation. Test silence, forced cuts and session closure for dictation. Keep the model fixed.

## Completion criteria

- [x] Replay at least 90 seconds of continuous speech offline on CPU. Include pauses, words and sentences spanning known cuts, and a sequence streamed in real time.
- [x] Measure omissions, duplicates and substitutions near each cut against a reviewed reference. Record timing drift, subtitle order and any missing final turn.
- [x] Separate startup from warm runs. Repeat at least three times. Compare total time, first partial, final latency, RAM across processes, dependencies and maintenance effort.
- [x] Test C without Node. [serve.py](../../serve.py) checks for Node on startup and [worker.mjs](../../earforge/worker.mjs) runs Bergamot too. Assess standalone recognition and complete Node removal separately. Preserve translation, editing, speaker features and playback.
- [x] Publish commands, results and limitations in docs/research. Record the decision in PlantUML under docs/design and update 001 and 002.

Prioritize transcript fidelity, timing accuracy and standalone operation. Keep B as the initial option if C loses quality or offers no deployment or performance gains. Use 001 and 002 as the baseline. Keep both public contracts intact in the disposable prototype.

## Decision

Keep B for HTTP and WebSocket. The Python-only prototype matched this English replay and still has tokenizer gaps. The file context experiment deserves broader testing before rollout. Both public contracts and the production WebUI remain unchanged.

[CPU measurements and reproduction](../../docs/research/backend.md) · [Decision diagram](../../docs/design/spike.svg)
