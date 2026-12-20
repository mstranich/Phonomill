/**
 * Pure cue-editing operations for the subtitle timeline.
 *
 * Word timings are immutable: editing only moves cue edges, splits, merges
 * and rewrites cue lines. Cue ids match word array indices because session
 * words are numbered sequentially on load.
 */

export interface EditableCue {
  id: number;
  start: number;
  end: number;
  lines: string[];
  /** First word id of the cue, inclusive. */
  from: number;
  /** Last word id of the cue, inclusive. */
  to: number;
  speaker: number;
}

export interface CueWord {
  text: string;
  start: number;
  end: number;
  speaker: number;
}

export const MIN_CUE_S = 0.1;

export const DEFAULT_LIMITS = {
  maxLineChars: 42,
  maxLines: 2,
  minDuration: 0.8,
  maxDuration: 7,
  maxCps: 17,
};

export type CueLimits = typeof DEFAULT_LIMITS;

const EPS = 1e-3;

export const cueText = (lines: readonly string[]): string => lines.join('\n');

export const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

/** Wrap text into at most maxLines lines, each at most maxChars, balanced. */
function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  if (text.length <= maxChars) return [text];
  const lines: string[] = [];
  let remaining = text;
  while (lines.length < maxLines - 1 && remaining.length > maxChars) {
    // Find the best split point near the middle of remaining
    let bestSplit = -1;
    let bestBalance = Infinity;
    const target = Math.floor(remaining.length / 2);
    for (let i = 0; i < remaining.length && lines.length < maxLines - 1; i++) {
      if (remaining[i] === ' ' || remaining[i] === '\n') {
        const balance = Math.abs(i - target);
        if (balance < bestBalance && i <= maxChars) {
          bestBalance = balance;
          bestSplit = i;
        }
      }
    }
    if (bestSplit === -1) {
      // No good split point, force split at maxChars
      lines.push(remaining.slice(0, maxChars));
      remaining = remaining.slice(maxChars);
    } else {
      lines.push(remaining.slice(0, bestSplit).trim());
      remaining = remaining.slice(bestSplit).trim();
    }
  }
  if (remaining) lines.push(remaining);
  return lines;
}

/** Group timed words into editable cues with the same rules as buildCues. */
export function derivedCues(words: readonly CueWord[]): EditableCue[] {
  const cues: EditableCue[] = [];
  let bucket: number[] = [];
  let charCount = 0;

  const flush = () => {
    if (!bucket.length) return;
    const first = bucket[0];
    const last = bucket[bucket.length - 1];
    const joined = bucket.map((i) => words[i].text.trim()).join('');
    const sep = unspaced(joined) ? '' : ' ';
    const text = bucket
      .map((i) => words[i].text.trim())
      .join(sep)
      .trim();
    const lines = wrapText(text, DEFAULT_LIMITS.maxLineChars, DEFAULT_LIMITS.maxLines);
    cues.push({
      id: cues.length,
      start: words[first].start,
      end: words[last].end,
      lines,
      from: first,
      to: last,
      speaker: words[first].speaker,
    });
    bucket = [];
    charCount = 0;
  };

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const text = w.text.trim();
    if (!text) continue;
    if (bucket.length > 0) {
      const first = words[bucket[0]];
      const prev = words[bucket[bucket.length - 1]];
      const nextChars = charCount + 1 + text.length;
      const nextDur = w.end - first.start;
      const gap = w.start - prev.end;
      if (w.speaker !== first.speaker || nextChars > 80 || nextDur > 6 || gap > 1.5) {
        flush();
      }
    }
    bucket.push(i);
    charCount = bucket.length === 1 ? text.length : charCount + 1 + text.length;
    if (/[.!?。！？]$/.test(text) && w.end - words[bucket[0]].start >= 1.2) {
      flush();
    }
  }
  flush();
  return cues;
}

function unspaced(text: string): boolean {
  return /[\u3040-\u30ff\u3400-\u9fff]/.test(text) && !/ /.test(text.trim());
}

function replace(cues: readonly EditableCue[], idx: number, next: EditableCue): EditableCue[] {
  const out = [...cues];
  out[idx] = next;
  return out;
}

/** Cue ids are positions; structural edits shift every later cue, so renumber. */
function renumber(cues: EditableCue[]): EditableCue[] {
  return cues.map((cue, i) => (cue.id === i ? cue : { ...cue, id: i }));
}

/** Move a cue start; clamped to the previous cue end and the minimum duration. */
export function setStart(cues: readonly EditableCue[], idx: number, time: number): EditableCue[] {
  const cue = cues[idx];
  if (!cue) return [...cues];
  const prevEnd = idx > 0 ? cues[idx - 1].end : 0;
  const next = Math.min(cue.end, Math.max(prevEnd + EPS, Math.min(time, cue.end - MIN_CUE_S)));
  return replace(cues, idx, { ...cue, start: next });
}

/** Move a cue end; clamped to the next cue start and the minimum duration. */
export function setEnd(cues: readonly EditableCue[], idx: number, time: number): EditableCue[] {
  const cue = cues[idx];
  if (!cue) return [...cues];
  const nextStart = idx + 1 < cues.length ? cues[idx + 1].start : Infinity;
  const end = Math.max(cue.start, Math.min(nextStart - EPS, Math.max(time, cue.start + MIN_CUE_S)));
  return replace(cues, idx, { ...cue, end });
}

/** Shift the whole cue by delta seconds, keeping its duration. */
export function nudge(cues: readonly EditableCue[], idx: number, delta: number): EditableCue[] {
  const cue = cues[idx];
  if (!cue) return [...cues];
  const prevEnd = idx > 0 ? cues[idx - 1].end : 0;
  const nextStart = idx + 1 < cues.length ? cues[idx + 1].start : Infinity;
  const duration = cue.end - cue.start;
  const start = clamp(cue.start + delta, prevEnd + EPS, nextStart - EPS - duration);
  const end = start + duration;
  if (start === cue.start) return [...cues];
  return replace(cues, idx, { ...cue, start, end });
}

/** Split a cue at a word boundary, preserving edited text and keeping parts inside. */
function splitAtBoundary(
  cues: readonly EditableCue[],
  idx: number,
  boundary: number,
  words: readonly CueWord[],
): EditableCue[] | null {
  const cue = cues[idx];
  if (!cue || boundary <= cue.from || boundary > cue.to) return null;

  // If cue text still equals its words, split by words; otherwise split the edited
  // text at the nearest word boundary to the proportional point, keeping line breaks.
  const text = cueText(cue.lines);
  const matchesWords = text === joinWords(words, cue.from, cue.to);

  let headText: string;
  let tailText: string;
  if (matchesWords) {
    headText = joinWords(words, cue.from, boundary - 1);
    tailText = joinWords(words, boundary, cue.to);
  } else {
    const headWords = boundary - cue.from;
    const totalWords = cue.to - cue.from + 1;
    const target = Math.round(text.length * (headWords / totalWords));
    let cut = -1;
    let best = Infinity;
    for (let i = 0; i < text.length; i++) {
      if (text[i] !== ' ' && text[i] !== '\n') continue;
      const dist = Math.abs(i - target);
      if (dist < best) {
        best = dist;
        cut = i;
      }
    }
    if (cut < 0) cut = target;
    headText = text.slice(0, cut).trim();
    tailText = text.slice(cut).trim();
  }

  // Keep both parts inside the original cue; never produce end < start.
  const headEnd = clamp(words[boundary - 1].end, cue.start + MIN_CUE_S, cue.end);
  const tailStart = clamp(words[boundary].start, headEnd, cue.end);

  const head: EditableCue = {
    ...cue,
    end: headEnd,
    to: boundary - 1,
    lines: [headText],
  };
  const tail: EditableCue = {
    ...cue,
    id: cues.length,
    start: tailStart,
    from: boundary,
    lines: [tailText],
  };

  const out = replace(cues, idx, head);
  out.splice(idx + 1, 0, tail);
  return renumber(out);
}

/** Split a cue so the given word starts the second part. Word timings stay put. */
export function splitAtWord(
  cues: readonly EditableCue[],
  idx: number,
  wordId: number,
  words: readonly CueWord[],
): EditableCue[] | null {
  return splitAtBoundary(cues, idx, wordId, words);
}

/** Split a cue at the playhead time; the first word at or after it starts part two. */
export function splitAtTime(
  cues: readonly EditableCue[],
  idx: number,
  time: number,
  words: readonly CueWord[],
): EditableCue[] | null {
  const cue = cues[idx];
  if (!cue) return null;
  let boundary = -1;
  for (let id = cue.from + 1; id <= cue.to; id++) {
    if (words[id].start >= time - EPS) {
      boundary = id;
      break;
    }
  }
  if (boundary < 0) return null;
  return splitAtBoundary(cues, idx, boundary, words);
}

/** Merge a cue with the next one; lines are concatenated. */
export function mergeNext(cues: readonly EditableCue[], idx: number): EditableCue[] | null {
  const cue = cues[idx];
  const next = cues[idx + 1];
  if (!cue || !next) return null;
  const merged: EditableCue = {
    ...cue,
    end: next.end,
    to: next.to,
    lines: [...cue.lines, ...next.lines],
  };
  const out = replace(cues, idx, merged);
  out.splice(idx + 1, 1);
  return renumber(out);
}

/** Replace cue lines, dropping empty ones. Blank-only input keeps the previous text. */
export function setText(cues: readonly EditableCue[], idx: number, lines: string[]): EditableCue[] {
  const cue = cues[idx];
  if (!cue) return [...cues];
  const clean = lines.map((l) => l.trim()).filter((l) => l.length > 0);
  if (!clean.length) return [...cues];
  return replace(cues, idx, { ...cue, lines: clean });
}

/** Compare two cue lists by content, ignoring object identity. */
export function cuesEqual(a: readonly EditableCue[], b: readonly EditableCue[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((cue, i) => {
    const other = b[i];
    return (
      cue.id === other.id &&
      cue.start === other.start &&
      cue.end === other.end &&
      cue.from === other.from &&
      cue.to === other.to &&
      cue.speaker === other.speaker &&
      cue.lines.length === other.lines.length &&
      cue.lines.every((line, j) => line === other.lines[j])
    );
  });
}

/** Drop loaded cue edits whose word range falls outside the transcript. */
export function validCueEdits(
  cues: readonly EditableCue[] | null | undefined,
  wordCount: number,
): EditableCue[] | null {
  if (!cues || !cues.length) return null;
  for (const c of cues) {
    if (c.from < 0 || c.to >= wordCount || c.from > c.to) return null;
  }
  return cues.map((c) => ({ ...c }));
}

function joinWords(words: readonly CueWord[], from: number, to: number): string {
  const joined = words
    .slice(from, to + 1)
    .map((w) => w.text.trim())
    .join('');
  const sep = unspaced(joined) ? '' : ' ';
  return words
    .slice(from, to + 1)
    .map((w) => w.text.trim())
    .join(sep)
    .trim();
}

export function cueWarnings(
  cue: EditableCue,
  prev: EditableCue | null,
  next: EditableCue | null,
  limits: CueLimits,
): string[] {
  const out: string[] = [];
  const duration = cue.end - cue.start;
  if (prev && cue.start < prev.end - EPS) out.push('Overlaps the previous cue');
  if (next && cue.end > next.start + EPS) out.push('Overlaps the next cue');
  if (cue.lines.some((l) => l.length > limits.maxLineChars)) out.push('Line too long');
  if (cue.lines.length > limits.maxLines) out.push('Too many lines');
  if (duration < limits.minDuration) out.push('Duration too short');
  if (duration > limits.maxDuration) out.push('Duration too long');
  const chars = cueText(cue.lines).replace(/\n/g, '').length;
  if (duration > 0 && chars / duration > limits.maxCps) out.push('Reading speed too fast');
  return out;
}

export interface ParsedSrtCue {
  start: number;
  end: number;
  text: string;
}

/** Minimal SRT parser for round-trip tests: index, time line, then text lines. */
export function parseSrt(srt: string): ParsedSrtCue[] {
  const blocks = srt
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter((b) => b.length > 0);
  const out: ParsedSrtCue[] = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const match = /^(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})$/.exec(
      lines[1] ?? '',
    );
    if (!match) continue;
    const toSeconds = (h: string, m: string, s: string, ms: string) =>
      Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;
    out.push({
      start: toSeconds(match[1], match[2], match[3], match[4]),
      end: toSeconds(match[5], match[6], match[7], match[8]),
      text: lines.slice(2).join('\n').trim(),
    });
  }
  return out;
}
