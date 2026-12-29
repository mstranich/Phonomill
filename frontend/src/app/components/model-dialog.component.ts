import { A11yModule } from '@angular/cdk/a11y';
import {
  Component,
  ElementRef,
  ViewChild,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { EngineClient } from '../services/engine-client.service';
import { PackageClient } from '../services/package-client.service';

@Component({
  selector: 'app-model-dialog',
  standalone: true,
  imports: [FormsModule, A11yModule],
  template: `
    <dialog #dlg aria-labelledby="dt" (cancel)="onCancel($event)" (click)="onBackdropClick($event)">
      @if (engine.dialogOpen()) {
        <div class="dbody" cdkTrapFocus>
          <h1 id="dt" style="font-size: 20px">Transcription model</h1>

          @if (engine.error()) {
            <div class="card pad alert" role="alert">
              <b class="err">{{ errorHeadline() }}</b>
              <br />
              <small>{{ errorHint() }}</small>
            </div>
          }

          @if (activeDownload(); as dl) {
            <div class="card pad" style="display: grid; gap: 8px">
              <b>Downloading {{ modelLabel(dl.key) }}</b>
              <div
                class="bar"
                role="progressbar"
                [attr.aria-valuenow]="dl.pct"
                aria-valuemin="0"
                aria-valuemax="100"
                aria-label="Progress"
              >
                <i [style.width.%]="dl.pct"></i>
              </div>
              <small>
                {{ dl.gotLabel }} of {{ dl.totalLabel }}. You can close this window and keep
                working.
                @if (engine.engine()?.loaded; as ld) {
                  {{ modelLabel(ld.model ?? 'q4') }} stays loaded until this finishes.
                }
              </small>
            </div>
          }

          <fieldset [disabled]="!!activeDownload()">
            <legend>Model</legend>
            <label class="opt">
              <input type="radio" name="m" value="q4" [(ngModel)]="draftModel" />
              <span>
                <b>Nano</b>
                <small>Faster and lighter</small>
              </span>
              <small>{{ modelSide('q4', '522 MB') }}</small>
            </label>
            <label class="opt">
              <input type="radio" name="m" value="large-q4" [(ngModel)]="draftModel" />
              <span>
                <b>Cohere Transcribe 2B</b>
                <small>More accurate and slower</small>
              </span>
              <small>{{ modelSide('large-q4', '2.5 GB') }}</small>
            </label>
          </fieldset>

          <fieldset [disabled]="!!activeDownload()">
            <legend>Run on</legend>
            <label class="opt">
              <input type="radio" name="d" value="cpu" [(ngModel)]="draftDevice" />
              <span>
                <b>CPU</b>
                <small>Works on every computer and uses RAM</small>
              </span>
              <small></small>
            </label>
            <label class="opt">
              <input
                type="radio"
                name="d"
                value="cuda"
                [disabled]="!canUseGpu()"
                [(ngModel)]="draftDevice"
              />
              <span>
                <b>GPU</b>
                <small>{{
                  canUseGpu()
                    ? 'Faster, uses NVIDIA memory'
                    : hasGpu()
                      ? 'NVIDIA GPU detected — install phonomill-cuda (scoop install phonomill-cuda)'
                      : 'No NVIDIA GPU detected'
                }}</small>
              </span>
              <small></small>
            </label>
          </fieldset>

          @if (draftDevice === 'cuda' && canUseGpu()) {
            <fieldset [disabled]="!!activeDownload()">
              <legend>GPU options</legend>
              <label class="row">
                <span class="fill">Encoder precision</span>
                <select aria-label="Encoder precision" [(ngModel)]="draftHalf" name="half">
                  <option [ngValue]="true">Half (fp16)</option>
                  <option [ngValue]="false">Full (fp32)</option>
                </select>
              </label>
              <label class="row">
                <span class="fill">Decoder</span>
                <select aria-label="Decoder" [(ngModel)]="draftDecoderGpu" name="decoderGpu">
                  <option [ngValue]="true">GPU</option>
                  <option [ngValue]="false">CPU</option>
                </select>
              </label>
            </fieldset>
          }

          <label class="row">
            <span class="fill"><b>Unload when idle</b></span>
            <select aria-label="Unload when idle" [(ngModel)]="draftIdleMode" name="idleMode">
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
                name="idleMinutes"
                aria-label="Unload after minutes"
                style="width: 84px"
              />
              <span>min</span>
            }
          </label>

          <small>{{ runningSummary() }}</small>
        </div>

        <div class="dfoot">
          @if (activeDownload()) {
            <button type="button" class="btn" (click)="close()">Close</button>
          } @else if (engine.error() && draftDevice === 'cuda') {
            <button type="button" class="btn" (click)="close()">Close</button>
            <button type="button" class="btn" [disabled]="engine.busy()" (click)="applyAndLoad()">
              Try GPU again
            </button>
            <button type="button" class="btn primary" [disabled]="engine.busy()" (click)="useCpu()">
              Use the CPU
            </button>
          } @else {
            <button
              type="button"
              class="btn"
              [disabled]="!engine.engine()?.loaded || engine.busy()"
              (click)="unload()"
            >
              Unload
            </button>
            <span class="fill"></span>
            <button type="button" class="btn" (click)="close()">Cancel</button>
            <button
              type="button"
              class="btn primary"
              [disabled]="engine.busy()"
              (click)="applyAndLoad()"
            >
              {{ engine.busy() ? 'Loading…' : 'Apply & Load' }}
            </button>
          }
        </div>
      }
    </dialog>
  `,
})
export class ModelDialogComponent {
  protected readonly engine = inject(EngineClient);
  protected readonly packages = inject(PackageClient);

  @ViewChild('dlg', { static: true }) private dlgRef!: ElementRef<HTMLDialogElement>;

  protected draftModel = 'q4';
  protected draftDevice = 'cpu';
  protected draftHalf = true;
  protected draftDecoderGpu = true;
  protected draftThreads = 4;
  protected draftIdle = 600;
  private triggerEl: HTMLElement | null = null;

  protected readonly hasGpu = computed(() => Boolean(this.engine.usage()?.gpu));
  protected readonly canUseGpu = computed(
    () => this.hasGpu() && this.engine.usage()?.cudaAvailable !== false,
  );

  protected readonly activeDownload = computed(() => {
    const prog = this.packages.progress();
    for (const key of ['q4', 'large-q4']) {
      const p = prog[key];
      if (p) {
        const pct = p.total > 0 ? Math.min(100, Math.round((p.got / p.total) * 100)) : 0;
        return {
          key,
          pct,
          gotLabel: this.fmtSize(p.got, p.total),
          totalLabel: this.fmtTotal(p.total),
        };
      }
    }
    return null;
  });

  protected readonly errorHeadline = computed(() => {
    const err = this.engine.error() ?? '';
    if (/memory|vram|oom/i.test(err)) {
      return this.draftDevice === 'cuda'
        ? 'The GPU ran out of memory'
        : 'Not enough memory to load model';
    }
    return err || 'Could not load speech model';
  });

  protected readonly errorHint = computed(() => {
    const err = this.engine.error() ?? '';
    if (/memory|vram|oom/i.test(err)) {
      return this.draftDevice === 'cuda'
        ? 'Your choices are still here. Free some VRAM and try again, or switch to CPU.'
        : 'Your choices are still here. Close other apps to free RAM or choose a smaller model.';
    }
    return 'Your choices are still here. Check your device settings or Manage models and try again.';
  });

  protected readonly runningSummary = computed(() => {
    const st = this.engine.engine();
    if (!st?.loaded) return 'No model is loaded.';
    const label = this.modelLabel(st.loaded.model ?? 'q4');
    const dev = (st.loaded.device ?? 'cpu').toUpperCase() === 'CUDA' ? 'GPU' : 'CPU';
    const ram = st.rss ? `, ${this.fmtBytes(st.rss)} of RAM` : '';
    return `Now running: ${label} on the ${dev}${ram}.`;
  });

  constructor() {
    effect(() => {
      const open = this.engine.dialogOpen();
      const dlg = this.dlgRef?.nativeElement;
      if (!dlg) return;
      if (open) {
        this.triggerEl =
          typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        untracked(() => this.syncDraft());
        void this.packages.refresh();
        if (!dlg.open) {
          if (typeof dlg.showModal === 'function') {
            dlg.showModal();
          } else {
            dlg.setAttribute('open', '');
          }
        }
      } else if (dlg.open) {
        dlg.close();
        this.triggerEl?.focus();
        this.triggerEl = null;
      }
    });
  }

  protected draftIdleMode: '600' | '1' | '0' | 'custom' = '600';
  protected draftIdleMinutes = 10;

  protected syncDraft(): void {
    const st = this.engine.engine();
    const src = st?.loaded ?? st?.selected;
    this.draftModel = src?.model === 'large-q4' ? 'large-q4' : 'q4';
    const isGpu = Boolean(src?.gpu ?? src?.device === 'cuda');
    this.draftDevice = isGpu && this.hasGpu() ? 'cuda' : 'cpu';
    this.draftHalf = src?.half != null ? Boolean(src.half) : true;
    this.draftDecoderGpu = src?.decoderGpu != null ? Boolean(src.decoderGpu) : true;
    this.draftThreads = Number(src?.threads ?? 4) || 4;
    const idle = st?.idleSeconds ?? 600;
    this.draftIdle = idle;
    if (idle === 600 || idle === 1 || idle === 0) {
      this.draftIdleMode = String(idle) as '600' | '1' | '0';
    } else {
      this.draftIdleMode = 'custom';
      this.draftIdleMinutes = Math.max(1, Math.min(1440, Math.round(idle / 60)));
    }
  }

  private resolvedIdleSeconds(): number {
    if (this.draftIdleMode === 'custom') {
      const mins = Math.max(1, Math.min(1440, Math.round(Number(this.draftIdleMinutes) || 1)));
      this.draftIdleMinutes = mins;
      return mins * 60;
    }
    return Number(this.draftIdleMode);
  }

  protected modelLabel(key: string): string {
    return key === 'large-q4' ? 'Cohere Transcribe 2B' : 'Nano';
  }

  protected modelSide(key: string, fallbackSize: string): string {
    if (this.packages.progress()[key]) return 'Downloading';
    const info = this.packages.inventory()[key];
    if (!info || !info.size) return `${fallbackSize} to download`;
    const sizeStr = this.fmtTotal(info.size);
    return info.have >= info.size ? `${sizeStr}, installed` : `${sizeStr} to download`;
  }

  protected async applyAndLoad(): Promise<void> {
    const info = this.packages.inventory()[this.draftModel];
    if (info && info.size > 0 && info.have < info.size) {
      const ok = await this.packages.download(this.draftModel);
      if (!ok) return;
    }
    const useGpu = this.draftDevice === 'cuda';
    const ok = await this.engine.load({
      model: this.draftModel,
      gpu: useGpu,
      half: useGpu ? this.draftHalf : false,
      decoderGpu: useGpu ? this.draftDecoderGpu : false,
      threads: Math.max(1, Math.min(64, Number(this.draftThreads) || 4)),
      idleSeconds: this.resolvedIdleSeconds(),
    });
    if (ok) {
      this.close();
    }
  }

  protected async useCpu(): Promise<void> {
    this.draftDevice = 'cpu';
    await this.applyAndLoad();
  }

  protected async unload(): Promise<void> {
    await this.engine.unload();
  }

  protected close(): void {
    this.engine.closeModelDialog();
  }

  protected onCancel(event: Event): void {
    event.preventDefault();
    this.close();
  }

  protected onBackdropClick(event: MouseEvent): void {
    if (event.target === this.dlgRef.nativeElement) {
      this.close();
    }
  }

  private fmtTotal(bytes: number): string {
    return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
  }

  private fmtSize(got: number, total: number): string {
    return total >= 1e9 ? `${(got / 1e9).toFixed(1)}` : `${Math.round(got / 1e6)}`;
  }

  private fmtBytes(bytes: number): string {
    return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
  }
}
