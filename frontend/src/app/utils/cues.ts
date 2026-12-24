export interface CueWord {
  text: string;
  start: number;
  end: number;
  speaker: number;
}

export interface SubtitleCue {
  speaker: number;
  start: number;
  end: number;
  text: string;
}

export interface AudioChunk {
  start: number;
  audio: Float32Array;
}

/** Text written without spaces between words (Chinese, Japanese). */
export const unspaced = (text: string): boolean =>
  /[\u3040-\u30ff\u3400-\u9fff]/.test(text) && !/ /.test(text.trim());

/**
 * Attach trailing sentence punctuation from a segment's full text to its timed words
 * (ported from js/words.js `labelled`).
 */
export function labelled(seg: {
  text?: string;
  end?: number;
  words?: Array<{ text: string; start: number; end: number }>;
}): Array<{ text: string; start: number; end: number }> {
  const text = (seg.text || '').normalize('NFKC').trim();
  const words = seg.words || [];
  if (!words.length) return [];
  let at = 0;
  const found = words.map((w) => {
    const i = text.indexOf(w.text, at);
    if (i >= 0) at = i + w.text.length;
    return i;
  });
  const first = found.findIndex((i) => i >= 0);
  const out: Array<{ text: string; start: number; end: number }> = [];
  for (let k = 0; k < words.length; k++) {
    if (found[k] < 0) continue;
    let next = k + 1;
    while (next < words.length && found[next] < 0) next++;
    const w = words[k];
    const label = text
      .slice(k === first ? 0 : found[k], next < words.length ? found[next] : text.length)
      .trim();
    out.push({
      text: label || w.text,
      start: w.start,
      end: w.end,
    });
  }
  return out;
}

/**
 * Group word timings into readable subtitle cues respecting speaker changes,
 * sentence-ending punctuation, max character length, max duration, and CJK spacing.
 */
export function buildCues(
  words: readonly CueWord[],
  maxChars = 80,
  maxDuration = 6.0,
): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  let bucket: CueWord[] = [];
  let charCount = 0;

  const flush = () => {
    if (!bucket.length) return;
    const joined = bucket
      .map((w) => w.text)
      .join('')
      .trim();
    const sep = unspaced(joined) ? '' : ' ';
    cues.push({
      speaker: bucket[0].speaker,
      start: bucket[0].start,
      end: bucket[bucket.length - 1].end,
      text: bucket
        .map((w) => w.text)
        .join(sep)
        .trim(),
    });
    bucket = [];
    charCount = 0;
  };

  for (const w of words) {
    const text = w.text.trim();
    if (!text) continue;
    if (bucket.length > 0) {
      const first = bucket[0];
      const prev = bucket[bucket.length - 1];
      const nextChars = charCount + 1 + text.length;
      const nextDur = w.end - first.start;
      const gap = w.start - prev.end;
      if (
        w.speaker !== first.speaker ||
        nextChars > maxChars ||
        nextDur > maxDuration ||
        gap > 1.5
      ) {
        flush();
      }
    }
    bucket.push({ ...w, text });
    charCount = bucket.length === 1 ? text.length : charCount + 1 + text.length;
    if (/[.!?。！？]$/.test(text) && w.end - bucket[0].start >= 1.2) {
      flush();
    }
  }
  flush();
  return cues;
}

export function formatSrtTime(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(totalMs / 3600000);
  const m = Math.floor((totalMs % 3600000) / 60000);
  const s = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export interface FormatSrtOptions {
  includeSpeakers?: boolean;
  speakerNames?: readonly string[];
}

export function formatSrt(
  cues: readonly SubtitleCue[],
  options: FormatSrtOptions = {},
): string {
  const { includeSpeakers = false, speakerNames } = options;
  return cues
    .map((cue, i) => {
      const label = includeSpeakers
        ? `${speakerNames?.[cue.speaker] ?? `Speaker ${cue.speaker + 1}`}: `
        : '';
      return `${i + 1}\n${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}\n${label}${cue.text}`;
    })
    .join('\n\n');
}

/** Encode mono 16 kHz float32 PCM samples into a 16-bit PCM WAV Blob. */
export function encodeWav16k(samples: Float32Array, sampleRate = 16000): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

const CHUNK_S = 35;
const QUIET_SEARCH_S = 5;
const ENERGY_WIN = 1600;

/**
 * Split long audio at the quietest 0.1 s window in the last 5 s of each 35 s chunk
 * (ported from js/asr.js `splitAudio`).
 */
export function splitAudio(audio: Float32Array, sampleRate = 16000): AudioChunk[] {
  const size = CHUNK_S * sampleRate;
  const ctx = QUIET_SEARCH_S * sampleRate;
  if (audio.length <= (CHUNK_S - QUIET_SEARCH_S) * sampleRate) {
    return [{ start: 0, audio }];
  }
  const chunks: Array<[number, number]> = [];
  let idx = 0;
  while (idx < audio.length) {
    if (idx + size >= audio.length) {
      chunks.push([idx, audio.length]);
      break;
    }
    const s = Math.max(idx, idx + size - ctx);
    const e = Math.min(idx + size, audio.length);
    let split = Math.floor((s + e) / 2);
    if (e - s > ENERGY_WIN) {
      let best = Infinity;
      for (let i = s; i < e - ENERGY_WIN; i += ENERGY_WIN) {
        let en = 0;
        for (let j = i; j < i + ENERGY_WIN; j++) en += audio[j] * audio[j];
        if (en < best) {
          best = en;
          split = i;
        }
      }
    }
    split = Math.max(idx + 1, Math.min(split, audio.length));
    chunks.push([idx, split]);
    idx = split;
  }
  return chunks.map(([a, b]) => ({ start: a, audio: audio.subarray(a, b) }));
}
