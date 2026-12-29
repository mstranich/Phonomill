import { A11yModule } from '@angular/cdk/a11y';
import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Component, ElementRef, OnDestroy, OnInit, ViewChild, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { EngineClient } from '../services/engine-client.service';
import { OnlineClientService } from '../services/online-client.service';
import { PackageClient } from '../services/package-client.service';
import { SpeechSessionService } from '../services/speech-session.service';
import { TtsClientService, TtsModelMeta } from '../services/tts-client.service';

@Component({
  selector: 'app-status-bar',
  standalone: true,
  imports: [RouterLink, FormsModule, A11yModule],
  template: `
    <footer class="status" aria-label="Status">
      @if (engine.offline()) {
        <span class="err"
          ><i class="dot" style="--c: var(--signal)"></i>Connection to the server lost</span
        >
      } @else if (downloadingLabel(); as dl) {
        <span><i class="dot" style="--c: var(--tape)"></i>{{ dl }}</span>
      } @else if (!anyModelInstalled()) {
        <span><i class="dot"></i>No speech model installed</span>
      } @else {
        @if (engine.capabilities().canControlEngine) {
          <button type="button" data-model-dialog (click)="engine.openModelDialog()">
            <i class="dot" [style.--c]="dotColor()"></i>STT: <b>{{ modelShort() }}</b
            >{{ ' ' + modelSuffix() }}
          </button>
        } @else {
          <span data-model-readonly>
            <i class="dot" [style.--c]="dotColor()"></i>STT: <b>{{ modelShort() }}</b
            >{{ ' ' + modelSuffix() }}
          </span>
        }

        @if (engine.capabilities().canControlEngine) {
          <button type="button" data-tts-dialog (click)="openTtsDialog()">
            <i class="dot" [style.--c]="ttsDotColor()"></i>TTS: <b>{{ ttsShort() }}</b
            >{{ ' ' + ttsSuffix() }}
          </button>
        } @else {
          <span data-tts-readonly>
            <i class="dot" [style.--c]="ttsDotColor()"></i>TTS: <b>{{ ttsShort() }}</b
            >{{ ' ' + ttsSuffix() }}
          </span>
        }

        @if (engine.engine()?.loaded) {
          <span class="popover-host" [class.show]="ramOpen()">
            <button type="button" [attr.aria-expanded]="ramOpen()" (click)="toggleRam()">
              {{ ramLabel() }}
            </button>
            <div class="tip">
              <b>Memory</b>
              <span
                >Speech worker <i>{{ workerRam() }}</i></span
              >
              <span
                >Server <i>{{ serverRam() }}</i></span
              >
              @if (hasGpu()) {
                <span
                  >GPU, all programs <i>{{ gpuTotalRam() }}</i></span
                >
              }
              @if (engine.capabilities().canControlEngine) {
                <div class="row tip-actions">
                  <button type="button" class="btn" (click)="openModel()">Change</button>
                  <button
                    type="button"
                    class="btn"
                    [disabled]="!engine.engine()?.loaded || engine.busy()"
                    (click)="unload()"
                  >
                    Unload
                  </button>
                </div>
              }
            </div>
          </span>
        } @else {
          <span class="wide">{{ ramLabel() }}</span>
        }

        <span class="wide">{{ vramLabel() }}</span>

        @if (speedInfo(); as sp) {
          <span class="popover-host wide" [class.show]="speedOpen()">
            <button type="button" [attr.aria-expanded]="speedOpen()" (click)="toggleSpeed()">
              <b>{{ sp.headline }}</b>
            </button>
            <div class="tip">
              <b>{{ sp.summary }}</b>
              <span
                >Sound features <i>{{ sp.features }}</i></span
              >
              <span
                >Encoder <i>{{ sp.encoder }}</i></span
              >
              <span
                >Decoder <i>{{ sp.decoder }}</i></span
              >
              <span
                >Word timings <i>{{ sp.align }}</i></span
              >
              @if (sp.tokens > 0) {
                <span
                  >Tokens <i>{{ sp.tokens }}</i></span
                >
              }
            </div>
          </span>
        }

        @if (engine.engine()?.loaded) {
          <span class="wide">{{ busyLabel() }}</span>
        }
      }
      <span class="fill"></span>
      @if (ytDlpBadge(); as yt) {
        <span class="popover-host" [class.show]="ytOpen()">
          <button type="button" [attr.aria-expanded]="ytOpen()" (click)="toggleYt()">
            <i class="dot" [style.--c]="yt.dot"></i>{{ yt.label }}
          </button>
          <div class="tip tip-right">
            <b>yt-dlp</b>
            <span>{{ yt.message }}</span>
            <span
              >Source <i>{{ yt.source }}</i></span
            >
            @if (yt.version) {
              <span
                >Version <i>{{ yt.version }}</i></span
              >
            }
            @if (!yt.available) {
              <div class="row tip-actions">
                <a class="btn" routerLink="/settings" (click)="ytOpen.set(false)">Go to Settings</a>
              </div>
            }
          </div>
        </span>
      }
      @if (rightText(); as rt) {
        <span class="status-right wide">{{ rt }}</span>
      }
    </footer>

    <dialog #ttsDlg aria-labelledby="tts-dt" (cancel)="onTtsCancel($event)" (click)="onTtsBackdropClick($event)">
      @if (ttsDialogOpen()) {
        <div class="dbody" cdkTrapFocus>
          <h1 id="tts-dt" style="font-size: 20px">Speech model</h1>

          @if (ttsDialogError()) {
            <div class="card pad alert" role="alert">
              <b class="err">{{ ttsErrorHeadline() }}</b>
              <br />
              <small>{{ ttsErrorHint() }}</small>
            </div>
          }

          @if (activeTtsDownload(); as dl) {
            <div class="card pad" style="display: grid; gap: 8px">
              <b>Downloading {{ ttsModelLabel(dl.key) }}</b>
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
              <small>{{ dl.gotLabel }} of {{ dl.totalLabel }}.</small>
            </div>
          }

          <fieldset [disabled]="ttsDialogBusy() || !!activeTtsDownload()">
            <legend>Model</legend>
            @for (m of ttsModelList(); track m.key) {
              <label class="opt">
                <input type="radio" name="tm" [value]="m.key" [(ngModel)]="ttsModelDraft" />
                <span>
                  <b>{{ m.name }}</b>
                  <small>{{ m.subtitle }}</small>
                </span>
                <small>{{ ttsModelSide(m.key) }}</small>
              </label>
            }
          </fieldset>

          <fieldset [disabled]="ttsDialogBusy() || !!activeTtsDownload()">
            <legend>Run on</legend>
            <label class="opt">
              <input type="radio" name="td" value="cpu" [(ngModel)]="ttsDeviceDraft" />
              <span>
                <b>CPU</b>
                <small>Works on every computer and uses RAM</small>
              </span>
              <small></small>
            </label>
            <label class="opt">
              <input
                type="radio"
                name="td"
                value="cuda"
                [disabled]="!tts.status()?.cudaAvailable"
                [(ngModel)]="ttsDeviceDraft"
              />
              <span>
                <b>GPU</b>
                <small>{{
                  tts.status()?.cudaAvailable
                    ? 'Faster, uses NVIDIA memory'
                    : tts.status()?.hasGpu
                      ? 'NVIDIA GPU detected — install phonomill-cuda (scoop install phonomill-cuda)'
                      : 'No NVIDIA GPU detected'
                }}</small>
              </span>
              <small></small>
            </label>
            @if (tts.status()?.openvinoAvailable) {
              <label class="opt">
                <input type="radio" name="td" value="igpu" [(ngModel)]="ttsDeviceDraft" />
                <span>
                  <b>iGPU (OpenVINO)</b>
                  <small>Uses integrated Intel graphics</small>
                </span>
                <small></small>
              </label>
            }
          </fieldset>

          <label class="row">
            <span class="fill"><b>Unload when idle</b></span>
            <select aria-label="Unload TTS when idle" [(ngModel)]="ttsIdleMode" name="ttsIdleMode">
              <option value="600">After 10 minutes</option>
              <option value="1">Immediately</option>
              <option value="0">Never</option>
              <option value="custom">Custom (minutes)</option>
            </select>
            @if (ttsIdleMode === 'custom') {
              <input
                type="number"
                min="1"
                max="1440"
                [(ngModel)]="ttsIdleMinutes"
                name="ttsIdleMinutes"
                aria-label="Unload TTS after minutes"
                style="width: 84px"
              />
              <span>min</span>
            }
          </label>

          <small>{{ ttsRunningSummary() }}</small>
        </div>

        <div class="dfoot">
          <button
            type="button"
            class="btn"
            [disabled]="!tts.status()?.loaded || ttsDialogBusy()"
            (click)="unloadTts()"
          >
            Unload
          </button>
          <span class="fill"></span>
          <button type="button" class="btn" [disabled]="ttsDialogBusy()" (click)="closeTtsDialog()">
            Cancel
          </button>
          <button type="button" class="btn primary" [disabled]="ttsDialogBusy()" (click)="applyTtsDialog()">
            {{ ttsDialogBusy() ? 'Loading…' : 'Apply & Load' }}
          </button>
        </div>
      }
    </dialog>
  `,
  styles: `
    .status-right {
      color: var(--status-ink);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .status {
      min-height: 36px;
      border-top: 1px solid var(--status-border);
      background: var(--status-bg);
      color: var(--status-ink);
      padding: 0 24px;
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
    }
    .status > button,
    .status .popover-host > button {
      position: relative;
      min-height: 26px;
      border: 1px solid #4c4a47;
      border-radius: 6px;
      background: #605e5b;
      color: #ffffff;
      padding: 2px 10px;
      white-space: nowrap;
      box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.22);
    }
    .status > button:hover,
    .status .popover-host > button:hover {
      background: #6f6d6a;
      border-color: #555350;
    }
    .status > button:active,
    .status .popover-host > button:active {
      transform: translateY(1px);
      background: #52504d;
      box-shadow: inset 0 2px 3px rgb(0 0 0 / 0.35);
    }
    .status > button:focus-visible,
    .status .popover-host > button:focus-visible {
      outline: 2px solid var(--signal);
      outline-offset: 2px;
    }
    .status > span:not(.popover-host):not(.fill) {
      padding: 0 8px;
    }
    .dot {
      display: inline-block;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      margin-right: 8px;
      background: #35363a;
      box-shadow:
        inset 0 1px 2px rgb(0 0 0 / 0.85),
        0 1px 0 rgb(255 255 255 / 0.35);
    }
    .dot[style*='--ok'],
    .dot[style*='--signal'],
    .dot[style*='--tape'] {
      background: radial-gradient(circle at 38% 35%, #ff9b6a 0%, #ff3b00 58%, #c92200 100%);
      box-shadow:
        inset 0 1px 1px rgb(255 255 255 / 0.35),
        0 0 6px rgb(255 59 0 / 0.85);
    }
    .popover-host {
      position: relative;
      display: inline-flex;
      align-items: center;
    }
    .tip {
      position: absolute;
      left: 0;
      bottom: calc(100% + 6px);
      z-index: 5;
      width: max-content;
      max-width: 280px;
      padding: 10px 14px;
      text-align: left;
      white-space: normal;
      line-height: 1.6;
      background: var(--card);
      color: var(--ink);
      border: 1px solid var(--rule);
      border-radius: 10px;
      box-shadow: var(--shadow);
      visibility: hidden;
    }
    .popover-host.show > .tip,
    .popover-host:hover > .tip,
    .popover-host:focus-within > .tip {
      visibility: visible;
    }
    .tip > b {
      display: block;
    }
    .tip span {
      display: flex;
      justify-content: space-between;
      gap: 24px;
    }
    .tip i {
      font-style: normal;
    }
    .tip-actions {
      margin-top: 8px;
      justify-content: flex-end;
    }
    .tip-actions .btn {
      min-height: 30px;
      border: 1px solid var(--rule);
      border-radius: 8px;
      background: var(--card);
      padding: 4px 10px;
    }
    @media (max-width: 860px) {
      .status {
        padding: 0 8px;
        overflow: hidden;
      }
      .status .wide {
        display: none;
      }
    }
    .tip-right {
      left: auto;
      right: 0;
    }
  `,
})
export class StatusBarComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private ttsPollTimer: ReturnType<typeof setInterval> | null = null;
  protected readonly engine = inject(EngineClient);
  protected readonly online = inject(OnlineClientService);
  protected readonly packages = inject(PackageClient);
  protected readonly tts = inject(TtsClientService);
  private readonly speech = inject(SpeechSessionService);
  protected readonly ramOpen = signal(false);
  protected readonly speedOpen = signal(false);
  protected readonly ytOpen = signal(false);

  @ViewChild('ttsDlg') private ttsDlgRef?: ElementRef<HTMLDialogElement>;

  protected readonly ttsDialogOpen = signal(false);
  protected readonly ttsDialogBusy = signal(false);
  protected readonly ttsDialogError = signal<string | null>(null);
  protected ttsModelDraft = 'supertonic-3';
  protected ttsDeviceDraft = 'cpu';
  protected ttsIdleMode = '600';
  protected ttsIdleMinutes = 10;

  protected readonly ttsModelList = computed<TtsModelMeta[]>(() => {
    const models = this.tts.status()?.models;
    return models ? Object.values(models) : [];
  });

  protected readonly ttsDotColor = computed(() => {
    const st = this.tts.status();
    if (this.tts.generating()) return 'var(--signal)';
    if (st?.loaded) return 'var(--ok)';
    return 'var(--graphite)';
  });

  protected readonly ttsShort = computed(() => {
    const st = this.tts.status();
    const key = st?.model || this.ttsModelDraft;
    return st?.models?.[key]?.name || key || 'Idle';
  });

  protected readonly ttsSuffix = computed(() => {
    const st = this.tts.status();
    const dev = (st?.device || this.ttsDeviceDraft || 'cpu').toUpperCase();
    const on = dev === 'CUDA' ? 'GPU' : dev;
    if (!st?.loaded) return `on the ${on}, loads on next use`;
    return `on the ${on}`;
  });

  ngOnInit(): void {
    void this.tts.refresh();
    this.ttsPollTimer = setInterval(() => {
      void this.tts.refresh();
    }, 2000);
  }

  ngOnDestroy(): void {
    if (this.ttsPollTimer) {
      clearInterval(this.ttsPollTimer);
      this.ttsPollTimer = null;
    }
  }

  protected readonly activeTtsDownload = computed(() => {
    const prog = this.packages.progress();
    for (const m of this.ttsModelList()) {
      const p = prog[m.key];
      if (p) {
        const pct = p.total > 0 ? Math.min(100, Math.round((p.got / p.total) * 100)) : 0;
        const unit = p.total >= 1024 ** 3 ? 1024 ** 3 : 1024 ** 2;
        const suffix = p.total >= 1024 ** 3 ? 'GB' : 'MB';
        return {
          key: m.key,
          pct,
          gotLabel: `${(p.got / unit).toFixed(p.total >= 1024 ** 3 ? 2 : 0)}`,
          totalLabel: `${(p.total / unit).toFixed(p.total >= 1024 ** 3 ? 2 : 0)} ${suffix}`,
        };
      }
    }
    return null;
  });

  protected readonly ttsErrorHeadline = computed(() => {
    const err = this.ttsDialogError() ?? '';
    if (/memory|vram|oom|alloc/i.test(err)) {
      return this.ttsDeviceDraft === 'cuda'
        ? 'The GPU ran out of memory'
        : 'Not enough memory to load model';
    }
    if (/not installed|missing.*file|filenotfound/i.test(err)) {
      return 'Model files are not installed';
    }
    return err || 'Could not load speech model';
  });

  protected readonly ttsErrorHint = computed(() => {
    const err = this.ttsDialogError() ?? '';
    if (/memory|vram|oom|alloc/i.test(err)) {
      return this.ttsDeviceDraft === 'cuda'
        ? 'Your choices are still here. Free some VRAM and try again, or switch to CPU.'
        : 'Your choices are still here. Close other apps to free RAM or choose a smaller model.';
    }
    if (/not installed|missing.*file|filenotfound/i.test(err)) {
      return 'Download the model first from Settings → Manage models, or try Apply & Load again.';
    }
    if (/download|network|fetch/i.test(err)) {
      return 'Check your network connection and try again.';
    }
    return 'Your choices are still here. Check your device settings or Manage models and try again.';
  });

  protected ttsModelLabel(key: string): string {
    return this.tts.status()?.models?.[key]?.name || key;
  }

  protected ttsModelSide(key: string): string {
    if (this.packages.progress()[key]) return 'Downloading';
    const entry = this.packages.inventory()?.[key];
    const bytes = entry?.size ?? 0;
    const sizeLabel =
      bytes >= 1024 ** 3
        ? `${(bytes / 1024 ** 3).toFixed(2)} GB`
        : bytes >= 1024 ** 2
          ? `${(bytes / 1024 ** 2).toFixed(0)} MB`
          : '';
    if (entry && entry.size > 0 && entry.have === entry.size) {
      return sizeLabel ? `${sizeLabel}, installed` : 'installed';
    }
    return sizeLabel ? `${sizeLabel} to download` : 'Not installed';
  }

  protected ttsRunningSummary(): string {
    const st = this.tts.status();
    if (!st?.loaded || !st.model) return 'No model is loaded yet.';
    const name = st.models?.[st.model]?.name || st.model;
    const dev = (st.device || 'cpu').toUpperCase();
    const on = dev === 'CUDA' ? 'GPU' : dev;
    const ramMb = st.ram ? Math.round(st.ram / (1024 * 1024)) : 0;
    const ram = ramMb > 0 ? `, ${ramMb} MB of RAM` : '';
    return `Now running: ${name} on the ${on}${ram}.`;
  }

  protected openTtsDialog(): void {
    this.ttsDialogError.set(null);
    const st = this.tts.status();
    if (st?.model) this.ttsModelDraft = st.model;
    if (st?.device) this.ttsDeviceDraft = st.device;
    void this.tts.refresh();
    void this.packages.refresh();
    this.ttsDialogOpen.set(true);
    const dlg = this.ttsDlgRef?.nativeElement;
    if (dlg && !dlg.open) dlg.showModal();
  }

  protected closeTtsDialog(): void {
    const dlg = this.ttsDlgRef?.nativeElement;
    if (dlg?.open) dlg.close();
    this.ttsDialogOpen.set(false);
  }

  protected onTtsCancel(ev: Event): void {
    ev.preventDefault();
    if (!this.ttsDialogBusy()) this.closeTtsDialog();
  }

  protected onTtsBackdropClick(ev: MouseEvent): void {
    if (ev.target === this.ttsDlgRef?.nativeElement && !this.ttsDialogBusy()) {
      this.closeTtsDialog();
    }
  }

  protected async applyTtsDialog(): Promise<void> {
    this.ttsDialogBusy.set(true);
    this.ttsDialogError.set(null);
    const idleSec =
      this.ttsIdleMode === 'custom'
        ? Math.max(1, Math.min(1440, Math.round(Number(this.ttsIdleMinutes) || 10))) * 60
        : Number(this.ttsIdleMode) || 0;
    try {
      const info = this.packages.inventory()?.[this.ttsModelDraft];
      if (info && info.size > 0 && info.have < info.size) {
        const ok = await this.packages.download(this.ttsModelDraft);
        if (!ok) {
          this.ttsDialogError.set(this.packages.error() || 'Could not download speech model.');
          return;
        }
      }
      await firstValueFrom(
        this.http.put(
          '/api/settings',
          {
            ttsModel: this.ttsModelDraft,
            ttsDevice: this.ttsDeviceDraft,
            ttsIdleSeconds: idleSec,
          },
          { headers: new HttpHeaders({ 'x-phonomill': '1' }) }
        )
      );
      await this.tts.load(this.ttsModelDraft, this.ttsDeviceDraft);
      this.closeTtsDialog();
    } catch (err: unknown) {
      this.ttsDialogError.set(this.formatTtsError(err));
    } finally {
      this.ttsDialogBusy.set(false);
    }
  }

  private formatTtsError(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      const body = err.error;
      if (typeof body === 'string' && body.trim()) return body;
      if (body && typeof body === 'object') {
        const msg =
          (body as { detail?: unknown; error?: { message?: unknown } }).detail ??
          (body as { error?: { message?: unknown } }).error?.message;
        if (typeof msg === 'string' && msg.trim()) return msg;
      }
      return err.message || `Request failed (${err.status})`;
    }
    return err instanceof Error ? err.message : String(err);
  }

  protected async unloadTts(): Promise<void> {
    this.ttsDialogBusy.set(true);
    this.ttsDialogError.set(null);
    try {
      await this.tts.unload();
      this.closeTtsDialog();
    } catch (err: unknown) {
      this.ttsDialogError.set(this.formatTtsError(err));
    } finally {
      this.ttsDialogBusy.set(false);
    }
  }

  protected readonly ytDlpBadge = computed(() => {
    const st = this.online.status()?.ytDlp;
    if (!st || !st.hasStatusToReport) return null;
    const dot = st.available ? 'var(--ok)' : 'var(--signal)';
    const label = st.available ? 'yt-dlp' : 'yt-dlp missing';
    return {
      dot,
      label,
      available: st.available,
      message: st.message || (st.available ? 'Ready' : 'Not found'),
      source: st.source,
      version: st.version,
    };
  });

  protected readonly hasGpu = computed(() => Boolean(this.engine.usage()?.gpu));

  protected readonly anyModelInstalled = computed(() => {
    const inv = this.packages.inventory();
    const keys = Object.keys(inv);
    if (keys.length === 0) return true; // inventory still loading
    return ['q4', 'large-q4'].some((k) => inv[k] && inv[k].size > 0 && inv[k].have >= inv[k].size);
  });

  protected readonly downloadingLabel = computed(() => {
    if (this.anyModelInstalled()) return null;
    const entries = Object.entries(this.packages.progress()).filter(([, v]) => v != null);
    if (!entries.length) return null;
    const [key, prog] = entries[0];
    const pct = prog && prog.total ? Math.round((prog.got / prog.total) * 100) : 0;
    const name = key === 'q4' ? 'Nano' : key === 'large-q4' ? '2B' : key;
    return `Downloading ${name}, ${pct}%`;
  });

  protected readonly rightText = computed(() => {
    const entries = Object.entries(this.packages.progress()).filter(([, v]) => v != null);
    if (entries.length > 0 && this.anyModelInstalled()) {
      const [key, prog] = entries[0];
      const pct = prog && prog.total ? Math.round((prog.got / prog.total) * 100) : 0;
      const name = key === 'q4' ? 'Nano' : key === 'large-q4' ? '2B' : key;
      return `Downloading ${name}, ${pct}%`;
    }
    return this.engine.rightNotice();
  });

  protected readonly dotColor = computed(() => {
    const st = this.engine.engine();
    if (st?.loading || st?.unloading) return 'var(--tape)';
    if (st?.loaded) return 'var(--ok)';
    return 'var(--graphite)';
  });

  protected readonly modelShort = computed(() => {
    const st = this.engine.engine();
    const key = st?.loaded?.model ?? st?.selected?.model;
    if (key === 'q4') return 'Nano';
    if (key === 'large-q4') return 'Cohere Transcribe 2B';
    return key ?? 'Nano';
  });

  protected readonly modelSuffix = computed(() => {
    const st = this.engine.engine();
    if (!st) return 'on the CPU, loads on next use';
    if (st.unloading) return 'unloading…';
    if (st.loading) return 'loading…';
    if (st.loaded) {
      const dev = (st.loaded.device ?? 'cpu').toUpperCase() === 'CUDA' ? 'GPU' : 'CPU';
      return `on the ${dev}`;
    }
    const selGpu = Boolean(st.selected?.gpu ?? st.selected?.device === 'cuda');
    return `on the ${selGpu ? 'GPU' : 'CPU'}, loads on next use`;
  });

  protected readonly serverRam = computed(() => this.fmtBytes(this.engine.usage()?.rss));
  protected readonly workerRam = computed(() => this.fmtBytes(this.engine.engine()?.rss));
  protected readonly gpuTotalRam = computed(() => this.fmtBytes(this.engine.usage()?.gpuBytes));

  protected readonly ramLabel = computed(() => {
    const st = this.engine.engine();
    if (!st?.loaded) return 'RAM 0 MB';
    const worker = st.rss ?? 0;
    return worker > 0 ? `RAM ${this.fmtBytes(worker)}` : 'RAM 0 MB';
  });

  protected readonly vramLabel = computed(() => {
    const st = this.engine.engine();
    if (!st?.loaded) return 'VRAM 0 MB';
    const v = st.vram;
    return v != null ? `VRAM ${this.fmtBytes(v)}` : 'VRAM 0 MB';
  });

  protected readonly speedInfo = computed(() => {
    const t = this.engine.lastTiming();
    if (!t || (t.wallSec <= 0 && !t.liveUpdateSec)) return null;
    if (t.liveUpdateSec && !this.speech.recording()) return null;
    const headline = t.liveUpdateSec
      ? `${t.liveUpdateSec.toFixed(1)} s per update`
      : `${Math.max(0.1, t.audioSec / t.wallSec).toFixed(t.audioSec / t.wallSec >= 10 ? 0 : 1)}× real time`;
    const durLabel =
      t.audioSec >= 60 ? `${(t.audioSec / 60).toFixed(1)} min` : `${t.audioSec.toFixed(0)} s`;
    const summary = `${durLabel} in ${t.wallSec.toFixed(t.wallSec >= 10 ? 0 : 1)} s`;
    return {
      headline,
      summary,
      features: `${(t.featuresMs / 1000).toFixed(1)} s`,
      encoder: `${(t.encoderMs / 1000).toFixed(1)} s`,
      decoder: `${(t.decoderMs / 1000).toFixed(1)} s`,
      align: `${(t.alignMs / 1000).toFixed(1)} s`,
      tokens: t.tokens,
    };
  });

  protected readonly busyLabel = computed(() => {
    const b = this.engine.usage()?.modelBusy;
    const dev =
      (this.engine.engine()?.loaded?.device ?? 'cpu').toUpperCase() === 'CUDA' ? 'GPU' : 'CPU';
    return b != null ? `${dev} ${Math.round(b * 100)}%` : `${dev} 0%`;
  });

  protected toggleRam(): void {
    this.speedOpen.set(false);
    this.ytOpen.set(false);
    this.ramOpen.update((v) => !v);
  }

  protected toggleSpeed(): void {
    this.ramOpen.set(false);
    this.ytOpen.set(false);
    this.speedOpen.update((v) => !v);
  }

  protected toggleYt(): void {
    this.ramOpen.set(false);
    this.speedOpen.set(false);
    this.ytOpen.update((v) => !v);
  }

  protected openModel(): void {
    this.ramOpen.set(false);
    this.engine.openModelDialog();
  }

  protected async unload(): Promise<void> {
    await this.engine.unload();
    this.ramOpen.set(false);
  }

  private fmtBytes(bytes: number | null | undefined): string {
    if (bytes == null || bytes < 0) return '—';
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
    return `${Math.round(bytes / 1e6)} MB`;
  }
}
