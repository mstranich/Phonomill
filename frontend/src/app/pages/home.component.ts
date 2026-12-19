import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { PLATFORM_ADAPTER } from '../platform/platform.tokens';
import { EngineClient } from '../services/engine-client.service';
import { MediaSessionService } from '../services/media-session.service';
import { PackageClient } from '../services/package-client.service';
import { SavedTranscript, SessionStore } from '../services/session-store.service';
import { SpeechSessionService } from '../services/speech-session.service';

@Component({
  selector: 'app-home',
  standalone: true,
  imports: [RouterLink],
  template: `
    <section
      class="page"
      [class.first]="!hasRecent()"
      (dragover)="onDragOver($event)"
      (drop)="onDrop($event)"
    >
      @if (!hasRecent()) {
        <header>
          <h1>What do you want to transcribe?</h1>
          <p class="quiet">Your audio and text stay on this computer.</p>
        </header>
      } @else {
        <h1 class="sr" style="position:absolute;width:1px;height:1px;overflow:hidden;">Home</h1>
      }

      <div class="actions">
        <button type="button" class="action" (click)="openFile()">
          <svg class="ico l" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
            <path d="M14 3v5h5M12 18v-6M9 15l3-3 3 3" />
          </svg>
          <div>
            <b>Open file</b>
            <small>Audio or video, or drop it here</small>
          </div>
        </button>

        <button type="button" class="action live" (click)="startLive()">
          <svg class="ico l" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6" />
          </svg>
          <div>
            <b>Record live</b>
            <small>Microphone or tab audio</small>
          </div>
        </button>
      </div>

      @if (lastOpened()) {
        <div class="card pad row">
          <div class="fill">
            <b>{{ lastOpened() }}</b>
            <small class="quiet">
              Selected locally. Editor migration follows in the next milestone.</small
            >
          </div>
        </div>
      }

      <div class="card pad row">
        <div class="fill">
          <h2>{{ modelTitle() }}</h2>
          <small class="quiet">{{ modelSubtitle() }}</small>
        </div>
        <a class="btn" routerLink="/settings">Change</a>
        @if (!nanoInstalled() && !nanoDownloading()) {
          <button type="button" class="btn primary" (click)="downloadNano()">Download now</button>
        }
      </div>

      @if (store.error()) {
        <div class="card pad alert row" role="alert">
          <span class="err fill">{{ store.error() }}</span>
          <button type="button" class="btn" (click)="store.error.set(null)">Dismiss</button>
        </div>
      }

      @if (hasRecent()) {
        <div class="card">
          <div class="head row">
            <h2 class="fill">Recent projects</h2>
            <small class="quiet">{{ store.transcripts().length }}</small>
          </div>
          <table class="grid">
            <thead>
              <tr>
                <th>Project</th>
                <th>Model</th>
                <th>Status</th>
                <th>Size</th>
                <th>Opened</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              @for (item of store.transcripts(); track item.key) {
                <tr>
                  <td class="name">{{ item.name || item.key }}</td>
                  <td class="quiet">{{ item.model || '—' }}</td>
                  <td>{{ item.complete ? 'Complete' : 'Partial' }}</td>
                  <td class="quiet">{{ formatSize(item.audioBytes) }}</td>
                  <td class="quiet">{{ formatDate(item.savedAt) }}</td>
                  <td>
                    <span class="row" style="justify-content: flex-end;">
                      <button type="button" class="btn" (click)="openSaved(item)">
                        {{ item.complete ? 'Open' : 'Resume' }}
                      </button>
                      <button type="button" class="btn" (click)="deleteSaved(item)">Remove</button>
                    </span>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </section>
  `,
})
export class HomeComponent implements OnInit {
  protected readonly platform = inject(PLATFORM_ADAPTER);
  protected readonly engine = inject(EngineClient);
  protected readonly packages = inject(PackageClient);
  protected readonly store = inject(SessionStore);
  private readonly session = inject(MediaSessionService);
  private readonly speech = inject(SpeechSessionService);
  private readonly router = inject(Router);
  protected readonly lastOpened = signal<string | null>(null);

  protected readonly hasRecent = computed(() => this.store.transcripts().length > 0);
  protected readonly gpuName = computed(() => this.engine.usage()?.gpu ?? null);

  protected readonly nanoInfo = computed(() => this.packages.inventory()['q4'] ?? null);
  protected readonly nanoInstalled = computed(() => {
    const info = this.nanoInfo();
    return Boolean(info && info.size > 0 && info.have >= info.size);
  });
  protected readonly nanoDownloading = computed(() => Boolean(this.packages.progress()['q4']));

  protected readonly modelTitle = computed(() => {
    const loaded = this.engine.engine()?.loaded;
    if (loaded?.model) {
      return `${loaded.model} speech model on ${(loaded.device ?? 'cpu').toUpperCase()}`;
    }
    const sel = this.engine.engine()?.selected?.model;
    return sel ? `${sel} speech model` : 'Nano speech model on the CPU';
  });

  protected readonly modelSubtitle = computed(() => {
    const gpu = this.gpuName();
    if (this.nanoDownloading()) {
      const p = this.packages.progress()['q4'];
      const pct = p && p.total ? Math.round((p.got / p.total) * 100) : 0;
      return `Downloading… ${pct}%`;
    }
    if (!this.nanoInstalled() && this.nanoInfo()?.size) {
      const mb = Math.round(this.nanoInfo()!.size / 1e6);
      return `Download ${mb} MB once. Earforge asks when you start, or you can get it ready now.`;
    }
    return gpu ? `NVIDIA GPU detected: ${gpu}.` : 'Installed locally and ready to use on the CPU.';
  });

  protected downloadNano(): void {
    void this.packages.download('q4');
  }

  ngOnInit(): void {
    void this.packages.refresh();
    void this.store.importLegacyOnce().then(() => this.store.refresh());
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
    const media = await this.platform.openMedia();
    if (!media?.file) {
      return;
    }
    if (!(await this.prepareDocumentSwitch())) {
      if (media.objectUrl) {
        URL.revokeObjectURL(media.objectUrl);
      }
      return;
    }
    this.lastOpened.set(media.name);
    this.session.openLocalFile(media.file);
    if (media.objectUrl) {
      URL.revokeObjectURL(media.objectUrl);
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

  async openSaved(item: SavedTranscript): Promise<void> {
    if (!(await this.prepareDocumentSwitch())) return;
    const detail = await this.store.loadTranscript(item.key);
    if (!detail) return;
    this.session.openSavedDocument(
      detail.key,
      detail.name || detail.key,
      detail.words,
      detail.speakers,
      detail.audioBlob,
      detail.peaks,
      detail.complete,
      detail.completedBlocks,
    );
    await this.router.navigateByUrl('/editor');
  }

  async startLive(): Promise<void> {
    if (this.speech.recording()) {
      await this.router.navigateByUrl('/editor');
      return;
    }
    if (!(await this.prepareDocumentSwitch())) return;
    this.session.openLiveSession('Live recording');
    await this.router.navigateByUrl('/editor');
  }

  deleteSaved(item: SavedTranscript): void {
    if (
      typeof window !== 'undefined' &&
      !window.confirm(`Remove saved item "${item.name || item.key}"?`)
    ) {
      return;
    }
    void this.store.deleteTranscript(item.key);
  }

  formatSize(bytes: number | undefined): string {
    if (!bytes) return '—';
    return `${(bytes / 1e6).toFixed(1)} MB`;
  }

  formatDate(ts: number | undefined): string {
    if (!ts) return '—';
    return new Date(ts).toLocaleDateString();
  }
}
