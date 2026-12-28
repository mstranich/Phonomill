import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { timer } from 'rxjs';
import { PLATFORM_ADAPTER } from '../platform/platform.tokens';
import { BatchClient, BatchJob } from '../services/batch-client.service';
import { MediaSessionService } from '../services/media-session.service';

const FINISHED = new Set(['done', 'failed', 'cancelled']);

@Component({
  selector: 'app-batch',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="page">
      <div class="row pad">
        <h1 class="fill">Batch queue</h1>
        @if (isDesktop) {
          <button type="button" class="btn" (click)="addFiles()">Add files</button>
          <button type="button" class="btn" (click)="addFolder()">Add folder</button>
        }
      </div>

      @if (isDesktop) {
        <section class="card pad">
          <div class="row wrap">
            <label class="row">
              <input type="checkbox" name="batchExportSrt" [(ngModel)]="exportSrt" />
              Generate .srt
            </label>
            <label class="row">
              <input type="checkbox" name="batchDiarize" [(ngModel)]="diarize" />
              Identify speakers
            </label>
            <select name="batchModel" aria-label="Model" [(ngModel)]="batchModel">
              <option value="">Default model</option>
              <option value="q4">Nano</option>
              <option value="large-q4">Cohere Transcribe 2B</option>
            </select>
            <label class="row" title="Higher values separate speakers more strictly (default 0.42)">
              Speaker sensitivity
              <input
                type="number"
                name="batchSensitivity"
                aria-label="Speaker sensitivity"
                min="0.1"
                max="0.95"
                step="0.02"
                style="width: 72px"
                [(ngModel)]="sensitivity"
              />
            </label>
          </div>
        </section>
      }

      @if (!isDesktop) {
        <section class="card pad readonly-banner" role="note">
          <span>Read-only in the browser. Open the desktop app to add files or folders to the batch queue.</span>
        </section>
      }

      @if (batch.error()) {
        <section class="card pad alert row" role="alert">
          <span class="err fill">{{ batch.error() }}</span>
          <button type="button" class="btn" (click)="batch.error.set(null)">Dismiss</button>
        </section>
      }

      <div class="sr" aria-live="polite">{{ announcement() }}</div>

      @if (active().length === 0 && finished().length === 0) {
        <section class="card pad row">
          <div class="fill">
            <h2>Nothing queued</h2>
            <small>Add audio or video files; the queue keeps moving with the window closed.</small>
          </div>
        </section>
      } @else {
        @if (active().length) {
          <section class="card" aria-label="Active jobs">
            @for (job of active(); track job.id; let i = $index) {
              <div
                class="row job"
                [attr.tabindex]="job.status === 'running' ? null : 0"
                (keydown)="onRowKey($event, i)"
                [draggable]="job.status !== 'running'"
                (dragstart)="onDragStart(i, $event)"
                (dragover)="onDragOver($event)"
                (drop)="onDrop(i, $event)"
              >
                <span class="name fill">{{ job.name }}</span>
                <b class="busy">{{ job.status }}</b>
                @if (job.note) {
                  <small class="quiet">{{ job.note }}</small>
                }
                <div
                  class="bar fill"
                  role="progressbar"
                  [attr.aria-valuenow]="percent(job)"
                  aria-valuemin="0"
                  aria-valuemax="100"
                >
                  <i [style.width.%]="percent(job)"></i>
                </div>
                <span class="quiet">{{ percent(job) }}%</span>
                @if (isDesktop && (job.status === 'running' || job.status === 'waiting')) {
                  <button
                    type="button"
                    class="btn"
                    aria-label="Pause"
                    title="Pause"
                    (click)="batch.pause(job.id)"
                  >
                    &#9208;
                  </button>
                  <button
                    type="button"
                    class="btn"
                    aria-label="Cancel"
                    title="Cancel"
                    (click)="batch.cancel(job.id)"
                  >
                    &#10005;
                  </button>
                }
                @if (isDesktop && job.status === 'paused') {
                  <button
                    type="button"
                    class="btn"
                    aria-label="Resume"
                    title="Resume"
                    (click)="batch.resume(job.id)"
                  >
                    &#9654;
                  </button>
                  <button
                    type="button"
                    class="btn"
                    aria-label="Cancel"
                    title="Cancel"
                    (click)="batch.cancel(job.id)"
                  >
                    &#10005;
                  </button>
                }
                @if (isDesktop && job.status !== 'running') {
                  <button
                    type="button"
                    class="btn"
                    aria-label="Move up"
                    title="Move up"
                    (click)="moveRow(i, -1)"
                  >
                    &#8593;
                  </button>
                  <button
                    type="button"
                    class="btn"
                    aria-label="Move down"
                    title="Move down"
                    (click)="moveRow(i, 1)"
                  >
                    &#8595;
                  </button>
                }
              </div>
            }
          </section>
        }
        @if (finished().length) {
          <section class="card" aria-label="Finished">
            <div class="head row">
              <span class="fill">Finished</span>
              @if (isDesktop) {
                <button
                  type="button"
                  class="btn"
                  title="Remove finished entries from this list (keeps files on disk)"
                  (click)="batch.clearFinished()"
                >
                  Clear finished
                </button>
              }
            </div>
            @for (job of finished(); track job.id) {
              <div class="row job">
                <span class="name fill">{{ job.name }}</span>
                <b class="busy">{{ job.status }}</b>
                @if (job.note) {
                  <small class="quiet">{{ job.note }}</small>
                }
                @if (isDesktop && job.status === 'done') {
                  <button
                    type="button"
                    class="btn"
                    aria-label="Open in Editor"
                    title="Open in Editor"
                    (click)="openInEditor(job)"
                  >
                    Open
                  </button>
                  <button
                    type="button"
                    class="btn"
                    aria-label="Replace"
                    title="Replace"
                    (click)="replace(job)"
                  >
                    Replace
                  </button>
                }
                @if (job.status === 'failed' || job.status === 'cancelled') {
                  <button
                    type="button"
                    class="btn"
                    aria-label="Retry"
                    title="Retry"
                    (click)="batch.retry(job.id)"
                  >
                    Retry
                  </button>
                }
                <button
                  type="button"
                  class="btn"
                  aria-label="Remove"
                  title="Remove"
                  (click)="batch.remove(job.id)"
                >
                  Remove
                </button>
              </div>
            }
          </section>
        }
      }
    </div>
  `,
  styles: `
    .job {
      flex-wrap: nowrap;
      padding: 8px 16px;
    }
    .job + .job {
      border-top: 1px solid var(--rule);
    }
    .job .name {
      flex: 2 1 0;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .job .busy {
      width: 76px;
    }
    .job .bar {
      flex: 1 1 0;
    }
    .job .bar + .quiet {
      width: 44px;
      text-align: right;
    }
    .readonly-banner {
      color: var(--graphite);
      background: var(--tape-soft);
      border-color: var(--tape);
    }
  `,
})
export class BatchComponent implements OnInit {
  protected readonly batch = inject(BatchClient);
  protected readonly platform = inject(PLATFORM_ADAPTER);
  protected readonly isDesktop = this.platform.target === 'desktop';
  private readonly session = inject(MediaSessionService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly announcement = signal('');
  protected readonly dragged = signal<number | null>(null);

  protected readonly jobs = this.batch.jobs;
  protected readonly active = computed(() => {
    const running = this.jobs().filter((j) => j.status === 'running');
    const rest = this.jobs().filter((j) => j.status === 'waiting' || j.status === 'paused');
    return [...running, ...rest];
  });
  protected readonly finished = computed(() => this.jobs().filter((j) => FINISHED.has(j.status)));
  protected readonly movable = computed(() => this.active().filter((j) => j.status !== 'running'));

  ngOnInit(): void {
    timer(0, 1000)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        if (document.visibilityState === 'visible') this.batch.refresh();
      });
  }

  protected percent(job: BatchJob): number {
    if (job.status === 'done') return 100;
    if (job.duration && job.duration > 0) {
      return Math.max(0, Math.min(100, Math.round((job.seconds / job.duration) * 100)));
    }
    return 0;
  }

  protected exportSrt = true;
  protected diarize = false;
  protected batchModel = '';
  protected sensitivity = 0.42;

  private batchOptions() {
    return {
      exportSrt: this.exportSrt,
      diarize: this.diarize,
      model: this.batchModel || null,
      sensitivity: this.sensitivity,
    };
  }

  protected async addFiles(): Promise<void> {
    const fn = this.platform.addToBatch;
    if (!fn) {
      this.batch.error.set('Files are added from the desktop app.');
      return;
    }
    if (await fn.call(this.platform, this.batchOptions())) this.batch.refresh();
  }

  protected async addFolder(): Promise<void> {
    const fn = this.platform.addFolderToBatch;
    if (!fn) {
      this.batch.error.set('Files are added from the desktop app.');
      return;
    }
    if (await fn.call(this.platform, this.batchOptions())) this.batch.refresh();
  }

  protected moveMovable(from: number, to: number): void {
    const ids = this.movable().map((j) => j.id);
    if (from < 0 || from >= ids.length || to < 0 || to >= ids.length || from === to) return;
    const name = this.movable()[from].name;
    const next = [...ids];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    const running = this.active()
      .filter((j) => j.status === 'running')
      .map((j) => j.id);
    const done = this.finished().map((j) => j.id);
    this.batch.reorder([...running, ...next, ...done]);
    this.announcement.set(`Moved ${name}.`);
  }

  protected moveRow(activeIndex: number, delta: number): void {
    const job = this.active()[activeIndex];
    if (!job || job.status === 'running') return;
    const m = this.movable().findIndex((j) => j.id === job.id);
    this.moveMovable(m, m + delta);
  }

  protected onRowKey(event: KeyboardEvent, activeIndex: number): void {
    const job = this.active()[activeIndex];
    if (!job || job.status === 'running' || !event.altKey) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    this.moveRow(activeIndex, event.key === 'ArrowUp' ? -1 : 1);
  }

  protected onDragStart(activeIndex: number, event: DragEvent): void {
    const job = this.active()[activeIndex];
    if (!job || job.status === 'running') return;
    const m = this.movable().findIndex((j) => j.id === job.id);
    this.dragged.set(m);
    event.dataTransfer?.setData('text/plain', String(m));
  }

  protected onDragOver(event: DragEvent): void {
    event.preventDefault();
  }

  protected onDrop(activeIndex: number, event: DragEvent): void {
    event.preventDefault();
    const job = this.active()[activeIndex];
    if (!job || job.status === 'running') return;
    const from = this.dragged();
    const to = this.movable().findIndex((j) => j.id === job.id);
    if (from !== null) this.moveMovable(from, to);
    this.dragged.set(null);
  }

  protected replace(job: BatchJob): void {
    const ok = window.confirm(
      `Transcribe ${job.name} again and overwrite its project and SRT? Corrections will be lost.`,
    );
    if (ok) this.batch.replace(job.id);
  }

  protected async openInEditor(job: BatchJob): Promise<void> {
    const opened = await this.batch.open(job.id);
    if (!opened) return;
    this.session.openReference({
      source: 'reference',
      name: opened.name,
      ref: opened.ref,
      url: opened.url,
      size: opened.size,
      video: opened.video,
      release: () => {},
    });
    await this.router.navigateByUrl('/editor');
  }
}
