import { bestLag, frameHeader } from './decode';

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
});
