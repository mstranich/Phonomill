import { DEFAULT_JOIN_THRESHOLD, Diarizer, TimedWordInput } from './language-client.service';

function vec(values: number[]): Float32Array {
  const out = new Float32Array(256);
  for (let i = 0; i < values.length; i++) out[i] = values[i];
  return out;
}

describe('Diarizer', () => {
  it('defaults to 0.42 similarity threshold', () => {
    const d = new Diarizer(async () => null);
    expect(DEFAULT_JOIN_THRESHOLD).toBe(0.42);
    expect(d.threshold()).toBe(0.42);
  });

  it('regroups without calling embed and preserves manual corrections', async () => {
    // Two embeddings with cosine similarity ~0.5: grouped at 0.42, split at 0.65
    const a = vec([1, 0]);
    const b = vec([0.5, Math.sqrt(0.75)]);
    const embed = vi
      .fn<(pcm: Float32Array) => Promise<Float32Array | null>>()
      .mockResolvedValueOnce(a)
      .mockResolvedValueOnce(b);

    const d = new Diarizer(embed, 0.42);
    const words: TimedWordInput[] = [
      { text: 'hello', start: 0, end: 1.5 },
      { text: 'world.', start: 1.6, end: 3.0 },
      { text: 'second', start: 4.0, end: 5.5 },
      { text: 'speaker.', start: 5.6, end: 7.0 },
    ];
    const audioOf = () => new Float32Array(16000);

    await d.labelWords(words, audioOf);
    expect(embed).toHaveBeenCalledTimes(2);
    expect(words.every((w) => w.speaker === 0)).toBe(true);
    expect(words.every((w) => w.inherited === false)).toBe(true);

    // Manually pin the first word to speaker 5
    words[0].speaker = 5;
    words[0].manualSpeaker = true;

    // Regroup at a stricter threshold without calling embed again
    d.regroup(words, 0.65);
    expect(embed).toHaveBeenCalledTimes(2);
    expect(words[0].speaker).toBe(5);
    expect(words[0].manualSpeaker).toBe(true);
    expect(words[1].speaker).toBe(0);
    expect(words[2].speaker).toBe(1);
    expect(words[3].speaker).toBe(1);
  });

  it('marks short unembedded phrases as inherited', async () => {
    const embed = vi.fn<(pcm: Float32Array) => Promise<Float32Array | null>>().mockResolvedValue(
      vec([1, 0]),
    );
    const d = new Diarizer(embed, 0.42);
    const words: TimedWordInput[] = [
      { text: 'long', start: 0, end: 1.5 },
      { text: 'phrase.', start: 1.6, end: 2.5 },
      { text: 'ok', start: 3.5, end: 3.8 }, // 0.3s < SHORT_PHRASE_S (0.6s)
    ];

    await d.labelWords(words, () => new Float32Array(16000));
    expect(words[0].inherited).toBe(false);
    expect(words[1].inherited).toBe(false);
    expect(words[2].speaker).toBe(words[1].speaker);
    expect(words[2].inherited).toBe(true);
  });
});
