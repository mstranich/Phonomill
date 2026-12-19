import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { EngineClient } from '../services/engine-client.service';
import { PackageClient } from '../services/package-client.service';

@Component({
  selector: 'app-status-bar',
  standalone: true,
  imports: [RouterLink],
  template: `
    <footer class="status" aria-label="Status">
      @if (engine.offline()) {
        <span class="err"
          ><i class="dot" style="--c: var(--signal)"></i>Connection to the server lost</span
        >
      } @else if (downloadingLabel(); as dl) {
        <span><i class="dot" style="--c: var(--tape)"></i>{{ dl }}</span>
      } @else {
        <a class="status-link" routerLink="/settings">
          <i class="dot" [style.--c]="dotColor()"></i>
          <b>{{ modelShort() }}</b>
          <span class="quiet">{{ modelSuffix() }}</span>
        </a>
        <span class="popover-host wide" [class.show]="popoverOpen()">
          <button type="button" [attr.aria-expanded]="popoverOpen()" (click)="togglePopover()">
            {{ ramLabel() }}
          </button>
          <div class="tip">
            <div>
              <span
                ><b>Worker</b><i>{{ workerLabel() }}</i></span
              >
            </div>
            <div>
              <span
                ><b>Active jobs</b><i>{{ engine.engine()?.jobs ?? 0 }}</i></span
              >
            </div>
            <div>
              <span
                ><b>Server RAM</b><i>{{ serverRam() }}</i></span
              >
            </div>
            <div>
              <span
                ><b>Worker RAM</b><i>{{ workerRam() }}</i></span
              >
            </div>
            @if (hasGpu()) {
              <div>
                <span
                  ><b>VRAM</b><i>{{ vramLabel() }}</i></span
                >
              </div>
            }
            <div class="row tip-actions">
              <button
                type="button"
                class="btn"
                [disabled]="!engine.engine()?.loaded || engine.busy()"
                (click)="unload()"
              >
                Unload
              </button>
            </div>
          </div>
        </span>
        @if (hasGpu()) {
          <span class="wide">{{ vramLabel() }}</span>
        }
        <span class="wide">{{ busyLabel() }}</span>
      }
      <span class="fill"></span>
    </footer>
  `,
  styles: `
    .status {
      min-height: 36px;
      border-top: 1px solid var(--rule);
      background: var(--card);
      padding: 0 24px;
      display: flex;
      align-items: center;
      gap: 4px;
      font-size: 13px;
    }
    .status-link,
    .status button {
      position: relative;
      min-height: 34px;
      border: 0;
      background: none;
      padding: 4px 8px;
      white-space: nowrap;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      color: var(--ink);
      text-decoration: none;
    }
    .status-link:hover,
    .status button:hover {
      background: var(--tape-soft);
    }
    .status > span {
      padding: 0 8px;
    }
    .dot {
      display: inline-block;
      width: 9px;
      height: 9px;
      border-radius: 50%;
      margin-right: 4px;
      background: var(--c, var(--graphite));
    }
    .tip {
      position: absolute;
      left: 0;
      bottom: calc(100% + 6px);
      z-index: 5;
      width: max-content;
      min-width: 240px;
      max-width: 300px;
      padding: 12px 14px;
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
    .popover-host {
      position: relative;
      display: inline-flex;
      align-items: center;
    }
    .popover-host.show > .tip {
      visibility: visible;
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
      margin-top: 10px;
      justify-content: flex-end;
    }
    @media (max-width: 860px) {
      .status {
        padding: 0 8px;
      }
      .status .wide {
        display: none;
      }
    }
  `,
})
export class StatusBarComponent {
  protected readonly engine = inject(EngineClient);
  protected readonly packages = inject(PackageClient);
  protected readonly popoverOpen = signal(false);

  protected readonly hasGpu = computed(() => Boolean(this.engine.usage()?.gpu));

  protected readonly downloadingLabel = computed(() => {
    const entries = Object.entries(this.packages.progress()).filter(([, v]) => v != null);
    if (!entries.length) return null;
    const [key, prog] = entries[0];
    const pct = prog && prog.total ? Math.round((prog.got / prog.total) * 100) : 0;
    return `Downloading ${key}, ${pct}%`;
  });

  protected readonly dotColor = computed(() => {
    const st = this.engine.engine();
    if (st?.loading || st?.unloading) return 'var(--tape)';
    if (st?.loaded) return 'var(--ok)';
    return 'var(--graphite)';
  });

  protected readonly modelShort = computed(() => {
    const st = this.engine.engine();
    if (st?.loaded?.model) return st.loaded.model;
    return st?.selected?.model ?? 'Nano';
  });

  protected readonly modelSuffix = computed(() => {
    const st = this.engine.engine();
    if (!st) return 'checking…';
    if (st.unloading) return 'unloading…';
    if (st.loading) return 'loading…';
    if (st.loaded) return `on the ${(st.loaded.device ?? 'cpu').toUpperCase()}`;
    return 'loads on next use';
  });

  protected readonly workerLabel = computed(() => {
    const st = this.engine.engine();
    if (!st?.pid) return 'Stopped';
    return st.loaded ? `Running (PID ${st.pid})` : `Starting (PID ${st.pid})`;
  });

  protected readonly serverRam = computed(() => this.fmtBytes(this.engine.usage()?.rss));
  protected readonly workerRam = computed(() => this.fmtBytes(this.engine.engine()?.rss));

  protected readonly ramLabel = computed(() => {
    const total = (this.engine.usage()?.rss ?? 0) + (this.engine.engine()?.rss ?? 0);
    return total > 0 ? `RAM ${this.fmtBytes(total)}` : 'RAM 0 MB';
  });

  protected readonly vramLabel = computed(() => {
    const v = this.engine.engine()?.vram;
    return v != null ? `VRAM ${this.fmtBytes(v)}` : 'VRAM 0 MB';
  });

  protected readonly busyLabel = computed(() => {
    const b = this.engine.usage()?.modelBusy;
    return b != null ? `Activity ${Math.round(b * 100)}%` : 'Activity —';
  });

  protected togglePopover(): void {
    this.popoverOpen.update((v) => !v);
  }

  protected async unload(): Promise<void> {
    await this.engine.unload();
    this.popoverOpen.set(false);
  }

  private fmtBytes(bytes: number | null | undefined): string {
    if (bytes == null || bytes < 0) return '—';
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
    return `${(bytes / 1e6).toFixed(0)} MB`;
  }
}
