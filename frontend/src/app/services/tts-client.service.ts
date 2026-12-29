import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export interface TtsModelMeta {
  key: string;
  name: string;
  subtitle: string;
  repo: string;
  license: string;
  licenseUrl: string;
  licenseNotice: string;
  sampleRate: number;
  languages: string[];
  supportsCloning: boolean;
  voices: string[];
  defaultVoice: string;
  supportedDevices: string[];
  recommendedDevice: string;
}

export interface TtsVoiceInfo {
  id: string;
  name: string;
  model: string;
  cloned: boolean;
  durationSeconds?: number;
  languages: string[];
}

export interface TtsStatus {
  loaded: boolean;
  generating: boolean;
  busy: boolean;
  model: string | null;
  device: string | null;
  threads: number | null;
  sampleRate: number | null;
  ram: number | null;
  vram: number | null;
  openvinoAvailable: boolean;
  cudaAvailable: boolean;
  hasGpu: boolean;
  models: Record<string, TtsModelMeta>;
  voices: TtsVoiceInfo[];
}

export interface TtsBenchmarkResult {
  model: string;
  device: string;
  loadSeconds: number;
  ttfaMs: number | null;
  totalSeconds: number;
  audioSeconds: number;
  rtf: number | null;
  sampleRate: number;
  ramBytes: number | null;
  vramBytes: number | null;
  verdict: string;
}

const HEADERS = new HttpHeaders({ 'x-phonomill': '1' });

@Injectable({ providedIn: 'root' })
export class TtsClientService {
  private readonly http = inject(HttpClient);
  private activeAbort: AbortController | null = null;

  readonly status = signal<TtsStatus | null>(null);
  readonly generating = signal(false);
  readonly error = signal<string | null>(null);

  async refresh(): Promise<TtsStatus | null> {
    try {
      const data = await firstValueFrom(this.http.get<TtsStatus>('/api/tts/status'));
      this.status.set(data);
      return data;
    } catch {
      return null;
    }
  }

  async load(model: string, device?: string, threads?: number): Promise<void> {
    this.error.set(null);
    await firstValueFrom(
      this.http.post('/api/tts/load', { model, device, threads }, { headers: HEADERS })
    );
    await this.refresh();
  }

  async unload(): Promise<void> {
    this.error.set(null);
    await firstValueFrom(this.http.post('/api/tts/unload', {}, { headers: HEADERS }));
    await this.refresh();
  }

  async benchmark(model: string, device: string, threads: number): Promise<TtsBenchmarkResult> {
    this.error.set(null);
    const res = await firstValueFrom(
      this.http.post<TtsBenchmarkResult>(
        '/api/tts/benchmark',
        { model, device, threads },
        { headers: HEADERS }
      )
    );
    await this.refresh();
    return res;
  }

  async synthesize(params: {
    input: string;
    model: string;
    voice: string;
    language: string;
    speed: number;
    response_format?: 'wav' | 'mp3' | 'opus' | 'pcm';
  }): Promise<{ blob: Blob; metrics: Record<string, unknown> | null }> {
    this.error.set(null);
    this.generating.set(true);
    this.activeAbort = new AbortController();
    try {
      const resp = await fetch('/api/tts/synthesize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-phonomill': '1' },
        body: JSON.stringify({ ...params, response_format: params.response_format ?? 'wav' }),
        signal: this.activeAbort.signal,
      });
      if (!resp.ok) {
        let msg = `TTS failed (${resp.status})`;
        try {
          const j = await resp.json();
          msg = j?.error?.message || j?.detail || msg;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
      const metricsHeader = resp.headers.get('X-Phonomill-Metrics');
      const metrics = metricsHeader ? (JSON.parse(metricsHeader) as Record<string, unknown>) : null;
      const blob = await resp.blob();
      return { blob, metrics };
    } finally {
      this.activeAbort = null;
      this.generating.set(false);
      void this.refresh();
    }
  }

  async cancel(): Promise<void> {
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    try {
      await firstValueFrom(this.http.post('/api/tts/cancel', {}, { headers: HEADERS }));
    } catch {
      // ignore
    } finally {
      this.generating.set(false);
    }
  }

  async registerVoice(form: FormData): Promise<TtsVoiceInfo> {
    this.error.set(null);
    const res = await firstValueFrom(
      this.http.post<TtsVoiceInfo>('/api/tts/voices/register', form, { headers: HEADERS })
    );
    await this.refresh();
    return res;
  }

  async deleteVoice(name: string): Promise<void> {
    this.error.set(null);
    await firstValueFrom(
      this.http.delete(`/api/tts/voices/${encodeURIComponent(name)}`, { headers: HEADERS })
    );
    await this.refresh();
  }
}
