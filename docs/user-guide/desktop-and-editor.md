# Desktop app and Editor

The Windows desktop window and the browser WebUI share the same Angular app and local Python server. **Home** gives equal priority to opening a file and starting live dictation.

![Phonomill Editor view](assets/screenshots/editor.png)

## Transcribe a local file

1. Open **Settings → Models** (`/settings/models`) to install and load **Cohere Nano** or **Cohere 2B**, and **Settings** to choose **CPU** or **GPU**.
2. Choose **Run ahead** to process the full file as fast as possible, or **Play along** to listen as words appear.
3. Under **Options**, leave **Language** on **Detect** or pick the spoken language.
   - **Verbatim** aims to preserve repetitions and fillers.
   - **Clean** reduces fillers where supported.
   - Enable **Tell speakers apart** before opening the file if you want speaker labels.
4. Open a file or drop it onto the window and wait for **Done** before exporting.
5. In **STT Editor**, click a speaker label to rename it. To reassign words, drag across them or click the first word and Shift-click the last, then pick a speaker or **Someone new**.
6. Export **Subtitles (SRT)**, **JSON**, or **Copy text**.

If processing stops before **Done**, reopen the file and choose **Resume** to transcribe only the missing parts. You can also select a passage on the tape to **retranscribe a range**; Phonomill preserves model provenance and asks before mixing models.

> Keep the **JSON** project file if speaker labels and manual corrections matter. The SRT export contains timed text only.

## Edit subtitles in the Timeline

Open **Timeline** with a loaded project to inspect timing and adjust cue layout.

- Click a cue bar to select it, then edit text in the subtitle box (**Ctrl+Enter** or blur to commit).
- Drag a cue's left or right edge to adjust start or end timing.
- Use **Subtitle limits** to configure warning thresholds (defaults: 42 characters/line, 2 lines max, 0.8–7 s duration, 17 characters/second).

### Keyboard shortcuts (Timeline view)

| Key | Action |
|---|---|
| `S` | Split the selected cue |
| `M` | Merge with the next cue |
| `[` / `]` | Nudge cue start earlier / later |
| `,` / `.` | Nudge cue end earlier / later |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / Redo |

## Live dictation

Select **Microphone** and press **Start listening**. Text updates tentatively while you speak and commits on pauses. You can **Pause** and **Resume** an unsaved live recording without losing the session. Stop listening to flush the remaining words. Where supported by the browser, you can also capture **Tab or screen** audio.

## Desktop vs. browser scopes

The **Desktop app** has full control over local files, models, queues, and host settings. A browser tab on `localhost` can administer core server settings as a fallback, while remote LAN/Internet browser sessions are restricted to safe client-side workflows. See [API and Streaming](api-and-streaming.md#service-controls-and-access-scopes) for the full capability matrix.
