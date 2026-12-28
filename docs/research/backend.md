# CPU replay · 003

[Decision diagram](../design/spike.svg) · [Experiment](../../specs/003-backend-python/README.md)

**Historical recommendation for 003.** [004](../../specs/004-python-backend/README.md) supersedes this recommendation. Use commit c5bc852 to reproduce the original comparison. [Boundary research](boundaries.md) follows separately.

**Baseline B.** Python owns file segmentation, retries and dictation. Keep the Node aligner and Bergamot translation. Leave seek priority, playback, editing and speaker assignment in the WebUI. A user seeking through a recording needs a different scheduling order from a batch client. Both can share the same recognition engine.

## Method

Windows, Nano Q4, CPUExecutionProvider, four intra-op threads, English, verbatim, timestamps enabled. Each command starts a fresh process. The first pass includes lazy worker startup. Warm numbers are medians of the next three passes. Setup starts after Python imports and includes model construction. The memory column reports the largest sum of process working sets sampled every 100 ms, including the test harness. Shared pages can count twice.

| Variant | Code exercised | Scope of measurement |
|---|---|---|
| A | Chrome runs the original splitAudio, guardedChunk and LiveSession from 3ab119d | Predecoded PCM, Playwright bridge to Python, Node alignment |
| B | Production chunks, recognize and streaming.process | Local WAV through FFmpeg for files, paced PCM for dictation, Node alignment |
| C | B with [experimental alignment](prototype.py) | Same Python decoder, Node removed from process PATH, no alignment worker |

A includes test bridge overhead. B and C include WAV preparation and decoding for files. These are offline pipeline measurements. HTTP, socket transport, physical devices and page rendering are outside the timer. The [browser regression](../../tests/browser.py) covers the integrated product separately.

## File boundaries

The [reviewed transcript](score.py) covers 1.1–14.1 seconds of [bench.wav](../../assets/bench.wav). Eight repetitions, a 1.5 s pause after four and three 100 ms dropouts yield a single 105.5 s mono 16 kHz recording with 232 reference words. The dropouts force cuts through known speech. Repetition can encourage completion from context. These results describe one controlled stress test with one voice.

The overlap experiment gives each side an extra 500 ms of real audio where available. Keep a word if its aligned midpoint belongs to the original half-open interval. This changes context and reconciliation only. The script reads from the full fixture to isolate the algorithm. A production implementation would need bounded lookahead.

| Pipeline | Setup s | First pass s | Warm total s | Peak MiB |
|---|---:|---:|---:|---:|
| A | 4.12 | 19.53 | 19.16 | 1846 |
| B | 3.48 | 17.63 | 19.43 | 1056 |
| C | 3.02 | 19.42 | 18.19 | 958 |
| B + context | 3.04 | 18.43 | 19.50 | 1074 |

The three baselines produced the same cuts, 235 words and 26 ordered cues with zero retries. There were no omissions or substitutions. The B warm range of 17.59–20.60 s includes all three baseline medians. The smaller C working set is worth revisiting for a standalone recognizer. Total time alone gives little reason to switch.

| Cut s | Word at cut | Baseline duplicates | With extra context |
|---:|---|---|---|
| 31.40 | End of “critical” | None | None |
| 64.60 | Inside “context” | “of others” | None |
| 97.40 | Start of “critical” | “critical” | None |

All four context runs recovered 232 words without insertions, omissions or substitutions. The last pass produced 25 ordered cues. Median absolute drift was zero in both strategies. Maximum drift fell from 1385 to 55 ms. Test this policy on diverse recordings, short repeated replies and multilingual speech before changing production. The live path would need its own latency and revision policy.

The scorer compares lowercase English words without punctuation. SequenceMatcher can match either copy of a repeated word. Drift is the absolute midpoint shift of matched words relative to an uncut Nano alignment of the source recording. It measures consistency. These reference times are model estimates. Cue order uses the same subtitle grouping function across all variants before any final timestamp clamping.

## Dictation

Feed 100 ms packets at playback speed for 32.9 seconds. The source contains two complete excerpts, 1.5 seconds of silence and the first 5.4 seconds of the excerpt. Stop during the last turn. First partial means the first nonempty tentative result. Flush latency runs from the last scheduled packet to completion.

| Variant | Setup s | First pass s | Warm total s | First partial s | Flush s | Peak MiB |
|---|---:|---:|---:|---:|---:|---:|
| A | 4.05 | 34.01 | 35.25 | 0.88 | 2.35 | 1447 |
| B | 3.14 | 34.64 | 34.23 | 0.95 | 1.33 | 773 |
| C | 3.22 | 34.22 | 34.48 | 0.92 | 1.58 | 693 |

All twelve passes returned three final turns. The forced cut at 15.93 s duplicated “students” once. No words were lost or replaced. The silence cut at 26.55 s and end of input added no errors. The last turn included “critical” in every run. A stopped at 32.88 s, dropping the 20 ms remainder of its 30 ms frame. B and C reached 32.90 s. Median and maximum absolute matched-word midpoint shifts were 0 and 210 ms.

[Edge controls](edges.py) also check silence and retries. A silent buffer generated no inference calls. A simulated decoder cap on ten seconds caused both guards to retry at 3.05 s with a 6.95 s remainder. The rules are close but differ on a synthetic 36 s constant signal with one quiet interval at 34.9–35.0 s. The original JavaScript excludes the last candidate and selects 30 s. Python includes it and selects 34.9 s. Keep the inclusive search in the API. A future shared cut planner should preserve client seek priority.

## Alignment and dependencies

[Paired replay](paired.py) intercepts the original worker requests. It checks targets, repeats, boundaries and errors on the same text, tokens and ONNX outputs. The English prototype derives targets from text. It avoids exporting the tensors from Python. Separate checks cover ties, doubled frames, too few CTC frames and fallback when placement is infeasible.

All 299 CTC labels and 235 word spans agreed. Four pairs of tensors occupied 552,148 raw bytes and 736,204 base64 bytes (+33.3%, excluding JSON). Median totals across 15 warm replays of those four pairs were 1.66 ms for Python serialization to base64 strings, 5.85 ms for the payload control, 12.15 ms for both full worker calls combined across the file and 38.92 ms for the NumPy implementation. The control is independent of the full worker timing. The worker plus base64 took less than 0.1% of the B file median.

The production path copies tensors to bytes, encodes base64, creates strings and serializes JSON to the pipe. Node parses the request and decodes into a Buffer with a Float32Array view. The empty-label control sends the full arrays and skips alignment. It approximates communication plus conversion costs and excludes the large response.

The prototype handles this English vocabulary only. A decimal test already shows different labels for 3.14. Production parity would also require Unicode normalization, byte fallback, Chinese and Japanese token grouping and multilingual regression data. Keeping two aligners in production would duplicate that maintenance. Even a complete Python aligner leaves [startup](../../serve.py) and translation in `phonomill/worker.mjs` at c5bc852 dependent on Node. A standalone CPU recognizer is feasible. Removing Node from the full installation would require a separate translation runtime or an optional worker with explicit feature discovery.

## Reproduce

Run from the repository root with Git history including 3ab119d, Chrome, Node, FFmpeg, uv, the locked development environment and Nano Q4 already installed. No server or model download is involved. Local JSON traces include cuts, text, calls, word timing and measurements. Git ignores them.

~~~powershell
foreach ($variant in 'A','B','C') {
    uv run --offline --locked python -m docs.research.spike $variant files
    uv run --offline --locked python -m docs.research.spike $variant live
}
uv run --offline --locked python -m docs.research.spike B overlap
uv run --offline --locked python -m docs.research.edges
uv run --offline --locked python -m docs.research.paired
uv run --offline --locked python -m docs.research.score
~~~
