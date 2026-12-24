import { buildCues, encodeWav16k, formatSrt, labelled, splitAudio } from './cues';

describe('cues utils', () => {
  it('splits cues by duration and speaker', () => {
    const words = [
      { text: 'Hello', start: 0, end: 1, speaker: 0 },
      { text: 'world.', start: 1.1, end: 2, speaker: 0 },
      { text: 'Long', start: 2.2, end: 5, speaker: 0 },
      { text: 'sentence', start: 5.1, end: 9, speaker: 0 },
      { text: 'Other', start: 9.1, end: 10, speaker: 1 },
    ];
    const cues = buildCues(words, 80, 6);
    expect(cues.length).toBeGreaterThanOrEqual(3);
    expect(cues[0].text).toBe('Hello world.');
    expect(cues[cues.length - 1].speaker).toBe(1);
    const srt = formatSrt(cues);
    expect(srt).toContain('00:00:00,000 --> 00:00:02,000');
    expect(srt).not.toContain('Speaker 1:');
    const labeled = formatSrt(cues, {
      includeSpeakers: true,
      speakerNames: ['Alice', 'Bob'],
    });
    expect(labeled).toContain('Alice: Hello world.');
    expect(labeled).toContain('Bob: Other');
  });

  it('joins Chinese and Japanese words without spaces', () => {
    const cues = buildCues([
      { text: '你好', start: 0, end: 0.5, speaker: 0 },
      { text: '世界', start: 0.5, end: 1.0, speaker: 0 },
    ]);
    expect(cues[0].text).toBe('你好世界');
  });

  it('attaches punctuation to words via labelled', () => {
    const words = labelled({
      text: 'Hello, world!',
      words: [
        { text: 'Hello', start: 0, end: 0.4 },
        { text: 'world', start: 0.5, end: 0.9 },
      ],
    });
    expect(words.map((w) => w.text)).toEqual(['Hello,', 'world!']);
  });

  it('encodes a valid WAV header', async () => {
    const pcm = new Float32Array(1600);
    const blob = encodeWav16k(pcm, 16000);
    expect(blob.size).toBe(44 + pcm.length * 2);
    const header = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    expect(String.fromCharCode(...header)).toBe('RIFF');
  });

  it('splits 35 s chunks at the quietest point in the last 5 s', () => {
    const rate = 16000;
    const pcm = new Float32Array(45 * rate);
    pcm.fill(0.5);
    const quietStart = 32 * rate;
    pcm.fill(0.0, quietStart, quietStart + Math.floor(0.5 * rate));
    const chunks = splitAudio(pcm, rate);
    expect(chunks.length).toBe(2);
    expect(chunks[1].start).toBeGreaterThanOrEqual(quietStart);
    expect(chunks[1].start).toBeLessThanOrEqual(quietStart + Math.floor(0.5 * rate));
  });
});
