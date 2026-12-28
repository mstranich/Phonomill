import { Injectable, signal } from '@angular/core';
import { ProjectCue } from './project-sync.service';

export interface LiveRecordingWord {
  readonly id: number;
  text: string;
  start: number;
  end: number;
  speaker: number;
}

export interface LiveRecordingMeta {
  key: string;
  name: string;
  model: string;
  language: string;
  savedAt: number;
  complete: boolean;
  durationSec?: number;
  speakerCount?: number;
  undecidedLive?: boolean;
  hasAudio?: boolean;
  audioBytes?: number;
}

export interface LiveRecordingDoc extends LiveRecordingMeta {
  words: LiveRecordingWord[];
  speakers: string[];
  audioBlob?: Blob;
  peaks?: number[];
  cues?: ProjectCue[];
}

const DB_NAME = 'phonomill-live';
const STORE = 'recordings';

/**
 * Encapsulates IndexedDB exclusively for live recordings (audio blob, words,
 * speakers, peaks, and the pending keep/discard decision). File projects use
 * `.json` via ProjectSync and never touch this store.
 */
@Injectable({ providedIn: 'root' })
export class LiveRecordingStore {
  readonly recordings = signal<LiveRecordingMeta[]>([]);
  readonly loaded = signal(false);
  readonly error = signal<string | null>(null);

  async refresh(): Promise<void> {
    if (typeof indexedDB === 'undefined') {
      this.recordings.set([]);
      this.loaded.set(true);
      return;
    }
    try {
      const rows = await this.readAll();
      rows.sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
      this.recordings.set(rows);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not read live recordings.');
      this.recordings.set([]);
    } finally {
      this.loaded.set(true);
    }
  }

  async saveRecording(
    meta: {
      key: string;
      name: string;
      model: string;
      language?: string;
      complete: boolean;
      savedAt?: number;
      durationSec?: number;
      undecidedLive?: boolean;
    },
    words: readonly LiveRecordingWord[],
    speakers: readonly string[],
    opts?: {
      audioBlob?: Blob;
      peaks?: number[];
      cues?: ProjectCue[];
    },
  ): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    await new Promise<void>((resolve) => {
      try {
        const req = this.openDb();
        req.onerror = () => {
          this.error.set('Could not open storage to save the live recording.');
          resolve();
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction([STORE], 'readwrite');
          const store = tx.objectStore(STORE);
          const getReq = store.get(meta.key);
          getReq.onsuccess = () => {
            const existing = getReq.result as LiveRecordingDoc | undefined;
            const audioBlob = opts?.audioBlob ?? existing?.audioBlob;
            const peaks = opts?.peaks ?? existing?.peaks;
            const maxWordEnd = words.reduce((m, w) => Math.max(m, w.end), 0);
            const durationSec =
              meta.durationSec ??
              existing?.durationSec ??
              (maxWordEnd > 0 ? maxWordEnd : undefined);
            const doc: LiveRecordingDoc = {
              key: meta.key,
              name: meta.name,
              model: meta.model,
              language: meta.language ?? 'auto',
              savedAt: meta.savedAt ?? Date.now(),
              complete: meta.complete,
              durationSec,
              speakerCount: speakers.length,
              undecidedLive: meta.undecidedLive ?? existing?.undecidedLive,
              hasAudio: Boolean(audioBlob),
              audioBytes: audioBlob?.size ?? 0,
              words: words.map((w) => ({
                id: w.id,
                text: w.text,
                start: w.start,
                end: w.end,
                speaker: w.speaker,
              })),
              speakers: [...speakers],
              ...(audioBlob ? { audioBlob } : {}),
              ...(peaks ? { peaks } : {}),
              ...(opts?.cues ?? existing?.cues ? { cues: opts?.cues ?? existing?.cues } : {}),
            };
            store.put(doc);
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => {
            this.error.set(tx.error?.message || 'Failed to save live recording.');
            resolve();
          };
          tx.onabort = () => {
            this.error.set(tx.error?.message || 'Saving live recording was aborted.');
            resolve();
          };
        };
      } catch (err) {
        this.error.set(err instanceof Error ? err.message : 'Failed to save live recording.');
        resolve();
      }
    });
    void this.refresh();
  }

  async updateCues(key: string, cues: ProjectCue[]): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    await new Promise<void>((resolve) => {
      try {
        const req = this.openDb();
        req.onerror = () => resolve();
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction([STORE], 'readwrite');
          const store = tx.objectStore(STORE);
          const getReq = store.get(key);
          getReq.onsuccess = () => {
            const existing = getReq.result as LiveRecordingDoc | undefined;
            if (!existing) return;
            store.put({ ...existing, cues });
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        };
      } catch {
        resolve();
      }
    });
  }

  async renameRecording(key: string, name: string): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    await new Promise<void>((resolve) => {
      try {
        const req = this.openDb();
        req.onerror = () => resolve();
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction([STORE], 'readwrite');
          const store = tx.objectStore(STORE);
          const getReq = store.get(key);
          getReq.onsuccess = () => {
            const existing = getReq.result as LiveRecordingDoc | undefined;
            if (!existing) return;
            store.put({ ...existing, name });
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        };
      } catch {
        resolve();
      }
    });
    void this.refresh();
  }

  async updateSpeakers(
    key: string,
    words: readonly LiveRecordingWord[],
    speakers: readonly string[],
  ): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    await new Promise<void>((resolve) => {
      try {
        const req = this.openDb();
        req.onerror = () => {
          this.error.set('Could not open storage to update speakers.');
          resolve();
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction([STORE], 'readwrite');
          const store = tx.objectStore(STORE);
          const getReq = store.get(key);
          getReq.onsuccess = () => {
            const existing = getReq.result as LiveRecordingDoc | undefined;
            if (!existing) return;
            const keepExistingWords = existing.complete && words.length !== existing.words.length;
            const nextWords = keepExistingWords
              ? existing.words
              : existing.complete
                ? existing.words.map((w, i) => ({ ...w, speaker: words[i]?.speaker ?? w.speaker }))
                : words.map((w) => ({
                    id: w.id,
                    text: w.text,
                    start: w.start,
                    end: w.end,
                    speaker: w.speaker,
                  }));
            store.put({
              ...existing,
              words: nextWords,
              speakers: [...speakers],
              speakerCount: speakers.length,
              savedAt: Date.now(),
            });
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => {
            this.error.set(tx.error?.message || 'Failed to save speaker changes.');
            resolve();
          };
        };
      } catch (err) {
        this.error.set(err instanceof Error ? err.message : 'Failed to save speaker changes.');
        resolve();
      }
    });
  }

  async loadRecording(key: string): Promise<LiveRecordingDoc | null> {
    if (typeof indexedDB === 'undefined') return null;
    return new Promise((resolve) => {
      try {
        const req = this.openDb();
        req.onerror = () => resolve(null);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) {
            resolve(null);
            return;
          }
          const tx = db.transaction([STORE], 'readonly');
          const getReq = tx.objectStore(STORE).get(key);
          getReq.onsuccess = () => resolve((getReq.result as LiveRecordingDoc) ?? null);
          getReq.onerror = () => resolve(null);
        };
      } catch {
        resolve(null);
      }
    });
  }

  async deleteRecording(key: string): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    await new Promise<void>((resolve) => {
      try {
        const req = this.openDb();
        req.onerror = () => resolve();
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction([STORE], 'readwrite');
          tx.objectStore(STORE).delete(key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => {
            this.error.set(tx.error?.message || 'Failed to delete live recording.');
            resolve();
          };
        };
      } catch (err) {
        this.error.set(err instanceof Error ? err.message : 'Failed to delete live recording.');
        resolve();
      }
    });
    await this.refresh();
  }

  private openDb(): IDBOpenDBRequest {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'key' });
      }
    };
    return req;
  }

  private readAll(): Promise<LiveRecordingMeta[]> {
    return new Promise((resolve) => {
      try {
        const req = this.openDb();
        req.onerror = () => resolve([]);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) {
            resolve([]);
            return;
          }
          const tx = db.transaction([STORE], 'readonly');
          const getAll = tx.objectStore(STORE).getAll();
          getAll.onsuccess = () => {
            const docs = (getAll.result as LiveRecordingDoc[]) ?? [];
            resolve(
              docs.map(
                ({
                  key,
                  name,
                  model,
                  language,
                  savedAt,
                  complete,
                  durationSec,
                  speakerCount,
                  undecidedLive,
                  hasAudio,
                  audioBytes,
                }) => ({
                  key,
                  name,
                  model,
                  language,
                  savedAt,
                  complete,
                  durationSec,
                  speakerCount,
                  undecidedLive,
                  hasAudio,
                  audioBytes,
                }),
              ),
            );
          };
          getAll.onerror = () => resolve([]);
        };
      } catch {
        resolve([]);
      }
    });
  }
}
