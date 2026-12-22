import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';

export interface ServiceStatus {
  running: boolean;
  host: string;
  port: number;
  activePort: number | null;
  url: string;
  lanIp: string | null;
  lanUrl: string | null;
  apiEnabled: boolean;
  lanEnabled: boolean;
  internetEnabled: boolean;
  error: string | null;
}

@Component({
  selector: 'app-api',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="page">
      <h1>API &amp; WebUI service</h1>

      @if (error()) {
        <section class="card pad alert row" role="alert">
          <span class="err fill">{{ error() }}</span>
          <button type="button" class="btn" (click)="refresh()">Retry</button>
          <button type="button" class="btn" (click)="error.set(null)">Dismiss</button>
        </section>
      }

      <section class="card">
        <div class="pad"><h2>Whisper-compatible API &amp; WebUI</h2></div>

        <div class="field">
          <div>
            <b>Enable API &amp; WebUI service</b>
            <small class="meta">
              @if (loading()) {
                Checking status…
              } @else if (status(); as st) {
                @if (st.running) {
                  <span class="good">Running</span> on port {{ st.activePort }} · Shares the same
                  loaded model with Desktop.
                } @else {
                  Stopped. Enable to let other apps or browsers transcribe audio on port
                  {{ st.port }}.
                }
              } @else {
                Service status unavailable.
              }
            </small>
          </div>
          <button
            type="button"
            role="switch"
            class="switch"
            [class.on]="status()?.apiEnabled"
            [attr.aria-checked]="status()?.apiEnabled ?? false"
            aria-label="Enable API and WebUI service"
            [disabled]="busy() || loading()"
            (click)="toggleApi()"
          >
            <span class="knob"></span>
          </button>
        </div>

        @if (status()?.running) {
          <div class="field">
            <div>
              <small>
                Closing the Desktop window will also stop this service until the system tray is
                available.
              </small>
            </div>
          </div>

          <div class="field">
            <div>
              <b>Local address</b>
              <small>For apps running on this computer.</small>
            </div>
            <div class="copy-row">
              <code>{{ baseUrl() }}</code>
              <button type="button" class="btn" (click)="copyText(baseUrl(), 'url')">
                {{ copied() === 'url' ? 'Copied' : 'Copy' }}
              </button>
            </div>
          </div>

          @if (status()?.lanEnabled && status()?.lanUrl; as lan) {
            <div class="field">
              <div>
                <b>LAN address</b>
                <small>For other computers on your local network (API &amp; WebUI).</small>
              </div>
              <div class="copy-row">
                <code>{{ lan }}/v1</code>
                <button type="button" class="btn" (click)="copyText(lan + '/v1', 'lan')">
                  {{ copied() === 'lan' ? 'Copied' : 'Copy' }}
                </button>
              </div>
            </div>
          }

          <div class="pad example">
            <div class="example-head">
              <b>Example (curl)</b>
              <button type="button" class="btn" (click)="copyText(curlExample(), 'curl')">
                {{ copied() === 'curl' ? 'Copied' : 'Copy' }}
              </button>
            </div>
            <pre><code>{{ curlExample() }}</code></pre>
          </div>
        }
      </section>

      <section class="card">
        <div class="pad"><h2>Network &amp; port</h2></div>

        <div class="field">
          <div>
            <b>Port</b>
            <small>
              Fixed port for API &amp; WebUI (1024–65535). Rebinds in place without unloading the
              model.
              @if (portError()) {
                <span class="err">{{ portError() }}</span>
              } @else if (savedNotice()) {
                <span class="good">{{ savedNotice() }}</span>
              }
            </small>
          </div>
          <div class="port-row">
            <input
              type="number"
              aria-label="Port"
              [(ngModel)]="draftPort"
              min="1024"
              max="65535"
              name="port"
              [disabled]="busy() || loading()"
            />
            <button
              type="button"
              class="btn"
              [disabled]="busy() || loading() || !portDirty() || !!portError()"
              (click)="applyPort()"
            >
              {{ busy() ? 'Applying…' : 'Apply' }}
            </button>
          </div>
        </div>

        <div class="field">
          <div>
            <b>Allow LAN access</b>
            <small>
              Accepts API and WebUI connections from other devices on your local network.
            </small>
          </div>
          <button
            type="button"
            role="switch"
            class="switch"
            [class.on]="status()?.lanEnabled"
            [attr.aria-checked]="status()?.lanEnabled ?? false"
            aria-label="Allow LAN access"
            [disabled]="busy() || loading()"
            (click)="toggleLan()"
          >
            <span class="knob"></span>
          </button>
        </div>

        <div class="field">
          <div>
            <b>Allow Internet access</b>
            <small>
              @if (status()?.lanEnabled) {
                Removes the local-network IP filter. Only enable behind a firewall, VPN, or
                reverse proxy.
              } @else {
                Enable LAN access first to allow external Internet connections.
              }
            </small>
          </div>
          <button
            type="button"
            role="switch"
            class="switch"
            [class.on]="status()?.internetEnabled"
            [attr.aria-checked]="status()?.internetEnabled ?? false"
            aria-label="Allow Internet access"
            [disabled]="busy() || loading() || !status()?.lanEnabled"
            (click)="toggleInternet()"
          >
            <span class="knob"></span>
          </button>
        </div>
      </section>
    </div>
  `,
  styles: `
    .meta {
      font-variant-numeric: tabular-nums;
    }
    .switch {
      position: relative;
      width: 44px;
      height: 24px;
      border-radius: 999px;
      border: 1px solid var(--rule, #d9dce1);
      background: var(--paper, #f1f2f4);
      padding: 0;
      cursor: pointer;
      flex-shrink: 0;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .switch:focus-visible {
      outline: 2px solid var(--tape, #2b59c3);
      outline-offset: 2px;
    }
    .switch:disabled {
      opacity: 0.55;
      cursor: default;
    }
    .switch.on {
      background: var(--tape, #2b59c3);
      border-color: var(--tape, #2b59c3);
    }
    .switch .knob {
      position: absolute;
      top: 2px;
      left: 2px;
      width: 18px;
      height: 18px;
      border-radius: 50%;
      background: var(--card, #ffffff);
      transition: transform 0.15s ease;
    }
    .switch.on .knob {
      transform: translateX(20px);
    }
    .port-row,
    .copy-row {
      display: flex;
      gap: 10px;
      align-items: center;
    }
    .port-row input {
      width: 96px;
      font-variant-numeric: tabular-nums;
    }
    .example-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
    }
    .example pre {
      margin: 10px 0 0;
      padding: 12px;
      border-radius: 8px;
      border: 1px solid var(--rule, #d9dce1);
      background: var(--paper, #f1f2f4);
      overflow-x: auto;
      font-size: 13px;
    }
  `,
})
export class ApiComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly headers = new HttpHeaders({ 'X-Earforge': '1' });

  protected readonly status = signal<ServiceStatus | null>(null);
  protected readonly loading = signal(true);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly savedNotice = signal<string | null>(null);
  protected readonly copied = signal<'url' | 'lan' | 'curl' | null>(null);
  protected draftPort = 8232;

  protected readonly baseUrl = computed(
    () => `${this.status()?.url ?? 'http://127.0.0.1:8232'}/v1`,
  );

  protected readonly curlExample = computed(
    () =>
      `curl -X POST ${this.baseUrl()}/audio/transcriptions \\\n  -F "file=@sample.wav" \\\n  -F "model=q4"`,
  );

  async ngOnInit(): Promise<void> {
    await this.refresh();
  }

  protected portDirty(): boolean {
    const current = this.status()?.port;
    return current != null && Math.round(Number(this.draftPort)) !== current;
  }

  protected portError(): string | null {
    const port = Math.round(Number(this.draftPort));
    if (!Number.isFinite(port) || port < 1024 || port > 65535) {
      return 'Port must be between 1024 and 65535.';
    }
    return null;
  }

  protected async refresh(): Promise<void> {
    this.error.set(null);
    try {
      const st = await firstValueFrom(this.http.get<ServiceStatus>('/api/service'));
      this.status.set(st);
      this.draftPort = st.port;
    } catch (err) {
      this.error.set(this.formatError(err, 'Could not load service status.'));
    } finally {
      this.loading.set(false);
    }
  }

  protected async toggleApi(): Promise<void> {
    await this.update({ apiEnabled: !(this.status()?.apiEnabled ?? false) });
  }

  protected async toggleLan(): Promise<void> {
    const next = !(this.status()?.lanEnabled ?? false);
    await this.update({ lanEnabled: next, ...(next ? {} : { internetEnabled: false }) });
  }

  protected async toggleInternet(): Promise<void> {
    const next = !(this.status()?.internetEnabled ?? false);
    if (
      next &&
      typeof window !== 'undefined' &&
      !window.confirm(
        'Allow connections from outside your local network? Only enable this behind a firewall, VPN, or reverse proxy.',
      )
    ) {
      return;
    }
    await this.update({ internetEnabled: next });
  }

  protected async applyPort(): Promise<void> {
    if (this.portError()) return;
    const port = Math.round(Number(this.draftPort));
    const ok = await this.update({ port });
    if (ok) this.flashSaved('Applied.');
  }

  protected async copyText(text: string, which: 'url' | 'lan' | 'curl'): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.copied.set(which);
      setTimeout(() => {
        if (this.copied() === which) this.copied.set(null);
      }, 1800);
    } catch {
      this.error.set('Could not copy to clipboard.');
    }
  }

  private async update(
    patch: Partial<Pick<ServiceStatus, 'apiEnabled' | 'port' | 'lanEnabled' | 'internetEnabled'>>,
  ): Promise<boolean> {
    this.busy.set(true);
    this.error.set(null);
    try {
      const st = await firstValueFrom(
        this.http.put<ServiceStatus>('/api/service', patch, { headers: this.headers }),
      );
      this.status.set(st);
      this.draftPort = st.port;
      return true;
    } catch (err) {
      this.error.set(this.formatError(err, 'Could not update service settings.'));
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  private flashSaved(msg: string): void {
    this.savedNotice.set(msg);
    setTimeout(() => {
      if (this.savedNotice() === msg) this.savedNotice.set(null);
    }, 2000);
  }

  private formatError(err: unknown, fallback: string): string {
    if (err instanceof HttpErrorResponse) {
      const detail = typeof err.error?.detail === 'string' ? err.error.detail : err.message;
      return detail ? `${fallback} (${detail})` : fallback;
    }
    return fallback;
  }
}
