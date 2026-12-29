# Batch and Watch folders

Use **Batch** to queue many audio or video files and transcribe them sequentially with automatic crash recovery.

![Phonomill Batch queue](assets/screenshots/batch.png)

## Process a batch

1. Open **Batch** in the sidebar.
2. Click **Add files** or **Add folder** in the desktop app to queue media.
3. Track progress on each row. You can **Pause** a job between chunks, **Resume** later, or **Cancel** it.
4. Drag a waiting row (or focus it and press `Alt+Up` / `Alt+Down`) to reorder the queue. The currently running job stays first.
5. Completed, failed and cancelled jobs move to **Finished**, where you can **Open in Editor**, **Retry**, **Replace**, or **Remove** them.

## Crash-safe recovery

Phonomill persists the batch queue state atomically on disk. If the app or computer restarts mid-run, queued work resumes from the last checkpoint without repeating already transcribed words.

Existing project and subtitle outputs are preserved by default. Use **Replace** explicitly when you want to overwrite previous output.

## Watch folders and Online sources

- **Watch folders** monitor authorized directories for new media files and feed them into the transcription workflow automatically.
- **Online** lets you search podcasts and open remote media URLs when an internet connection is available. Optional YouTube support uses `yt-dlp` and is off by default in **Settings**.

## Access in Desktop vs. WebUI

Queueing files, reordering or clearing **Batch** jobs, managing **Watch folders** rules, and submitting URLs or changing `yt-dlp` settings in **Online** are available only in the **Desktop app**. Browser sessions (`localhost` and remote LAN/Internet) show read-only status for active jobs and downloads. In remote sessions, **Online** is hidden when disabled.
