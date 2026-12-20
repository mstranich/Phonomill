import { HttpMediaSource } from './byte-source';
import { bestLag, frameHeader, mp3Frames } from './decode';

describe('decode utils', () => {
  it('parses a valid MPEG-1 Layer III frame header', () => {
    // 0xFF 0xFB 0x90 0x00 -> MPEG-1, Layer III, 128 kbps, 44100 Hz
    const h = frameHeader(new Uint8Array([0xff, 0xfb, 0x90, 0x00]), 0);
    expect(h).not.toBeNull();
    expect(h?.sampleRate).toBe(44100);
    expect(h?.perFrame).toBe(1152);
  });

  it('rejects invalid frame headers', () => {
    expect(frameHeader(new Uint8Array([0x00, 0x00, 0x00, 0x00]), 0)).toBeNull();
  });

  it('finds bestLag for identical shifted signal', () => {
    const a = new Float32Array(200);
    const b = new Float32Array(200);
    for (let i = 0; i < 100; i++) {
      const v = Math.sin(i * 0.25);
      a[i + 15] = v;
      b[i + 10] = v;
    }
    const res = bestLag(a, b, 5, 4, 10, 80);
    expect(res.lag).toBe(5);
    expect(res.corr).toBeGreaterThan(0.99);
  });

  it('reads MP3 frame headers from the loaded chunk instead of per-frame requests', async () => {
    // 0xFF 0xFB 0x90 0x00 is a 417-byte MPEG-1 Layer III frame at 44.1 kHz.
    const frame = new Uint8Array([0xff, 0xfb, 0x90, 0x00]);
    const count = 300;
    const size = 417 * count;
    const bytes = new Uint8Array(size);
    for (let f = 0; f < count; f++) bytes.set(frame, f * 417);
    const ranges: number[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      const [from, to] = String(headers['Range']).replace('bytes=', '').split('-').map(Number);
      ranges.push(from);
      return { status: 206, arrayBuffer: async () => bytes.slice(from, to + 1).buffer };
    });
    const source = new HttpMediaSource('clip.mp3', '/api/media/r1', size);
    const frames = await mp3Frames(source);
    expect(frames?.offsets.length).toBe(count);
    expect(ranges).toHaveLength(1);
    vi.unstubAllGlobals();
  });
});
