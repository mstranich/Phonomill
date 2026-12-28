# Angular migration review · 2026-12-19

[Card](README.md) · [Design](../../docs/design/frontend.md) · [Prototype](../../docs/design/prototype/index.html)

## Sixth review

**Verdict: no blocking findings remain. Migration can continue with step 5.** The previous WebUI must stay at `/` until the [cutover conditions](#conditions-for-the-cutover) are met.

The scenarios ran again in Chrome. `ng test` (23), `pytest` (33), Prettier and the Angular build pass. The previous WebUI did not change, so `tests/browser.py` was not repeated.

| Finding | Status | Evidence |
|---|---|---|
| E1 · Order after seeking | Fixed | Starting at 52 s produced an ordered SRT with all 120 words. |
| E2 · Beginning omitted by Resume | Fixed | Seeking, cancelling and resuming recovered all 120 words. |
| E3 · Duplicates after a pause | Fixed | The file with a 9 s pause ended with 84 words and no duplicates. |
| E4 · Imported speakers | Fixed, with two limits | Three speakers and their assignments were imported. See F1 and F2. |
| E5 · Removed imports | Fixed | The item did not return after reloading. |
| E6 · Imported metadata | Fixed | Model and original date are read. Covered by a unit test. |
| E7 · Resume after cancelling | Fixed | The button appears immediately. |

Each completed block is now saved with its start and end. Resume uses those ranges and replaces a repeated block instead of adding it again. The unused decoder was removed.

### Not blocking

- **F1. Grouped speakers are separated on import.** The previous WebUI can place several detected voices under one person through `under`, or merge them through `merged`. The import reads only each name, so grouped voices appear as separate speakers and merged voices leave an empty one. Use the rules in `who()` and `nameOf()` from `js/speakers.js`. *Code.*
- **F2. Some incorrect imports are not repaired.** Detection fails when an assignment list contains words without a speaker. Check whether the stored entries are text instead of using the current pattern. *Observed with modified data.*
- **F3. Resume is not offered after a lost connection.** The text is kept, but the file must be opened again. The design requires this recovery. *Observed.*

Resolve F1 and F2 before step 7 and F3 with the next change to transcription.

### Tests

The tests now cover block order and the import format. A complete transcription with a simulated WebSocket is still missing. Add it before step 5, because that step changes the same service.

### Next

Step 5: reuse `live.js` and `loudness.js` for the resampler, microphone selection and protection when the server falls behind. Step 4 still needs Skip pauses.

## Fifth review

**Verdict: D1 to D3 are fixed. The migration work added in the same change introduced errors that damage transcripts. Fix E1 to E4 before continuing.**

The change also adds the original audio cuts, MP3 decoding in pieces, Resume, import from the previous WebUI and removal of saved items. `ng test` (19), `pytest` (33), Prettier and the Angular build pass. The previous WebUI did not change, so `tests/browser.py` was not repeated.

| Finding | Status | Evidence |
|---|---|---|
| D1 · Leaving after Stop | Fixed | The recording was saved with Record live and drop, with and without added server delay. The unit test covers all four entry points. |
| D2 · Picker closed without a file | Fixed | Transcription continues. |
| D3 · Picker after a slow save | Fixed | The picker opens before the recording is stopped. |

Also working: reopening an original file recovers its transcript, 35 s blocks cut at quiet points, a 150 s MP3 produced the expected text, and Home shows recording size and allows removal. Code now handles punctuation, Chinese and Japanese cues, save errors and the waveform of reopened recordings. The 019 roadmap entry and the Angular README are updated.

### Blocking · fifth review

- **E1. Moving the playhead leaves the transcript out of order.** Blocks start from the playback position, as in the previous client, but their words are always added at the end. After seeking to 52 s in a 70 s file, the SRT started at 35 s and returned to 4 s later. Insert each block in time order. *Observed.*
- **E2. Resume can omit the beginning and mark the file Complete.** It assumes that everything before the last word is finished. After seeking, cancelling and resuming, the first 35 s were never transcribed and 60 of 120 words were saved as Complete. *Observed.*
- **E3. Resume can duplicate a block.** If a block ends in a pause, it is transcribed again. A file with a 9 s pause ended with 126 words, 42 of them duplicated. *Observed.*
- **E4. Imported speakers appear as `0,0,0…`.** The previous WebUI stores `labels` as pairs of block start and word assignments, not as names. Read assignments from those pairs and names from its saved speaker state. The current import also assigns every word to the first speaker. *Observed.* See `readLegacyDocs` in [SessionStore](../../frontend/src/app/services/session-store.service.ts).

E1 to E3 share a cause: the new store keeps one list of words and does not record which blocks are complete. `js/store.js` saves each block with its start and end, and `js/asr.js` matches those ranges before continuing and inserts results by time. Migrate that behavior together.

### Fix in the same change · fifth review

- **E5. Removed imports return after reloading.** The import is marked as complete only in memory. Store a permanent marker, or remember removed keys. *Observed.*
- **E6. Imported items lose metadata.** They receive the import date instead of the original date. The model is always shown as `q4` because the previous store keeps it only in the key. *Code.*
- **E7. Resume is not offered after cancelling.** The file must be opened again. *Observed.*
- `decodeToMono16k` is no longer used and can be removed.

Existing imports contain the incorrect speakers, so a corrected import must replace them while preserving later edits.

### Tests to add · fifth review

The new tests cover small functions and Home, but not a complete transcription. Simulate the WebSocket and check the saved words when starting from the middle, resuming after a seek and resuming after a pause. Use real data from the previous store to test the import, including two named speakers, removal and reload.

### Next · fifth review

After E1 to E7, steps 1 and 2 of the [migration plan](#migration-plan) are complete and step 3 is mostly complete. Step 4 already has the real waveform and still needs Skip pauses. Step 5 is next: live capture still uses the simplified resampler and has no protection when the server falls behind.

## Fourth review

**Verdict: C1 to C3 are fixed. Fix D1, then resume migration.** D1 is one remaining path that loses a recording. D2 and D3 are smaller problems in the same Home code.

The scenarios ran again in Chrome. `ng test` (11), `pytest` (33), Prettier and the Angular build pass. The previous WebUI did not change, so `tests/browser.py` was not repeated.

| Finding | Status | Evidence |
|---|---|---|
| C1 · Rename after cancelling | Fixed | The saved copy keeps 120 words and receives the new name. |
| C2 · File opened while recording | Fixed | The recording is saved with the file picker, drop and Recent projects. |
| C3 · Record live during transcription | Fixed | The live document stays empty and the saved file keeps 120 words. |

Each job now belongs to one document, and late results for another document are ignored. Recordings without recognized words are now saved. A lost connection now marks the recording as partial (code only).

### Blocking · fourth review

- **D1. Leaving right after Stop loses the recording.** While the Editor shows "Finalizing…", choosing Record live or dropping a file on Home cancels the job without asking or saving. Record live also failed without an added server delay. [HomeComponent](../../frontend/src/app/pages/home.component.ts) only checks `recording()`. `stopLive()` can already wait during finalization, so Home should also call it in that state. Apply this to all four entry points: picker, drop, Recent projects and Record live. *Observed with Record live and drop.*

### Fix in the same change · fourth review

- **D2. Open file cancels transcription before a file is chosen.** Closing the picker without choosing a file still leaves the transcription cancelled. Cancel only after receiving a file. *Observed.*
- **D3. Open file can do nothing after a slow save.** With a simulated 7 s finalization, the recording was saved but the browser did not open the picker, probably because the click permission had expired. Choose the file first and then finish the recording, or ask for another click. *Observed.*

The new tests cover the document identifier and the wait in `stopLive()`. They do not exercise Home or the real store, which is where D1 to D3 occur. Add one Home test for each entry point with the service in `recording`, `finalizing` and `transcribing`.

### Next · fourth review

After D1 to D3, continue with step 2 of the [migration plan](#migration-plan): reuse `decode.js` and the original cut logic. These findings from earlier reviews remain open: importing previous transcripts, deleting recordings and showing their size, reporting save errors, the waveform of reopened recordings, **Resume**, live resampling, Chinese and Japanese cues, the 019 roadmap entry and the Angular README.

## Third review

**Verdict: almost ready to resume migration. Fix three data-loss cases first.** Five of B1 to B7 are fixed. B2 and B3 work only in part, and a third case was missed in the earlier reviews.

The scenarios ran again in Chrome. `ng test` (8), `pytest` (33), Prettier and the Angular build pass. The previous WebUI did not change, so `tests/browser.py` was not repeated.

| Finding | Status | Evidence |
|---|---|---|
| B1 · Shared IndexedDB | Fixed | Angular uses the separate `phonomill-ng` database. The previous WebUI reopens its transcript after Angular processes the same file. |
| B2 · Cancelled repeat | Partial | The complete copy survives cancellation, but not a later speaker edit. See C1. |
| B3 · File opened while recording | Not fixed | It now asks, but the recording is still lost. See C2. |
| B4 · 2B after loading | Fixed | Transcribing immediately used 2B. |
| B5 · Recording playback | Fixed | It plays after stopping and after reopening from Recent projects. |
| B6 · Mixed takes | Fixed | A second take starts empty and is saved separately. |
| B7 · Speaker edits | Fixed | A renamed speaker survives a reload. |

Also fixed: Settings retains the GPU choice, VRAM shows only the worker, activity has the correct label and the Editor no longer asks to transcribe between cues.

### Blocking · third review

- **C1. Renaming a speaker after cancelling replaces the complete transcript.** A saved transcript went from 120 to 35 words and remained marked Complete. `updateSpeakers` writes the words on screen over the saved copy. Update only names and assignments of the same version, or restore the complete transcript on cancellation. *Observed.*
- **C2. The message promises to save the recording, but it is lost.** `stopLive()` returns before the final text arrives, then `cancel()` discards the job. This happened with the file picker, drop and Recent projects. The picker test selected the file immediately, so a slower choice may avoid it. Wait until the recording is saved before opening another document. *Observed.*
- **C3. Record live during a file transcription mixes both.** File words appear in the live document. The file is then saved without its beginning and marked Complete, 85 of 120 words in the test. Cancel or finish the file job before changing documents. *Observed. It was not tested in the earlier reviews.*

These cases share a cause: the active job writes to whichever document is open. Give each job its own document and key. Use one operation to change documents after finishing or cancelling the current job.

The new unit tests do not reproduce the failures. The B6 test only clears an array, and the B7 test does not save or reload. Add tests for C1 to C3 that use the store and the speech service together.

### Other remaining findings · third review

- Home no longer lists transcripts from the previous WebUI. This is acceptable while both versions coexist, but the card requires them at cutover. Add a one-way import using the format in `js/store.js`.
- A recording without recognized words is not saved, even though its audio exists. *Code.*
- A lost connection still marks the recording Complete. *Code.*
- Recordings are stored as WAV, about 115 MB per hour. There is no way to delete them or see the space used, and save errors are hidden. *Code.*
- A reopened recording has no waveform. *Code.*
- **Resume** does not continue transcription. File decoding, live resampling, block size, Chinese and Japanese cues, the 019 roadmap entry and the Angular README remain as described in the second review.

### Next · third review

Fix C1 to C3, then continue with step 2 of the [migration plan](#migration-plan). The other findings can be handled in their corresponding steps.

## Second review

**Verdict: clear progress, but changes are still required before migrating more features.** Of the 14 blocking findings, 10 are fixed and 4 are partial. Saving introduced an incompatibility that stops the previous WebUI from opening a transcript. The tables and findings after this section describe the first review.

The same scenarios ran again in Chrome with the app at `/app/`. `ng test` (5), `pytest` (33), Prettier, the Angular build and `tests/browser.py` against the previous WebUI at `/` all pass. The three new utility tests do not cover saving, cancellation or engine settings.

| First review | Status | Evidence |
|---|---|---|
| 1, 2 · Cutover and routing | Fixed | `/` serves the previous WebUI, Angular lives at `/app/` and unknown paths return 404. |
| 3 · Saving | Partial | Text survives a reload. Speaker edits do not. |
| 4, 5, 6 · Mixed, duplicated or cleared text | Fixed | A second file stays empty, repeating keeps 120 words and Record live returns to the active recording. |
| 7 · Recorded audio | Partial | The audio and waveform are kept in memory, but there is no Play button. |
| 8 · Playback between areas | Partial | Video pauses when leaving the Editor and continues from the same position on return. Audio was moved to a shared service (code only). |
| 9, 10 · Cancel and stop | Fixed | Cancelling and restarting produced one transcript. The 4 s limit is gone (code only). |
| 11, 13 · GPU and idle time | Fixed | The worker ran on CUDA, and Immediately unloaded it after 1 s. |
| 12 · Selected model | Partial | Respected after the next status poll. See B4. |
| 14 · Subtitles | Fixed | Cues in the test last up to 6 s and fit within 80 characters. |

### Blocking · second review

- **B1. Both versions write incompatible data to the same IndexedDB keys.** After Angular transcribes a file that the previous WebUI already saved, the previous WebUI stays at "Loading" with a script error. Its chunks, voice data and word assignments have been replaced. In the other direction, Angular shows saved speakers as `0,0,0…`. Reuse the format in `js/store.js` or use a separate database until the cutover. *Observed.* See `saveTranscript` and `loadTranscript` in [SessionStore](../../frontend/src/app/services/session-store.service.ts).
- **B2. Cancelling a repeated transcription destroys the complete saved copy.** The first new block replaces it and the status changes from Complete to Partial. Keep the previous copy until the new one finishes. *Observed.*
- **B3. Opening a file while recording discards the recording without asking.** No entry appears in Recent projects. Finish and save it, or ask first. *Observed.*
- **B4. Transcribing right after loading 2B uses Nano.** `/api/load` returns only the loaded model, but [EngineClient](../../frontend/src/app/services/engine-client.service.ts) stores it as the complete engine status. The correct status arrives with the next poll, up to 4 s later. Refresh the status after loading. *Observed.*
- **B5. A finished recording cannot be played.** Playback controls are hidden in live mode, and reopening the saved recording does not restore its audio. *Observed.*
- **B6. Recording again mixes takes.** The new words are added to the previous text from time zero, while the audio contains only the last take. *Observed.*
- **B7. Speaker names and assignments are not saved after transcription.** A renamed speaker returned to "Speaker 1" after reloading. *Observed.*

### Other remaining findings · second review

- Settings shows CPU after loading on the GPU because it reads `selected.device`, while the server returns `selected.gpu`. Applying again would move the model to the CPU. *Observed.*
- **Resume** opens the partial text but does not continue transcription. Selecting the original file does not recover its saved transcript either.
- Outside a cue, the Editor says "Click Transcribe or Record" even when a transcript exists.
- VRAM still shows the total for the GPU, and model activity is still labelled CPU.
- Cuts now fall in quiet points, but use 15 to 20 s blocks instead of the previous 30 to 35 s. One cut added a false sentence break: "with their. Perspectives". Compare both sizes before choosing.
- Files are still decoded whole. Live capture still uses a simplified resampler without the previous protection when the server falls behind.
- Cues join Chinese and Japanese words with spaces, unlike the previous `cues()`.
- The roadmap still omits 019, and `frontend/README.md` is still the Angular template.

Fixed outside the blocking list: the waveform uses real audio, Home detects the installed model and shows project names, the model selector lists only speech models, Remove asks for confirmation and the status bar no longer nests buttons or announces every update.

### Next · second review

Fix B1 to B7 with regression tests. Then continue the [migration plan](#migration-plan) at step 2 by reusing `decode.js` and the original cut logic. The [missing features](#missing-from-the-previous-webui) have not changed, except that the real waveform is now present.

## First review

**Verdict: keep the foundation, but do not replace the previous WebUI yet.** Work can be lost, engine settings are not respected and most existing features are missing. Much of the gap with the prototype can be closed by migrating existing code. The design asks to start with wrappers around the existing renderers. The current version reimplements them with less functionality.

## Scope and method

Reviewed the uncommitted changes on top of `e0a6299`: `frontend/`, `phonomill/app.py`, `tests/test_angular_shell.py` and the specs. The previous WebUI was not moved. It remains in `index.html` and `js/` and is also served at `/legacy`.

Both versions ran in Chrome against a local server with a fresh profile, a 25 s clip, a 70 s video and simulated microphone input. Findings marked **observed** were reproduced. Findings marked **code** come from reading the source.

| Check | Result |
|---|---|
| Angular browser build | Passes, 373 kB initial |
| TypeScript strict mode | Active through the TypeScript 6 default |
| `ng test` | 2 of 2 fail. They are the template tests: no router provider and an outdated title. |
| `pytest` | 1 of 33 fails: `test_static_and_origin` |
| Prettier | 13 files need formatting |
| `tests/browser.py` | Not run. It opens `/` and expects the previous WebUI controls. |

Not tested: physical microphone, real tab capture, long files, missing models, screen readers and 200% zoom.

## Keep

- Side navigation, color tokens, typography and the overall Editor layout.
- Platform adapter with separate browser and desktop builds.
- File and live transcription over the public WebSocket.

## Blocking

### Cutover and routing

1. **The cutover happened before parity.** `/` serves Angular whenever the Git-ignored `frontend/dist` exists, so the result depends on each machine ([app.py](../../phonomill/app.py), `index`). *Observed.*
2. **Unknown paths return 200 with the Angular page.** This does not expose files, but it breaks the pytest check and hides missing assets. `/legacy/` with a trailing slash also fails because its relative scripts receive HTML. `/legacy` works. *Observed.*

### Lost or mixed work

3. **Nothing is saved.** [SessionStore](../../frontend/src/app/services/session-store.service.ts) only reads IndexedDB. New transcripts disappear on reload. *Observed.*
4. **Opening another file during transcription mixes documents.** Words from the first file are added to the second. *Observed.*
5. **Transcribing again duplicates the text.** The test went from 120 to 240 words. *Observed.*
6. **Record live on Home clears a recording in progress.** Capture continues, but the previous words are gone. *Observed.*
7. **Recorded audio is discarded.** It cannot be played back or reviewed. *Observed.*
8. **Changing areas stops playback and returns it to zero.** The button still says Pause. The media element belongs to the Editor route and is destroyed with it. *Observed.*
9. **Cancelling while decoding does not stop the job.** Starting again can run both jobs. *Code.*
10. **Stopping live audio waits at most 4 s for the last text.** A slow model can lose the final turn. *Code. One short recording with a cold model completed correctly.*

### Engine settings

11. **Selecting the GPU loads on the CPU.** [Settings](../../frontend/src/app/pages/settings.component.ts) sends `device`, while the runtime reads `gpu`, `half` and `decoderGpu`. *Observed.*
12. **Transcription ignores the selected model and device.** [SpeechSessionService](../../frontend/src/app/services/speech-session.service.ts) always requests Nano without `gpu`. The same request sent directly to the API replaced a loaded 2B worker with Nano. *Observed at the API.*
13. **"Immediately" never unloads the model.** It sends `idleSeconds: 0`, which disables automatic unloading. *Code.*

### Subtitles

14. **Cues follow speaker turns.** The exported SRT contained a 22 s cue, and the same text covered the video. The previous `cues()` limits length and duration. *Observed.*

## Other findings

- **The waveform is synthetic.** [TapeComponent](../../frontend/src/app/components/tape.component.ts) draws it with `sin` and `cos`. It must represent the audio.
- **Audio is cut every 20 s regardless of speech.** One cut changed "internet materials" to "anonymity. materials". The previous client cuts at the quietest point.
- **The whole file is decoded at once.** The previous client decodes MP3 in pieces to limit memory use.
- **Home offers to download an installed model.** It uses the key `nano`, while the catalog uses `q4`, so the request returns 404.
- **Recent projects show an internal key.** The client reads `title`, while the store contains `name`. **Resume** only opens the saved text.
- **Saved speaker assignments are ignored.** Every word is assigned to the first speaker. *Code.*
- **The model selector lists all 30 packages**, including translation, and starts empty.
- **Remove deletes a model without confirmation.**
- **Timeline words overlap.** Tracks cannot add a speaker when there is only one.
- **The status bar is misleading.** It shows VRAM for the whole GPU and labels model activity as CPU. Speed and **Change** are missing.
- **Status bar accessibility.** The entire bar is a live region, so changing figures can be announced on every update. **Unload** is nested inside another button.
- **CDK is installed but unused**, although the card requires it.
- **Project leftovers.** `frontend/README.md` and the page title come from the Angular template. The roadmap does not include 019.

## Missing from the previous WebUI

| Area | Features |
|---|---|
| Transcription | Language, style, model download when needed, continuing interrupted work, priority for the part being played |
| Capture | Microphone selection, recording playback, protection when the server falls behind |
| Playback | Real waveform, skip pauses, 3× speed |
| Transcript | Follow current word, waveform, One line, full screen, copy text |
| Speakers | Automatic separation, remembered voices, assignment by word selection |
| Translation | Language selection and package download |
| Settings | Decoder, precision, custom idle time, storage, download preference, Benchmark |
| Sources | Podcasts, to be kept until [017](../017-online-sources/README.md) |

The examples, Copy link, pace selector and tagline were [retired by the design](../../docs/design/frontend.md#retired-from-the-current-webui) and should not be migrated.

## Migration plan

First, serve the previous WebUI at `/`, move Angular to a separate route and return 404 for unknown files. Then fix the blocking findings. Each step needs a regression test.

| Step | Existing code | Recovers |
|---|---|---|
| 1 | `words.js`, `cues()` in `main.js` | Correct cues, punctuation and SRT |
| 2 | `asr.js`, `decode.js` | Cuts at pauses and lower memory use with long MP3 files |
| 3 | `store.js` | Saving, continuing, names and speaker assignments |
| 4 | `overview.js`, `silence.js` | Real waveform and Skip pauses |
| 5 | `live.js`, `loudness.js` | Recording playback, better capture and microphone selection |
| 6 | `transcript.js` | Complete Script and Timeline, following and full screen |
| 7 | `speakers.js`, `voicemap.js`, `who.js` | Speaker separation and assignment |
| 8 | `translation.js`, `downloads.js`, `benchmark.js`, `podcasts.js` | Translation, download prompts, Benchmark and podcasts |

Add the **Options**, **Translate** and **Export** menus with the features they control.

There are source maps for 21 modules in `js/`. The two inspected, `store` and `overview`, contain their original TypeScript. Compare each recovered source with its current JavaScript before using it.

The waveform inside each Tracks clip needs new code. Subtitle timing belongs to [018](../018-subtitle-editing/README.md) and JSON projects to [011](../011-projects/README.md).

## Conditions for the cutover

Angular moved to `/` on 2026-12-19, before parity, by product decision. The original WebUI stays at `/legacy/`. These conditions now apply to retiring it.

- All blocking findings are fixed and covered by tests.
- The [component and regression map](../../docs/design/frontend.md#application-boundaries-for-007) passes in the Angular version.
- `ng test`, `pytest` and an Angular version of `tests/browser.py` pass.
- The project defines how the compiled frontend is distributed without requiring Node.js at runtime.
