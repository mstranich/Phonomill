import { A11yModule } from '@angular/cdk/a11y';
import { HttpClient } from '@angular/common/http';
import { Component, ElementRef, OnDestroy, OnInit, ViewChild, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { PLATFORM_ADAPTER } from '../platform/platform.tokens';
import { EngineClient } from '../services/engine-client.service';
import { SpeechSessionService } from '../services/speech-session.service';

interface BatchSnapshot {
  jobs?: Array<{ status?: string }>;
}

interface ServiceSnapshot {
  running?: boolean;
  activePort?: number | null;
}

type CloseWindow = Window & {
  __phonomillRequestClose?: () => void;
};

@Component({
  selector: 'app-close-dialog',
  standalone: true,
  imports: [A11yModule],
  template: `
    <dialog #dlg aria-labelledby="close-title" (cancel)="onCancel($event)" (click)="onBackdropClick($event)">
      @if (open()) {
        <div class="dbody" cdkTrapFocus>
          <h1 id="close-title" style="font-size: 20px">
            {{ confirming() ? 'Confirm quit' : 'Close Phonomill' }}
          </h1>

          @if (processingActive()) {
            <div class="card pad alert" role="alert">
              <b>Active processing will be interrupted</b>
              <br />
              <small>
                A transcription or batch job is currently running. Quitting will stop it.
              </small>
            </div>
          }

          @if (httpActive()) {
            <div class="card pad alert" role="alert">
              <b>HTTP API &amp; WebUI service will stop</b>
              <br />
              <small>
                The service on port {{ httpPort() }} is running. Minimize to tray to keep it
                available.
              </small>
            </div>
          }

          @if (!processingActive() && !httpActive()) {
            <small>
              Minimize to the system tray to keep Phonomill ready in the background, or quit.
            </small>
          }

          <div class="actions">
            <button type="button" class="btn primary" (click)="minimize()">
              Minimize to tray
            </button>
            @if (confirming()) {
              <button type="button" class="btn danger" (click)="quitNow()">
                Stop &amp; quit
              </button>
            } @else {
              <button type="button" class="btn" (click)="onQuitClick()">
                Quit
              </button>
            }
            <button type="button" class="btn" (click)="cancel()">Cancel</button>
          </div>
        </div>
      }
    </dialog>
  `,
  styles: `
    dialog {
      border: 1px solid var(--rule, #d9dce1);
      border-radius: 12px;
      padding: 0;
      width: min(440px, calc(100vw - 32px));
      background: var(--card, #ffffff);
      color: var(--ink, #1b1f24);
    }
    dialog::backdrop {
      background: rgba(15, 23, 42, 0.35);
    }
    .dbody {
      display: grid;
      gap: 14px;
      padding: 20px;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      justify-content: flex-end;
      margin-top: 4px;
    }
    .btn.primary {
      background: var(--tape, #2b59c3);
      border-color: var(--tape, #2b59c3);
      color: #ffffff;
    }
    .btn.danger {
      border-color: var(--bad, #c0392b);
      color: var(--bad, #c0392b);
    }
  `,
})
export class CloseDialogComponent implements OnInit, OnDestroy {
  @ViewChild('dlg') private readonly dialogRef?: ElementRef<HTMLDialogElement>;

  private readonly http = inject(HttpClient);
  private readonly platform = inject(PLATFORM_ADAPTER);
  private readonly engine = inject(EngineClient);
  private readonly speech = inject(SpeechSessionService);

  protected readonly open = signal(false);
  protected readonly confirming = signal(false);
  protected readonly processingActive = signal(false);
  protected readonly httpActive = signal(false);
  protected readonly httpPort = signal<number | null>(null);

  private readonly requestCloseHandler = () => {
    void this.openDialog();
  };

  ngOnInit(): void {
    (window as CloseWindow).__phonomillRequestClose = this.requestCloseHandler;
  }

  ngOnDestroy(): void {
    const win = window as CloseWindow;
    if (win.__phonomillRequestClose === this.requestCloseHandler) {
      delete win.__phonomillRequestClose;
    }
  }

  async openDialog(): Promise<void> {
    this.confirming.set(false);
    let busy = this.speech.recording() || (this.engine.engine()?.jobs ?? 0) > 0;
    let httpRunning = false;
    let port: number | null = null;

    const [batchRes, serviceRes] = await Promise.allSettled([
      firstValueFrom(this.http.get<BatchSnapshot>('/api/batch')),
      firstValueFrom(this.http.get<ServiceSnapshot>('/api/service')),
    ]);

    if (batchRes.status === 'fulfilled') {
      const jobs = batchRes.value?.jobs ?? [];
      if (jobs.some((j) => j.status === 'running' || j.status === 'queued')) {
        busy = true;
      }
    }
    if (serviceRes.status === 'fulfilled') {
      httpRunning = Boolean(serviceRes.value?.running);
      port = serviceRes.value?.activePort ?? null;
    }

    this.processingActive.set(busy);
    this.httpActive.set(httpRunning);
    this.httpPort.set(port);
    this.open.set(true);
    const dlg = this.dialogRef?.nativeElement;
    if (dlg && !dlg.open) {
      dlg.showModal();
    }
  }

  protected minimize(): void {
    this.closeElement();
    void this.platform.minimizeToTray?.();
  }

  protected onQuitClick(): void {
    if (this.processingActive() || this.httpActive()) {
      this.confirming.set(true);
      return;
    }
    this.quitNow();
  }

  protected quitNow(): void {
    this.closeElement();
    void this.platform.quitApp?.();
  }

  protected cancel(): void {
    this.closeElement();
  }

  protected onCancel(event: Event): void {
    event.preventDefault();
    this.closeElement();
  }

  protected onBackdropClick(event: MouseEvent): void {
    if (event.target === this.dialogRef?.nativeElement) {
      this.closeElement();
    }
  }

  private closeElement(): void {
    this.open.set(false);
    this.confirming.set(false);
    const dlg = this.dialogRef?.nativeElement;
    if (dlg?.open) {
      dlg.close();
    }
  }
}
