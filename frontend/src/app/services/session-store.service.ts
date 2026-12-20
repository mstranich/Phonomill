import { Injectable, signal } from '@angular/core';
import { ByteSource } from '../utils/byte-source';

export interface StoredWord {
  readonly id: number;
  text: string;
  start: number;
  end: number;
  speaker: number;
}

export interface SavedTranscript {
  key: string;
  name: string;
  model: string;
  language: string;
  savedAt: number;
  complete: boolean;
  durationSec?: number;
  stoppedAtSec?: number;
  speakerCount?: number;
  isLive?: boolean;
  undecidedLive?: boolean;
  hasAudio?: boolean;
  audioBytes?: number;
}

export interface StoredDocument extends SavedTranscript {
  words: StoredWord[];
  speakers: string[];
  audioBlob?: Blob;
  peaks?: number[];
  completedBlocks?: Array<{ start: number; end: number }>;
}

export interface LegacyMeta {
  key: string;
  name?: string;
  model?: string;
  language?: string;
  savedAt?: number;
  complete?: boolean;
}

export interface LegacyChunk {
  key: string;
  start: number;
  end: number;
  text?: string;
  words?: Array<{ text: string; start: number; end: number }>;
}

export interface LegacySpeakerRecord {
  key: string;
  state?: { clusters?: Array<{ name?: string; into?: number | null }> };
  labels?: Array<[number, Array<number | null> | null]>;
}

export function parseLegacyTranscript(
  meta: LegacyMeta,
  chunks: readonly LegacyChunk[],
  spk?: LegacySpeakerRecord,
): StoredDocument {
  const clusters = spk?.state?.clusters ?? [];
  const resolveCluster = (id: number): number => {
    let cur = id;
    const seen = new Set<number>();
    while (cur >= 0 && cur < clusters.length && clusters[cur]?.into != null && !seen.has(cur)) {
      seen.add(cur);
      cur = clusters[cur].into as number;
    }
    return cur;
  };

  const canonicalIds: number[] = [];
  const canonicalIndex = new Map<number, number>();
  for (let i = 0; i < clusters.length; i++) {
    const root = resolveCluster(i);
    if (!canonicalIndex.has(root)) {
      canonicalIndex.set(root, canonicalIds.length);
      canonicalIds.push(root);
    }
  }
  const mapSpeaker = (raw: number | null | undefined): number => {
    if (raw == null || raw < 0) return 0;
    const root = resolveCluster(raw);
    return canonicalIndex.get(root) ?? 0;
  };

  const sortedChunks = [...chunks].sort((a, b) => a.start - b.start);
  const labelPairs = spk?.labels ?? [];
  const words: StoredWord[] = [];
  for (const c of sortedChunks) {
    const pair = labelPairs.find(([s]) => Math.abs(s - c.start) < 1e-3);
    const wordSpks = pair?.[1] ?? null;
    if (c.words && c.words.length > 0) {
      c.words.forEach((w, idx) => {
        words.push({
          id: words.length,
          text: w.text,
          start: w.start,
          end: w.end,
          speaker: mapSpeaker(wordSpks?.[idx]),
        });
      });
    } else if (c.text?.trim()) {
      words.push({
        id: words.length,
        text: c.text.trim(),
        start: c.start,
        end: c.end,
        speaker: mapSpeaker(wordSpks?.[0]),
      });
    }
  }
  const speakers =
    canonicalIds.length > 0
      ? canonicalIds.map((root, i) => {
          const name = clusters[root]?.name;
          return name && name.trim() ? name.trim() : `Speaker ${i + 1}`;
        })
      : ['Speaker 1'];
  const keyParts = meta.key.split('|');
  const modelFromKey = keyParts.length >= 2 && keyParts[1] ? keyParts[1] : 'q4';
  const langFromKey = keyParts.length >= 3 && keyParts[2] ? keyParts[2] : 'auto';
  return {
    key: meta.key,
    name: meta.name || meta.key,
    model: meta.model || modelFromKey,
    language: meta.language || langFromKey,
    savedAt: meta.savedAt ?? Date.now(),
    complete: Boolean(meta.complete),
    durationSec: words.reduce((m, w) => Math.max(m, w.end), 0),
    stoppedAtSec: !meta.complete ? sortedChunks.reduce((m, c) => Math.max(m, c.end), 0) : undefined,
    speakerCount: speakers.length,
    words,
    speakers,
    completedBlocks: sortedChunks.map((c) => ({ start: c.start, end: c.end })),
  };
}

const DB_NAME = 'earforge-ng';
const STORE = 'documents';
const LEGACY_DB = 'earforge';
const DELETED_KEY = 'earforge-ng:deleted';

@Injectable({ providedIn: 'root' })
export class SessionStore {
  readonly transcripts = signal<SavedTranscript[]>([]);
  readonly loaded = signal(false);
  readonly error = signal<string | null>(null);

  private legacyImported = false;

  /** Size plus the first and last MB, so identical bytes hash the same whatever the source. */
  async fingerprint(source: ByteSource): Promise<string> {
    const MB = 1 << 20;
    const size = new Uint8Array(new Float64Array([source.size]).buffer);
    const head = new Uint8Array(await source.slice(0, MB).arrayBuffer());
    const tail = new Uint8Array(await source.slice(Math.max(MB, source.size - MB)).arrayBuffer());
    const bytes = new Uint8Array(size.length + head.length + tail.length);
    bytes.set(size, 0);
    bytes.set(head, size.length);
    bytes.set(tail, size.length + head.length);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(hash.subarray(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  async refresh(): Promise<void> {
    if (typeof indexedDB === 'undefined') {
      this.transcripts.set([]);
      this.loaded.set(true);
      return;
    }
    try {
      const rows = await this.readAll();
      rows.sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
      this.transcripts.set(rows);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not read local storage.');
      this.transcripts.set([]);
    } finally {
      this.loaded.set(true);
    }
  }

  async saveTranscript(
    meta: {
      key: string;
      name: string;
      model: string;
      language?: string;
      complete: boolean;
      savedAt?: number;
      durationSec?: number;
      stoppedAtSec?: number;
      isLive?: boolean;
      undecidedLive?: boolean;
    },
    words: readonly StoredWord[],
    speakers: readonly string[],
    opts?: {
      preserveComplete?: boolean;
      audioBlob?: Blob;
      peaks?: number[];
      completedBlocks?: Array<{ start: number; end: number }>;
    },
  ): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    await new Promise<void>((resolve) => {
      try {
        const req = this.openDb();
        req.onerror = () => {
          this.error.set('Could not open local storage to save the transcript.');
          resolve();
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction([STORE], 'readwrite');
          const store = tx.objectStore(STORE);
          const getReq = store.get(meta.key);
          getReq.onsuccess = () => {
            const existing = getReq.result as StoredDocument | undefined;
            if (opts?.preserveComplete && existing?.complete && !meta.complete) {
              return;
            }
            const audioBlob = opts?.audioBlob ?? existing?.audioBlob;
            const peaks = opts?.peaks ?? existing?.peaks;
            const completedBlocks = opts?.completedBlocks ?? existing?.completedBlocks;
            const maxWordEnd = words.reduce((m, w) => Math.max(m, w.end), 0);
            const durationSec =
              meta.durationSec ??
              existing?.durationSec ??
              (maxWordEnd > 0 ? maxWordEnd : undefined);
            const stoppedAtSec = meta.complete
              ? undefined
              : (meta.stoppedAtSec ??
                completedBlocks?.reduce((m, b) => Math.max(m, b.end), 0) ??
                maxWordEnd);
            const doc: StoredDocument = {
              key: meta.key,
              name: meta.name,
              model: meta.model,
              language: meta.language ?? 'auto',
              savedAt: meta.savedAt ?? Date.now(),
              complete: meta.complete,
              durationSec,
              ...(stoppedAtSec ? { stoppedAtSec } : {}),
              speakerCount: speakers.length,
              isLive: meta.isLive ?? existing?.isLive,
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
              ...(completedBlocks ? { completedBlocks } : {}),
            };
            store.put(doc);
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => {
            this.error.set(tx.error?.message || 'Failed to save transcript locally.');
            resolve();
          };
          tx.onabort = () => {
            this.error.set(tx.error?.message || 'Saving transcript was aborted.');
            resolve();
          };
        };
      } catch (err) {
        this.error.set(err instanceof Error ? err.message : 'Failed to save transcript locally.');
        resolve();
      }
    });
    void this.refresh();
  }

  async updateSpeakers(
    key: string,
    words: readonly StoredWord[],
    speakers: readonly string[],
  ): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    await new Promise<void>((resolve) => {
      try {
        const req = this.openDb();
        req.onerror = () => {
          this.error.set('Could not open local storage to update speakers.');
          resolve();
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction([STORE], 'readwrite');
          const store = tx.objectStore(STORE);
          const getReq = store.get(key);
          getReq.onsuccess = () => {
            const existing = getReq.result as StoredDocument | undefined;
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

  async deleteTranscript(key: string): Promise<void> {
    this.markDeleted(key);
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
            this.error.set(tx.error?.message || 'Failed to delete saved item.');
            resolve();
          };
        };
      } catch (err) {
        this.error.set(err instanceof Error ? err.message : 'Failed to delete saved item.');
        resolve();
      }
    });
    await this.refresh();
  }

  async findByFingerprint(fp: string, model: string): Promise<StoredDocument | null> {
    const key = `${fp}|${model}|auto|verbatim`;
    const exact = await this.loadTranscript(key);
    if (exact) return exact;
    const rows = this.transcripts().filter((r) => r.key.startsWith(`${fp}|`));
    if (rows.length === 0) return null;
    rows.sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
    return this.loadTranscript(rows[0].key);
  }

  async loadTranscript(key: string): Promise<StoredDocument | null> {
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
          getReq.onsuccess = () => resolve((getReq.result as StoredDocument) ?? null);
          getReq.onerror = () => resolve(null);
        };
      } catch {
        resolve(null);
      }
    });
  }

  /**
   * Read-only one-way import from legacy `earforge` IndexedDB into `earforge-ng`.
   * Never writes to or deletes from the legacy database.
   */
  async importLegacyOnce(): Promise<void> {
    if (this.legacyImported || typeof indexedDB === 'undefined') return;
    this.legacyImported = true;
    const deleted = this.getDeletedKeys();
    const legacyDocs = await this.readLegacyDocs();
    for (const doc of legacyDocs) {
      if (deleted.has(doc.key)) continue;
      const existing = await this.loadTranscript(doc.key);
      const hasBrokenSpeakers = Boolean(
        existing?.speakers.some((s) => /^\d+(,\d+)+$/.test(s)) ||
        existing?.words.some((w) => w.speaker == null),
      );
      if (!existing || hasBrokenSpeakers) {
        await this.saveTranscript(
          {
            key: doc.key,
            name: doc.name,
            model: doc.model,
            language: doc.language,
            complete: doc.complete,
            savedAt: doc.savedAt,
          },
          doc.words,
          doc.speakers,
          { completedBlocks: doc.completedBlocks },
        );
      }
    }
  }

  getDeletedKeys(): Set<string> {
    try {
      const raw = localStorage.getItem(DELETED_KEY);
      return new Set(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
      return new Set();
    }
  }

  private markDeleted(key: string): void {
    try {
      const set = this.getDeletedKeys();
      set.add(key);
      localStorage.setItem(DELETED_KEY, JSON.stringify([...set]));
    } catch {
      // ignore storage quota / private mode
    }
  }

  private readLegacyDocs(): Promise<StoredDocument[]> {
    return new Promise((resolve) => {
      try {
        const req = indexedDB.open(LEGACY_DB, 3);
        req.onupgradeneeded = () => {
          // Do not create or mutate the legacy DB if it doesn't exist yet.
          req.transaction?.abort();
        };
        req.onerror = () => resolve([]);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('transcripts')) {
            db.close();
            resolve([]);
            return;
          }
          const stores = ['transcripts'];
          if (db.objectStoreNames.contains('chunks')) stores.push('chunks');
          if (db.objectStoreNames.contains('speakers')) stores.push('speakers');
          const tx = db.transaction(stores, 'readonly');
          const metaReq = tx.objectStore('transcripts').getAll();
          const chunkReq = db.objectStoreNames.contains('chunks')
            ? tx.objectStore('chunks').getAll()
            : null;
          const spkReq = db.objectStoreNames.contains('speakers')
            ? tx.objectStore('speakers').getAll()
            : null;
          tx.oncomplete = () => {
            const metas = (metaReq.result ?? []) as LegacyMeta[];
            const chunks = (chunkReq?.result ?? []) as LegacyChunk[];
            const spks = (spkReq?.result ?? []) as LegacySpeakerRecord[];
            const spkMap = new Map(spks.map((s) => [s.key, s]));
            const out: StoredDocument[] = metas.map((m) =>
              parseLegacyTranscript(
                m,
                chunks.filter((c) => c.key === m.key),
                spkMap.get(m.key),
              ),
            );
            db.close();
            resolve(out);
          };
          tx.onerror = () => {
            db.close();
            resolve([]);
          };
        };
      } catch {
        resolve([]);
      }
    });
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

  private readAll(): Promise<SavedTranscript[]> {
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
            const docs = (getAll.result as StoredDocument[]) ?? [];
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
                  stoppedAtSec,
                  speakerCount,
                  isLive,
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
                  stoppedAtSec,
                  speakerCount,
                  isLive,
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
