import { A11yModule } from '@angular/cdk/a11y';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { EngineClient } from '../services/engine-client.service';
import { PLATFORM_ADAPTER } from '../platform/platform.tokens';
import { OnlineClientService } from '../services/online-client.service';
import { PackageClient } from '../services/package-client.service';
import { LiveRecordingStore } from '../services/live-recording-store.service';
import { MediaSessionService, RangeSelectionMode } from '../services/media-session.service';
import { TtsClientService } from '../services/tts-client.service';
import { decodeAudio } from '../utils/decode';

const ASK_DOWNLOAD_KEY = 'phonomill-ng:ask-download';

@Component({
  selector: 'app-settings',
  standalone: true,
  imports: [FormsModule, A11yModule, RouterLink],
  template: `
    <div class="page">
      <h1>Settings</h1>

      <section class="card">
        <div class="pad"><h2>Models</h2></div>
        <div class="field">
          <div>
            <b>Transcription &amp; Speech Models</b>
            <small>Install, load, unload, remove, and benchmark STT and TTS models.</small>
          </div>
          <a routerLink="/settings/models" class="btn">Manage models</a>
        </div>
      </section>

      @if (engine.capabilities().canManageDevice) {
        <section class="card">
          <div class="pad"><h2>Speech-To-Text Processing</h2></div>
        @if (engine.error()) {
          <div class="pad err" role="alert">{{ engine.error() }}</div>
        }
        <div class="field">
          <div>
            <b>Run on</b>
            <small>
              @if (canUseGpu()) {
                NVIDIA GPU detected. The CPU leaves it free for other programs.
              } @else if (hasGpu()) {
                NVIDIA GPU detected, but CUDA libraries are not installed. Run
                <code>scoop install phonomill-cuda</code> to enable GPU.
              } @else {
                No NVIDIA GPU detected. Runs on the CPU.
              }
            </small>
          </div>
          <select
            aria-label="Run on"
            [(ngModel)]="draftDevice"
            (ngModelChange)="onDeviceOrIdleChange()"
            name="device"
          >
            <option value="cpu">CPU</option>
            @if (canUseGpu()) {
              <option value="cuda">GPU</option>
            }
          </select>
        </div>
        @if (draftDevice === 'cuda' && canUseGpu()) {
          <div class="field">
            <div>
              <b>Encoder precision</b>
              <small>Half (fp16) uses less VRAM and is faster on most GPUs.</small>
            </div>
            <select
              aria-label="Encoder precision"
              [(ngModel)]="draftHalf"
              (ngModelChange)="onDeviceOrIdleChange()"
              name="half"
            >
              <option [ngValue]="true">Half (fp16)</option>
              <option [ngValue]="false">Full (fp32)</option>
            </select>
          </div>
          <div class="field">
            <div>
              <b>Decoder</b>
              <small>Run the decoder on GPU or keep it on CPU to save VRAM.</small>
            </div>
            <select
              aria-label="Decoder"
              [(ngModel)]="draftDecoderGpu"
              (ngModelChange)="onDeviceOrIdleChange()"
              name="decoderGpu"
            >
              <option [ngValue]="true">GPU</option>
              <option [ngValue]="false">CPU</option>
            </select>
          </div>
        }
        <div class="field">
          <div>
            <b>Threads</b>
            <small>Applied to ONNX Runtime inference (1–64). Requires reloading the worker.</small>
          </div>
          <input
            type="number"
            aria-label="Threads"
            [(ngModel)]="draftThreads"
            (ngModelChange)="onSettingChange()"
            name="threads"
            min="1"
            max="64"
          />
        </div>
        @if (requiresReload()) {
          <div class="field">
            <div>
              <small>Changes take effect after reloading the running worker.</small>
            </div>
            <button type="button" class="btn" (click)="load()">Reload now</button>
          </div>
        }
        <div class="field">
          <div>
            <b>Unload when idle</b>
            <small>Frees memory and keeps the files.</small>
          </div>
          <div class="row">
            <select
              [(ngModel)]="draftIdleMode"
              (ngModelChange)="onIdleChange()"
              name="idleMode"
              aria-label="Unload when idle"
            >
              <option value="600">After 10 minutes</option>
              <option value="1">Immediately</option>
              <option value="0">Never</option>
              <option value="custom">Custom (minutes)</option>
            </select>
            @if (draftIdleMode === 'custom') {
              <input
                type="number"
                min="1"
                max="1440"
                [(ngModel)]="draftIdleMinutes"
                (change)="onIdleChange()"
                name="idleMinutes"
                aria-label="Unload after minutes"
                style="width: 84px"
              />
              <span>min</span>
            }
          </div>
        </div>
      </section>

      <section class="card">
        <div class="pad"><h2>Text-To-Speech Processing</h2></div>
        <div class="field">
          <div>
            <b>Run on</b>
            <small>
              @if (canUseGpu()) {
                NVIDIA GPU detected. The CPU leaves it free for other programs.
              } @else if (hasGpu()) {
                NVIDIA GPU detected, but CUDA libraries are not installed. Run
                <code>scoop install phonomill-cuda</code> to enable GPU.
              } @else {
                No NVIDIA GPU detected. Runs on the CPU.
              }
            </small>
          </div>
          <select
            aria-label="Run TTS on"
            [(ngModel)]="draftTtsDevice"
            (ngModelChange)="saveTtsSettings()"
            name="ttsDevice"
          >
            <option value="cpu">CPU</option>
            @if (canUseGpu()) {
              <option value="cuda">GPU</option>
            }
            @if (tts.status()?.openvinoAvailable) {
              <option value="igpu">iGPU (OpenVINO)</option>
            }
          </select>
        </div>
        <div class="field">
          <div>
            <b>Threads</b>
            <small>Applied to ONNX Runtime inference (1–64). Requires reloading the worker.</small>
          </div>
          <input
            type="number"
            aria-label="TTS Threads"
            [(ngModel)]="draftTtsThreads"
            (ngModelChange)="saveTtsSettings()"
            name="ttsThreads"
            min="1"
            max="64"
          />
        </div>
        <div class="field">
          <div>
            <b>Unload when idle</b>
            <small>Frees memory and keeps the files.</small>
          </div>
          <div class="row">
            <select
              [(ngModel)]="draftTtsIdleMode"
              (ngModelChange)="onTtsIdleChange()"
              name="ttsIdleMode"
              aria-label="Unload TTS when idle"
            >
              <option value="600">After 10 minutes</option>
              <option value="1">Immediately</option>
              <option value="0">Never</option>
              <option value="custom">Custom (minutes)</option>
            </select>
            @if (draftTtsIdleMode === 'custom') {
              <input
                type="number"
                min="1"
                max="1440"
                [(ngModel)]="draftTtsIdleMinutes"
                (change)="onTtsIdleChange()"
                name="ttsIdleMinutes"
                aria-label="Unload TTS after minutes"
                style="width: 84px"
              />
              <span>min</span>
            }
          </div>
        </div>
      </section>
      }

      <section class="card">
        <div class="pad"><h2>Editor</h2></div>
        <div class="field">
          <div>
            <b>Range selection</b>
            <small>
              @if (session.rangeSelectionMode() === 'two-click') {
                Click moves the playhead. Double-click sets the start and secondary click sets the end.
              } @else {
                Click moves the playhead. Drag selects a range on the tape.
              }
            </small>
          </div>
          <select
            aria-label="Range selection"
            [ngModel]="session.rangeSelectionMode()"
            (ngModelChange)="onRangeSelectionModeChange($event)"
            name="rangeSelectionMode"
          >
            <option value="drag">Click and drag</option>
            <option value="two-click">Primary and secondary click</option>
          </select>
        </div>
      </section>

      <section class="card">
        <div class="pad"><h2>Files</h2></div>
        <div class="field">
          <div>
            <b>Recordings</b>
            <small>
              @if (platform.target === 'desktop') {
                Stored on this computer ({{ store.recordings().length }} items, {{ storageMb() }}
                MB).
              } @else {
                Stored in this browser ({{ store.recordings().length }} items, {{ storageMb() }}
                MB).
              }
            </small>
          </div>
          <button
            type="button"
            class="btn"
            [disabled]="store.recordings().length === 0"
            (click)="clearStorage()"
          >
            Clear
          </button>
        </div>
        @if (platform.target !== 'desktop') {
          <div class="field">
            <div>
              <b>Authorized folders</b>
              <small>The browser can open and save only inside them. Not available yet.</small>
            </div>
            <button type="button" class="btn" disabled>Manage</button>
          </div>
        }
        @if (engine.capabilities().canManageModels) {
          <div class="field">
            <div>
              <b>Downloads</b>
              <small>Ask before downloading a model or language.</small>
            </div>
            <input
              type="checkbox"
              role="switch"
              class="switch"
              aria-label="Ask before downloading"
              [ngModel]="askDownload()"
              (ngModelChange)="setAskDownload($event)"
              name="askDownload"
            />
          </div>
        }
      </section>

      @if (engine.capabilities().canManageOnline) {
        <section class="card">
          <div class="row pad">
            <h2 class="fill">Online sources</h2>
          @if (onlineSaved()) {
            <small class="good" aria-live="polite">Saved</small>
          }
        </div>
        @if (onlineError()) {
          <div class="pad err" role="alert">{{ onlineError() }}</div>
        }
        <div class="field">
          <div>
            <b>YouTube (yt-dlp)</b>
            <small>
              Off by default. Use only for content you own or may download.
            </small>
          </div>
          <input
            type="checkbox"
            role="switch"
            class="switch"
            aria-label="Enable YouTube downloads"
            [ngModel]="youtubeEnabled"
            [disabled]="onlineSaving()"
            (ngModelChange)="toggleYoutube($event)"
            name="youtubeEnabled"
          />
        </div>
        <div class="field">
          <div>
            <b>yt-dlp status</b>
            <small>
              @if (online.status()?.ytDlp?.available) {
                Detected via {{ online.status()?.ytDlp?.source }}
                @if (online.status()?.ytDlp?.version) {
                  ({{ online.status()?.ytDlp?.version }})
                }
              } @else {
                Not found. Install with <code>uv pip install yt-dlp</code>, add
                <code>yt-dlp</code> to PATH, or set a manual path below.
              }
            </small>
          </div>
          <button type="button" class="btn" (click)="online.refreshStatus()">Check</button>
        </div>
        <div class="field">
          <div>
            <b>Manual yt-dlp path</b>
            <small>Optional path to a <code>yt-dlp</code> executable.</small>
          </div>
          <span class="row">
            <input
              type="text"
              aria-label="Manual yt-dlp path"
              placeholder="Optional path"
              [(ngModel)]="ytDlpPath"
              name="ytDlpPath"
            />
            @if (platform.pickExecutable) {
              <button
                type="button"
                class="btn"
                [disabled]="onlineSaving()"
                (click)="browseYtDlp()"
              >
                Browse…
              </button>
            }
            <button
              type="button"
              class="btn"
              [disabled]="onlineSaving()"
              (click)="saveOnlineSettings()"
            >
              Save
            </button>
          </span>
        </div>
        <div class="field">
          <div>
            <b>Online downloads folder</b>
            <small>Default folder for downloads from Online.</small>
          </div>
          <span class="row">
            <input
              type="text"
              aria-label="Online downloads folder"
              placeholder="System Downloads folder"
              [(ngModel)]="onlineDownloadsDir"
              name="onlineDownloadsDir"
            />
            @if (platform.pickWatchFolder) {
              <button
                type="button"
                class="btn"
                [disabled]="onlineSaving()"
                (click)="browseOnlineFolder()"
              >
                Browse…
              </button>
            }
            <button
              type="button"
              class="btn"
              [disabled]="onlineSaving()"
              (click)="saveOnlineSettings()"
            >
              Save
            </button>
          </span>
        </div>
      </section>
      }

      @if (autostartSupported() && engine.capabilities().canManageAutostart) {
        <section class="card">
          <div class="pad"><h2>Startup</h2></div>
          <div class="field">
            <div>
              <b>Start at sign-in</b>
              <small>Starts Phonomill minimized in the system tray when you sign in.</small>
            </div>
            <input
              type="checkbox"
              role="switch"
              class="switch"
              aria-label="Start at sign-in"
              [ngModel]="autostartEnabled()"
              [disabled]="autostartBusy()"
              (ngModelChange)="setAutostart($event)"
              name="autostart"
            />
          </div>
        </section>
      }

      <section class="card">
        <div class="pad"><h2>About</h2></div>
        <div class="field">
          <div>
            <b>Licenses and credits</b>
            <small>
              Cohere Transcribe 2, WeSpeaker, Firefox Translations, Bergamot, Earshot,
              Supertone/supertonic-3 (BigScience Open RAIL-M), Ekam/Libra-TTS (Apache-2.0),
              and Edge0/Audio8-TTS-Preview-0.6B-ONNX-INT4 (Apache-2.0).
            </small>
          </div>
          <button type="button" class="btn" (click)="creditsOpen.set(!creditsOpen())">
            {{ creditsOpen() ? 'Hide' : 'View' }}
          </button>
        </div>
        @if (creditsOpen()) {
          <div class="pad" style="border-top: 1px solid var(--rule)">
            <small>
              Speech recognition uses Cohere Transcribe 2 ONNX models. Speaker embeddings use
              WeSpeaker ResNet34. Offline machine translation uses Bergamot and Firefox Translations
              language models. Interface typography uses Recursive (SIL OFL 1.1).
            </small>
          </div>
        }
      </section>
    </div>
  `,
})
export class SettingsComponent implements OnInit {
  protected readonly engine = inject(EngineClient);
  protected readonly platform = inject(PLATFORM_ADAPTER);
  protected readonly online = inject(OnlineClientService);
  protected readonly packages = inject(PackageClient);
  protected readonly store = inject(LiveRecordingStore);
  protected readonly session = inject(MediaSessionService);
  protected readonly tts = inject(TtsClientService);
  private readonly http = inject(HttpClient);

  protected youtubeEnabled = false;
  protected ytDlpPath = '';
  protected onlineDownloadsDir = '';
  protected readonly onlineSaving = signal(false);
  protected readonly onlineSaved = signal(false);
  protected readonly onlineError = signal<string | null>(null);
  private readonly headers = new HttpHeaders({ 'X-Phonomill': '1' });

  protected draftModel = 'q4';
  protected draftDevice = 'cpu';
  protected draftHalf = true;
  protected draftDecoderGpu = true;
  protected draftThreads = 4;
  protected draftIdle = 600;
  protected draftTtsDevice = 'cpu';
  protected draftTtsThreads = 4;
  protected draftTtsIdleSeconds = 600;
  protected draftTtsIdleMode = '600';
  protected draftTtsIdleMinutes = 10;
  protected readonly requiresReload = signal(false);

  protected onTtsIdleChange(): void {
    this.draftTtsIdleSeconds =
      this.draftTtsIdleMode === 'custom'
        ? Math.max(1, Math.min(1440, Math.round(Number(this.draftTtsIdleMinutes) || 10))) * 60
        : Number(this.draftTtsIdleMode) || 0;
    void this.saveTtsSettings();
  }

  protected async saveTtsSettings(): Promise<void> {
    try {
      await firstValueFrom(
        this.http.put(
          '/api/settings',
          {
            ttsDevice: this.draftTtsDevice,
            ttsThreads: Math.max(1, Math.min(64, Math.round(Number(this.draftTtsThreads) || 4))),
            ttsIdleSeconds: Math.max(0, Math.min(86400, Math.round(Number(this.draftTtsIdleSeconds) || 0))),
          },
          { headers: this.headers }
        )
      );
    } catch {
      // handled by settings refresh
    }
  }

  protected readonly askDownload = signal(this.readAskDownload());
  protected readonly autostartEnabled = signal(false);
  protected readonly autostartSupported = signal(false);
  protected readonly autostartBusy = signal(false);
  protected readonly benchRunning = signal(false);
  protected readonly benchResult = signal<string | null>(null);
  protected readonly creditsOpen = signal(false);

  protected onRangeSelectionModeChange(mode: RangeSelectionMode): void {
    this.session.setRangeSelectionMode(mode);
  }

  protected readonly hasGpu = computed(() => Boolean(this.engine.usage()?.gpu));
  protected readonly canUseGpu = computed(
    () => this.hasGpu() && this.engine.usage()?.cudaAvailable !== false,
  );

  protected readonly storageMb = computed(() => {
    const bytes = this.store.recordings().reduce((sum, t) => sum + (t.audioBytes ?? 0), 0);
    return (bytes / 1e6).toFixed(1);
  });

  protected readonly packageRows = computed(() => {
    const inv = this.packages.inventory();
    const prog = this.packages.progress();
    const order = ['q4', 'large-q4', 'voice'];
    return order
      .filter((key) => Boolean(inv[key]))
      .map((key) => {
        const info = inv[key];
        return {
          key,
          have: info.have,
          size: info.size,
          installed: info.size > 0 && info.have >= info.size,
          progress: prog[key] ?? null,
        };
      });
  });

  protected isLoaded(key: string): boolean {
    return this.engine.engine()?.loaded?.model === key;
  }

  protected modelLabel(key: string): string {
    if (key === 'q4') return 'Nano';
    if (key === 'large-q4') return 'Cohere Transcribe 2B';
    if (key === 'voice') return 'Speaker voices';
    return key;
  }

  protected loadedDevice(): string {
    const dev = (this.engine.engine()?.loaded?.device ?? 'cpu').toUpperCase();
    return dev === 'CUDA' ? 'GPU' : dev;
  }

  async ngOnInit(): Promise<void> {
    const [, , , saved, autostartRes] = await Promise.all([
      this.engine.refresh(),
      this.packages.refresh(),
      this.store.refresh(),
      this.engine.getSettings(),
      firstValueFrom(this.http.get<{ enabled: boolean; supported: boolean }>('/api/autostart')).catch(
        () => null,
      ),
      this.online.refreshStatus(),
      this.tts.refresh(),
    ]);
    const rawSettings = saved?.settings as
      | {
          youtubeEnabled?: boolean;
          ytDlpPath?: string;
          onlineDownloadsDir?: string;
          ttsDevice?: string;
          ttsThreads?: number;
          ttsIdleSeconds?: number;
        }
      | undefined;
    if (rawSettings) {
      this.youtubeEnabled = Boolean(rawSettings.youtubeEnabled);
      this.ytDlpPath = String(rawSettings.ytDlpPath ?? '');
      this.onlineDownloadsDir = String(rawSettings.onlineDownloadsDir ?? '');
      if (rawSettings.ttsDevice) this.draftTtsDevice = String(rawSettings.ttsDevice);
      if (rawSettings.ttsThreads != null) this.draftTtsThreads = Number(rawSettings.ttsThreads) || 4;
      if (rawSettings.ttsIdleSeconds != null) {
        this.draftTtsIdleSeconds = Number(rawSettings.ttsIdleSeconds) || 0;
        if (this.draftTtsIdleSeconds === 600 || this.draftTtsIdleSeconds === 1 || this.draftTtsIdleSeconds === 0) {
          this.draftTtsIdleMode = String(this.draftTtsIdleSeconds);
        } else {
          this.draftTtsIdleMode = 'custom';
          this.draftTtsIdleMinutes = Math.max(1, Math.min(1440, Math.round(this.draftTtsIdleSeconds / 60)));
        }
      }
    }
    if (autostartRes) {
      this.autostartSupported.set(Boolean(autostartRes.supported));
      this.autostartEnabled.set(Boolean(autostartRes.enabled));
    }
    const st = this.engine.engine();
    const src = saved?.settings ?? st?.loaded ?? st?.selected;
    if (src?.model) this.draftModel = src.model;
    if (src?.gpu != null) {
      this.draftDevice = src.gpu ? 'cuda' : 'cpu';
    } else if ((src as { device?: string } | null)?.device) {
      this.draftDevice = (src as { device?: string }).device!;
    }
    if (src?.half != null) this.draftHalf = Boolean(src.half);
    if (src?.decoderGpu != null) this.draftDecoderGpu = Boolean(src.decoderGpu);
    if (src?.threads != null) this.draftThreads = Number(src.threads) || 4;
    if (saved?.settings?.idleSeconds != null) {
      this.setIdleDraft(saved.settings.idleSeconds);
    } else if (st?.idleSeconds != null) {
      this.setIdleDraft(st.idleSeconds);
    }
    this.requiresReload.set(Boolean(saved?.requiresReload));
  }

  protected async toggleYoutube(enabled: boolean): Promise<void> {
    this.youtubeEnabled = enabled;
    await this.saveOnlineSettings();
  }

  protected async browseYtDlp(): Promise<void> {
    const picked = await this.platform.pickExecutable?.();
    if (!picked) return;
    this.ytDlpPath = picked;
    await this.saveOnlineSettings();
  }

  protected async browseOnlineFolder(): Promise<void> {
    const picked = await this.platform.pickWatchFolder?.();
    if (!picked) return;
    this.onlineDownloadsDir = picked;
    await this.saveOnlineSettings();
  }

  protected async saveOnlineSettings(): Promise<void> {
    this.onlineSaving.set(true);
    this.onlineError.set(null);
    try {
      await firstValueFrom(
        this.http.put(
          '/api/settings',
          {
            youtubeEnabled: this.youtubeEnabled,
            ytDlpPath: this.ytDlpPath.trim(),
            onlineDownloadsDir: this.onlineDownloadsDir.trim(),
          },
          { headers: new HttpHeaders({ 'X-Phonomill': '1' }) },
        ),
      );
      await this.online.refreshStatus();
      this.onlineSaved.set(true);
      setTimeout(() => this.onlineSaved.set(false), 2500);
    } catch (err) {
      this.onlineError.set(err instanceof Error ? err.message : 'Could not save online settings.');
    } finally {
      this.onlineSaving.set(false);
    }
  }

  protected async loadSpecificModel(key: string): Promise<void> {
    this.draftModel = key;
    await this.load();
  }

  protected draftIdleMode: '600' | '1' | '0' | 'custom' = '600';
  protected draftIdleMinutes = 10;

  private setIdleDraft(seconds: number): void {
    this.draftIdle = seconds;
    if (seconds === 600 || seconds === 1 || seconds === 0) {
      this.draftIdleMode = String(seconds) as '600' | '1' | '0';
    } else {
      this.draftIdleMode = 'custom';
      this.draftIdleMinutes = Math.max(1, Math.min(1440, Math.round(seconds / 60)));
    }
  }

  protected onIdleChange(): void {
    if (this.draftIdleMode === 'custom') {
      const mins = Math.max(1, Math.min(1440, Math.round(Number(this.draftIdleMinutes) || 1)));
      this.draftIdleMinutes = mins;
      this.draftIdle = mins * 60;
    } else {
      this.draftIdle = Number(this.draftIdleMode);
    }
    this.onSettingChange();
  }

  protected onSettingChange(): void {
    const useGpu = this.draftDevice === 'cuda';
    void this.engine
      .saveSettings({
        model: this.draftModel,
        gpu: useGpu,
        half: useGpu ? this.draftHalf : false,
        decoderGpu: useGpu ? this.draftDecoderGpu : false,
        threads: Math.max(1, Math.min(64, Number(this.draftThreads) || 4)),
        idleSeconds: Math.max(0, Number(this.draftIdle) || 0),
      })
      .then((res) => {
        if (res) this.requiresReload.set(res.requiresReload);
      });
  }

  protected onDeviceOrIdleChange(): void {
    this.onSettingChange();
    if (this.engine.engine()?.loaded || this.engine.engine()?.selected) {
      void this.load();
    }
  }

  protected async load(): Promise<void> {
    const useGpu = this.draftDevice === 'cuda';
    const ok = await this.engine.load({
      model: this.draftModel,
      gpu: useGpu,
      half: useGpu ? this.draftHalf : false,
      decoderGpu: useGpu ? this.draftDecoderGpu : false,
      threads: Math.max(1, Math.min(64, Number(this.draftThreads) || 4)),
      idleSeconds: Math.max(0, Number(this.draftIdle) || 0),
    });
    if (ok) this.requiresReload.set(false);
  }

  protected async unload(): Promise<void> {
    await this.engine.unload();
  }

  protected confirmRemove(key: string): void {
    if (
      typeof window !== 'undefined' &&
      !window.confirm(`Remove "${this.modelLabel(key)}" from disk?`)
    ) {
      return;
    }
    void this.packages.remove(key);
  }

  protected async clearStorage(): Promise<void> {
    const where = this.platform.target === 'desktop' ? 'on this computer' : 'in this browser';
    if (
      typeof window !== 'undefined' &&
      !window.confirm(`Delete all saved transcripts and recordings ${where}?`)
    ) {
      return;
    }
    const keys = this.store.recordings().map((t) => t.key);
    for (const k of keys) {
      await this.store.deleteRecording(k);
    }
  }

  protected setAskDownload(value: boolean): void {
    this.askDownload.set(value);
    try {
      localStorage.setItem(ASK_DOWNLOAD_KEY, value ? '1' : '0');
    } catch {
      // ignore
    }
  }

  protected async setAutostart(value: boolean): Promise<void> {
    this.autostartBusy.set(true);
    try {
      const res = await firstValueFrom(
        this.http.put<{ enabled: boolean; supported: boolean }>(
          '/api/autostart',
          { enabled: Boolean(value) },
          { headers: this.headers },
        ),
      );
      this.autostartEnabled.set(Boolean(res.enabled));
      this.autostartSupported.set(Boolean(res.supported));
    } catch {
      // Revert to previous state on failure.
      this.autostartEnabled.set(!value);
    } finally {
      this.autostartBusy.set(false);
    }
  }

  protected async runBenchmark(): Promise<void> {
    if (this.benchRunning()) return;
    this.benchRunning.set(true);
    this.benchResult.set(null);
    const t0 = performance.now();
    try {
      const res = await fetch('/assets/bench.wav');
      if (!res.ok) throw new Error(`Missing /assets/bench.wav (${res.status})`);
      const blob = await res.blob();
      const pcm = await decodeAudio(blob);
      const audioSec = pcm.length / 16000;
      const opts = this.engine.activeSpeechOptions();
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`${proto}//${location.host}/v1/audio/transcriptions`);
        ws.binaryType = 'arraybuffer';
        ws.onopen = () => {
          ws.send(
            JSON.stringify({
              type: 'start',
              model: opts.model,
              gpu: opts.gpu,
              half: opts.half,
              decoderGpu: opts.decoderGpu,
              input: 'chunk',
              mode: 'verbatim',
              timestamps: true,
            }),
          );
        };
        ws.onmessage = (ev) => {
          const msg = JSON.parse(String(ev.data)) as { type: string; message?: string };
          if (msg.type === 'ready') {
            ws.send(pcm.slice().buffer);
          } else if (msg.type === 'final' || msg.type === 'done') {
            ws.close();
            resolve();
          } else if (msg.type === 'error') {
            ws.close();
            reject(new Error(msg.message || 'Benchmark failed'));
          }
        };
        ws.onerror = () => reject(new Error('WebSocket error'));
      });
      const elapsedSec = (performance.now() - t0) / 1000;
      const rtf = elapsedSec > 0 ? audioSec / elapsedSec : 0;
      const modelName = this.modelLabel(opts.model);
      this.benchResult.set(
        `${audioSec.toFixed(1)} s clip in ${elapsedSec.toFixed(2)} s (${rtf.toFixed(1)}× real time, ${modelName}${opts.gpu ? ' on GPU' : ' on CPU'}).`,
      );
    } catch (err) {
      this.benchResult.set(err instanceof Error ? err.message : 'Benchmark failed');
    } finally {
      this.benchRunning.set(false);
    }
  }

  protected formatPackageSize(bytes: number): string {
    if (bytes >= 1e9) {
      return `${(bytes / 1e9).toFixed(1)} GB`;
    }
    return `${Math.round(bytes / 1e6)} MB`;
  }

  protected percent(got: number, total: number): number {
    if (!total) return 0;
    return Math.min(100, Math.round((got / total) * 100));
  }

  private readAskDownload(): boolean {
    try {
      return localStorage.getItem(ASK_DOWNLOAD_KEY) !== '0';
    } catch {
      return true;
    }
  }
}
