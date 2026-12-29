import { Component, OnInit, computed, effect, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { CloseDialogComponent } from './components/close-dialog.component';
import { FolderPickerDialogComponent } from './components/folder-picker-dialog.component';
import { ModelDialogComponent } from './components/model-dialog.component';
import { StatusBarComponent } from './components/status-bar.component';
import { BatchClient } from './services/batch-client.service';
import { EngineClient } from './services/engine-client.service';
import { MediaSessionService } from './services/media-session.service';
import { OnlineClientService } from './services/online-client.service';
import { SpeechSessionService } from './services/speech-session.service';
import { TtsClientService } from './services/tts-client.service';
import { WatchClientService } from './services/watch-client.service';

@Component({
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    StatusBarComponent,
    ModelDialogComponent,
    FolderPickerDialogComponent,
    CloseDialogComponent,
  ],
  selector: 'app-root',
  styleUrl: './app.css',
  templateUrl: './app.html',
})
export class App implements OnInit {
  private readonly engine = inject(EngineClient);
  private readonly mediaSession = inject(MediaSessionService);
  private readonly speech = inject(SpeechSessionService);
  private readonly online = inject(OnlineClientService);
  private readonly batch = inject(BatchClient);
  private readonly tts = inject(TtsClientService);
  private readonly watch = inject(WatchClientService);

  protected readonly hasActiveDocument = this.mediaSession.hasActiveDocument;
  protected readonly isRecording = this.speech.recording;
  protected readonly ttsGenerating = computed(() => this.tts.generating());
  protected readonly editorTranscribing = computed(
    () => (this.speech.busy() && !this.speech.recording()) || this.speech.rangeBusy(),
  );
  protected readonly onlineDownloading = computed(() =>
    this.online.downloads().some((d) => d.status === 'downloading'),
  );
  protected readonly batchRunning = computed(() =>
    this.batch.jobs().some((j) => j.status === 'running'),
  );
  protected readonly watchActive = computed(() =>
    this.watch.rules().some((r) => r.enabled),
  );
  protected readonly watchDetected = signal(false);
  private knownBatchIds = new Set<string>();
  private batchInitialized = false;
  private watchPulseTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    effect(() => {
      const rules = this.watch.rules().filter((r) => r.enabled);
      const jobs = this.batch.jobs();
      if (!this.batchInitialized) {
        this.knownBatchIds = new Set(jobs.map((j) => j.id));
        this.batchInitialized = true;
        return;
      }
      const newJobs = jobs.filter((j) => !this.knownBatchIds.has(j.id));
      for (const j of newJobs) {
        this.knownBatchIds.add(j.id);
      }
      if (!rules.length) return;
      const syncing = rules.some((r) => r.syncing_count > 0);
      const newlyQueued = newJobs.some((j) => j.status === 'queued' || j.status === 'waiting');
      if (syncing || newlyQueued) {
        this.watchDetected.set(true);
        if (this.watchPulseTimer !== null) clearTimeout(this.watchPulseTimer);
        this.watchPulseTimer = setTimeout(() => {
          this.watchPulseTimer = null;
          this.watchDetected.set(false);
        }, 2500);
      }
    });
  }
  protected readonly apiEnabled = this.engine.apiEnabled;
  protected readonly showApiNav = computed(() => {
    const cap = this.engine.capabilities();
    return cap.canManageService || this.engine.lanEnabled();
  });
  protected readonly showOnlineNav = computed(() => {
    const cap = this.engine.capabilities();
    return cap.canManageOnline || cap.scope !== 'remote' || this.engine.onlineEnabled();
  });
  protected readonly apiServing = computed(
    () =>
      this.apiEnabled() &&
      (((this.engine.engine()?.jobs ?? 0) > 0 && !this.speech.busy() && !this.batchRunning()) ||
        (Boolean(this.tts.status()?.generating) && !this.tts.generating())),
  );
  protected readonly menuOpen = signal(false);

  ngOnInit(): void {
    this.engine.startPolling();
    this.batch.refresh();
    void this.watch.list();
    setInterval(() => {
      if (!this.engine.offline()) {
        this.batch.refresh();
        void this.watch.list();
      }
    }, 3000);
  }

  protected toggleMenu(): void {
    this.menuOpen.update((open) => !open);
  }

  protected closeMenu(): void {
    this.menuOpen.set(false);
  }
}
