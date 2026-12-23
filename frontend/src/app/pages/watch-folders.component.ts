import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  OnDestroy,
  OnInit,
  inject,
  signal,
} from '@angular/core';
import { PLATFORM_ADAPTER } from '../platform/platform.tokens';
import {
  WatchClientService,
  WatchFormat,
  WatchRule,
} from '../services/watch-client.service';

const POLL_MS = 2000;
const EXT_OPTIONS = ['.wav', '.mp3', '.m4a', '.flac', '.ogg', '.mp4', '.mkv', '.webm'];

@Component({
  selector: 'app-watch-folders',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="row">
        <h1 class="fill">Watch folders</h1>
        @if (isDesktop) {
          <button type="button" class="btn primary" (click)="openAdd()">Add folder</button>
        }
      </div>

      @if (isDesktop) {
        <small>New files enter the Batch queue when they finish copying or syncing.</small>
      } @else {
        <section class="card pad readonly-banner" role="note">
          <span>Read-only in the browser. Open the desktop app to add, edit, or remove watched folders.</span>
        </section>
      }

      @if (client.error()) {
        <section class="card msg err-card" role="alert">
          <div class="pad">
            <strong>Watch folders unavailable</strong>
            <p class="hint">{{ client.error() }}</p>
          </div>
        </section>
      }

      @if (client.rules().length === 0) {
        <section class="card">
          <div class="pad">
            <h2>No folders watched yet</h2>
            <p class="hint">
              @if (isDesktop) {
                Add a folder to automatically create .json and .srt files beside new recordings.
              } @else {
                No folders are currently being watched from the desktop app.
              }
            </p>
          </div>
        </section>
      } @else {
        <section class="card">
          @for (rule of client.rules(); track rule.id) {
            <div class="field">
              <div class="meta">
                <div class="title">{{ rule.path }}</div>
                @if (rule.status === 'disconnected' && rule.error) {
                  <small class="err">{{ rule.error }}</small>
                } @else {
                  <small>{{ summary(rule) }}</small>
                }
              </div>
              @if (isDesktop) {
                <span class="row actions">
                  <button type="button" class="btn" (click)="openEdit(rule)">Edit</button>
                  <button
                    type="button"
                    class="toggle"
                    role="switch"
                    [attr.aria-checked]="rule.enabled"
                    [attr.aria-label]="'Watch ' + rule.path"
                    [class.on]="rule.enabled"
                    (click)="toggle(rule)"
                  >
                    <span class="knob"></span>
                  </button>
                </span>
              } @else {
                <span class="status-label" [class.err]="rule.status === 'disconnected'" [class.ok]="rule.status === 'watching'">
                  {{ statusLabel(rule) }}
                </span>
              }
            </div>
          }
        </section>
      }

      @if (isDesktop && dialogOpen()) {
        <div class="backdrop" (click)="closeDialog()">
          <section
            class="dialog card"
            role="dialog"
            aria-modal="true"
            [attr.aria-label]="editingId() ? 'Edit watched folder' : 'Add watched folder'"
            (click)="$event.stopPropagation()"
          >
            <div class="pad dialog-head">
              <h2>{{ editingId() ? 'Edit watched folder' : 'Add watched folder' }}</h2>
            </div>

            <div class="dialog-body">
              <div class="field">
                <div class="meta">
                  <div class="title">Folder</div>
                  <small>{{ draftPath() || 'No folder selected' }}</small>
                </div>
                @if (!editingId()) {
                  <button type="button" class="btn" (click)="pickFolder()">Choose folder</button>
                }
              </div>

              <div class="field">
                <div class="meta">
                  <div class="title">File types</div>
                  <small>Choose which audio or video extensions to watch.</small>
                </div>
                <select
                  aria-label="File types"
                  [value]="draftExtMode()"
                  (change)="setExtMode($any($event.target).value)"
                >
                  <option value="all">All audio and video</option>
                  <option value="custom">Selected extensions</option>
                </select>
              </div>

              @if (draftExtMode() === 'custom') {
                <div class="ext-grid" role="group" aria-label="Extensions">
                  @for (ext of extOptions; track ext) {
                    <label class="check">
                      <input
                        type="checkbox"
                        [checked]="draftExts().includes(ext)"
                        (change)="toggleExt(ext)"
                      />
                      <span>{{ ext }}</span>
                    </label>
                  }
                </div>
              }

              <div class="field">
                <div class="meta">
                  <div class="title">Include subfolders</div>
                  <small>Watch nested directories inside this folder.</small>
                </div>
                <button
                  type="button"
                  class="toggle"
                  role="switch"
                  [attr.aria-checked]="draftRecursive()"
                  aria-label="Include subfolders"
                  [class.on]="draftRecursive()"
                  (click)="draftRecursive.set(!draftRecursive())"
                >
                  <span class="knob"></span>
                </button>
              </div>

              <div class="field">
                <div class="meta">
                  <div class="title">Output files</div>
                  <small>Saved in the same folder as each media file.</small>
                </div>
                <div class="formats">
                  <label class="check">
                    <input
                      type="checkbox"
                      [checked]="draftFormats().includes('srt')"
                      (change)="toggleFormat('srt')"
                    />
                    <span>SRT</span>
                  </label>
                  <label class="check">
                    <input
                      type="checkbox"
                      [checked]="draftFormats().includes('project')"
                      (change)="toggleFormat('project')"
                    />
                    <span>Project (.json)</span>
                  </label>
                </div>
              </div>

              <div class="field">
                <div class="meta">
                  <div class="title">Existing files</div>
                  <small>Decide whether files already in the folder are queued.</small>
                </div>
                <select
                  aria-label="Existing files"
                  [value]="draftIncludeExisting() ? 'all' : 'new'"
                  (change)="draftIncludeExisting.set($any($event.target).value === 'all')"
                >
                  <option value="new">Only new files</option>
                  <option value="all">Include existing files</option>
                </select>
              </div>

              <div class="field">
                <div class="meta">
                  <div class="title">Download cloud-only files</div>
                  <small>Request OneDrive or cloud storage to download new files automatically.</small>
                </div>
                <button
                  type="button"
                  class="toggle"
                  role="switch"
                  [attr.aria-checked]="draftHydrateCloud()"
                  aria-label="Download cloud-only files"
                  [class.on]="draftHydrateCloud()"
                  (click)="draftHydrateCloud.set(!draftHydrateCloud())"
                >
                  <span class="knob"></span>
                </button>
              </div>

              @if (dialogError()) {
                <p class="err dialog-err" role="alert">{{ dialogError() }}</p>
              }
            </div>

            <div class="dialog-foot row">
              @if (editingId()) {
                <button type="button" class="btn danger" (click)="removeCurrent()">
                  Remove folder
                </button>
              }
              <span class="fill"></span>
              <button type="button" class="btn" (click)="closeDialog()">Cancel</button>
              <button
                type="button"
                class="btn primary"
                [disabled]="saving() || !draftPath()"
                (click)="saveDialog()"
              >
                {{ editingId() ? 'Save' : 'Add folder' }}
              </button>
            </div>
          </section>
        </div>
      }
    </div>
  `,
  styles: `
    .page {
      max-width: 1060px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .row {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .fill {
      flex: 1 1 auto;
    }
    .hint {
      color: var(--graphite);
      margin: 6px 0 0;
    }
    .field {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      text-align: left;
    }
    .meta {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
      flex: 1 1 auto;
      text-align: left;
    }
    .status-label {
      font-size: 13px;
      font-weight: 600;
      color: var(--graphite);
      flex: 0 0 auto;
    }
    .status-label.ok {
      color: var(--ok);
    }
    .readonly-banner {
      color: var(--graphite);
      background: var(--tape-soft);
      border-color: var(--tape);
    }
    .title {
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .err {
      color: var(--signal);
    }
    .err-card {
      border-color: var(--signal);
    }
    .actions {
      flex: 0 0 auto;
    }
    .toggle {
      width: 40px;
      height: 22px;
      border-radius: 999px;
      border: 1px solid var(--rule);
      background: var(--paper);
      position: relative;
      padding: 0;
      cursor: pointer;
      transition: background 150ms, border-color 150ms;
    }
    .toggle.on {
      background: var(--tape);
      border-color: var(--tape);
    }
    .toggle .knob {
      position: absolute;
      top: 2px;
      left: 2px;
      width: 16px;
      height: 16px;
      border-radius: 50%;
      background: var(--card);
      transition: transform 150ms;
    }
    .toggle.on .knob {
      transform: translateX(18px);
    }
    .backdrop {
      position: fixed;
      inset: 0;
      background: rgb(0 0 0 / 0.35);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      z-index: 40;
    }
    .dialog {
      width: min(620px, 100%);
      max-height: calc(100vh - 40px);
      display: flex;
      flex-direction: column;
      box-shadow: 0 8px 28px rgb(0 0 0 / 0.14);
    }
    .dialog-head {
      border-bottom: 1px solid var(--rule);
    }
    .dialog-body {
      overflow-y: auto;
      padding: 0;
    }
    .dialog-foot {
      padding: 12px 20px;
      border-top: 1px solid var(--rule);
    }
    .ext-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 10px 16px;
      padding: 12px 20px;
      border-bottom: 1px solid var(--rule);
    }
    .formats {
      display: flex;
      gap: 14px;
      align-items: center;
    }
    .check {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
    }
    .dialog-err {
      padding: 0 20px 12px;
      margin: 0;
    }
    .danger {
      color: var(--signal);
    }
  `,
})
export class WatchFoldersComponent implements OnInit, OnDestroy {
  readonly platform = inject(PLATFORM_ADAPTER);
  readonly client = inject(WatchClientService);
  readonly isDesktop = this.platform.target === 'desktop';
  readonly extOptions = EXT_OPTIONS;

  readonly dialogOpen = signal(false);
  readonly editingId = signal<string | null>(null);
  readonly draftPath = signal('');
  readonly draftExtMode = signal<'all' | 'custom'>('all');
  readonly draftExts = signal<string[]>(['.mp4', '.mkv']);
  readonly draftRecursive = signal(false);
  readonly draftFormats = signal<WatchFormat[]>(['srt', 'project']);
  readonly draftIncludeExisting = signal(false);
  readonly draftHydrateCloud = signal(false);
  readonly dialogError = signal<string | null>(null);
  readonly saving = signal(false);

  private timer: ReturnType<typeof setInterval> | null = null;

  ngOnInit(): void {
    void this.client.list();
    this.timer = setInterval(() => void this.client.list(), POLL_MS);
  }

  statusLabel(rule: WatchRule): string {
    if (rule.status === 'disconnected') return 'Disconnected';
    if (rule.status === 'paused' || !rule.enabled) return 'Paused';
    return 'Watching';
  }

  ngOnDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.dialogOpen()) this.closeDialog();
  }

  summary(rule: WatchRule): string {
    const parts: string[] = [];
    if (rule.extensions === 'all') {
      parts.push('All audio and video');
    } else {
      parts.push(rule.extensions.map((e) => e.replace(/^\./, '').toUpperCase()).join(' and '));
    }
    if (rule.recursive) parts.push('including subfolders');
    const fmts = rule.formats.map((f) => (f === 'srt' ? 'SRT' : 'project'));
    parts.push(`${fmts.join(' and ')} next to each file`);
    parts.push(rule.include_existing ? 'Including existing files' : 'Only new files');
    if (rule.hydrate_cloud) parts.push('Download cloud files');
    if (rule.status === 'paused') parts.push('Paused');
    if (rule.syncing_count > 0) {
      parts.push(
        rule.syncing_count === 1
          ? '1 file still syncing'
          : `${rule.syncing_count} files still syncing`,
      );
    }
    return parts.join('. ') + '.';
  }

  async toggle(rule: WatchRule): Promise<void> {
    await this.client.update(rule.id, { enabled: !rule.enabled });
  }

  openAdd(): void {
    this.editingId.set(null);
    this.draftPath.set('');
    this.draftExtMode.set('all');
    this.draftExts.set(['.mp4', '.mkv']);
    this.draftRecursive.set(false);
    this.draftFormats.set(['srt', 'project']);
    this.draftIncludeExisting.set(false);
    this.draftHydrateCloud.set(false);
    this.dialogError.set(null);
    this.dialogOpen.set(true);
  }

  openEdit(rule: WatchRule): void {
    this.editingId.set(rule.id);
    this.draftPath.set(rule.path);
    if (rule.extensions === 'all') {
      this.draftExtMode.set('all');
      this.draftExts.set(['.mp4', '.mkv']);
    } else {
      this.draftExtMode.set('custom');
      this.draftExts.set([...rule.extensions]);
    }
    this.draftRecursive.set(rule.recursive);
    this.draftFormats.set(rule.formats.length ? [...rule.formats] : ['srt', 'project']);
    this.draftIncludeExisting.set(rule.include_existing);
    this.draftHydrateCloud.set(Boolean(rule.hydrate_cloud));
    this.dialogError.set(null);
    this.dialogOpen.set(true);
  }

  closeDialog(): void {
    this.dialogOpen.set(false);
    this.dialogError.set(null);
  }

  async pickFolder(): Promise<void> {
    if (!this.platform.pickWatchFolder) return;
    try {
      const picked = await this.platform.pickWatchFolder();
      if (picked) this.draftPath.set(picked);
    } catch (err) {
      this.dialogError.set(err instanceof Error ? err.message : 'Could not pick folder.');
    }
  }

  setExtMode(mode: 'all' | 'custom'): void {
    this.draftExtMode.set(mode);
  }

  toggleExt(ext: string): void {
    this.draftExts.update((items) =>
      items.includes(ext) ? items.filter((i) => i !== ext) : [...items, ext],
    );
  }

  toggleFormat(fmt: WatchFormat): void {
    this.draftFormats.update((items) => {
      if (items.includes(fmt)) {
        const next = items.filter((i) => i !== fmt);
        return next.length ? next : items;
      }
      return [...items, fmt];
    });
  }

  async saveDialog(): Promise<void> {
    if (!this.draftPath()) return;
    this.saving.set(true);
    this.dialogError.set(null);
    const payload = {
      path: this.draftPath(),
      extensions: this.draftExtMode() === 'all' ? ('all' as const) : this.draftExts(),
      recursive: this.draftRecursive(),
      formats: this.draftFormats(),
      output_mode: 'beside' as const,
      include_existing: this.draftIncludeExisting(),
      hydrate_cloud: this.draftHydrateCloud(),
    };
    try {
      const id = this.editingId();
      if (id) {
        await this.client.update(id, payload);
      } else {
        await this.client.create(payload);
      }
      this.closeDialog();
    } catch (err) {
      this.dialogError.set(err instanceof Error ? err.message : 'Could not save watched folder.');
    } finally {
      this.saving.set(false);
    }
  }

  async removeCurrent(): Promise<void> {
    const id = this.editingId();
    if (!id) return;
    this.saving.set(true);
    try {
      await this.client.remove(id);
      this.closeDialog();
    } catch (err) {
      this.dialogError.set(err instanceof Error ? err.message : 'Could not remove watched folder.');
    } finally {
      this.saving.set(false);
    }
  }
}
