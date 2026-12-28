import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { OpenedMedia, PLATFORM_ADAPTER } from '../platform/platform.tokens';
import { EngineClient } from '../services/engine-client.service';
import { MediaSessionService } from '../services/media-session.service';
import { PackageClient } from '../services/package-client.service';
import { LiveRecordingMeta, LiveRecordingStore } from '../services/live-recording-store.service';
import { RecentItem, RecentStoreService } from '../services/recent-store.service';
import { SpeechSessionService } from '../services/speech-session.service';

@Component({
  selector: 'app-home',
  standalone: true,
  template: `
    <div
      class="page"
      [class.first]="!hasRecent()"
      (dragover)="onDragOver($event)"
      (drop)="onDrop($event)"
    >
      @if (!hasRecent()) {
        <div>
          <h1>What do you want to transcribe?</h1>
          <p class="quiet">Your audio and text stay on this computer.</p>
        </div>
      } @else {
        <h1 hidden>Home</h1>
      }

      <div class="actions">
        <button type="button" class="action" (click)="openFile()">
          <svg class="ico l" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 3h8l4 4v14H6zM14 3v4h4M10 11v6l5-3z" />
          </svg>
          <span>
            <b>Open file</b>
            <span class="quiet">Audio or video. You can also drop it here.</span>
          </span>
        </button>

        <button type="button" class="action live" (click)="startLive()">
          <svg class="ico l" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3M6 11a6 6 0 0 0 12 0M12 17v4M9 21h6"
            />
          </svg>
          <span>
            <b>Record live</b>
            <span class="quiet">Microphone, an app, a tab or the screen.</span>
          </span>
        </button>
      </div>

      @if (!hasRecent() || !nanoInstalled() || nanoDownloading()) {
        <section class="card pad row">
          <div class="fill">
            <h2>
              {{ modelName() }} <span class="quiet">{{ modelDeviceSuffix() }}</span>
            </h2>
            <small>{{ modelSubtitle() }}</small>
          </div>
          @if (engine.capabilities().canControlEngine) {
            <button type="button" class="btn" (click)="engine.openModelDialog()">Change</button>
          }
          @if (engine.capabilities().canManageModels && !nanoInstalled() && !nanoDownloading()) {
            <button type="button" class="btn" (click)="downloadNano()">Download now</button>
          }
        </section>
      }

      @if (openError()) {
        <section class="card pad alert row" role="alert">
          <span class="err fill">{{ openError() }}</span>
          <button type="button" class="btn" (click)="openError.set(null)">Dismiss</button>
        </section>
      }

      @if (liveStore.error()) {
        <section class="card pad alert row" role="alert">
          <span class="err fill">{{ liveStore.error() }}</span>
          <button type="button" class="btn" (click)="liveStore.error.set(null)">Dismiss</button>
        </section>
      }

      @if (recentStore.error()) {
        <section class="card pad alert row" role="alert">
          <span class="err fill">{{ recentStore.error() }}</span>
          <button type="button" class="btn" (click)="recentStore.error.set(null)">Dismiss</button>
        </section>
      }

      @if (undecidedRecording(); as rec) {
        <section class="card pad row">
          <div class="fill">
            <h2>Unsaved recording</h2>
            <small
              >{{ formatClock(rec.durationSec ?? 0) }}, recorded
              {{ formatRecorded(rec.savedAt) }}</small
            >
          </div>
          <button type="button" class="btn" (click)="openSaved(rec)">Review</button>
          <button type="button" class="btn" (click)="keepRecording(rec)">Save</button>
          <button type="button" class="btn" (click)="discardRecording(rec)">Discard</button>
        </section>
      }

      @if (platform.target !== 'desktop' && savedRecordings().length > 0) {
        <section class="card">
          <div class="row pad">
            <h2 class="fill">Saved live recordings</h2>
          </div>
          <table class="grid">
            <thead>
              <tr>
                <th scope="col">Recording</th>
                <th scope="col">Length</th>
                <th scope="col">Recorded</th>
                <th scope="col">Status</th>
                <th scope="col"></th>
              </tr>
            </thead>
            <tbody>
              @for (item of savedRecordings(); track item.key) {
                <tr>
                  <td class="name">{{ item.name || item.key }}</td>
                  <td>{{ formatLength(item.durationSec) }}</td>
                  <td>{{ formatDate(item.savedAt) }}</td>
                  <td>
                    @if ((item.speakerCount ?? 1) > 1) {
                      Speakers to review
                    } @else {
                      Complete
                    }
                  </td>
                  <td>
                    <button type="button" class="btn" (click)="openSaved(item)">Open</button>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </section>
      }

      @if (recentProjects().length > 0) {
        <section class="card">
          <div class="row pad">
            <h2 class="fill">Recent projects</h2>
            <button type="button" class="btn" (click)="openFile()">Open project</button>
          </div>
          <table class="grid">
            <thead>
              <tr>
                <th scope="col">Project</th>
                <th scope="col">Length</th>
                <th scope="col">Opened</th>
                <th scope="col">Status</th>
                <th scope="col"></th>
              </tr>
            </thead>
            <tbody>
              @for (item of recentProjects(); track item.id) {
                <tr>
                  <td class="name">{{ item.name }}</td>
                  <td>{{ formatLength(item.durationSec ?? undefined) }}</td>
                  <td>{{ formatDate(item.openedAt) }}</td>
                  <td>
                    @if (!item.mediaExists) {
                      <b class="err">Missing file</b>
                    } @else if (!item.complete) {
                      <b class="busy">Stopped</b>
                    } @else if (item.speakerCount > 1) {
                      Speakers to review
                    } @else {
                      Complete
                    }
                  </td>
                  <td class="row">
                    @if (item.mediaExists) {
                      <button type="button" class="btn" (click)="openRecent(item)">
                        {{ item.complete ? 'Open' : 'Resume' }}
                      </button>
                    } @else {
                      <button type="button" class="btn" (click)="locateRecent(item)">Locate</button>
                      @if (item.projectExists) {
                        <button type="button" class="btn" (click)="openRecentTranscript(item)">
                          Open transcript
                        </button>
                      }
                    }
                    <button type="button" class="btn" (click)="removeRecent(item)">Remove</button>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </section>
      }
    </div>
  `,
})
export class HomeComponent implements OnInit {
  protected readonly platform = inject(PLATFORM_ADAPTER);
  protected readonly engine = inject(EngineClient);
  protected readonly packages = inject(PackageClient);
  protected readonly liveStore = inject(LiveRecordingStore);
  protected readonly recentStore = inject(RecentStoreService);
  private readonly session = inject(MediaSessionService);
  private readonly speech = inject(SpeechSessionService);
  private readonly router = inject(Router);
  protected readonly lastOpened = signal<string | null>(null);
  protected readonly openError = signal<string | null>(null);

  protected readonly hasRecent = computed(() =>
    this.platform.target === 'desktop'
      ? Boolean(this.undecidedRecording()) || this.recentProjects().length > 0
      : this.liveStore.recordings().length > 0 || this.recentProjects().length > 0,
  );
  protected readonly gpuName = computed(() => this.engine.usage()?.gpu ?? null);

  protected readonly undecidedRecording = computed(
    () => this.liveStore.recordings().find((t) => t.undecidedLive) ?? null,
  );

  protected readonly savedRecordings = computed(() =>
    this.liveStore.recordings().filter((t) => !t.undecidedLive),
  );

  /** File and project recents stored on disk (local/desktop) or browser-only (remote). */
  protected readonly recentProjects = this.recentStore.items;

  protected readonly nanoInfo = computed(() => this.packages.inventory()['q4'] ?? null);
  protected readonly nanoInstalled = computed(() => {
    const info = this.nanoInfo();
    return Boolean(info && info.size > 0 && info.have >= info.size);
  });
  protected readonly nanoDownloading = computed(() => Boolean(this.packages.progress()['q4']));

  protected readonly modelName = computed(() => {
    const key =
      this.engine.engine()?.loaded?.model ?? this.engine.engine()?.selected?.model ?? 'q4';
    return key === 'large-q4' ? 'Cohere Transcribe 2B' : 'Nano speech model';
  });

  protected readonly modelDeviceSuffix = computed(() => {
    const loaded = this.engine.engine()?.loaded;
    if (loaded) {
      return `on the ${(loaded.device ?? 'cpu').toUpperCase() === 'CUDA' ? 'GPU' : 'CPU'}`;
    }
    const selGpu = Boolean(
      this.engine.engine()?.selected?.gpu ?? this.engine.engine()?.selected?.device === 'cuda',
    );
    return `on the ${selGpu ? 'GPU' : 'CPU'}`;
  });

  protected readonly modelSubtitle = computed(() => {
    const gpu = this.gpuName();
    if (this.nanoDownloading()) {
      const p = this.packages.progress()['q4'];
      const pct = p && p.total ? Math.round((p.got / p.total) * 100) : 0;
      return `Downloading… ${pct}%`;
    }
    if (!this.nanoInstalled()) {
      const mb = this.nanoInfo()?.size ? Math.round(this.nanoInfo()!.size / 1e6) : 522;
      return `Download ${mb} MB once from Hugging Face. Phonomill asks when you start, or you can get it ready now.`;
    }
    return gpu
      ? `NVIDIA GPU detected: ${gpu}. Ready on this computer.`
      : 'Installed locally and ready to use on the CPU.';
  });

  protected downloadNano(): void {
    void this.packages.download('q4');
  }

  ngOnInit(): void {
    void this.packages.refresh();
    void this.liveStore.refresh();
    void this.recentStore.refresh();
  }

  private async prepareDocumentSwitch(): Promise<boolean> {
    const state = this.speech.state();
    if (state === 'recording') {
      if (
        typeof window !== 'undefined' &&
        !window.confirm(
          'A live recording is in progress. Stop and save it before opening another file?',
        )
      ) {
        return false;
      }
      await this.speech.stopLive();
      return true;
    }
    if (state === 'finalizing') {
      await this.speech.stopLive();
      return true;
    }
    if (this.speech.busy()) {
      this.speech.cancel();
    }
    return true;
  }

  async openFile(): Promise<void> {
    let media: OpenedMedia | null;
    try {
      media = await this.platform.openMedia();
    } catch (err) {
      this.openError.set(err instanceof Error ? err.message : 'Could not open the file.');
      return;
    }
    if (!media) return;
    if (!(await this.prepareDocumentSwitch())) {
      if (media.source === 'file') {
        if (media.objectUrl) URL.revokeObjectURL(media.objectUrl);
      } else if (media.source === 'reference') {
        media.release();
      }
      return;
    }
    this.lastOpened.set(media.name);
    if (media.source === 'file') {
      this.session.openLocalFile(media.file);
      if (media.objectUrl) URL.revokeObjectURL(media.objectUrl);
    } else if (media.source === 'folder-file') {
      this.session.openFolderFile(media.file, media.id, media.store);
    } else {
      this.session.openReference(media);
    }
    await this.router.navigateByUrl('/editor');
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
  }

  async onDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    if (!(await this.prepareDocumentSwitch())) return;
    this.lastOpened.set(file.name);
    this.session.openLocalFile(file);
    await this.router.navigateByUrl('/editor');
  }

  async openRecent(item: RecentItem): Promise<void> {
    if (!(await this.prepareDocumentSwitch())) return;
    const media = await this.recentStore.openMedia(item);
    if (!media) return;
    this.lastOpened.set(media.name);
    this.session.openReference(media);
    await this.router.navigateByUrl('/editor');
  }

  async locateRecent(item: RecentItem): Promise<void> {
    let media: OpenedMedia | null;
    try {
      media = await this.platform.openMedia();
    } catch (err) {
      this.openError.set(err instanceof Error ? err.message : 'Could not open the file.');
      return;
    }
    if (!media) return;
    if (!(await this.prepareDocumentSwitch())) {
      if (media.source === 'file') {
        if (media.objectUrl) URL.revokeObjectURL(media.objectUrl);
      } else if (media.source === 'reference') {
        media.release();
      }
      return;
    }
    this.lastOpened.set(media.name);
    if (media.source === 'reference') {
      await this.recentStore.relocate(item, media.ref);
      this.session.openReference(media);
    } else if (media.source === 'folder-file') {
      this.session.openFolderFile(media.file, media.id, media.store);
    } else {
      this.session.openLocalFile(media.file);
      if (media.objectUrl) URL.revokeObjectURL(media.objectUrl);
    }
    await this.router.navigateByUrl('/editor');
  }

  async openRecentTranscript(item: RecentItem): Promise<void> {
    if (!(await this.prepareDocumentSwitch())) return;
    const doc = await this.recentStore.loadProject(item);
    if (!doc) return;
    const words = doc.words.map((w, idx) => ({
      id: idx + 1,
      text: w.text,
      start: w.start,
      end: w.end,
      speaker: w.speaker,
    }));
    this.session.openSavedDocument(
      `recent:${item.id}`,
      doc.media.name || item.name,
      words,
      doc.speakers,
      undefined,
      undefined,
      doc.complete,
      undefined,
      doc.duration,
      false,
    );
    await this.router.navigateByUrl('/editor');
  }

  async removeRecent(item: RecentItem): Promise<void> {
    await this.recentStore.remove(item);
  }

  async openSaved(item: LiveRecordingMeta): Promise<void> {
    if (!(await this.prepareDocumentSwitch())) return;
    const detail = await this.liveStore.loadRecording(item.key);
    if (!detail) return;
    this.session.openSavedDocument(
      detail.key,
      detail.name || detail.key,
      detail.words,
      detail.speakers,
      detail.audioBlob,
      detail.peaks,
      detail.complete,
      undefined,
      detail.durationSec,
      Boolean(detail.undecidedLive),
      detail.cues,
    );
    await this.router.navigateByUrl('/editor');
  }

  async keepRecording(item: LiveRecordingMeta): Promise<void> {
    const doc = await this.liveStore.loadRecording(item.key);
    if (!doc) return;
    if (this.platform.target === 'desktop' && doc.audioBlob && this.platform.saveBinary) {
      const base = (doc.name || 'recording').replace(/\.[^.]+$/, '');
      const t = doc.audioBlob.type.toLowerCase();
      const ext = t.includes('wav')
        ? 'wav'
        : t.includes('ogg')
          ? 'ogg'
          : t.includes('mp4') || t.includes('m4a')
            ? 'm4a'
            : t.includes('mpeg') || t.includes('mp3')
              ? 'mp3'
              : 'webm';
      const projectJson = JSON.stringify({
        version: 1,
        media: { name: `${base}.${ext}` },
        duration: doc.durationSec ?? 0,
        model: doc.model || 'q4',
        models: [],
        language: doc.language || 'auto',
        words: doc.words.map((w) => ({
          text: w.text,
          start: w.start,
          end: w.end,
          speaker: w.speaker,
        })),
        speakers: [...doc.speakers],
        completed: doc.complete ? [{ start: 0, end: doc.durationSec ?? 0 }] : [],
        complete: doc.complete,
        savedAt: Date.now(),
        revision: 0,
      });
      const saved = await this.platform.saveBinary({
        filename: `${base}.${ext}`,
        blob: doc.audioBlob,
        projectJson,
      });
      if (!saved) return;
      await this.liveStore.deleteRecording(doc.key);
      await this.recentStore.refresh();
      return;
    }
    await this.liveStore.saveRecording(
      {
        key: doc.key,
        name: doc.name,
        model: doc.model,
        language: doc.language,
        complete: doc.complete,
        savedAt: doc.savedAt,
        durationSec: doc.durationSec,
        undecidedLive: false,
      },
      doc.words,
      doc.speakers,
      { audioBlob: doc.audioBlob, peaks: doc.peaks },
    );
  }

  async discardRecording(item: LiveRecordingMeta): Promise<void> {
    await this.liveStore.deleteRecording(item.key);
  }

  async startLive(): Promise<void> {
    if (this.speech.recording()) {
      await this.router.navigateByUrl('/editor');
      return;
    }
    if (!(await this.prepareDocumentSwitch())) return;
    this.session.openLiveSession();
    await this.router.navigateByUrl('/editor');
  }

  deleteSaved(item: LiveRecordingMeta): void {
    if (
      typeof window !== 'undefined' &&
      !window.confirm(`Remove saved item "${item.name || item.key}"?`)
    ) {
      return;
    }
    void this.liveStore.deleteRecording(item.key);
  }

  formatClock(seconds: number): string {
    const s = Math.max(0, Math.floor(seconds));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  formatLength(seconds: number | undefined): string {
    if (!seconds || seconds <= 0) return '—';
    if (seconds >= 60) {
      const mins = seconds / 60;
      return mins >= 10 ? `${Math.round(mins)} min` : `${mins.toFixed(1)} min`;
    }
    return `${Math.round(seconds)} s`;
  }

  formatStoppedStatus(item: LiveRecordingMeta): string {
    if (item.complete) return 'Complete';
    return 'Stopped';
  }

  /** Same date, written to follow other words in a sentence. */
  formatRecorded(ts: number | undefined): string {
    return this.formatDate(ts).replace(/^(Today|Yesterday)/, (word) => word.toLowerCase());
  }

  formatDate(ts: number | undefined): string {
    if (!ts) return '—';
    const d = new Date(ts);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return `Today, ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}`;
    }
    const yest = new Date(now);
    yest.setDate(now.getDate() - 1);
    if (
      d.getFullYear() === yest.getFullYear() &&
      d.getMonth() === yest.getMonth() &&
      d.getDate() === yest.getDate()
    ) {
      return 'Yesterday';
    }
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }
}
