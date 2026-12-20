import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ReferenceMedia } from '../platform/platform.tokens';
import { MediaSessionService } from './media-session.service';
import { ProjectDoc, ProjectSync } from './project-sync.service';
import { SessionStore } from './session-store.service';

type FetchCall = { method: string; url: string; body: unknown };

function resp(status: number, body?: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  } as unknown as Response;
}

function stubFetch(resolver: (url: string, init?: RequestInit) => Response): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    let body: unknown = undefined;
    const raw = init?.body;
    if (raw != null) {
      try {
        body = JSON.parse(String(raw));
      } catch {
        body = raw;
      }
    }
    calls.push({ method, url, body });
    return resolver(url, init);
  });
  return calls;
}

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

type ControlledCall = { method: string; body: unknown; deferred: Deferred<Response> };

function controlledFetch(): ControlledCall[] {
  const calls: ControlledCall[] = [];
  vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    let body: unknown = undefined;
    const raw = init?.body;
    if (raw != null) {
      try {
        body = JSON.parse(String(raw));
      } catch {
        body = raw;
      }
    }
    const call: ControlledCall = { method, body, deferred: deferred<Response>() };
    calls.push(call);
    return call.deferred.promise;
  });
  return calls;
}

function projectDoc(revision: number, words: ProjectDoc['words'] = []): ProjectDoc {
  return {
    version: 1,
    media: { name: 'clip.wav' },
    duration: 0,
    model: 'q4',
    language: 'auto',
    words,
    speakers: [],
    completed: [],
    complete: false,
    savedAt: 0,
    revision,
  };
}

const editDoc = (text: string): ProjectDoc =>
  projectDoc(0, [{ text, start: 0, end: 1, speaker: 0 }]);

const refMedia = (ref: string): ReferenceMedia => ({
  source: 'reference',
  name: `${ref}.mp3`,
  ref,
  url: `/api/media/${ref}`,
  size: 100,
  video: false,
  release: vi.fn(),
});

describe('ProjectSync', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('F4: a missing stored project (404) is not reported as an error', async () => {
    stubFetch(() => resp(404));
    TestBed.configureTestingModule({});
    const sync = TestBed.inject(ProjectSync);
    const doc = await sync.begin('rA');
    expect(sync.ref()).toBe('rA');
    expect(doc).toBeNull();
    expect(sync.status()).not.toBe('error');
  });

  it('F3: overwrite sends the freshly fetched revision, not a stale one', async () => {
    let gets = 0;
    const calls = stubFetch((_url, init) => {
      if (init?.method === 'PUT') return resp(200, projectDoc(8));
      gets += 1;
      return resp(200, projectDoc(gets === 1 ? 5 : 7));
    });
    TestBed.configureTestingModule({});
    const sync = TestBed.inject(ProjectSync);
    await sync.begin('rA');
    sync.schedule(editDoc('hi'));
    const ok = await sync.overwrite();
    const put = calls.find((c) => c.method === 'PUT');
    expect(ok).toBe(true);
    expect(put?.body).toMatchObject({ revision: 7 });
  });

  it('F5: opening a local file detaches the previous media project', async () => {
    stubFetch(() => resp(404));
    TestBed.configureTestingModule({});
    const session = TestBed.inject(MediaSessionService);
    const sync = TestBed.inject(ProjectSync);
    const create = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:test');
    try {
      session.openReference(refMedia('rA'));
      await Promise.resolve();
      expect(sync.ref()).toBe('rA');
      session.openLocalFile(new File([new Uint8Array(4)], 'other.wav'));
      expect(sync.ref()).toBeNull();
    } finally {
      URL.createObjectURL = create;
    }
  });

  it('F2: openReference loads the stored project into the editor', async () => {
    stubFetch((_url, init) =>
      init?.method === 'PUT'
        ? resp(200, projectDoc(1))
        : resp(200, projectDoc(3, [{ text: 'hello', start: 0, end: 1, speaker: 0 }])),
    );
    TestBed.configureTestingModule({});
    const session = TestBed.inject(MediaSessionService);
    const create = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:test');
    try {
      session.openReference(refMedia('rA'));
      await new Promise((r) => setTimeout(r, 0));
      expect(session.words().map((w) => w.text)).toEqual(['hello']);
    } finally {
      URL.createObjectURL = create;
    }
  });

  it('D1: a conflict keeps the unsaved document so overwrite can retry it', async () => {
    const calls = controlledFetch();
    TestBed.configureTestingModule({});
    const sync = TestBed.inject(ProjectSync);
    void sync.begin('rA');
    await tick();
    calls[0].deferred.resolve(resp(200, projectDoc(5)));
    await tick();
    sync.schedule(editDoc('edit'));
    void sync.flush();
    await tick();
    calls[1].deferred.resolve(resp(409));
    await tick();
    expect(sync.hasPending()).toBe(true);
    expect(sync.status()).toBe('conflict');
    const done = sync.overwrite();
    await tick();
    calls[2].deferred.resolve(resp(200, projectDoc(6)));
    await tick();
    calls[3].deferred.resolve(resp(200, projectDoc(7)));
    expect(await done).toBe(true);
    expect(calls[3].body).toMatchObject({ revision: 6 });
  });

  it('D2: a failed save sets error, keeps the document and retries', async () => {
    const calls = controlledFetch();
    TestBed.configureTestingModule({});
    const sync = TestBed.inject(ProjectSync);
    void sync.begin('rA');
    await tick();
    calls[0].deferred.resolve(resp(200, projectDoc(5)));
    await tick();
    sync.schedule(editDoc('edit'));
    void sync.flush();
    await tick();
    calls[1].deferred.reject(new Error('net'));
    await tick();
    expect(sync.status()).toBe('error');
    expect(sync.hasPending()).toBe(true);
    void sync.retry();
    await tick();
    calls[2].deferred.resolve(resp(200, projectDoc(6)));
    await tick();
    expect(sync.status()).toBe('saved');
  });

  it('D3: sends one PUT at a time and the next with the new revision', async () => {
    const calls = controlledFetch();
    TestBed.configureTestingModule({});
    const sync = TestBed.inject(ProjectSync);
    void sync.begin('rA');
    await tick();
    calls[0].deferred.resolve(resp(200, projectDoc(5)));
    await tick();
    sync.schedule(editDoc('a'));
    void sync.flush();
    await tick();
    sync.schedule(editDoc('b'));
    calls[1].deferred.resolve(resp(200, projectDoc(6)));
    await tick();
    expect(calls.length).toBe(3);
    expect(calls[1].body).toMatchObject({ revision: 5 });
    expect(calls[2].body).toMatchObject({ revision: 6 });
    calls[2].deferred.resolve(resp(200, projectDoc(7)));
    await tick();
  });

  it('B1: an old in-flight save and a new session load do not mix status or revision', async () => {
    const calls = controlledFetch();
    TestBed.configureTestingModule({});
    const session = TestBed.inject(MediaSessionService);
    const sync = TestBed.inject(ProjectSync);
    const create = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:test');
    try {
      void session.openReference(refMedia('rA'));
      await tick();
      calls[0].deferred.resolve(resp(200, projectDoc(5, [])));
      await tick();
      sync.schedule(editDoc('a'));
      void sync.flush();
      await tick();
      // Old PUT in flight; switch to a new reference whose load is pending.
      void session.openReference(refMedia('rB'));
      await tick();
      calls[1].deferred.resolve(resp(200, projectDoc(6)));
      await tick();
      expect(sync.ref()).toBe('rB');
      expect(sync.status()).toBe('saving');
      calls[2].deferred.resolve(resp(200, projectDoc(9, [])));
      await tick();
      expect(sync.status()).toBe('saved');
      sync.schedule(editDoc('b'));
      void sync.flush();
      await tick();
      const put = calls.find(
        (c) =>
          c.method === 'PUT' &&
          (c.body as { words: Array<{ text: string }> }).words[0]?.text === 'b',
      );
      expect(put?.body).toMatchObject({ revision: 9 });
      calls[3].deferred.resolve(resp(200, projectDoc(10)));
      await tick();
    } finally {
      URL.createObjectURL = create;
    }
  });

  it('C1: the project load wins over a stale IndexedDB transcript and no old PUT is sent', async () => {
    const calls = controlledFetch();
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
    const store = TestBed.inject(SessionStore);
    vi.spyOn(store, 'fingerprint').mockResolvedValue('fp-old');
    vi.spyOn(store, 'findByFingerprint').mockResolvedValue({
      key: 'fp-old',
      words: [{ id: 0, text: 'old', start: 0, end: 1, speaker: 0 }],
      completedBlocks: [],
      speakers: [],
      complete: true,
      peaks: [],
    } as never);
    const session = TestBed.inject(MediaSessionService);
    const create = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:test');
    try {
      void session.openReference(refMedia('rA'));
      await tick();
      // The project GET is still pending: the stale transcript must not land yet.
      expect(session.words().map((w) => w.text)).toEqual([]);
      calls[0].deferred.resolve(
        resp(200, projectDoc(2, [{ text: 'new', start: 0, end: 1, speaker: 0 }])),
      );
      await tick();
      expect(session.words().map((w) => w.text)).toEqual(['new']);
      expect(calls.every((c) => c.method === 'GET')).toBe(true);
    } finally {
      URL.createObjectURL = create;
    }
  });

  it('C2: with no stored project the legacy IndexedDB transcript is still restored', async () => {
    const calls = controlledFetch();
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
    const store = TestBed.inject(SessionStore);
    vi.spyOn(store, 'fingerprint').mockResolvedValue('fp-old');
    vi.spyOn(store, 'findByFingerprint').mockResolvedValue({
      key: 'fp-old',
      words: [{ id: 0, text: 'old', start: 0, end: 1, speaker: 0 }],
      completedBlocks: [],
      speakers: [],
      complete: true,
      peaks: [],
    } as never);
    const session = TestBed.inject(MediaSessionService);
    const create = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:test');
    try {
      void session.openReference(refMedia('rA'));
      await tick();
      calls[0].deferred.resolve(resp(404));
      await tick();
      expect(session.words().map((w) => w.text)).toEqual(['old']);
    } finally {
      URL.createObjectURL = create;
    }
  });

  it('E1: after a failed project load nothing is written until a successful reload', async () => {
    const calls = controlledFetch();
    TestBed.configureTestingModule({});
    const sync = TestBed.inject(ProjectSync);
    void sync.begin('rA');
    await tick();
    calls[0].deferred.reject(new Error('boom'));
    await tick();
    expect(sync.status()).toBe('error');
    sync.schedule(editDoc('edit'));
    expect(sync.hasPending()).toBe(false);
    expect(calls.length).toBe(1);
    void sync.retry();
    await tick();
    calls[1].deferred.resolve(resp(200, projectDoc(3, [])));
    await tick();
    expect(sync.status()).toBe('saved');
    sync.schedule(editDoc('edit'));
    void sync.flush();
    await tick();
    expect(calls.length).toBe(3);
    expect(calls[2].method).toBe('PUT');
    calls[2].deferred.resolve(resp(200, projectDoc(4)));
    await tick();
  });

  it('D7: keeps an edit made while the project is still loading', async () => {
    const calls = controlledFetch();
    TestBed.configureTestingModule({});
    const sync = TestBed.inject(ProjectSync);
    void sync.begin('rA');
    await tick();
    sync.schedule(editDoc('edit'));
    expect(sync.hasPending()).toBe(true);
    calls[0].deferred.resolve(resp(200, projectDoc(3, [])));
    await tick();
    expect(calls.length).toBe(2);
    expect(calls[1].body).toMatchObject({
      words: [{ text: 'edit', start: 0, end: 1, speaker: 0 }],
    });
    calls[1].deferred.resolve(resp(200, projectDoc(4)));
    await tick();
  });
});

describe('MediaSession project regressions', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('D4: releases the reference only after the pending save settles', async () => {
    const calls = controlledFetch();
    TestBed.configureTestingModule({});
    const session = TestBed.inject(MediaSessionService);
    const sync = TestBed.inject(ProjectSync);
    const release = vi.fn();
    const media = { ...refMedia('rA'), release };
    const create = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:test');
    try {
      void session.openReference(media);
      await tick();
      calls[0].deferred.resolve(resp(200, projectDoc(1, [])));
      await tick();
      sync.schedule(editDoc('edit'));
      expect(sync.hasPending()).toBe(true);
      session.openLocalFile(new File([new Uint8Array(4)], 'other.wav'));
      // The save is still in flight, so the reference must not be released yet.
      expect(release).not.toHaveBeenCalled();
      expect(calls.length).toBe(2);
      calls[1].deferred.resolve(resp(200, projectDoc(2)));
      await tick();
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      URL.createObjectURL = create;
    }
  });

  it('D5: opening without a stored project creates no empty file', async () => {
    const calls = controlledFetch();
    TestBed.configureTestingModule({});
    const session = TestBed.inject(MediaSessionService);
    const sync = TestBed.inject(ProjectSync);
    const create = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:test');
    try {
      void session.openReference(refMedia('rA'));
      await tick();
      calls[0].deferred.resolve(resp(404));
      await tick();
      expect(sync.hasPending()).toBe(false);
      expect(calls.every((c) => c.method === 'GET')).toBe(true);
    } finally {
      URL.createObjectURL = create;
    }
  });

  it('D6: restores completion and language from the stored project', async () => {
    const doc = { ...projectDoc(1, [{ text: 'w', start: 0, end: 1, speaker: 0 }]), language: 'en' };
    stubFetch(() => resp(200, doc));
    TestBed.configureTestingModule({});
    const session = TestBed.inject(MediaSessionService);
    const create = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:test');
    try {
      session.openReference(refMedia('rA'));
      await new Promise((r) => setTimeout(r, 0));
      expect(session.isPartial()).toBe(true);
      expect(session.language()).toBe('en');
    } finally {
      URL.createObjectURL = create;
    }
  });
});
