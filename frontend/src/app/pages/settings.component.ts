import { A11yModule } from '@angular/cdk/a11y';
import { Component, OnInit, computed, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { EngineClient } from '../services/engine-client.service';
import { PackageClient } from '../services/package-client.service';

@Component({
  selector: 'app-settings',
  standalone: true,
  imports: [FormsModule, A11yModule],
  template: `
    <section class="page">
      <h1>Settings</h1>

      <section class="card">
        <div class="pad row">
          <h2 class="fill">Speech model</h2>
          <button type="button" class="btn" (click)="packages.refresh()">Refresh</button>
        </div>
        @if (packages.error()) {
          <div class="pad err" role="alert">{{ packages.error() }}</div>
        }
        @for (entry of packageRows(); track entry.key) {
          <div class="field">
            <div>
              <b>{{ entry.key }}</b>
              <small>
                {{ formatMb(entry.have) }} / {{ formatMb(entry.size) }} MB on disk.
                @if (isLoaded(entry.key)) {
                  <span class="good"> Loaded on the {{ loadedDevice() }}</span>
                } @else if (entry.installed) {
                  Installed
                } @else {
                  Not installed
                }
              </small>
              @if (entry.progress) {
                <div class="bar" style="margin-top: 6px; max-width: 260px;">
                  <i [style.width.%]="percent(entry.progress.got, entry.progress.total)"></i>
                </div>
              }
            </div>
            <span class="row">
              @if (isLoaded(entry.key)) {
                <button type="button" class="btn" [disabled]="engine.busy()" (click)="unload()">
                  Unload
                </button>
              }
              @if (!entry.installed) {
                <button
                  type="button"
                  class="btn"
                  [disabled]="!!entry.progress"
                  (click)="packages.download(entry.key)"
                >
                  Install
                </button>
              } @else {
                <button type="button" class="btn" (click)="confirmRemove(entry.key)">Remove</button>
              }
            </span>
          </div>
        } @empty {
          <div class="field">
            <div><small class="quiet">No packages reported by the server.</small></div>
            <span></span>
          </div>
        }
      </section>

      <section class="card">
        <div class="pad"><h2>Processing</h2></div>
        @if (engine.error()) {
          <div class="pad err" role="alert">{{ engine.error() }}</div>
        }
        <div class="field">
          <div>
            <b>Model</b>
            <small>Select which installed model to load.</small>
          </div>
          <select [(ngModel)]="draftModel" name="model">
            <option value="q4">Nano (q4)</option>
            <option value="large-q4">Cohere Transcribe 2B (large-q4)</option>
          </select>
        </div>
        <div class="field">
          <div>
            <b>Run on</b>
            <small>
              @if (hasGpu()) {
                NVIDIA GPU detected: {{ engine.usage()?.gpu }}. The CPU leaves it free for other
                programs.
              } @else {
                No CUDA GPU detected; CPU only.
              }
            </small>
          </div>
          <select [(ngModel)]="draftDevice" name="device">
            <option value="cpu">CPU</option>
            @if (hasGpu()) {
              <option value="cuda">GPU</option>
            }
          </select>
        </div>
        <div class="field">
          <div>
            <b>Unload when idle</b>
            <small>Frees memory and keeps the files.</small>
          </div>
          <select [(ngModel)]="draftIdle" name="idleSeconds">
            <option [ngValue]="600">After 10 minutes</option>
            <option [ngValue]="300">After 5 minutes</option>
            <option [ngValue]="1">Immediately</option>
            <option [ngValue]="0">Never</option>
          </select>
        </div>
        <div class="pad row" style="border-top: 1px solid var(--rule); justify-content: flex-end;">
          <button
            type="button"
            class="btn"
            [disabled]="!engine.engine()?.loaded || engine.busy()"
            (click)="unload()"
          >
            Unload
          </button>
          <button type="button" class="btn primary" [disabled]="engine.busy()" (click)="load()">
            {{ engine.busy() ? 'Working…' : 'Apply and load' }}
          </button>
        </div>
      </section>

      <section class="card">
        <div class="pad"><h2>Benchmark</h2></div>
        <div class="field">
          <div>
            <b>Measure this computer</b>
            <small>Transcribes a 25 s clip three times and compares CPU and GPU.</small>
          </div>
          <button type="button" class="btn" disabled>Coming soon</button>
        </div>
      </section>

      <section class="card">
        <div class="pad"><h2>About</h2></div>
        <div class="field">
          <div>
            <b>Licenses and credits</b>
            <small
              >Cohere Transcribe 2, WeSpeaker, Firefox Translations, Bergamot and Earshot.</small
            >
          </div>
          <span class="quiet">Local</span>
        </div>
      </section>
    </section>
  `,
})
export class SettingsComponent implements OnInit {
  protected readonly engine = inject(EngineClient);
  protected readonly packages = inject(PackageClient);

  protected draftModel = 'q4';
  protected draftDevice = 'cpu';
  protected draftIdle = 600;

  protected readonly hasGpu = computed(() => Boolean(this.engine.usage()?.gpu));

  protected readonly packageRows = computed(() => {
    const inv = this.packages.inventory();
    const prog = this.packages.progress();
    return Object.entries(inv)
      .filter(([key]) => key === 'q4' || key === 'large-q4')
      .map(([key, info]) => ({
        key,
        have: info.have,
        size: info.size,
        installed: info.size > 0 && info.have >= info.size,
        progress: prog[key] ?? null,
      }));
  });

  protected isLoaded(key: string): boolean {
    return this.engine.engine()?.loaded?.model === key;
  }

  protected loadedDevice(): string {
    return (this.engine.engine()?.loaded?.device ?? 'cpu').toUpperCase();
  }

  async ngOnInit(): Promise<void> {
    await Promise.all([this.engine.refresh(), this.packages.refresh()]);
    const st = this.engine.engine();
    if (st?.selected?.model) this.draftModel = st.selected.model;
    if (st?.selected?.gpu != null) {
      this.draftDevice = st.selected.gpu ? 'cuda' : 'cpu';
    } else if (st?.selected?.device) {
      this.draftDevice = st.selected.device;
    }
    if (st?.idleSeconds != null) this.draftIdle = st.idleSeconds;
  }

  protected async load(): Promise<void> {
    const useGpu = this.draftDevice === 'cuda';
    await this.engine.load({
      model: this.draftModel,
      gpu: useGpu,
      half: true,
      decoderGpu: useGpu,
      idleSeconds: Number(this.draftIdle) || 0,
    });
  }

  protected async unload(): Promise<void> {
    await this.engine.unload();
  }

  protected confirmRemove(key: string): void {
    if (
      typeof window !== 'undefined' &&
      !window.confirm(`Remove model package "${key}" from disk?`)
    ) {
      return;
    }
    void this.packages.remove(key);
  }

  protected formatMb(bytes: number): string {
    return (bytes / 1e6).toFixed(1);
  }

  protected percent(got: number, total: number): number {
    if (!total) return 0;
    return Math.min(100, Math.round((got / total) * 100));
  }
}
