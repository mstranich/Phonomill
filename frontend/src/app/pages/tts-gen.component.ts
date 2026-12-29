import { CommonModule } from '@angular/common';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { EngineClient } from '../services/engine-client.service';
import { PackageClient } from '../services/package-client.service';
import { TtsClientService, TtsModelMeta, TtsVoiceInfo } from '../services/tts-client.service';

@Component({
  selector: 'app-tts-gen',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  template: `
    <div class="page">
      <div class="row" style="justify-content: space-between; align-items: baseline">
        <h1>Text-To-Speech Generator</h1>
        <small class="quiet">
          @if (tts.status()?.loaded) {
            {{ tts.status()?.model }} · {{ tts.status()?.device?.toUpperCase() }}
          } @else {
            Idle
            @if (engine.capabilities().canControlEngine) {
              · <a routerLink="/settings/models">Manage speech models</a>
            }
          }
        </small>
      </div>

      <section class="card">
        <div class="pad">
          <label for="tts-input" class="sr-only">Text to synthesize</label>
          <textarea
            id="tts-input"
            rows="6"
            class="tts-textarea"
            placeholder="Write or paste text in English, Spanish, or mixed code-switching…"
            [(ngModel)]="text"
            name="ttsText"
          ></textarea>
        </div>

        <div class="field">
          <div class="row" style="flex-wrap: wrap; gap: 10px">
            <label class="ctrl">
              <small>Model / Quality</small>
              <select [ngModel]="selectedModel()" (ngModelChange)="onModelChange($event)" name="ttsModel">
                @for (m of modelList(); track m.key) {
                  <option [value]="m.key">
                    {{ m.name }}{{ isInstalled(m.key) ? '' : ' (Not installed)' }}
                  </option>
                }
              </select>
            </label>

            <label class="ctrl">
              <small>Voice</small>
              <select [(ngModel)]="selectedVoice" name="ttsVoice">
                @for (v of voicesForModel(); track v.id) {
                  <option [value]="v.id">{{ v.name }}{{ v.cloned ? ' (Registered)' : '' }}</option>
                }
                @if (activeModelMeta()?.supportsCloning && engine.capabilities().canControlEngine) {
                  <option value="__upload__">Reference audio file…</option>
                } @else if (voicesForModel().length === 0) {
                  <option value="">No registered voice</option>
                }
              </select>
            </label>

            <label class="ctrl">
              <small>Language</small>
              <select [(ngModel)]="selectedLanguage" name="ttsLanguage">
                @for (lang of languagesForModel(); track lang) {
                  <option [value]="lang">{{ lang.toUpperCase() }}</option>
                }
              </select>
            </label>

            <label class="ctrl">
              <small>Speech speed ({{ speed.toFixed(2) }}×)</small>
              <input
                type="range"
                min="0.5"
                max="2.0"
                step="0.05"
                style="--slider-mark: 0.333333"
                title="Double-click to reset to 1.00×"
                [(ngModel)]="speed"
                (dblclick)="speed = 1.0"
                name="ttsSpeed"
              />
            </label>
          </div>

          <span class="row">
            @if (tts.generating() || busy()) {
              <button type="button" class="btn stop" style="min-width: 148px" (click)="stopAll()">
                Stop
              </button>
            } @else {
              <button
                type="button"
                class="btn primary"
                style="min-width: 148px"
                [disabled]="!text.trim() || busy()"
                (click)="generate()"
              >
                Generate Speech
              </button>
            }
          </span>
        </div>

        @if (activeModelMeta()?.supportsCloning && engine.capabilities().canControlEngine && selectedVoice === '__upload__') {
          <div class="field ref-panel">
            <div class="ref-stack">
              <div class="row" style="justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap">
                <div>
                  <b>Reference audio (.wav)</b>
                  <small class="quiet" style="margin-left: 8px">
                    @if (refFileName()) {
                      {{ refFileName() }} ({{ refDuration().toFixed(2) }} s)
                    } @else {
                      0.5–30 s (recommended 3–15 s) · Register reusable voices in <a routerLink="/api">API</a>
                    }
                  </small>
                </div>
                <label class="btn">
                  Choose file…
                  <input type="file" accept="audio/wav,.wav" hidden (change)="onRefFileSelected($event)" />
                </label>
              </div>

              @if (refPreviewUrl()) {
                <audio controls [src]="refPreviewUrl()" style="width: 100%; height: 36px"></audio>
              }

              @if (refDuration() > 30) {
                <div class="row" style="gap: 10px; align-items: center; flex-wrap: wrap">
                  <small class="quiet">
                    Clip exceeds 30 s — using {{ refStart().toFixed(1) }} s – {{ refEnd().toFixed(1) }} s:
                  </small>
                  <label class="row" style="gap: 4px">
                    <small>Start (s)</small>
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      [max]="refDuration() - 0.5"
                      [(ngModel)]="refStartVal"
                      (ngModelChange)="syncRefTrim()"
                      style="width: 84px"
                    />
                  </label>
                  <label class="row" style="gap: 4px">
                    <small>End (s)</small>
                    <input
                      type="number"
                      step="0.5"
                      [min]="refStartVal + 0.5"
                      [max]="Math.min(refDuration(), refStartVal + 30)"
                      [(ngModel)]="refEndVal"
                      (ngModelChange)="syncRefTrim()"
                      style="width: 84px"
                    />
                  </label>
                </div>
              }

              <div class="ctrl">
                <div class="row" style="justify-content: space-between">
                  <small>Reference transcript (exact words spoken in the reference clip)</small>
                  <button
                    type="button"
                    class="btn"
                    [disabled]="!refFileName() || refTranscribing()"
                    (click)="transcribeRefAudio()"
                  >
                    {{ refTranscribing() ? 'Transcribing…' : 'Transcribe' }}
                  </button>
                </div>
                <textarea
                  rows="2"
                  [(ngModel)]="refTranscript"
                  name="refTranscript"
                  placeholder="Click Transcribe or type the exact words spoken in the reference audio…"
                  style="width: 100%; resize: vertical"
                ></textarea>
              </div>
            </div>
          </div>
        }

        @if (errorMsg()) {
          <div class="pad err" role="alert">{{ errorMsg() }}</div>
        }
      </section>

      @if (audioUrl()) {
        <section class="card" style="margin-top: 16px">
          <div class="pad">
            <div class="row" style="justify-content: space-between; align-items: center; margin-bottom: 10px">
              <b>Generated tape</b>
              <small class="quiet" style="font-variant-numeric: tabular-nums">
                {{ formatTime(currentTime()) }} / {{ formatTime(duration()) }}
                @if (lastMetrics()) {
                  · RTF {{ lastMetrics()!['rtf'] ?? '—' }}
                }
              </small>
            </div>

            <div
              class="tts-tape"
              role="slider"
              tabindex="0"
              aria-label="Audio playback position"
              [attr.aria-valuemin]="0"
              [attr.aria-valuemax]="duration()"
              [attr.aria-valuenow]="currentTime()"
              (click)="seekFromClick($event)"
            >
              <div class="tts-tape-fill" [style.width.%]="progressPercent()"></div>
              @if (waveformPeaks().length) {
                <div class="tts-wave" aria-hidden="true">
                  @for (peak of waveformPeaks(); track $index) {
                    <span
                      class="tts-bar"
                      [class.played]="($index / waveformPeaks().length) * 100 <= progressPercent()"
                      [style.height.%]="peak"
                    ></span>
                  }
                </div>
              }
              <div class="tts-playhead" [style.left.%]="progressPercent()"></div>
            </div>

            <div class="row" style="justify-content: space-between; margin-top: 12px">
              <span class="row" style="gap: 8px">
                <button type="button" class="btn primary" (click)="togglePlay()">
                  {{ playing() ? 'Pause' : 'Play' }}
                </button>
              </span>
              <span class="row" style="gap: 8px">
                <select aria-label="Save format" [(ngModel)]="saveFormat" name="saveFormat">
                  <option value="wav">WAV</option>
                  <option value="mp3">MP3</option>
                  <option value="opus">Opus</option>
                </select>
                <button type="button" class="btn" (click)="saveAs()">Save as…</button>
              </span>
            </div>
          </div>
        </section>
      }
    </div>
  `,
  styles: [
    `
      .tts-textarea {
        width: 100%;
        font-size: 18px;
        line-height: 1.45;
        padding: 12px;
        border: 1px solid var(--rule);
        border-radius: 8px;
        background: var(--edit-bg);
        color: var(--ink);
        resize: vertical;
        font-family: inherit;
      }
      .ctrl {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .ref-panel {
        display: block;
      }
      .ref-stack {
        display: flex;
        flex-direction: column;
        gap: 10px;
        width: 100%;
      }
      .tts-tape {
        position: relative;
        height: 56px;
        border-radius: 8px;
        border: 1px solid var(--rule);
        background: var(--paper);
        cursor: pointer;
        overflow: hidden;
      }
      .tts-tape-fill {
        position: absolute;
        inset: 0 auto 0 0;
        background: var(--tape-soft);
      }
      .tts-wave {
        position: absolute;
        inset: 6px 8px;
        display: flex;
        align-items: center;
        gap: 2px;
        pointer-events: none;
      }
      .tts-bar {
        flex: 1;
        min-width: 2px;
        border-radius: 1px;
        background: var(--graphite);
        opacity: 0.45;
      }
      .tts-bar.played {
        background: var(--tape);
        opacity: 0.9;
      }
      .tts-playhead {
        position: absolute;
        top: 0;
        bottom: 0;
        width: 2px;
        background: var(--ink);
      }
      .modal-backdrop {
        position: fixed;
        inset: 0;
        background: rgb(0 0 0 / 0.45);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 40;
      }
      .modal {
        width: min(560px, 94vw);
        box-shadow: 0 8px 28px rgb(0 0 0 / 0.24);
      }
    `,
  ],
})
export class TtsGenComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  readonly engine = inject(EngineClient);
  readonly tts = inject(TtsClientService);
  readonly packages = inject(PackageClient);
  readonly Math = Math;

  text = '';
  readonly selectedModel = signal('supertonic-3');
  selectedVoice = 'F1';
  selectedLanguage = 'es';
  speed = 1.0;
  saveFormat: 'wav' | 'mp3' | 'opus' = 'wav';

  readonly errorMsg = signal<string | null>(null);
  readonly busy = signal(false);
  readonly audioUrl = signal<string | null>(null);
  readonly lastBlob = signal<Blob | null>(null);
  readonly lastMetrics = signal<Record<string, unknown> | null>(null);
  readonly waveformPeaks = signal<number[]>([]);
  readonly playing = signal(false);
  readonly currentTime = signal(0);
  readonly duration = signal(0);

  // Direct reference audio state (Audio8 one-shot)
  readonly refFileName = signal('');
  readonly refPreviewUrl = signal<string | null>(null);
  readonly refDuration = signal(0);
  readonly refStart = signal(0);
  readonly refEnd = signal(0);
  refStartVal = 0;
  refEndVal = 0;
  refTranscript = '';
  readonly refTranscribing = signal(false);
  private refFile: File | null = null;
  private cachedRefKey: string | null = null;

  private audioEl: HTMLAudioElement | null = null;

  readonly modelList = computed<TtsModelMeta[]>(() => {
    const models = this.tts.status()?.models;
    return models ? Object.values(models) : [];
  });

  readonly activeModelMeta = computed<TtsModelMeta | null>(() => {
    return this.tts.status()?.models?.[this.selectedModel()] ?? null;
  });

  readonly voicesForModel = computed<TtsVoiceInfo[]>(() => {
    const all = this.tts.status()?.voices ?? [];
    return all.filter((v) => v.model === this.selectedModel());
  });

  readonly languagesForModel = computed<string[]>(() => {
    return this.activeModelMeta()?.languages ?? ['en', 'es'];
  });

  readonly progressPercent = computed(() => {
    const dur = this.duration();
    if (!dur) return 0;
    return Math.min(100, Math.max(0, (this.currentTime() / dur) * 100));
  });

  async ngOnInit(): Promise<void> {
    await Promise.all([this.tts.refresh(), this.packages.refresh()]);
    this.onModelChange();
  }

  ngOnDestroy(): void {
    this.cleanupAudio();
    if (this.cachedRefKey) {
      void this.tts.deleteVoice('_tmp_session').catch(() => undefined);
      this.cachedRefKey = null;
    }
  }

  isInstalled(key: string): boolean {
    const entry = this.packages.inventory()?.[key];
    return !!entry && entry.size > 0 && entry.have === entry.size;
  }

  onModelChange(nextModel?: string): void {
    if (nextModel) this.selectedModel.set(nextModel);
    const voices = this.voicesForModel();
    const supportsUpload = Boolean(
      this.activeModelMeta()?.supportsCloning && this.engine.capabilities().canControlEngine,
    );
    if (voices.length && !voices.some((v) => v.id === this.selectedVoice) && !(supportsUpload && this.selectedVoice === '__upload__')) {
      this.selectedVoice = voices[0].id;
    } else if (!voices.length) {
      this.selectedVoice = supportsUpload ? '__upload__' : '';
    }
    const langs = this.languagesForModel();
    if (langs.length && !langs.includes(this.selectedLanguage)) {
      this.selectedLanguage = langs[0];
    }
  }

  async generate(): Promise<void> {
    if (this.busy() || this.tts.generating()) return;
    this.errorMsg.set(null);
    const model = this.selectedModel();
    if (!this.isInstalled(model)) {
      this.errorMsg.set(
        `Model "${model}" is not installed. Install it in Settings → Models first.`
      );
      return;
    }
    this.busy.set(true);
    let voiceToUse = this.selectedVoice;
    try {
      if (this.activeModelMeta()?.supportsCloning && this.selectedVoice === '__upload__') {
        if (!this.refFile || this.refDuration() < 0.5) {
          this.errorMsg.set('Choose a WAV reference audio file (0.5–30 s) first.');
          return;
        }
        if (!this.refTranscript.trim()) {
          this.errorMsg.set('Enter the reference transcript spoken in the reference audio.');
          return;
        }
        const refKey = `${this.refFile.name}|${this.refFile.size}|${this.refStart()}|${this.refEnd()}|${this.refTranscript.trim()}`;
        if (this.cachedRefKey !== refKey) {
          const form = new FormData();
          form.append('audio', this.refFile);
          form.append('name', '_tmp_session');
          form.append('transcript', this.refTranscript.trim());
          form.append('start_s', String(this.refStart()));
          form.append('end_s', String(this.refEnd()));
          await this.tts.registerVoice(form);
          this.cachedRefKey = refKey;
        }
        voiceToUse = '_tmp_session';
      }
      const { blob, metrics } = await this.tts.synthesize({
        input: this.text.trim(),
        model,
        voice: voiceToUse,
        language: this.selectedLanguage,
        speed: this.speed,
        response_format: 'wav',
      });
      this.setAudioBlob(blob, metrics, true);
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      this.errorMsg.set(this.formatError(err));
    } finally {
      this.busy.set(false);
    }
  }

  private formatError(err: unknown): string {
    if (err && typeof err === 'object') {
      const e = err as { error?: { detail?: string; error?: { message?: string } }; message?: string };
      if (typeof e.error?.detail === 'string') return e.error.detail;
      if (typeof e.error?.error?.message === 'string') return e.error.error.message;
      if (typeof e.error === 'string') return e.error;
      if (typeof e.message === 'string') return e.message;
    }
    return String(err);
  }

  async stopAll(): Promise<void> {
    if (this.audioEl) {
      this.audioEl.pause();
      this.playing.set(false);
    }
    await this.tts.cancel();
  }

  private cleanupAudio(): void {
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl = null;
    }
    const prev = this.audioUrl();
    if (prev) URL.revokeObjectURL(prev);
  }

  private setAudioBlob(blob: Blob, metrics: Record<string, unknown> | null, autoPlay: boolean): void {
    this.cleanupAudio();
    const url = URL.createObjectURL(blob);
    this.lastBlob.set(blob);
    this.lastMetrics.set(metrics);
    this.audioUrl.set(url);
    void this.computeWaveform(blob);
    const el = new Audio(url);
    el.addEventListener('loadedmetadata', () => this.duration.set(el.duration || 0));
    el.addEventListener('timeupdate', () => this.currentTime.set(el.currentTime || 0));
    el.addEventListener('ended', () => this.playing.set(false));
    el.addEventListener('pause', () => this.playing.set(false));
    el.addEventListener('play', () => this.playing.set(true));
    this.audioEl = el;
    if (autoPlay) {
      void el.play().catch(() => undefined);
    }
  }

  private async computeWaveform(blob: Blob): Promise<void> {
    try {
      const buf = await blob.arrayBuffer();
      const ctx = new AudioContext();
      try {
        const decoded = await ctx.decodeAudioData(buf);
        const data = decoded.getChannelData(0);
        const bars = 120;
        const step = Math.max(1, Math.floor(data.length / bars));
        const raw: number[] = [];
        let maxPeak = 0.001;
        for (let i = 0; i < bars; i++) {
          const start = i * step;
          const end = Math.min(data.length, start + step);
          let peak = 0;
          for (let j = start; j < end; j++) {
            const v = Math.abs(data[j]);
            if (v > peak) peak = v;
          }
          if (peak > maxPeak) maxPeak = peak;
          raw.push(peak);
        }
        this.waveformPeaks.set(raw.map((p) => Math.max(10, Math.round((p / maxPeak) * 100))));
      } finally {
        await ctx.close();
      }
    } catch {
      this.waveformPeaks.set([]);
    }
  }

  togglePlay(): void {
    if (!this.audioEl) return;
    if (this.audioEl.paused) {
      void this.audioEl.play();
    } else {
      this.audioEl.pause();
    }
  }

  seekFromClick(event: MouseEvent): void {
    if (!this.audioEl || !this.duration()) return;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    this.audioEl.currentTime = ratio * this.duration();
    this.currentTime.set(this.audioEl.currentTime);
  }

  async saveAs(): Promise<void> {
    let blob = this.lastBlob();
    if (!blob) return;
    if (this.saveFormat !== 'wav') {
      try {
        const res = await this.tts.synthesize({
          input: this.text.trim(),
          model: this.selectedModel(),
          voice: this.selectedVoice,
          language: this.selectedLanguage,
          speed: this.speed,
          response_format: this.saveFormat,
        });
        blob = res.blob;
      } catch (err: unknown) {
        this.errorMsg.set(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `phonomill-tts.${this.saveFormat}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  formatTime(sec: number): string {
    const s = Math.max(0, sec || 0);
    const mins = Math.floor(s / 60);
    const rem = s - mins * 60;
    return `${String(mins).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
  }

  async onRefFileSelected(ev: Event): Promise<void> {
    this.errorMsg.set(null);
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const prev = this.refPreviewUrl();
    if (prev) URL.revokeObjectURL(prev);
    this.refFile = file;
    this.refFileName.set(file.name);
    const url = URL.createObjectURL(file);
    this.refPreviewUrl.set(url);
    try {
      const dur = await new Promise<number>((resolve, reject) => {
        const a = new Audio(url);
        a.addEventListener('loadedmetadata', () => resolve(a.duration || 0));
        a.addEventListener('error', () => reject(new Error('Could not read audio duration.')));
      });
      this.refDuration.set(dur);
      this.refStartVal = 0;
      this.refEndVal = Math.min(dur, 15);
      this.syncRefTrim();
      if (dur < 0.5) {
        this.errorMsg.set('Reference audio must be at least 0.5 s (recommended 3–15 s).');
      }
    } catch (err: unknown) {
      this.errorMsg.set(err instanceof Error ? err.message : String(err));
    }
  }

  async transcribeRefAudio(): Promise<void> {
    if (!this.refFile) return;
    this.errorMsg.set(null);
    this.refTranscribing.set(true);
    try {
      const form = new FormData();
      form.append('file', this.refFile, this.refFile.name);
      form.append('model', 'whisper-1');
      const res = await firstValueFrom(
        this.http.post<{ text?: string }>('/v1/audio/transcriptions', form, {
          headers: new HttpHeaders({ 'X-Phonomill': '1' }),
        }),
      );
      if (res?.text) {
        this.refTranscript = res.text.trim();
      }
    } catch (err: unknown) {
      this.errorMsg.set(err instanceof Error ? err.message : 'Could not transcribe reference audio.');
    } finally {
      this.refTranscribing.set(false);
    }
  }

  syncRefTrim(): void {
    const maxEnd = Math.min(this.refDuration(), this.refStartVal + 30);
    this.refEndVal = Math.max(this.refStartVal + 0.5, Math.min(this.refEndVal, maxEnd));
    this.refStart.set(this.refStartVal);
    this.refEnd.set(this.refEndVal);
  }
}
