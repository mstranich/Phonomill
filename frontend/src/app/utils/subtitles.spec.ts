import { buildCues, formatSrt } from './cues';
import {
  DEFAULT_LIMITS,
  CueWord,
  EditableCue,
  cueText,
  cueWarnings,
  cuesEqual,
  derivedCues,
  mergeNext,
  parseSrt,
  setEnd,
  setStart,
  splitAtTime,
  splitAtWord,
  setText,
} from './subtitles';

const words: CueWord[] = [
  { text: 'Hello', start: 0.0, end: 0.5, speaker: 0 },
  { text: 'world', start: 0.6, end: 1.0, speaker: 0 },
  { text: 'again', start: 1.2, end: 1.6, speaker: 0 },
  { text: 'now', start: 1.8, end: 2.2, speaker: 0 },
  { text: 'stop', start: 2.4, end: 2.8, speaker: 0 },
  { text: 'end', start: 3.0, end: 3.4, speaker: 0 },
];

const cues = (): EditableCue[] => [
  { id: 0, start: 0.0, end: 1.0, lines: ['Hello world'], from: 0, to: 1, speaker: 0 },
  { id: 1, start: 1.2, end: 2.2, lines: ['again now'], from: 2, to: 3, speaker: 0 },
  { id: 2, start: 2.4, end: 3.4, lines: ['stop end'], from: 4, to: 5, speaker: 0 },
];

describe('subtitles utils', () => {
  it('splitAtWord keeps word timings and renumbers cue ids by position', () => {
    const out = splitAtWord(cues(), 0, 1, words);
    expect(out).not.toBeNull();
    if (!out) return;
    expect(out.map((c) => c.id)).toEqual([0, 1, 2, 3]);
    expect(out[0].end).toBe(0.5);
    expect(out[1].start).toBe(0.6);
    expect(out[1].lines).toEqual(['world']);
    expect(words.map((w) => w.start)).toEqual([0.0, 0.6, 1.2, 1.8, 2.4, 3.0]);
  });

  it('splitAtTime splits at the playhead without moving words', () => {
    const out = splitAtTime(cues(), 1, 1.7, words);
    expect(out).not.toBeNull();
    if (!out) return;
    expect(out.map((c) => c.id)).toEqual([0, 1, 2, 3]);
    expect(out[1].end).toBe(1.6);
    expect(out[2].start).toBe(1.8);
  });

  it('mergeNext concatenates lines and renumbers ids', () => {
    const out = mergeNext(cues(), 0);
    expect(out).not.toBeNull();
    if (!out) return;
    expect(out.length).toBe(2);
    expect(out.map((c) => c.id)).toEqual([0, 1]);
    expect(out[0].lines).toEqual(['Hello world', 'again now']);
    expect(out[0].end).toBe(2.2);
    expect(out[0].to).toBe(3);
  });

  it('setStart never produces a start after the end', () => {
    const tight: EditableCue[] = [
      { id: 0, start: 4.0, end: 5.0, lines: ['a'], from: 0, to: 0, speaker: 0 },
      { id: 1, start: 5.0005, end: 5.0005, lines: ['b'], from: 1, to: 1, speaker: 0 },
    ];
    const out = setStart(tight, 1, 10);
    expect(out[1].start).toBeLessThanOrEqual(out[1].end);
  });

  it('setEnd never produces an end before the start', () => {
    const tight: EditableCue[] = [
      { id: 0, start: 1.0, end: 2.0, lines: ['a'], from: 0, to: 0, speaker: 0 },
      { id: 1, start: 0.5, end: 0.9, lines: ['b'], from: 1, to: 1, speaker: 0 },
    ];
    const out = setEnd(tight, 0, 10);
    expect(out[0].end).toBeGreaterThanOrEqual(out[0].start);
  });

  it('cueWarnings sit exactly on the limits', () => {
    const base: EditableCue = {
      id: 0,
      start: 0,
      end: 3,
      lines: ['x'.repeat(42)],
      from: 0,
      to: 0,
      speaker: 0,
    };
    const limits = { maxLineChars: 42, maxLines: 2, minDuration: 0.8, maxDuration: 7, maxCps: 17 };
    expect(cueWarnings(base, null, null, limits)).toEqual([]);
    expect(cueWarnings({ ...base, lines: ['x'.repeat(43)] }, null, null, limits)).toContain(
      'Line too long',
    );
    expect(cueWarnings({ ...base, lines: ['a'.repeat(18)], end: 1 }, null, null, limits)).toContain(
      'Reading speed too fast',
    );
    expect(cueWarnings({ ...base, end: 0.79 }, null, null, limits)).toContain('Duration too short');
    expect(cueWarnings({ ...base, end: 7.1 }, null, null, limits)).toContain('Duration too long');
    expect(cueWarnings({ ...base, start: -0.002 }, { ...base, end: 0 }, null, limits)).toContain(
      'Overlaps the previous cue',
    );
  });

  it('derivedCues matches buildCues grouping and times', () => {
    const derived = derivedCues(words);
    const built = buildCues(words);
    expect(derived.length).toBe(built.length);
    derived.forEach((cue, i) => {
      expect(cueText(cue.lines).replace(/\s+/g, '')).toBe(built[i].text.replace(/\s+/g, ''));
      expect(cue.start).toBe(built[i].start);
      expect(cue.end).toBe(built[i].end);
    });
  });
});

describe('derivedCues wrapping', () => {
  const long: CueWord[] = [
    { text: 'antidisestablishmentarianism', start: 0, end: 1, speaker: 0 },
    { text: 'internationalization', start: 1.2, end: 3, speaker: 0 },
  ];

  it('wraps a long derived cue into at most two lines of maxLineChars', () => {
    const derived = derivedCues(long);
    expect(derived.length).toBe(1);
    const lines = derived[0].lines;
    expect(lines.length).toBeLessThanOrEqual(2);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(DEFAULT_LIMITS.maxLineChars);
    }
    expect(cueWarnings(derived[0], null, null, DEFAULT_LIMITS)).toEqual([]);
  });

  it('keeps a short derived cue on one line', () => {
    const derived = derivedCues(words);
    expect(derived[0].lines.length).toBe(1);
  });
});

describe('split keeps edited text', () => {
  const editedCue: EditableCue = {
    id: 0,
    start: 0,
    end: 1.6,
    lines: ['Hello branded world'],
    from: 0,
    to: 2,
    speaker: 0,
  };

  it('splits edited text proportionally at the word boundary', () => {
    const out = splitAtWord([editedCue], 0, 1, words);
    expect(out).not.toBeNull();
    if (!out) return;
    expect(out[0].lines).toEqual(['Hello']);
    expect(out[1].lines).toEqual(['branded world']);
  });

  it('keeps both parts inside a cue whose edges were moved', () => {
    const moved: EditableCue = { ...editedCue, start: 0.2, end: 0.4 };
    const out = splitAtWord([moved], 0, 1, words);
    expect(out).not.toBeNull();
    if (!out) return;
    expect(out[0].end).toBe(0.4);
    expect(out[1].start).toBe(0.4);
    expect(out[0].end).toBeGreaterThanOrEqual(out[0].start);
    expect(out[1].start).toBeLessThanOrEqual(out[1].end);
  });
});

describe('no-op edits', () => {
  it('cuesEqual compares content across references', () => {
    const a: EditableCue[] = [
      { id: 0, start: 0, end: 1, lines: ['ab'], from: 0, to: 0, speaker: 0 },
    ];
    const b = a.map((c) => ({ ...c }));
    expect(cuesEqual(a, b)).toBe(true);
    b[0].lines = ['x'];
    expect(cuesEqual(a, b)).toBe(false);
  });

  it('setText keeps the previous text for blank-only input', () => {
    const base: EditableCue[] = [
      { id: 0, start: 0, end: 1, lines: ['Hello world'], from: 0, to: 1, speaker: 0 },
    ];
    const out = setText(base, 0, ['  ', '']);
    expect(out[0].lines).toEqual(['Hello world']);
    expect(cuesEqual(base, out)).toBe(true);
  });
});

describe('srt', () => {
  it('SRT round trip keeps times and line breaks', () => {
    const edited: EditableCue[] = [
      { id: 0, start: 0, end: 1.234, lines: ['Hello', 'world'], from: 0, to: 1, speaker: 0 },
      { id: 1, start: 2.5, end: 3.75, lines: ['again now'], from: 2, to: 3, speaker: 0 },
    ];
    const parsed = parseSrt(formatSrt(edited.map((c) => ({ ...c, text: cueText(c.lines) }))));
    expect(parsed.length).toBe(2);
    expect(parsed[0].start).toBe(0);
    expect(parsed[0].end).toBe(1.234);
    expect(parsed[0].text).toBe('Hello\nworld');
    expect(parsed[1].text).toBe('again now');
  });
});
