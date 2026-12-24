import { Component, HostListener, computed, inject, signal } from '@angular/core';
import {
  AuthorizedFolder,
  FolderEntry,
  FsDirectoryHandle,
  LocalFolderService,
  MediaFolderEntry,
} from '../services/local-folder.service';

@Component({
  selector: 'app-folder-picker-dialog',
  standalone: true,
  template: `
    @if (localFolders.pickerOpen()) {
      <div class="backdrop" (click)="close()">
        <section
          class="card dialog"
          role="dialog"
          aria-modal="true"
          aria-label="Open file"
          (click)="$event.stopPropagation()"
        >
          <div class="row pad dialog-head">
            @if (folderStack().length > 1) {
              <button type="button" class="btn" (click)="navigateUp()">Back</button>
            } @else if (folderStack().length === 1) {
              <button type="button" class="btn" (click)="showFolders()">Folders</button>
            }
            <h2 class="fill">
              {{ folderStack().length > 0 ? folderBreadcrumb() : 'Open file' }}
            </h2>
            <button type="button" class="btn" (click)="addFolder()">Add folder</button>
            <button type="button" class="btn" (click)="pickSingleFile()">Single file…</button>
            <button type="button" class="btn" (click)="close()">Close</button>
          </div>

          <div class="dialog-body">
          @if (error()) {
            <div class="row pad alert" role="alert">
              <span class="err fill">{{ error() }}</span>
              <button type="button" class="btn" (click)="error.set(null)">Dismiss</button>
            </div>
          }

          @if (folderStack().length === 0) {
            @if (localFolders.folders().length === 0) {
              <p class="pad quiet">
                Authorize a folder to auto-save projects beside your media, or choose Single file…
                for a one-off file.
              </p>
            } @else {
              <table class="grid">
                <thead>
                  <tr>
                    <th scope="col">Authorized folders</th>
                    <th scope="col"></th>
                  </tr>
                </thead>
                <tbody>
                  @for (folder of localFolders.folders(); track folder.id) {
                    <tr>
                      <td class="name">{{ folder.name }}</td>
                      <td class="row">
                        <button type="button" class="btn" (click)="browseFolder(folder)">
                          Open
                        </button>
                        <button type="button" class="btn" (click)="removeFolder(folder.id)">
                          Remove
                        </button>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            }
          } @else if (entries().length === 0) {
            <p class="pad quiet">No supported media, projects, or subfolders found here.</p>
          } @else {
            <table class="grid">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Type</th>
                  <th scope="col"></th>
                </tr>
              </thead>
              <tbody>
                @for (entry of entries(); track entry.name) {
                  <tr>
                    <td class="name">{{ entry.name }}</td>
                    <td>
                      @if (entry.kind === 'directory') {
                        Folder
                      } @else if (entry.kind === 'media') {
                        {{ entry.video ? 'Video' : 'Audio' }}
                        @if (entry.hasProject) {
                          <span class="quiet"> · Saved project</span>
                        }
                      } @else {
                        <span class="quiet">Project · Missing media</span>
                      }
                    </td>
                    <td>
                      @if (entry.kind === 'directory') {
                        <button type="button" class="btn" (click)="enterSubfolder(entry)">
                          Open
                        </button>
                      } @else if (entry.kind === 'media') {
                        <button type="button" class="btn" (click)="selectMedia(entry)">
                          {{ entry.hasProject ? 'Resume' : 'Open' }}
                        </button>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          }
          </div>
        </section>
      </div>
    }
  `,
  styles: `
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
      width: min(680px, 100%);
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
    .row {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .fill {
      flex: 1 1 auto;
    }
  `,
})
export class FolderPickerDialogComponent {
  protected readonly localFolders = inject(LocalFolderService);
  protected readonly folderStack = signal<FsDirectoryHandle[]>([]);
  protected readonly entries = signal<FolderEntry[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly folderBreadcrumb = computed(() =>
    this.folderStack()
      .map((h) => h.name)
      .join(' / '),
  );

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.localFolders.pickerOpen()) {
      this.close();
    }
  }

  close(): void {
    this.error.set(null);
    this.localFolders.resolvePicker(null);
  }

  showFolders(): void {
    this.error.set(null);
    this.folderStack.set([]);
    this.entries.set([]);
  }

  async addFolder(): Promise<void> {
    this.error.set(null);
    try {
      const folder = await this.localFolders.authorizeFolder();
      if (!folder) return;
      await this.browseFolder(folder);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not open the folder.');
    }
  }

  async browseFolder(folder: AuthorizedFolder): Promise<void> {
    this.error.set(null);
    try {
      const granted = await this.localFolders.ensurePermission(folder.handle, 'readwrite');
      if (!granted) {
        this.error.set(`Permission was denied for "${folder.name}".`);
        return;
      }
      this.localFolders.activeDirectory.set(folder.handle);
      this.folderStack.set([folder.handle]);
      this.entries.set(await this.localFolders.listEntries(folder.handle));
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not read the folder.');
    }
  }

  async enterSubfolder(entry: Extract<FolderEntry, { kind: 'directory' }>): Promise<void> {
    this.error.set(null);
    try {
      this.localFolders.activeDirectory.set(entry.handle);
      this.folderStack.update((stack) => [...stack, entry.handle]);
      this.entries.set(await this.localFolders.listEntries(entry.handle));
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not read the subfolder.');
    }
  }

  async navigateUp(): Promise<void> {
    const stack = this.folderStack();
    if (stack.length <= 1) return;
    const nextStack = stack.slice(0, -1);
    const current = nextStack[nextStack.length - 1];
    this.folderStack.set(nextStack);
    this.localFolders.activeDirectory.set(current);
    this.entries.set(await this.localFolders.listEntries(current));
  }

  async removeFolder(id: string): Promise<void> {
    const target = this.localFolders.folders().find((f) => f.id === id);
    await this.localFolders.removeFolder(id);
    if (target && this.folderStack()[0] === target.handle) {
      this.showFolders();
    }
  }

  async selectMedia(entry: MediaFolderEntry): Promise<void> {
    const stack = this.folderStack();
    const dir = stack[stack.length - 1];
    if (!dir) return;
    this.error.set(null);
    try {
      const opened = await this.localFolders.openMediaEntry(dir, entry);
      this.localFolders.resolvePicker({
        source: 'folder-file',
        name: entry.name,
        id: opened.id,
        file: opened.file,
        store: opened.store,
      });
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : `Could not open "${entry.name}".`);
    }
  }

  pickSingleFile(): void {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = this.localFolders.pickerAccept();
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) return;
      this.error.set(null);
      this.localFolders.resolvePicker({
        source: 'file',
        name: file.name,
        file,
        objectUrl: URL.createObjectURL(file),
      });
    });
    input.click();
  }
}
