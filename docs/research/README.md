# Local speech recognition and speaker attribution

CPU tests ran on December 15, 2026 on Windows with a Core i9-13900K, Node 26.5.0 and FFmpeg 9.0.2 with libmp3lame. uv.lock pins the Python environment. Each experiment hides CUDA, skips GPU DLL preloading and requires CPUExecutionProvider as the sole provider. Tests use the local Nano and 2B ONNX Q4 models and leave the running server untouched.

[Backend comparison, cut errors and live latency](backend.md) · December 16, 2026

[Planned experiment · Additional context at audio boundaries](boundaries.md)

[Python backend and offline WebUI checks](migration.md) · Card 004

[Desktop host evaluation on Windows](desktop.md) · Card 008

[Local Text-to-Speech (TTS) realtime spike](tts.md) · Card 027

## Findings

| Decision | Evidence |
|---|---|
| Process files in chunks | Both encoders accepted 40 seconds and rejected batches of two. Keep 35-second windows as the baseline. |
| Evaluate Nano for dictation | With eight threads and a loaded model, five seconds of audio took 382 ms. |
| Offer adjustable sensitivity | Raising the threshold from 0.42 to 0.60 separated two synthetic voices but split one 2B turn. |
| Support word-level corrections | Replies shorter than 600 ms can inherit the previous speaker. |

## Reproduce from the repository root

Put uv and FFmpeg on PATH. The historical speaker evaluation scripts also require Node to run browser grouping code. Install the dependencies and any missing model packages once.

~~~powershell
uv sync --locked
uv run --locked phonomill models list
uv run --locked phonomill models install q4 large-q4 voice
~~~

With the models installed, run the following commands in order. Close other CPU-intensive applications for timing comparisons. Use standard Python settings so assertions remain active.

~~~powershell
pwsh -File docs/research/voices.ps1
uv run --offline --locked python -m docs.research.cpu
uv run --offline --locked python -m docs.research.contract
uv run --offline --locked python -m docs.research.voices
uv run --offline --locked python -m docs.research.control
uv run --offline --locked python -m docs.research.check
~~~

The WAV and JSON files are generated locally and excluded from Git. The last command checks the generated results without reloading models. It checks structure and reference cases rather than overall quality. The [synthesis script](voices.ps1) contains the Spanish reference text and requires Windows with Microsoft Helena Desktop, Sabina Desktop and Pablo. Voice versions may affect the sound. The tests use no personal recordings.

## A. Model contract and limits

The [Cohere model card](https://huggingface.co/CohereLabs/cohere-transcribe-2.0) and [Transformers processor](https://github.com/huggingface/transformers/blob/main/src/transformers/models/cohere_asr_v2/processing_cohere_asr_v2.py) describe language, transcript mode and alignment. The [Earshot exporter](https://github.com/rjwittams/earshot/blob/4d15745c247f77ca42d6bc1ea5881d629b831dfd/scripts/export_onnx.py) uses dynamic time dimensions. Its [wrappers](https://github.com/rjwittams/earshot/blob/4d15745c247f77ca42d6bc1ea5881d629b831dfd/scripts/wrappers.py) assume batch size one. These tests exercise the installed graphs directly.

`contract.json` records types, dimensions, actual prefixes, special tokens before filtering and outputs. [engine.py](../../phonomill/engine.py) takes 16 kHz mono float32 PCM. The encoder consumes log-Mel features [1,T,128] and produces keys, values and two alignment representations. The decoder uses tokens and a KV cache, returning logits [1,16384]. Phonomill takes the maximum at each step with a local limit of 512 positions. The alignment graph also takes CTC text labels. [alignment.py](../../phonomill/alignment.py) reconstructs word times. Phonomill formats SRT and JSON.

The external alignment test bypasses the decoder on clip 1 and compares the reference text with an unrelated sentence. It covers Spanish with spaces only. The prefix tests replace pnc with nopnc or verbatim with diarize on an A-B pair, one control at a time. These experimental substitutions are confined to the tests. A negative result cannot rule out other prefixes or establish what the model learned.

### Results

Both models detected Spanish. On turn 0, clean and verbatim both retained “Bueno, eh, yo, yo”. The nopnc trial kept punctuation. The diarize trial emitted no speaker change tokens. These results do not establish reliable filler removal, punctuation suppression or native diarization. Spontaneous speech still needs testing.

Both encoders rejected batch size two and accepted 35, 36 and 40 seconds, producing 438, 450 and 500 encoded steps. Only the encoder was tested at those lengths. Keep 35-second segmentation until long-form quality is measured.

Both models aligned all ten reference words without decoding. They also assigned times to all six words of “Un elefante camina por el bosque” over the same billing audio without reporting an error. Timestamps alone cannot confirm that a script matches a recording.

## B. Diarization

Diarization assigns speech intervals to estimated speakers. Speaker IDs are arbitrary. Naming speakers is a separate task. [voices.py](voices.py) computes real WeSpeaker vectors and [label.mjs](label.mjs) runs the grouping logic from [speakers.js](../../js/speakers.js) without saved names.

`diarization.json` contains two evaluations.

1. **Known boundaries.** Each synthetic turn is a single unit with reference timestamps. Score correct turns under the best one-to-one mapping between groups and voices. Test A-B-A-B and A-B-C-A-B. The short case inserts B’s “No” after A. Separate five-turn variants add one second of overlap, white noise at 10 dB overall SNR with seed 42, or mono 8 kHz MP3 at 64 kbps with delay compensation by correlation.
2. **Full pipeline.** Cohere transcribes the clean six-turn mix in Spanish verbatim mode. Group aligned words and use the nearest reference turn to each word midpoint. Score emitted words without penalizing omissions. This score depends on recognition and alignment and differs from both diarization error rate and transcript accuracy.

Synthetic data controls voices and boundaries. Real speech, room echo and historical recordings may behave differently. The overlap test gives both known intervals to the grouping algorithm. It does not test source separation.

## C. Performance

`performance.json` contains 72 runs in six fresh processes. Each loads one model with 2, 4 or 8 intra-operation threads. Inputs use prefixes of bench.wav repeated to 35 seconds, fixed English and verbatim mode. An initial pair of one-second runs precedes 1, 3, 5, 10 and 35 seconds, each without and then with alignment. The first alignment may include Node startup. The first_s column measures time from Speech.run with all audio available to the first partial callback, excluding capture and networking. Null means no callback.

Load time includes all three sessions. RSS samples the Python working set in MiB after each call. It excludes Node and may miss transient peaks. The released measurement follows engine disposal, helper shutdown and garbage collection, before process exit. One pass per combination cannot establish percentiles or concurrent LLM performance.

### Results on this machine

Times are in seconds. The 5-second test reports first partial and total without alignment. The 35-second test includes alignment and reports RSS on completion.

| Model | Threads | Load | First partial (5 s) | Total (5 s) | Total (35 s) | RSS MiB | After release MiB |
|---|---:|---:|---:|---:|---:|---:|---:|
| Nano | 2 | 2.933 | 0.773 | 1.395 | 8.045 | 899 | 89.6 |
| Nano | 4 | 3.745 | 0.344 | 0.632 | 4.983 | 902 | 88.8 |
| Nano | 8 | 2.760 | 0.207 | 0.382 | 3.624 | 905 | 89.4 |
| 2B | 2 | 11.613 | 3.464 | 4.680 | 27.839 | 1973 | 89.3 |
| 2B | 4 | 12.025 | 2.335 | 3.017 | 15.041 | 1976 | 90.4 |
| 2B | 8 | 13.080 | 1.199 | 1.740 | 10.758 | 1982 | 88.8 |

For interactive dictation, test a resident Nano model with four and eight threads during LLM generation. Measure real Spanish dictation quality before selecting defaults. The 2B startup cost favors keeping it loaded between turns. These CPU results do not measure VRAM release.

## D. Speaker results

With known boundaries, A-B-A-B yielded one group and 2/4 correct turns. A-B-C-A-B yielded two groups and 3/5 in clean, noisy, overlapping and MP3 variants. The six-turn test scored 4/6. Both complete pipelines produced the expected 53 words but only two groups and 33/53 correctly attributed words. These results cannot establish general noise robustness.

`control.json` isolates two independent issues. Cosine similarity between the first A and B turns was 0.515, above the 0.42 grouping threshold. Later samples of those voices scored 0.912 and 0.911 against their first turns. Tuning on this single example could split a real speaker into several groups.

In B-C-B-B, the system separates B and C but returns 0-1-1-0. B’s 237 ms “No” inherits C. The 600 ms rule in speakers.js skips WeSpeaker for this turn. Update the control if the policy changes. Distinguish inherited labels from voice-based assignments and let users review audio before confirming names.

## E. Single-file WebUI test

Install Chrome and run from the repository root.

~~~powershell
uv run --offline --locked python -X utf8 -m docs.research.conversation
~~~

The script concatenates six WAV files with 600 ms pauses, writes 16-bit mono PCM at 16 kHz to conversation.wav and submits only that file through the WebUI picker. Each model uses a fresh Chrome context and a temporary local CPU server with four threads. The script enables **Tell speakers apart**, downloads JSON and only then compares word midpoints against known turns. The files conversation-q4.json and conversation-large-q4.json store the original export under export and turn counts under labelsPerTurn.

On December 16, 2026 both returned Speaker 1, 1, 2, 1, 1, 1 for Helena, Sabina, Pablo, Helena, Sabina, Sabina. Two of three synthetic voices shared a label. This test cannot estimate real conversation accuracy.

The Nano test also checks manual correction in Chrome. Select words 15 through 24 with click and Shift-click, choose **Someone new**, then export JSON again. Only those ten words changed to Speaker 3. The saved results retain the original automatic export. The control edits whole words and cannot split one word into two intervals.

## F. Speaker grouping sensitivity

After E, run `uv run --offline --locked python -m docs.research.thresholds` from the root to generate thresholds.json. The sweep uses conversation.wav and only the text and timestamps exported in E. WeSpeaker computes CPU embeddings once per segmentation. Each of 21 thresholds starts a fresh grouping session without known voices. The score counts the maximum correctly attributed words under a one-to-one mapping of groups to reference voices. The byTurn field lists groups observed in each turn.

Increasing joinThreshold requires greater similarity to join a group. At 0.42 both models scored 33/53. At 0.60 Nano separated all three voices and reached 52/53. “No” inherited the previous label. With 2B, Helena and Sabina separated but Helena’s first turn split into two groups, yielding 49/53. Word timing affects phrase boundaries. The gap between “Bueno” and “eh” was 400 ms for Nano and 390 ms for 2B, around the 400 ms cutoff. At 0.95 fragmentation increased further. The default remains 0.42.
