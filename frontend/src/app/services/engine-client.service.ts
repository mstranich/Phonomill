import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, firstValueFrom, forkJoin, of, startWith, switchMap, timer } from 'rxjs';

export interface LoadedModelInfo {
  model?: string;
  device?: string;
  gpu?: boolean;
  half?: boolean;
  decoderGpu?: boolean;
  threads?: number;
  [key: string]: unknown;
}

export interface EngineStatus {
  selected?: {
    model?: string;
    device?: string;
    gpu?: boolean;
    half?: boolean;
    decoderGpu?: boolean;
    threads?: number;
    [key: string]: unknown;
  } | null;
  idleSeconds?: number | null;
  jobs: number;
  unloading: boolean;
  pid: number | null;
  rss: number | null;
  vram: number | null;
  loading: boolean;
  loaded: LoadedModelInfo | null;
}

export interface SpeechStartOptions {
  model: string;
  gpu: boolean;
  half: boolean;
  decoderGpu: boolean;
  threads?: number;
}

export interface EngineSettings {
  model: string;
  gpu: boolean;
  half: boolean;
  decoderGpu: boolean;
  threads: number;
  idleSeconds: number;
}

export interface SettingsResponse {
  settings: EngineSettings;
  path: string;
  requiresReload: boolean;
  error: string | null;
}

export interface UsageStatus {
  gpu: string | null;
  cudaAvailable?: boolean;
  gpuBytes: number | null;
  gpuPeakBytes: number | null;
  wasmBytes: number | null;
  rss: number | null;
  modelBusy: number;
}

export interface RunTimingStats {
  audioSec: number;
  wallSec: number;
  featuresMs: number;
  encoderMs: number;
  decoderMs: number;
  alignMs: number;
  tokens: number;
  liveUpdateSec?: number;
}

export interface Capabilities {
  scope: 'desktop' | 'localhost' | 'remote';
  canManageService: boolean;
  canToggleApi: boolean;
  canManageAutostart: boolean;
  canManageModels: boolean;
  canManageDevice: boolean;
  canControlEngine: boolean;
  canManageOnline: boolean;
  canManageBatch: boolean;
  canManageWatch: boolean;
  canAccessServerMedia: boolean;
}

const RESTRICTIVE_CAPABILITIES: Capabilities = {
  scope: 'remote',
  canManageService: false,
  canToggleApi: false,
  canManageAutostart: false,
  canManageModels: false,
  canManageDevice: false,
  canControlEngine: false,
  canManageOnline: false,
  canManageBatch: false,
  canManageWatch: false,
  canAccessServerMedia: false,
};

@Injectable({ providedIn: 'root' })
export class EngineClient {
  private readonly http = inject(HttpClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly headers = new HttpHeaders({ 'X-Phonomill': '1' });

  readonly engine = signal<EngineStatus | null>(null);
  readonly usage = signal<UsageStatus | null>(null);
  readonly offline = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly dialogOpen = signal(false);
  readonly lastTiming = signal<RunTimingStats | null>(null);
  readonly rightNotice = signal<string>('');
  readonly apiEnabled = signal(false);
  readonly lanEnabled = signal(false);
  readonly onlineEnabled = signal(false);
  readonly capabilities = signal<Capabilities>(RESTRICTIVE_CAPABILITIES);

  openModelDialog(): void {
    if (!this.capabilities().canControlEngine) {
      return;
    }
    this.error.set(null);
    this.dialogOpen.set(true);
  }

  closeModelDialog(): void {
    this.dialogOpen.set(false);
  }

  private pollingStarted = false;

  startPolling(intervalMs = 4000): void {
    if (this.pollingStarted) {
      return;
    }
    this.pollingStarted = true;
    timer(0, intervalMs)
      .pipe(
        startWith(0),
        switchMap(() =>
          forkJoin({
            engine: this.http.get<EngineStatus>('/api/engine').pipe(catchError(() => of(null))),
            usage: this.http.get<UsageStatus>('/api/usage').pipe(catchError(() => of(null))),
            service: this.http
              .get<{ apiEnabled?: boolean; lanEnabled?: boolean }>('/api/service')
              .pipe(catchError(() => of(null))),
            capabilities: this.http
              .get<Capabilities>('/api/capabilities')
              .pipe(catchError(() => of(null))),
            online: this.http
              .get<{ youtubeEnabled?: boolean }>('/api/online/status')
              .pipe(catchError(() => of(null))),
          }),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(({ engine, usage, service, capabilities, online }) => {
        this.engine.set(engine);
        this.usage.set(usage);
        if (service !== null) {
          this.apiEnabled.set(Boolean(service.apiEnabled));
          this.lanEnabled.set(Boolean(service.lanEnabled));
        }
        if (capabilities !== null) {
          this.capabilities.set(capabilities);
        }
        if (online !== null) {
          this.onlineEnabled.set(Boolean(online.youtubeEnabled));
        }
        this.offline.set(engine === null && usage === null);
      });
  }

  async refresh(): Promise<void> {
    const [engine, usage] = await Promise.all([
      firstValueFrom(this.http.get<EngineStatus>('/api/engine').pipe(catchError(() => of(null)))),
      firstValueFrom(this.http.get<UsageStatus>('/api/usage').pipe(catchError(() => of(null)))),
    ]);
    this.engine.set(engine);
    this.usage.set(usage);
    this.offline.set(engine === null && usage === null);
  }

  activeSpeechOptions(): SpeechStartOptions {
    const st = this.engine();
    const src = st?.loaded ?? st?.selected;
    const rawModel = src?.model ?? 'q4';
    const model = rawModel === 'large-q4' ? 'large-q4' : 'q4';
    const gpu = Boolean(src?.gpu ?? src?.device === 'cuda');
    return {
      model,
      gpu,
      half: Boolean(src?.half ?? true),
      decoderGpu: Boolean(src?.decoderGpu ?? gpu),
    };
  }

  async load(opts: {
    model: string;
    gpu: boolean;
    half?: boolean;
    decoderGpu?: boolean;
    threads?: number;
    idleSeconds: number | null;
  }): Promise<boolean> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await firstValueFrom(
        this.http.post<EngineStatus>('/api/load', opts, { headers: this.headers }),
      );
      await this.refresh();
      return true;
    } catch (err) {
      this.error.set(this.formatError(err));
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  async unload(): Promise<boolean> {
    this.busy.set(true);
    this.error.set(null);
    try {
      const status = await firstValueFrom(
        this.http.post<EngineStatus>('/api/unload', {}, { headers: this.headers }),
      );
      this.engine.set(status);
      return true;
    } catch (err) {
      this.error.set(this.formatError(err));
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  async getSettings(): Promise<SettingsResponse | null> {
    try {
      return await firstValueFrom(
        this.http.get<SettingsResponse>('/api/settings').pipe(catchError(() => of(null))),
      );
    } catch {
      return null;
    }
  }

  async saveSettings(patch: Partial<EngineSettings>): Promise<SettingsResponse | null> {
    this.error.set(null);
    try {
      return await firstValueFrom(
        this.http.put<SettingsResponse>('/api/settings', patch, { headers: this.headers }),
      );
    } catch (err) {
      this.error.set(this.formatError(err));
      return null;
    }
  }

  private formatError(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      const detail = typeof err.error?.detail === 'string' ? err.error.detail : err.message;
      return `${err.status}: ${detail}`;
    }
    return err instanceof Error ? err.message : 'Request failed';
  }
}
