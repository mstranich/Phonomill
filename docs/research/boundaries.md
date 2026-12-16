# Additional context at audio boundaries

**Planned research after [003](backend.md).** Run independently of [004](../../specs/004-python-backend/README.md). Keep the production cut policy unchanged while collecting evidence.

## Question

Can extra context reduce omissions, duplicates and substitutions around forced cuts without moving words across speakers, losing intentional repetitions or making dictation noticeably slower?

In 003, adding 500 ms on each side recovered all 232 reference words and reduced the maximum midpoint shift from 1,385 to 55 ms. The source repeated a single English passage. The live replay duplicated “students” at a forced cut. The file result does not establish a safe live policy.

## Controlled replay

1. Follow the [003 reproduction steps](backend.md#reproduce) at commit c5bc852. Compare B files with B overlap. Freeze PCM, model, language, mode, CPU threads and cut positions within each comparison. Repeat on the Python backend after migration and report each runtime separately.
2. Add reviewed English and Spanish recordings with varied speakers, speech rates, noise, silence, overlapping turns, names, numbers and genuine repetitions. Include continuous speech over 90 seconds, short last turns and long files. Mark the words, speakers and times within two seconds of each cut. Keep local audio and generated traces outside Git.
3. Compare zero, 250, 500 and 1,000 ms per side. Keep the model input within its tested limits by reserving context in the window budget. Flag any changed cut positions and compare those separately. Bound buffering independently of file duration.
4. Start with midpoint ownership in half-open intervals. Compare time-constrained token matching across adjacent hypotheses. Check punctuation, speaker changes and legitimate repeats. Define a fallback for missing or conflicting word timestamps.
5. Replay dictation at wall-clock speed. Compare left context alone with bounded right lookahead. Revise only tentative text. Verify immutable finals, monotonic offsets, pause detection, cancellation and immediate flushing when no more audio arrives.

## Decision record

Report file and live results separately. Include one cold and at least three warm runs per configuration.

| Measure | Compare |
|---|---|
| Accuracy | Errors by type per cut and over the whole recording, including false removal of real repeats |
| Timing | Median, p95 and maximum word shift, SRT order, overlaps and speaker attribution |
| Dictation | First partial, time to final, number of revisions and missing final turns |
| Cost | Total time, extra decoded seconds, peak RAM and maximum queued audio |

Publish commands, corpus descriptions, failure examples and a recommendation for each mode. Require repeatable improvements across speakers and languages with no lost final turns or invalid subtitle order. Document the latency trade-off before proposing a production change.
