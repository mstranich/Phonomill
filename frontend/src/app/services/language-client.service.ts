import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export const DEFAULT_JOIN_THRESHOLD = 0.42;
const MIN_PHRASE_S = 1.0;
const SHORT_PHRASE_S = 0.6;
const PAUSE_S = 0.4;
const DIM = 256;

export interface TimedWordInput {
  text: string;
  start: number;
  end: number;
  speaker?: number;
  inherited?: boolean;
  manualSpeaker?: boolean;
}

interface PhraseBucket {
  words: TimedWordInput[];
  start: number;
  end: number;
  speaker?: number;
  inherited?: boolean;
}

interface PhraseRecord {
  start: number;
  end: number;
  print: Float32Array;
  isShort: boolean;
}

export function cosineSim(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function unitVec(v: Float32Array): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

export function splitPhrases(words: TimedWordInput[]): PhraseBucket[] {
  const out: PhraseBucket[] = [];
  let cur: PhraseBucket | null = null;
  words.forEach((w, i) => {
    const prev = words[i - 1];
    if (!cur || w.start - prev.end >= PAUSE_S || /[.?!。？！]$/.test(prev.text)) {
      cur = { words: [], start: w.start, end: w.end };
      out.push(cur);
    }
    cur.words.push(w);
    cur.end = w.end;
  });
  return out;
}

export class Diarizer {
  readonly clusters: Array<{ sum: Float32Array; n: number }> = [];
  private readonly prints: PhraseRecord[] = [];
  private lastSpeaker: number | null = null;

  constructor(
    private readonly embed: (pcm: Float32Array) => Promise<Float32Array | null>,
    private joinThreshold = DEFAULT_JOIN_THRESHOLD,
  ) {}

  threshold(): number {
    return this.joinThreshold;
  }

  speakerCount(): number {
    return Math.max(1, this.clusters.length);
  }

  async labelWords(
    words: TimedWordInput[],
    audioOf: (t0: number, t1: number) => Float32Array,
  ): Promise<void> {
    if (!words.length) return;
    const ps = splitPhrases(words);
    for (const p of ps) {
      if (p.end - p.start < MIN_PHRASE_S) continue;
      const slice = audioOf(Math.max(0, p.start - 0.05), p.end + 0.05);
      if (slice.length < 320) continue;
      const print = await this.embed(slice);
      if (!print) continue;
      this.prints.push({ start: p.start, end: p.end, print, isShort: false });
      p.speaker = this.assign(print);
      p.inherited = false;
    }
    for (const p of ps) {
      if (
        p.speaker != null ||
        p.end - p.start < SHORT_PHRASE_S ||
        !this.clusters.some((c) => c.n > 0)
      ) {
        continue;
      }
      const slice = audioOf(Math.max(0, p.start - 0.05), p.end + 0.05);
      if (slice.length < 320) continue;
      const print = await this.embed(slice);
      if (!print) continue;
      this.prints.push({ start: p.start, end: p.end, print, isShort: true });
      p.speaker = this.closest(print);
      p.inherited = false;
    }
    let last = this.lastSpeaker;
    for (const p of ps) {
      if (p.speaker == null) {
        p.speaker = last ?? undefined;
        p.inherited = true;
      } else {
        last = p.speaker;
      }
    }
    const firstKnown = ps.find((p) => p.speaker != null)?.speaker;
    for (const p of ps) {
      if (p.speaker == null) {
        p.speaker = firstKnown ?? 0;
        p.inherited = true;
      }
      for (const w of p.words) {
        if (!w.manualSpeaker) {
          w.speaker = p.speaker;
          w.inherited = Boolean(p.inherited);
        }
      }
    }
    if (ps.length) {
      this.lastSpeaker = ps[ps.length - 1].speaker ?? null;
    }
    if (this.clusters.length === 0) {
      this.clusters.push({ sum: new Float32Array(DIM), n: 0 });
    }
  }

  /** Re-cluster words using cached embeddings without rerunning ASR or overwriting manual edits. */
  regroup(words: TimedWordInput[], threshold: number): void {
    this.joinThreshold = threshold;
    this.clusters.length = 0;
    this.lastSpeaker = null;
    if (!words.length) return;

    const ps = splitPhrases(words);
    const findPrint = (p: PhraseBucket): PhraseRecord | undefined =>
      this.prints.find(
        (rec) => Math.abs(rec.start - p.start) < 0.05 && Math.abs(rec.end - p.end) < 0.05,
      );

    for (const p of ps) {
      const rec = findPrint(p);
      if (!rec || rec.isShort) continue;
      p.speaker = this.assign(rec.print);
      p.inherited = false;
    }
    for (const p of ps) {
      if (p.speaker != null || !this.clusters.some((c) => c.n > 0)) continue;
      const rec = findPrint(p);
      if (!rec || !rec.isShort) continue;
      p.speaker = this.closest(rec.print);
      p.inherited = false;
    }
    let last: number | null = null;
    for (const p of ps) {
      if (p.speaker == null) {
        p.speaker = last ?? undefined;
        p.inherited = true;
      } else {
        last = p.speaker;
      }
    }
    const firstKnown = ps.find((p) => p.speaker != null)?.speaker;
    for (const p of ps) {
      if (p.speaker == null) {
        p.speaker = firstKnown ?? 0;
        p.inherited = true;
      }
      for (const w of p.words) {
        if (w.manualSpeaker) {
          w.inherited = false;
          continue;
        }
        w.speaker = p.speaker;
        w.inherited = Boolean(p.inherited);
      }
    }
    if (ps.length) {
      this.lastSpeaker = ps[ps.length - 1].speaker ?? null;
    }
    if (this.clusters.length === 0) {
      this.clusters.push({ sum: new Float32Array(DIM), n: 0 });
    }
  }

  private assign(print: Float32Array): number {
    let best = -1;
    let bestSim = -1;
    this.clusters.forEach((c, i) => {
      if (c.n === 0) return;
      const sim = cosineSim(print, unitVec(c.sum));
      if (sim > bestSim) {
        bestSim = sim;
        best = i;
      }
    });
    const empty = this.clusters.findIndex((c) => c.n === 0);
    if (empty >= 0) {
      this.clusters[empty] = { sum: Float32Array.from(print), n: 1 };
      return empty;
    }
    if (best < 0 || bestSim < this.joinThreshold) {
      this.clusters.push({ sum: Float32Array.from(print), n: 1 });
      return this.clusters.length - 1;
    }
    const c = this.clusters[best];
    for (let i = 0; i < print.length; i++) c.sum[i] += print[i];
    c.n++;
    return best;
  }

  private closest(print: Float32Array): number {
    let best = 0;
    let bestSim = -2;
    this.clusters.forEach((c, i) => {
      if (c.n <= 0) return;
      const sim = cosineSim(print, unitVec(c.sum));
      if (sim > bestSim) {
        bestSim = sim;
        best = i;
      }
    });
    return best;
  }
}

@Injectable({ providedIn: 'root' })
export class LanguageClient {
  private readonly http = inject(HttpClient);
  private readonly headers = new HttpHeaders({ 'X-Phonomill': '1' });

  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  async embedVoice(pcm16k: Float32Array): Promise<Float32Array | null> {
    if (pcm16k.length < 320 || pcm16k.length > 16000 * 36) return null;
    try {
      const res = await fetch('/api/voice', {
        method: 'POST',
        headers: { 'X-Phonomill': '1' },
        body: pcm16k.slice().buffer,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { print?: number[] };
      return data.print ? Float32Array.from(data.print) : null;
    } catch {
      return null;
    }
  }

  async translate(text: string, from: string, to: string): Promise<string | null> {
    if (!text.trim() || !to || from === to) return null;
    this.busy.set(true);
    this.error.set(null);
    try {
      const res = await firstValueFrom(
        this.http.post<string[] | { text?: string }>(
          '/api/translate',
          { texts: [text], from, to },
          { headers: this.headers },
        ),
      );
      if (Array.isArray(res)) return res[0] ?? null;
      return res?.text ?? null;
    } catch (err) {
      if (err instanceof HttpErrorResponse) {
        const detail = typeof err.error?.detail === 'string' ? err.error.detail : err.message;
        this.error.set(`${err.status}: ${detail}`);
      } else {
        this.error.set(err instanceof Error ? err.message : 'Translation failed');
      }
      return null;
    } finally {
      this.busy.set(false);
    }
  }
}
