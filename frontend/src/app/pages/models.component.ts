import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { EngineClient } from '../services/engine-client.service';
import { PackageClient } from '../services/package-client.service';
import { TtsBenchmarkResult, TtsClientService, TtsModelMeta } from '../services/tts-client.service';
import { decodeAudio } from '../utils/decode';

interface BenchTarget {
  kind: 'stt' | 'tts';
  key: string;
  name: string;
  recommendedDevice: string;
  supportedDevices: string[];
}

@Component({
  selector: 'app-models',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  template: `
    <div class="page">
      <div class="row" style="justify-content: space-between; align-items: baseline">
        <h1>Models</h1>
        <a routerLink="/settings" class="btn">Back to Settings</a>
      </div>

      <section class="card">
        <div class="pad"><h2>Transcription Models</h2></div>
        @if (packages.error()) {
          <div class="pad err" role="alert">{{ packages.error() }}</div>
        }
        @for (key of sttKeys; track key) {
          <div class="field">
            <div>
              <b>{{ sttLabel(key) }}</b>
              <small>
                {{ formatSize(packages.inventory()?.[key]?.size ?? 0) }}
                @if (isInstalled(key)) {
                  on disk.
                  @if (isSttLoaded(key)) {
                    <span class="good"> Loaded on the {{ engine.engine()?.loaded?.device?.toUpperCase() || 'CPU' }}</span>
                  } @else {
                    Installed
                  }
                } @else {
                  · Not installed
                }
              </small>
              @if (packages.progress()[key]; as prog) {
                <div class="bar" style="margin-top: 6px; max-width: 260px">
                  <i [style.width.%]="percent(prog.got, prog.total)"></i>
                </div>
              }
            </div>
            @if (engine.capabilities().canControlEngine) {
              <span class="row">
                @if (isInstalled(key)) {
                  @if (key !== 'voice') {
                    @if (isSttLoaded(key)) {
                      <button type="button" class="btn" [disabled]="engine.busy()" (click)="engine.unload()">Unload</button>
                    } @else {
                      <button type="button" class="btn" [disabled]="engine.busy()" (click)="loadStt(key)">Load</button>
                    }
                    <button type="button" class="btn" (click)="openSttBenchmark(key)">Benchmark</button>
                  }
                  <button type="button" class="btn" (click)="removeModel(key)">Remove</button>
                } @else {
                  <button
                    type="button"
                    class="btn"
                    [disabled]="!!packages.progress()[key]"
                    (click)="packages.download(key)"
                  >
                    Install
                  </button>
                }
              </span>
            }
          </div>
        }
      </section>

      <section class="card" style="margin-top: 16px">
        <div class="pad"><h2>Speech Models</h2></div>
        @for (m of ttsModels(); track m.key) {
          <div class="field">
            <div>
              <b>{{ m.name }}</b>
              <small>
                {{ m.subtitle }} · {{ m.license }} · {{ formatSize(packages.inventory()?.[m.key]?.size ?? 0) }}
                @if (isInstalled(m.key)) {
                  @if (isTtsLoaded(m.key)) {
                    · <span class="good">Loaded on the {{ tts.status()?.device?.toUpperCase() }}</span>
                  } @else {
                    · Installed
                  }
                } @else {
                  · Not installed
                }
              </small>
              @if (packages.progress()[m.key]; as prog) {
                <div class="bar" style="margin-top: 6px; max-width: 260px">
                  <i [style.width.%]="percent(prog.got, prog.total)"></i>
                </div>
              }
            </div>
            @if (engine.capabilities().canControlEngine) {
              <span class="row">
                @if (isInstalled(m.key)) {
                  @if (isTtsLoaded(m.key)) {
                    <button type="button" class="btn" [disabled]="tts.status()?.busy" (click)="tts.unload()">Unload</button>
                  } @else {
                    <button type="button" class="btn" [disabled]="tts.status()?.busy" (click)="tts.load(m.key)">Load</button>
                  }
                  <button type="button" class="btn" (click)="openTtsBenchmark(m)">Benchmark</button>
                  <button type="button" class="btn" (click)="removeModel(m.key)">Remove</button>
                } @else {
                  <button
                    type="button"
                    class="btn"
                    [disabled]="!!packages.progress()[m.key]"
                    (click)="packages.download(m.key)"
                  >
                    Install
                  </button>
                }
              </span>
            }
          </div>
        }
      </section>

      @if (benchTarget(); as target) {
        <div class="modal-backdrop" (click)="closeBenchmark()">
          <section
            class="modal card"
            role="dialog"
            aria-modal="true"
            [attr.aria-label]="'Benchmark ' + target.name"
            (click)="$event.stopPropagation()"
          >
            <div class="pad"><h2>Benchmark — {{ target.name }}</h2></div>
            <div class="field">
              <div>
                <b>Device</b>
                <small>
                  Recommended: {{ target.recommendedDevice.toUpperCase() }}.
                  @if (tts.status()?.cudaAvailable) {
                    The CPU leaves the GPU free for other programs.
                  } @else if (tts.status()?.hasGpu) {
                    NVIDIA GPU detected, but CUDA libraries are not installed. Run
                    <code>scoop install phonomill-cuda</code> to enable GPU.
                  }
                </small>
              </div>
              <select aria-label="Benchmark device" [(ngModel)]="benchDevice" name="benchDevice">
                <option value="cpu">CPU</option>
                @if (tts.status()?.cudaAvailable && target.supportedDevices.includes('cuda')) {
                  <option value="cuda">GPU</option>
                }
                @if (tts.status()?.openvinoAvailable && target.supportedDevices.includes('igpu')) {
                  <option value="igpu">iGPU (OpenVINO)</option>
                }
              </select>
            </div>
            <div class="field">
              <div>
                <b>Threads</b>
                <small>Applied to ONNX Runtime inference (1–64).</small>
              </div>
              <input
                type="number"
                aria-label="Benchmark threads"
                min="1"
                max="64"
                [(ngModel)]="benchThreads"
                name="benchThreads"
              />
            </div>
            <div class="field">
              <div>
                <b>Measure this computer</b>
                <small>
                  @if (benchSummary()) {
                    {{ benchSummary() }}
                  } @else if (target.kind === 'stt') {
                    Transcribes a 25 s clip on the selected device.
                  } @else {
                    Synthesizes a reference sentence on the selected device and measures RTF and memory.
                  }
                </small>
              </div>
              <span class="row">
                <button type="button" class="btn primary" [disabled]="benchRunning()" (click)="runBenchmark()">
                  {{ benchRunning() ? 'Running…' : 'Run benchmark' }}
                </button>
                <button type="button" class="btn" [disabled]="benchRunning()" (click)="closeBenchmark()">Close</button>
              </span>
            </div>
            @if (benchError()) {
              <div class="pad err" role="alert">{{ benchError() }}</div>
            }
          </section>
        </div>
      }
    </div>
  `,
  styles: [
    `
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
        width: min(580px, 94vw);
        box-shadow: 0 8px 28px rgb(0 0 0 / 0.24);
      }
    `,
  ],
})
export class ModelsComponent implements OnInit {
  readonly engine = inject(EngineClient);
  readonly packages = inject(PackageClient);
  readonly tts = inject(TtsClientService);

  readonly sttKeys = ['q4', 'large-q4', 'voice'];
  readonly benchTarget = signal<BenchTarget | null>(null);
  readonly benchRunning = signal(false);
  readonly benchSummary = signal<string | null>(null);
  readonly benchError = signal<string | null>(null);
  benchDevice = 'cpu';
  benchThreads = 4;

  readonly ttsModels = computed<TtsModelMeta[]>(() => {
    const models = this.tts.status()?.models;
    return models ? Object.values(models) : [];
  });

  async ngOnInit(): Promise<void> {
    await Promise.all([this.packages.refresh(), this.tts.refresh()]);
  }

  sttLabel(key: string): string {
    if (key === 'q4') return 'Cohere Nano (Fast STT)';
    if (key === 'large-q4') return 'Cohere 2B (Accurate STT)';
    return 'WeSpeaker (Speaker diarization)';
  }

  isInstalled(key: string): boolean {
    const entry = this.packages.inventory()?.[key];
    return !!entry && entry.size > 0 && entry.have === entry.size;
  }

  isSttLoaded(key: string): boolean {
    return this.engine.engine()?.loaded?.model === key;
  }

  isTtsLoaded(key: string): boolean {
    return this.tts.status()?.loaded === true && this.tts.status()?.model === key;
  }

  percent(got: number, total: number): number {
    return total > 0 ? Math.min(100, Math.round((got / total) * 100)) : 0;
  }

  async loadStt(key: string): Promise<void> {
    const sel = this.engine.engine()?.selected;
    await this.engine.load({
      model: key,
      gpu: !!sel?.gpu,
      half: sel?.half ?? true,
      decoderGpu: !!sel?.decoderGpu,
      threads: sel?.threads ?? 4,
      idleSeconds: this.engine.engine()?.idleSeconds ?? 600,
    });
  }

  async removeModel(key: string): Promise<void> {
    if (!confirm(`Remove ${key} from disk?`)) return;
    await this.packages.remove(key);
    await this.tts.refresh();
  }

  openSttBenchmark(key: string): void {
    this.benchTarget.set({
      kind: 'stt',
      key,
      name: this.sttLabel(key),
      recommendedDevice: this.tts.status()?.cudaAvailable ? 'cuda' : 'cpu',
      supportedDevices: ['cpu', 'cuda'],
    });
    this.benchDevice = this.tts.status()?.cudaAvailable ? 'cuda' : 'cpu';
    this.benchSummary.set(null);
    this.benchError.set(null);
  }

  openTtsBenchmark(model: TtsModelMeta): void {
    this.benchTarget.set({
      kind: 'tts',
      key: model.key,
      name: model.name,
      recommendedDevice: model.recommendedDevice,
      supportedDevices: model.supportedDevices,
    });
    this.benchDevice = model.recommendedDevice === 'cuda' && this.tts.status()?.cudaAvailable ? 'cuda' : 'cpu';
    this.benchSummary.set(null);
    this.benchError.set(null);
  }

  closeBenchmark(): void {
    if (!this.benchRunning()) {
      this.benchTarget.set(null);
    }
  }

  private extractError(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      const body = err.error;
      if (typeof body === 'string' && body.trim()) return body;
      if (body && typeof body === 'object') {
        const msg = (body as { detail?: unknown; error?: { message?: unknown } }).detail
          ?? (body as { error?: { message?: unknown } }).error?.message;
        if (typeof msg === 'string' && msg.trim()) return msg;
      }
      return err.message || `Request failed (${err.status})`;
    }
    if (err instanceof Error) return err.message;
    return String(err);
  }

  private async runSttBenchmark(modelKey: string, gpu: boolean, threads: number): Promise<string> {
    const res = await fetch('/assets/bench.wav');
    if (!res.ok) throw new Error(`Missing /assets/bench.wav (${res.status})`);
    const pcm = await decodeAudio(await res.blob());
    const audioSec = pcm.length / 16000;
    const t0 = performance.now();
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${proto}//${location.host}/v1/audio/transcriptions`);
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'start',
            model: modelKey,
            gpu,
            half: gpu,
            decoderGpu: false,
            threads,
            input: 'chunk',
            mode: 'verbatim',
            timestamps: true,
          })
        );
      };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as { type?: string; message?: string };
        if (msg.type === 'ready') {
          ws.send(pcm.slice().buffer);
          ws.send(JSON.stringify({ type: 'end' }));
        } else if (msg.type === 'done') {
          ws.close();
          resolve();
        } else if (msg.type === 'error') {
          ws.close();
          reject(new Error(msg.message || 'Benchmark failed'));
        }
      };
      ws.onerror = () => reject(new Error('WebSocket error during STT benchmark'));
    });
    const elapsed = (performance.now() - t0) / 1000;
    const speed = elapsed > 0 ? audioSec / elapsed : 0;
    return `${speed.toFixed(1)}× realtime — ${elapsed.toFixed(2)} s for ${audioSec.toFixed(1)} s audio on ${gpu ? 'GPU' : 'CPU'}.`;
  }

  async runBenchmark(): Promise<void> {
    const target = this.benchTarget();
    if (!target) return;
    this.benchRunning.set(true);
    this.benchError.set(null);
    this.benchSummary.set(null);
    try {
      if (target.kind === 'tts') {
        const r: TtsBenchmarkResult = await this.tts.benchmark(target.key, this.benchDevice, this.benchThreads);
        const vramPart = r.vramBytes ? ` · VRAM ${this.formatSize(r.vramBytes)}` : '';
        this.benchSummary.set(
          `${r.verdict} — Load ${r.loadSeconds} s · ${r.totalSeconds} s for ${r.audioSeconds} s audio · RTF ${r.rtf ?? '—'} · RAM ${this.formatSize(r.ramBytes ?? 0)}${vramPart}`
        );
      } else {
        const summary = await this.runSttBenchmark(target.key, this.benchDevice === 'cuda', this.benchThreads);
        this.benchSummary.set(summary);
      }
    } catch (err: unknown) {
      this.benchError.set(this.extractError(err));
    } finally {
      this.benchRunning.set(false);
    }
  }

  formatSize(bytes: number): string {
    if (!bytes) return '0 B';
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
}
