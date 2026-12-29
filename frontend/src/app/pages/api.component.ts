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
import { TtsClientService } from '../services/tts-client.service';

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
          @if (engine.capabilities().canToggleApi) {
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
          } @else {
            <span class="good">{{ status()?.running ? 'Running' : 'Stopped' }}</span>
          }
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
              <small>Open Phonomill in a browser on this computer.</small>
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

      @if (engine.capabilities().canManageService) {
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
      }

      <section class="card" style="margin-top: 16px">
        <div class="pad row" style="justify-content: space-between; align-items: center">
          <div>
            <h2>Registered Voices (Audio8)</h2>
            <small class="meta">
              Save cloned voices by name so API clients and Text-To-Speech Generator can reuse them.
            </small>
          </div>
          @if (engine.capabilities().canControlEngine) {
            <button type="button" class="btn primary" (click)="openCloneDialog()">
              + Register voice…
            </button>
          }
        </div>

        @if (clonedVoices().length === 0) {
          <div class="field">
            <small class="meta">No cloned voices registered yet.</small>
          </div>
        } @else {
          @for (v of clonedVoices(); track v.id) {
            <div class="field">
              <div>
                <b>{{ v.name }}</b>
                <small class="meta">API voice_id: <code>{{ v.id }}</code></small>
              </div>
              @if (engine.capabilities().canControlEngine) {
                <button
                  type="button"
                  class="btn"
                  [disabled]="cloneBusy()"
                  (click)="deleteClonedVoice(v.id)"
                >
                  Remove
                </button>
              }
            </div>
          }
        }
      </section>

      <dialog
        #cloneDlg
        aria-labelledby="clone-dlg-title"
        (cancel)="onCloneCancel($event)"
        (click)="onCloneBackdrop($event)"
      >
        @if (cloneOpen()) {
          <div class="dbody" cdkTrapFocus>
            <h2 id="clone-dlg-title">Register voice (Audio8)</h2>
            <small>
              Reference audio must be 0.5–30 s (recommended 3–15 s). Raw audio is discarded after
              encoding.
            </small>

            <div class="stack">
              <b>Reference audio (.wav)</b>
              <div class="row" style="gap: 10px">
                <label class="btn">
                  Choose file…
                  <input type="file" accept="audio/wav,.wav" hidden (change)="onCloneFileSelected($event)" />
                </label>
                @if (cloneFileName()) {
                  <small class="meta">{{ cloneFileName() }} ({{ cloneDuration().toFixed(2) }} s)</small>
                } @else {
                  <small class="meta">No file chosen</small>
                }
              </div>
            </div>

            @if (clonePreviewUrl()) {
              <audio controls [src]="clonePreviewUrl()" style="width: 100%; height: 36px"></audio>
            }

            @if (cloneDuration() > 30) {
              <div class="pad" style="background: var(--tape-soft); border-radius: 8px">
                <small>
                  Reference clips are limited to 30 s. Selected window:
                  {{ cloneStart().toFixed(1) }} s – {{ cloneEnd().toFixed(1) }} s.
                </small>
                <div class="row" style="gap: 10px; margin-top: 8px">
                  <label class="stack">
                    <small>Start (s)</small>
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      [max]="cloneDuration() - 0.5"
                      [(ngModel)]="cloneStartVal"
                      (ngModelChange)="syncTrim()"
                      style="width: 96px"
                    />
                  </label>
                  <label class="stack">
                    <small>End (s)</small>
                    <input
                      type="number"
                      step="0.5"
                      [min]="cloneStartVal + 0.5"
                      [max]="Math.min(cloneDuration(), cloneStartVal + 30)"
                      [(ngModel)]="cloneEndVal"
                      (ngModelChange)="syncTrim()"
                      style="width: 96px"
                    />
                  </label>
                </div>
              </div>
            }

            <div class="stack">
              <div class="row" style="justify-content: space-between">
                <div>
                  <b>Reference transcript</b>
                  <small class="block">Exact words spoken in the selected reference clip.</small>
                </div>
                <button
                  type="button"
                  class="btn"
                  [disabled]="!cloneFileName() || cloneTranscribing() || cloneBusy()"
                  (click)="transcribeCloneAudio()"
                >
                  {{ cloneTranscribing() ? 'Transcribing…' : 'Transcribe' }}
                </button>
              </div>
              <textarea
                rows="3"
                [(ngModel)]="cloneTranscript"
                name="cloneTranscript"
                placeholder="Click Transcribe or type the spoken words…"
                style="width: 100%; resize: vertical"
              ></textarea>
            </div>

            <label class="stack">
              <b>Voice name</b>
              <small>1–64 characters. Used as <code>voice</code> in API requests.</small>
              <input
                type="text"
                [(ngModel)]="cloneName"
                placeholder="narrator"
                name="cloneName"
                style="width: 100%"
              />
            </label>

            @if (cloneError()) {
              <small class="err" role="alert">{{ cloneError() }}</small>
            }

            <div class="dfoot">
              <span class="fill"></span>
              <button type="button" class="btn" [disabled]="cloneBusy()" (click)="closeCloneDialog()">
                Cancel
              </button>
              <button
                type="button"
                class="btn primary"
                [disabled]="cloneBusy() || !canRegisterClone()"
                (click)="submitClone()"
              >
                {{ cloneBusy() ? 'Encoding…' : 'Register voice' }}
              </button>
            </div>
          </div>
        }
      </dialog>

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
    .stack {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .tray-note {
      border-top: 1px solid var(--rule, #d9dce1);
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
  @ViewChild('cloneDlg') private readonly cloneDlg?: ElementRef<HTMLDialogElement>;

  private readonly http = inject(HttpClient);
  protected readonly engine = inject(EngineClient);
  protected readonly tts = inject(TtsClientService);
  protected readonly Math = Math;
  private readonly headers = new HttpHeaders({ 'X-Phonomill': '1' });

  protected readonly clonedVoices = computed(() =>
    (this.tts.status()?.voices ?? []).filter((v) => v.cloned),
  );
  protected readonly cloneOpen = signal(false);
  protected readonly cloneFileName = signal('');
  protected readonly clonePreviewUrl = signal<string | null>(null);
  protected readonly cloneDuration = signal(0);
  protected readonly cloneStart = signal(0);
  protected readonly cloneEnd = signal(0);
  protected cloneStartVal = 0;
  protected cloneEndVal = 0;
  protected cloneTranscript = '';
  protected cloneName = '';
  protected readonly cloneError = signal<string | null>(null);
  protected readonly cloneBusy = signal(false);
  protected readonly cloneTranscribing = signal(false);
  private cloneFile: File | null = null;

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
    await Promise.all([this.refresh(), this.tts.refresh()]);
  }

  protected openCloneDialog(): void {
    this.cloneError.set(null);
    this.cloneOpen.set(true);
    const dlg = this.cloneDlg?.nativeElement;
    if (dlg && !dlg.open) dlg.showModal();
  }

  protected closeCloneDialog(): void {
    const dlg = this.cloneDlg?.nativeElement;
    if (dlg?.open) dlg.close();
    this.cloneOpen.set(false);
  }

  protected onCloneCancel(ev: Event): void {
    ev.preventDefault();
    if (!this.cloneBusy()) this.closeCloneDialog();
  }

  protected onCloneBackdrop(ev: MouseEvent): void {
    if (ev.target === this.cloneDlg?.nativeElement && !this.cloneBusy()) {
      this.closeCloneDialog();
    }
  }

  protected async onCloneFileSelected(ev: Event): Promise<void> {
    this.cloneError.set(null);
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const prev = this.clonePreviewUrl();
    if (prev) URL.revokeObjectURL(prev);
    this.cloneFile = file;
    this.cloneFileName.set(file.name);
    const url = URL.createObjectURL(file);
    this.clonePreviewUrl.set(url);
    try {
      const dur = await new Promise<number>((resolve, reject) => {
        const a = new Audio(url);
        a.addEventListener('loadedmetadata', () => resolve(a.duration || 0));
        a.addEventListener('error', () => reject(new Error('Could not read audio duration.')));
      });
      this.cloneDuration.set(dur);
      this.cloneStartVal = 0;
      this.cloneEndVal = Math.min(dur, 15);
      this.syncTrim();
      if (dur < 0.5) {
        this.cloneError.set('Reference audio must be at least 0.5 s (recommended 3–15 s).');
      }
    } catch (err: unknown) {
      this.cloneError.set(err instanceof Error ? err.message : String(err));
    }
  }

  protected syncTrim(): void {
    const maxEnd = Math.min(this.cloneDuration(), this.cloneStartVal + 30);
    this.cloneEndVal = Math.max(this.cloneStartVal + 0.5, Math.min(this.cloneEndVal, maxEnd));
    this.cloneStart.set(this.cloneStartVal);
    this.cloneEnd.set(this.cloneEndVal);
  }

  protected canRegisterClone(): boolean {
    return (
      !!this.cloneFile &&
      this.cloneDuration() >= 0.5 &&
      this.cloneName.trim().length > 0 &&
      this.cloneTranscript.trim().length > 0
    );
  }

  protected async transcribeCloneAudio(): Promise<void> {
    if (!this.cloneFile) return;
    this.cloneError.set(null);
    this.cloneTranscribing.set(true);
    try {
      const form = new FormData();
      form.append('file', this.cloneFile, this.cloneFile.name);
      form.append('model', this.activeModelKey());
      const res = await firstValueFrom(
        this.http.post<{ text?: string }>('/v1/audio/transcriptions', form, {
          headers: this.headers,
        }),
      );
      if (res?.text) {
        this.cloneTranscript = res.text.trim();
      }
    } catch (err: unknown) {
      this.cloneError.set(this.formatError(err, 'Could not transcribe reference audio.'));
    } finally {
      this.cloneTranscribing.set(false);
    }
  }

  protected async submitClone(): Promise<void> {
    if (!this.cloneFile) return;
    this.cloneError.set(null);
    this.cloneBusy.set(true);
    try {
      const form = new FormData();
      form.append('audio', this.cloneFile);
      form.append('name', this.cloneName.trim());
      form.append('transcript', this.cloneTranscript.trim());
      form.append('start_s', String(this.cloneStart()));
      form.append('end_s', String(this.cloneEnd()));
      await this.tts.registerVoice(form);
      this.cloneName = '';
      this.cloneTranscript = '';
      this.closeCloneDialog();
    } catch (err: unknown) {
      this.cloneError.set(err instanceof Error ? err.message : String(err));
    } finally {
      this.cloneBusy.set(false);
    }
  }

  protected async deleteClonedVoice(id: string): Promise<void> {
    this.cloneBusy.set(true);
    try {
      await this.tts.deleteVoice(id);
    } finally {
      this.cloneBusy.set(false);
    }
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
        return `${fallback} Check that Phonomill is still running and try again.`;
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
