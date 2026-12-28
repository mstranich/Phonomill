import { Injectable, computed, signal } from '@angular/core';

export type ProjectStatus = 'off' | 'saved' | 'saving' | 'error' | 'conflict';

export interface ProjectWord {
  text: string;
  start: number;
  end: number;
  speaker: number;
  /** Index into ProjectDoc.models. */
  model?: number;
}

export interface ProjectBlock {
  start: number;
  end: number;
  model?: number;
}

/** A speech model release, identified by its repository, revision and file hashes. */
export interface ProjectModel {
  id: string;
  key: string;
  repo: string;
  revision: string;
}

export interface ProjectCue {
  id: number;
  start: number;
  end: number;
  lines: string[];
  from: number;
  to: number;
  speaker: number;
}

export interface ProjectDoc {
  version: 1;
  media: { name: string; fingerprint?: string; size?: number };
  duration: number;
  model: string;
  models?: ProjectModel[];
  language: string;
  words: ProjectWord[];
  speakers: string[];
  completed: ProjectBlock[];
  complete: boolean;
  cues?: ProjectCue[];
  savedAt: number;
  revision: number;
}

export type ProjectSaveResult =
  | { status: 'ok'; doc: ProjectDoc }
  | { status: 'conflict' }
  | { status: 'error'; message?: string };

export interface ProjectStore {
  load(): Promise<ProjectDoc | null>;
  save(doc: ProjectDoc, revision: number): Promise<ProjectSaveResult>;
}

const SAVE_DELAY_MS = 800;

/** Content identity of a project, ignoring server-owned revision/savedAt. */
function contentKey(doc: ProjectDoc): string {
  return JSON.stringify([
    doc.media.name,
    doc.duration,
    doc.model,
    doc.models ?? [],
    doc.language,
    doc.words,
    doc.speakers,
    doc.completed,
    doc.complete,
    doc.cues ?? [],
  ]);
}

async function getProject(ref: string): Promise<ProjectDoc | null> {
  const res = await fetch(`/api/media/${encodeURIComponent(ref)}/project`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GET project failed (${res.status})`);
  return (await res.json()) as ProjectDoc;
}

class HttpProjectStore implements ProjectStore {
  constructor(private readonly ref: string) {}

  load(): Promise<ProjectDoc | null> {
    return getProject(this.ref);
  }

  async save(doc: ProjectDoc, revision: number): Promise<ProjectSaveResult> {
    let res: Response;
    try {
      res = await fetch(`/api/media/${encodeURIComponent(this.ref)}/project`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Phonomill': '1' },
        body: JSON.stringify({ ...doc, revision }),
      });
    } catch {
      return { status: 'error' };
    }
    if (res.status === 409) {
      return { status: 'conflict' };
    }
    if (!res.ok) {
      return { status: 'error' };
    }
    return { status: 'ok', doc: (await res.json()) as ProjectDoc };
  }
}

/**
 * Per-document sync state. One instance is owned by an opened reference; an old
 * session never touches a newer one because all state lives here, not on the
 * shared ProjectSync.
 */
export class ProjectSession {
  readonly status = signal<ProjectStatus>('off');

  readonly loading = signal(false);

  private pending: ProjectDoc | null = null;
  private revision = 0;
  private savedKey: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private drainPromise: Promise<void> | null = null;
  private loaded = false;
  private loadFailed = false;
  private readonly store: ProjectStore;

  constructor(
    readonly ref: string,
    storeOrRelease?: ProjectStore | (() => void),
    private readonly release?: () => void,
  ) {
    if (typeof storeOrRelease === 'function' || storeOrRelease === undefined) {
      this.store = new HttpProjectStore(ref);
      this.release = storeOrRelease;
    } else {
      this.store = storeOrRelease;
    }
  }

  /** Fetch the stored project and adopt its revision. */
  async load(): Promise<ProjectDoc | null> {
    this.loading.set(true);
    this.status.set('saving');
    try {
      const doc = await this.store.load();
      this.revision = doc?.revision ?? 0;
      this.loaded = !!doc;
      this.loadFailed = false;
      this.savedKey = doc ? contentKey(doc) : null;
      this.status.set(doc ? 'saved' : 'off');
      return doc;
    } catch {
      this.loadFailed = true;
      this.status.set('error');
      return null;
    } finally {
      this.loading.set(false);
      if (this.pending) void this.drain();
    }
  }

  schedule(doc: ProjectDoc): void {
    // Never create an empty project; only save real edits or an existing project.
    // After a failed load nothing is written until a successful reload.
    if (this.loadFailed) return;
    if (doc.words.length === 0 && !this.loaded) return;
    this.pending = doc;
    if (this.timer) clearTimeout(this.timer);
    this.status.set('saving');
    this.timer = setTimeout(() => void this.drain(), SAVE_DELAY_MS);
  }

  /** Resolves when nothing is in flight and nothing is pending, or a save failed. */
  flush(): Promise<void> {
    return this.drain();
  }

  retry(): Promise<void> {
    if (this.loadFailed) {
      return this.reload().then((doc) => (doc ? this.drain() : undefined));
    }
    return this.drain();
  }

  /** Flush, then release the reference. Never blocks the caller. */
  close(): Promise<void> {
    return this.drain().finally(() => this.release?.());
  }

  hasPending(): boolean {
    return this.pending !== null;
  }

  async reload(): Promise<ProjectDoc | null> {
    try {
      const doc = await this.store.load();
      if (!doc) return null;
      this.revision = doc.revision;
      this.loaded = true;
      this.loadFailed = false;
      this.savedKey = contentKey(doc);
      this.status.set('saved');
      return doc;
    } catch {
      this.status.set('error');
      return null;
    }
  }

  async overwrite(): Promise<boolean> {
    const doc = this.pending;
    if (!doc) return false;
    try {
      const latest = await this.store.load();
      if (!latest) return false;
      this.revision = latest.revision;
      return await this.put(doc);
    } catch {
      this.status.set('error');
      return false;
    }
  }

  /** One drain at a time; later callers join it so a newer edit is still sent. */
  private drain(): Promise<void> {
    if (this.drainPromise) return this.drainPromise;
    this.drainPromise = this.runDrain().finally(() => {
      this.drainPromise = null;
    });
    return this.drainPromise;
  }

  private async runDrain(): Promise<void> {
    while (this.pending && !this.loading()) {
      const doc = this.pending;
      const ok = await this.put(doc);
      // On failure keep pending so retry()/flush() can resend it; on success
      // clear it and re-check, since a newer edit may have arrived mid-PUT.
      if (!ok) return;
      if (this.pending === doc) this.pending = null;
    }
  }

  private async put(doc: ProjectDoc): Promise<boolean> {
    // Do not rewrite an unchanged project just because it was opened.
    if (this.loaded && this.savedKey === contentKey(doc)) {
      this.status.set('saved');
      return true;
    }
    const result = await this.store.save(doc, this.revision);
    if (result.status === 'conflict') {
      this.status.set('conflict');
      return false;
    }
    if (result.status === 'error') {
      this.status.set('error');
      return false;
    }
    this.revision = result.doc.revision;
    this.savedKey = contentKey(result.doc);
    this.status.set('saved');
    return true;
  }
}

/**
 * Keeps the JSON project beside the media in sync for documents opened by
 * reference. Holds only the current session and forwards to it.
 */
@Injectable({ providedIn: 'root' })
export class ProjectSync {
  constructor() {
    if (typeof window !== 'undefined') {
      // Desktop bridge flush hook; phonomill/desktop.py calls this on window close.
      (
        window as unknown as { __phonomillFlushProjects?: () => Promise<void> }
      ).__phonomillFlushProjects = () => this.session()?.flush() ?? Promise.resolve();
    }
  }

  readonly session = signal<ProjectSession | null>(null);
  readonly status = computed<ProjectStatus>(() => this.session()?.status() ?? 'off');
  readonly ref = computed<string | null>(() => this.session()?.ref ?? null);
  readonly loading = computed<boolean>(() => this.session()?.loading() ?? false);

  begin(ref: string | null, release?: () => void): Promise<ProjectDoc | null> {
    if (!ref) {
      this.session.set(null);
      return Promise.resolve(null);
    }
    const next = new ProjectSession(ref, new HttpProjectStore(ref), release);
    this.session.set(next);
    return next.load();
  }

  beginStore(id: string, store: ProjectStore, release?: () => void): Promise<ProjectDoc | null> {
    const next = new ProjectSession(id, store, release);
    this.session.set(next);
    return next.load();
  }

  /** Close the current session (flush, then release); never blocks the caller. */
  closeCurrent(): void {
    const current = this.session();
    this.session.set(null);
    if (current) void current.close();
  }

  schedule(doc: ProjectDoc): void {
    this.session()?.schedule(doc);
  }

  flush(): Promise<void> {
    return this.session()?.flush() ?? Promise.resolve();
  }

  retry(): Promise<void> {
    return this.session()?.retry() ?? Promise.resolve();
  }

  reload(): Promise<ProjectDoc | null> {
    return this.session()?.reload() ?? Promise.resolve(null);
  }

  overwrite(): Promise<boolean> {
    return this.session()?.overwrite() ?? Promise.resolve(false);
  }

  hasPending(): boolean {
    return this.session()?.hasPending() ?? false;
  }
}
