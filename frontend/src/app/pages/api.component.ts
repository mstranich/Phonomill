import { A11yModule } from '@angular/cdk/a11y';
import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import {
  Component,
  ElementRef,
  OnInit,
  ViewChild,
  computed,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { EngineClient } from '../services/engine-client.service';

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

type BusyAction = 'api' | 'lan' | 'internet' | 'port' | null;

@Component({
  selector: 'app-api',
  standalone: true,
  imports: [FormsModule, A11yModule],
  template: `
    <div class="page">
      <h1>API &amp; WebUI service</h1>

      <span class="sr-only" aria-live="polite">{{ announcement() }}</span>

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
            <small class="meta" aria-live="polite">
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
          <div class="pad tray-note">
            <small>
              Closing the Desktop window lets you minimize to the system tray to keep this service
              running.
            </small>
          </div>

          <div class="field">
            <div>
              <b>WebUI</b>
              <small>Open Earforge in a browser on this computer.</small>
            </div>
            <div class="copy-row">
              <code>{{ webuiUrl() }}</code>
              <a class="btn" [href]="webuiUrl()" target="_blank" rel="noopener">Open</a>
              <button type="button" class="btn" (click)="copyText(webuiUrl(), 'webui')">
                {{ copied() === 'webui' ? 'Copied' : 'Copy' }}
              </button>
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
            <small id="port-help">
              Fixed port for API &amp; WebUI (1024–65535). Rebinds in place without unloading the
              model.
            </small>
            @if (portError()) {
              <small id="port-err" class="err block" role="alert">{{ portError() }}</small>
            } @else if (savedNotice()) {
              <small class="good block" aria-live="polite">{{ savedNotice() }}</small>
            }
          </div>
          <form class="port-row" (ngSubmit)="applyPort()">
            <input
              type="number"
              aria-label="Port"
              [(ngModel)]="draftPort"
              min="1024"
              max="65535"
              name="port"
              [attr.aria-invalid]="!!portError()"
              [attr.aria-describedby]="portError() ? 'port-help port-err' : 'port-help'"
              [disabled]="busy() || loading()"
            />
            <button
              type="submit"
              class="btn"
              [disabled]="busy() || loading() || !portDirty() || !!portError()"
            >
              {{ busyAction() === 'port' ? 'Applying…' : 'Apply' }}
            </button>
          </form>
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
            @if (status()?.internetEnabled) {
              <small class="err block" role="status">
                External Internet connections are currently accepted.
              </small>
            }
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

      <dialog
        #internetDlg
        aria-labelledby="internet-dlg-title"
        (cancel)="cancelInternetDialog($event)"
        (click)="onInternetBackdrop($event)"
      >
        @if (internetConfirmOpen()) {
          <div class="dbody" cdkTrapFocus>
            <h2 id="internet-dlg-title">Allow Internet access?</h2>
            <small>
              This removes the local-network IP filter so connections from outside your LAN are
              accepted. Only enable this behind a firewall, VPN, or reverse proxy.
            </small>
            <div class="dfoot">
              <button type="button" class="btn" (click)="closeInternetDialog()">Cancel</button>
              <button type="button" class="btn primary" (click)="confirmInternetAccess()">
                Allow Internet access
              </button>
            </div>
          </div>
        }
      </dialog>
    </div>
  `,
  styles: `
    .meta {
      font-variant-numeric: tabular-nums;
    }
    .block {
      display: block;
      margin-top: 4px;
    }
    .tray-note {
      border-top: 1px solid var(--rule, #d9dce1);
    }
    .switch {
      position: relative;
      width: 42px;
      height: 24px;
      border-radius: 999px;
      border: 1px solid var(--graphite, #5f6670);
      background: var(--paper, #f1f2f4);
      padding: 0;
      cursor: pointer;
      flex-shrink: 0;
    }
    .switch:focus-visible {
      outline: 2px solid var(--tape, #2b59c3);
      outline-offset: 2px;
    }
    .switch:disabled {
      opacity: 0.45;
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
      border: 1px solid var(--graphite, #5f6670);
    }
    .switch.on .knob {
      border-color: transparent;
      transform: translateX(18px);
    }
    @media (prefers-reduced-motion: no-preference) {
      .switch {
        transition: background 0.15s ease, border-color 0.15s ease;
      }
      .switch .knob {
        transition: transform 0.15s ease;
      }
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
    .example {
      border-top: 1px solid var(--rule, #d9dce1);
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
    dialog {
      border: 1px solid var(--rule, #d9dce1);
      border-radius: 12px;
      padding: 0;
      width: min(440px, calc(100vw - 32px));
      background: var(--card, #ffffff);
      color: var(--ink, #202326);
    }
    dialog::backdrop {
      background: rgba(15, 23, 42, 0.35);
    }
    .dbody {
      display: grid;
      gap: 14px;
      padding: 20px;
    }
    .dfoot {
      display: flex;
      gap: 8px;
      justify-content: flex-end;
      margin-top: 4px;
    }
    .btn.primary {
      background: var(--tape, #2b59c3);
      border-color: var(--tape, #2b59c3);
      color: var(--on-tape, #ffffff);
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }
  `,
})
export class ApiComponent implements OnInit {
  @ViewChild('internetDlg') private readonly internetDlg?: ElementRef<HTMLDialogElement>;

  private readonly http = inject(HttpClient);
  private readonly engine = inject(EngineClient);
  private readonly headers = new HttpHeaders({ 'X-Earforge': '1' });

  protected readonly status = signal<ServiceStatus | null>(null);
  protected readonly loading = signal(true);
  protected readonly busyAction = signal<BusyAction>(null);
  protected readonly busy = computed(() => this.busyAction() !== null);
  protected readonly error = signal<string | null>(null);
  protected readonly savedNotice = signal<string | null>(null);
  protected readonly announcement = signal('');
  protected readonly copied = signal<'webui' | 'url' | 'lan' | 'curl' | null>(null);
  protected readonly internetConfirmOpen = signal(false);
  protected draftPort = 8232;

  protected readonly webuiUrl = computed(() => this.status()?.url ?? 'http://127.0.0.1:8232');
  protected readonly baseUrl = computed(() => `${this.webuiUrl()}/v1`);

  protected readonly activeModelKey = computed(
    () => this.engine.engine()?.loaded?.model ?? this.engine.engine()?.selected?.model ?? 'q4',
  );

  protected readonly curlExample = computed(
    () =>
      `curl -X POST ${this.baseUrl()}/audio/transcriptions \\\n  -F "file=@sample.wav" \\\n  -F "model=${this.activeModelKey()}"`,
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
    await this.update('api', { apiEnabled: !(this.status()?.apiEnabled ?? false) });
  }

  protected async toggleLan(): Promise<void> {
    const next = !(this.status()?.lanEnabled ?? false);
    await this.update('lan', { lanEnabled: next, ...(next ? {} : { internetEnabled: false }) });
  }

  protected async toggleInternet(): Promise<void> {
    const next = !(this.status()?.internetEnabled ?? false);
    if (next) {
      this.internetConfirmOpen.set(true);
      const dlg = this.internetDlg?.nativeElement;
      if (dlg && !dlg.open) dlg.showModal();
      return;
    }
    await this.update('internet', { internetEnabled: false });
  }

  protected async confirmInternetAccess(): Promise<void> {
    this.closeInternetDialog();
    await this.update('internet', { internetEnabled: true });
  }

  protected closeInternetDialog(): void {
    this.internetConfirmOpen.set(false);
    const dlg = this.internetDlg?.nativeElement;
    if (dlg?.open) dlg.close();
  }

  protected cancelInternetDialog(event: Event): void {
    event.preventDefault();
    this.closeInternetDialog();
  }

  protected onInternetBackdrop(event: MouseEvent): void {
    if (event.target === this.internetDlg?.nativeElement) {
      this.closeInternetDialog();
    }
  }

  protected async applyPort(): Promise<void> {
    if (this.portError() || !this.portDirty() || this.busy()) return;
    const port = Math.round(Number(this.draftPort));
    const ok = await this.update('port', { port });
    if (ok) this.flashSaved(`Applied port ${port}.`);
  }

  protected async copyText(text: string, which: 'webui' | 'url' | 'lan' | 'curl'): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.copied.set(which);
      this.announcement.set('Copied to clipboard.');
      setTimeout(() => {
        if (this.copied() === which) this.copied.set(null);
      }, 1800);
    } catch {
      this.error.set('Could not copy to clipboard. Copy the text manually.');
    }
  }

  private async update(
    action: Exclude<BusyAction, null>,
    patch: Partial<Pick<ServiceStatus, 'apiEnabled' | 'port' | 'lanEnabled' | 'internetEnabled'>>,
  ): Promise<boolean> {
    this.busyAction.set(action);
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
      this.busyAction.set(null);
    }
  }

  private flashSaved(msg: string): void {
    this.savedNotice.set(msg);
    this.announcement.set(msg);
    setTimeout(() => {
      if (this.savedNotice() === msg) this.savedNotice.set(null);
    }, 2000);
  }

  private formatError(err: unknown, fallback: string): string {
    if (err instanceof HttpErrorResponse) {
      const detail = typeof err.error?.detail === 'string' ? err.error.detail : '';
      if (detail) return `${fallback} ${detail}`;
      if (err.status === 0) {
        return `${fallback} Check that Earforge is still running and try again.`;
      }
      if (err.status === 409) {
        return `${fallback} That port is already in use. Choose another port and click Apply.`;
      }
      if (err.status === 422) {
        return `${fallback} Check the port number (1024–65535) and try again.`;
      }
    }
    return fallback;
  }
}
