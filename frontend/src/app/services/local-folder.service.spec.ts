import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserPlatformAdapter } from '../platform/browser-platform.adapter';
import {
  DirectoryProjectStore,
  FsDirectoryHandle,
  FsFileHandle,
  LocalFolderService,
} from './local-folder.service';
import { ProjectDoc } from './project-sync.service';

function makeError(name: string, message = name): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

function makeFileHandle(
  name: string,
  initialContent = '',
  initialModified = 100,
  opts?: { readonly?: boolean; missing?: boolean },
): {
  handle: FsFileHandle;
  setExternal(content: string, modified: number): void;
  getContent(): string;
} {
  let content = initialContent;
  let lastModified = initialModified;
  const handle: FsFileHandle = {
    kind: 'file',
    name,
    async getFile(): Promise<File> {
      if (opts?.missing) throw makeError('NotFoundError');
      return {
        name,
        lastModified,
        async text() {
          return content;
        },
      } as unknown as File;
    },
    async createWritable() {
      if (opts?.readonly) throw makeError('NotAllowedError');
      let next = content;
      return {
        async write(data: string | Blob | BufferSource) {
          next = typeof data === 'string' ? data : String(data);
        },
        async close() {
          content = next;
          lastModified += 10;
        },
      };
    },
  };
  return {
    handle,
    setExternal(c: string, m: number) {
      content = c;
      lastModified = m;
    },
    getContent() {
      return content;
    },
  };
}

function makeDirHandle(
  name: string,
  entries: Array<FsFileHandle | FsDirectoryHandle> = [],
  opts?: { permission?: PermissionState; requestResult?: PermissionState },
): FsDirectoryHandle {
  const files = new Map<string, FsFileHandle>();
  for (const e of entries) {
    if (e.kind === 'file') files.set(e.name, e);
  }
  return {
    kind: 'directory',
    name,
    async *values() {
      for (const e of entries) yield e;
    },
    async getFileHandle(fileName: string, options?: { create?: boolean }) {
      const existing = files.get(fileName);
      if (existing) return existing;
      if (options?.create) {
        const created = makeFileHandle(fileName).handle;
        files.set(fileName, created);
        entries.push(created);
        return created;
      }
      throw makeError('NotFoundError');
    },
    async queryPermission() {
      return opts?.permission ?? 'granted';
    },
    async requestPermission() {
      return opts?.requestResult ?? 'granted';
    },
  };
}

function sampleDoc(name = 'clip.wav', text = 'hello'): ProjectDoc {
  return {
    version: 1,
    media: { name },
    duration: 5,
    model: 'q4',
    language: 'en',
    words: [{ text, start: 0, end: 1, speaker: 0 }],
    speakers: ['Speaker 1'],
    completed: [{ start: 0, end: 5 }],
    complete: true,
    savedAt: 1000,
    revision: 0,
  };
}

describe('LocalFolderService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });

  it('filters supported media, pairs sidecars, lists standalone projects and subfolders', async () => {
    const service = new LocalFolderService();
    const sub = makeDirHandle('subfolder');
    const wav = makeFileHandle('talk.wav').handle;
    const wavProject = makeFileHandle('talk.phonomill.json').handle;
    const mp4 = makeFileHandle('demo.mp4').handle;
    const orphanProject = makeFileHandle('moved.phonomill.json').handle;
    const ignored = makeFileHandle('notes.txt').handle;

    const dir = makeDirHandle('root', [ignored, orphanProject, mp4, wavProject, wav, sub]);
    const entries = await service.listEntries(dir);

    expect(entries.map((e) => [e.kind, e.name])).toEqual([
      ['directory', 'subfolder'],
      ['media', 'demo.mp4'],
      ['media', 'talk.wav'],
      ['project', 'moved.phonomill.json'],
    ]);
    expect(entries[1]).toMatchObject({ kind: 'media', video: true, hasProject: false });
    expect(entries[2]).toMatchObject({ kind: 'media', video: false, hasProject: true });
  });

  it('checks and requests folder permissions', async () => {
    const service = new LocalFolderService();
    expect(await service.ensurePermission(makeDirHandle('a', [], { permission: 'granted' }), 'readwrite')).toBe(true);
    expect(await service.ensurePermission(makeDirHandle('b', [], { permission: 'denied' }), 'readwrite')).toBe(false);
    expect(
      await service.ensurePermission(
        makeDirHandle('c', [], { permission: 'prompt', requestResult: 'granted' }),
        'readwrite',
      ),
    ).toBe(true);
  });

  it('loads, saves, detects external conflicts, and reports read-only errors in DirectoryProjectStore', async () => {
    const dir = makeDirHandle('work');
    const store = new DirectoryProjectStore(dir, 'clip.wav');

    expect(await store.load()).toBeNull();

    const saved = await store.save(sampleDoc('clip.wav', 'first'), 0);
    expect(saved.status).toBe('ok');
    if (saved.status === 'ok') {
      expect(saved.doc.revision).toBe(1);
    }

    const loaded = await store.load();
    expect(loaded?.words[0].text).toBe('first');

    const fileHandle = makeFileHandle('other.phonomill.json', JSON.stringify(sampleDoc('other.wav')), 200);
    const conflictDir = makeDirHandle('conflict', [fileHandle.handle]);
    const conflictStore = new DirectoryProjectStore(conflictDir, 'other.wav');
    await conflictStore.load();
    fileHandle.setExternal(JSON.stringify(sampleDoc('other.wav', 'external')), 999);
    const conflictResult = await conflictStore.save(sampleDoc('other.wav', 'local'), 1);
    expect(conflictResult.status).toBe('conflict');

    const roFile = makeFileHandle('ro.phonomill.json', JSON.stringify(sampleDoc('ro.wav')), 100, {
      readonly: true,
    });
    const roDir = makeDirHandle('ro', [roFile.handle]);
    const roStore = new DirectoryProjectStore(roDir, 'ro.wav');
    await roStore.load();
    const roResult = await roStore.save(sampleDoc('ro.wav', 'edit'), 1);
    expect(roResult.status).toBe('error');
  });

  it('uses showSaveFilePicker with activeDirectory startIn in BrowserPlatformAdapter.save', async () => {
    const writable = {
      write: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const fileHandle = {
      kind: 'file',
      name: 'clip.srt',
      createWritable: vi.fn().mockResolvedValue(writable),
    };
    const showSaveFilePicker = vi.fn().mockResolvedValue(fileHandle);
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = showSaveFilePicker;

    TestBed.configureTestingModule({ providers: [BrowserPlatformAdapter, LocalFolderService] });
    const folders = TestBed.inject(LocalFolderService);
    const adapter = TestBed.inject(BrowserPlatformAdapter);
    const activeDir = makeDirHandle('active');
    folders.activeDirectory.set(activeDir);

    const ok = await adapter.save({
      filename: 'clip.srt',
      content: '1\n00:00:00,000 --> 00:00:01,000\nhi\n',
      mimeType: 'text/plain',
    });

    expect(ok).toBe(true);
    expect(showSaveFilePicker).toHaveBeenCalledWith({
      suggestedName: 'clip.srt',
      startIn: activeDir,
    });
    expect(writable.write).toHaveBeenCalled();
    expect(writable.close).toHaveBeenCalled();

    showSaveFilePicker.mockRejectedValueOnce(makeError('AbortError'));
    const aborted = await adapter.save({
      filename: 'clip.srt',
      content: '',
      mimeType: 'text/plain',
    });
    expect(aborted).toBe(false);
  });

  it('delegates BrowserPlatformAdapter.openMedia to LocalFolderService when supported', async () => {
    TestBed.configureTestingModule({ providers: [BrowserPlatformAdapter, LocalFolderService] });
    const folders = TestBed.inject(LocalFolderService);
    const adapter = TestBed.inject(BrowserPlatformAdapter);

    folders.supported.set(true);
    const pickSpy = vi.spyOn(folders, 'pickMedia').mockResolvedValue(null);
    await adapter.openMedia('audio/*');
    expect(pickSpy).toHaveBeenCalledWith('audio/*');

    folders.supported.set(false);
    const singleSpy = vi.spyOn(adapter, 'openSingleFile').mockResolvedValue(null);
    await adapter.openMedia('video/*');
    expect(singleSpy).toHaveBeenCalledWith('video/*');
  });
});
