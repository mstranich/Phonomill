import { Injectable, signal } from '@angular/core';
import { OpenedMedia } from '../platform/platform.tokens';
import { ProjectDoc, ProjectSaveResult, ProjectStore } from './project-sync.service';

export type FsPermissionMode = 'read' | 'readwrite';

export interface FsWritableFileStream {
  write(data: string | Blob | BufferSource): Promise<void>;
  close(): Promise<void>;
}

export interface FsHandleBase {
  readonly kind: 'file' | 'directory';
  readonly name: string;
  queryPermission?(descriptor?: { mode?: FsPermissionMode }): Promise<PermissionState>;
  requestPermission?(descriptor?: { mode?: FsPermissionMode }): Promise<PermissionState>;
}

export interface FsFileHandle extends FsHandleBase {
  readonly kind: 'file';
  getFile(): Promise<File>;
  createWritable(): Promise<FsWritableFileStream>;
}

export interface FsDirectoryHandle extends FsHandleBase {
  readonly kind: 'directory';
  values(): AsyncIterable<FsFileHandle | FsDirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FsFileHandle>;
}

export interface AuthorizedFolder {
  readonly id: string;
  readonly name: string;
  readonly handle: FsDirectoryHandle;
  readonly addedAt: number;
}

export type FolderEntry =
  | { kind: 'directory'; name: string; handle: FsDirectoryHandle }
  | {
      kind: 'media';
      name: string;
      handle: FsFileHandle;
      video: boolean;
      hasProject: boolean;
    }
  | {
      kind: 'project';
      name: string;
      handle: FsFileHandle;
    };

export type MediaFolderEntry = Extract<FolderEntry, { kind: 'media' }>;

export interface OpenedFolderMedia {
  readonly id: string;
  readonly file: File;
  readonly store: DirectoryProjectStore;
}

const AUDIO_EXTS = ['.wav', '.mp3', '.flac', '.ogg', '.oga', '.opus', '.m4a', '.aac'];
const VIDEO_EXTS = ['.mp4', '.webm', '.mkv', '.mov', '.m4v'];
const PROJECT_SUFFIX = '.phonomill.json';

const DB_NAME = 'phonomill-local-folders';
const DB_VERSION = 1;
const STORE_NAME = 'folders';

type PickerWindow = Window & {
  showDirectoryPicker?: (options?: { mode?: FsPermissionMode }) => Promise<FsDirectoryHandle>;
};

function stemOf(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot > 0 ? filename.slice(0, dot) : filename;
}

function extOf(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot >= 0 ? filename.slice(dot).toLowerCase() : '';
}

function isErrorNamed(err: unknown, name: string): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === name;
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function dbGetAll(db: IDBDatabase): Promise<AuthorizedFolder[]> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as AuthorizedFolder[]) ?? []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

function dbPut(db: IDBDatabase, folder: AuthorizedFolder): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).put(folder);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error('Could not persist folder handle.'));
    } catch (err) {
      reject(err);
    }
  });
}

function dbDelete(db: IDBDatabase, id: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * ProjectStore backed by a sidecar `<stem>.phonomill.json` file inside a
 * client-authorized File System Access API directory handle.
 */
export class DirectoryProjectStore implements ProjectStore {
  readonly projectName: string;
  private lastModified: number | null = null;

  constructor(
    private readonly dirHandle: FsDirectoryHandle,
    mediaName: string,
  ) {
    this.projectName = `${stemOf(mediaName)}${PROJECT_SUFFIX}`;
  }

  async load(): Promise<ProjectDoc | null> {
    let handle: FsFileHandle;
    try {
      handle = await this.dirHandle.getFileHandle(this.projectName);
    } catch (err) {
      if (isErrorNamed(err, 'NotFoundError')) {
        this.lastModified = null;
        return null;
      }
      throw err;
    }
    const file = await handle.getFile();
    const doc = JSON.parse(await file.text()) as ProjectDoc;
    this.lastModified = file.lastModified;
    return doc;
  }

  async save(doc: ProjectDoc, revision: number): Promise<ProjectSaveResult> {
    try {
      const existing = await this.dirHandle.getFileHandle(this.projectName);
      const file = await existing.getFile();
      if (this.lastModified !== null && file.lastModified !== this.lastModified) {
        return { status: 'conflict' };
      }
    } catch (err) {
      if (!isErrorNamed(err, 'NotFoundError')) {
        return {
          status: 'error',
          message: err instanceof Error ? err.message : 'Could not inspect the project file.',
        };
      }
    }

    const stored: ProjectDoc = {
      ...doc,
      revision: revision + 1,
      savedAt: Date.now(),
    };

    try {
      const handle = await this.dirHandle.getFileHandle(this.projectName, { create: true });
      const writable = await handle.createWritable();
      await writable.write(JSON.stringify(stored, null, 2));
      await writable.close();
      try {
        this.lastModified = (await handle.getFile()).lastModified;
      } catch {
        this.lastModified = stored.savedAt;
      }
      return { status: 'ok', doc: stored };
    } catch (err) {
      if (isErrorNamed(err, 'NotAllowedError')) {
        return {
          status: 'error',
          message: 'Folder is read-only or permission was revoked.',
        };
      }
      return {
        status: 'error',
        message: err instanceof Error ? err.message : 'Could not write the project file.',
      };
    }
  }
}

@Injectable({ providedIn: 'root' })
export class LocalFolderService {
  readonly supported = signal<boolean>(this.detectSupport());
  readonly folders = signal<AuthorizedFolder[]>([]);
  readonly activeDirectory = signal<FsDirectoryHandle | null>(null);
  readonly pickerOpen = signal<boolean>(false);
  readonly pickerAccept = signal<string>('audio/*,video/*');
  private pickerResolver: ((media: OpenedMedia | null) => void) | null = null;

  pickMedia(accept = 'audio/*,video/*'): Promise<OpenedMedia | null> {
    if (this.pickerResolver) {
      const prev = this.pickerResolver;
      this.pickerResolver = null;
      prev(null);
    }
    this.pickerAccept.set(accept);
    this.pickerOpen.set(true);
    void this.refresh();
    return new Promise<OpenedMedia | null>((resolve) => {
      this.pickerResolver = resolve;
    });
  }

  resolvePicker(media: OpenedMedia | null): void {
    this.pickerOpen.set(false);
    const resolve = this.pickerResolver;
    this.pickerResolver = null;
    resolve?.(media);
  }

  private detectSupport(): boolean {
    if (typeof window === 'undefined') return false;
    return (
      Boolean(window.isSecureContext) &&
      typeof (window as PickerWindow).showDirectoryPicker === 'function'
    );
  }

  async refresh(): Promise<void> {
    const db = await openDb();
    if (!db) return;
    const all = await dbGetAll(db);
    all.sort((a, b) => a.addedAt - b.addedAt);
    this.folders.set(all);
  }

  async authorizeFolder(): Promise<AuthorizedFolder | null> {
    const picker = typeof window !== 'undefined' ? (window as PickerWindow).showDirectoryPicker : undefined;
    if (!picker) return null;
    let handle: FsDirectoryHandle;
    try {
      handle = await picker({ mode: 'readwrite' });
    } catch (err) {
      if (isErrorNamed(err, 'AbortError')) return null;
      throw err;
    }
    const folder: AuthorizedFolder = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      name: handle.name,
      handle,
      addedAt: Date.now(),
    };
    const db = await openDb();
    if (db) {
      await dbPut(db, folder);
    }
    this.folders.update((list) => [...list, folder]);
    this.activeDirectory.set(handle);
    return folder;
  }

  async removeFolder(id: string): Promise<void> {
    const current = this.folders().find((f) => f.id === id);
    if (current && this.activeDirectory() === current.handle) {
      this.activeDirectory.set(null);
    }
    const db = await openDb();
    if (db) {
      await dbDelete(db, id);
    }
    this.folders.update((list) => list.filter((f) => f.id !== id));
  }

  async ensurePermission(handle: FsDirectoryHandle, mode: FsPermissionMode): Promise<boolean> {
    if (typeof handle.queryPermission === 'function') {
      const state = await handle.queryPermission({ mode });
      if (state === 'granted') return true;
      if (state === 'denied') return false;
    }
    if (typeof handle.requestPermission === 'function') {
      return (await handle.requestPermission({ mode })) === 'granted';
    }
    return true;
  }

  async listEntries(dirHandle: FsDirectoryHandle): Promise<FolderEntry[]> {
    const dirs: FolderEntry[] = [];
    const mediaRaw: Array<{ name: string; handle: FsFileHandle; video: boolean }> = [];
    const projectNames = new Set<string>();
    const projectHandles = new Map<string, FsFileHandle>();

    for await (const entry of dirHandle.values()) {
      if (entry.kind === 'directory') {
        dirs.push({ kind: 'directory', name: entry.name, handle: entry });
        continue;
      }
      const lower = entry.name.toLowerCase();
      if (lower.endsWith(PROJECT_SUFFIX)) {
        projectNames.add(lower);
        projectHandles.set(entry.name, entry);
        continue;
      }
      const ext = extOf(lower);
      if (AUDIO_EXTS.includes(ext)) {
        mediaRaw.push({ name: entry.name, handle: entry, video: false });
      } else if (VIDEO_EXTS.includes(ext)) {
        mediaRaw.push({ name: entry.name, handle: entry, video: true });
      }
    }

    const matchedProjects = new Set<string>();
    const media: FolderEntry[] = mediaRaw.map((item) => {
      const sidecar = `${stemOf(item.name)}${PROJECT_SUFFIX}`.toLowerCase();
      const hasProject = projectNames.has(sidecar);
      if (hasProject) matchedProjects.add(sidecar);
      return {
        kind: 'media',
        name: item.name,
        handle: item.handle,
        video: item.video,
        hasProject,
      };
    });

    const standaloneProjects: FolderEntry[] = [];
    for (const [name, handle] of projectHandles.entries()) {
      if (!matchedProjects.has(name.toLowerCase())) {
        standaloneProjects.push({ kind: 'project', name, handle });
      }
    }

    const byName = (a: FolderEntry, b: FolderEntry) => a.name.localeCompare(b.name);
    dirs.sort(byName);
    media.sort(byName);
    standaloneProjects.sort(byName);
    return [...dirs, ...media, ...standaloneProjects];
  }

  async openMediaEntry(
    dirHandle: FsDirectoryHandle,
    entry: MediaFolderEntry,
  ): Promise<OpenedFolderMedia> {
    const granted = await this.ensurePermission(dirHandle, 'readwrite');
    if (!granted) {
      throw new Error('Read/write permission was denied for this folder.');
    }
    let file: File;
    try {
      file = await entry.handle.getFile();
    } catch (err) {
      if (isErrorNamed(err, 'NotFoundError')) {
        throw new Error(`"${entry.name}" is missing or was moved.`);
      }
      if (isErrorNamed(err, 'NotReadableError') || isErrorNamed(err, 'NotAllowedError')) {
        throw new Error(`"${entry.name}" cannot be read.`);
      }
      throw new Error(err instanceof Error ? err.message : `Could not open "${entry.name}".`);
    }
    this.activeDirectory.set(dirHandle);
    return {
      id: `folder:${dirHandle.name}/${entry.name}`,
      file,
      store: new DirectoryProjectStore(dirHandle, entry.name),
    };
  }
}
