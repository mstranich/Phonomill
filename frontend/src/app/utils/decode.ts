// Decoding audio files to 16 kHz mono without holding the whole decoded file (ported from js/decode.js).

import { ByteSource } from './byte-source';

export const RATE = 16000;
const BITRATES = [
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];
const RATES = [44100, 48000, 32000];
const PIECE = 60;
const OVERLAP = 0.5;

export interface Mp3FrameHeader {
  sampleRate: number;
  perFrame: number;
  size: number;
}

export interface Mp3FrameIndex {
  offsets: Float64Array;
  sizes: Int32Array;
  sampleRate: number;
  perFrame: number;
}

/** The layer III frame header at b[i], or null. */
export function frameHeader(b: Uint8Array, i: number): Mp3FrameHeader | null {
  if (i + 4 > b.length || b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
  const ver = (b[i + 1] >> 3) & 3;
  const layer = (b[i + 1] >> 1) & 3;
  const br = b[i + 2] >> 4;
  const sr = (b[i + 2] >> 2) & 3;
  const pad = (b[i + 2] >> 1) & 1;
  if (ver === 1 || layer !== 1 || br === 0 || br === 15 || sr === 3) return null;
  const v1 = ver === 3;
  const sampleRate = RATES[sr] / (v1 ? 1 : ver === 2 ? 2 : 4);
  const size = Math.floor(((v1 ? 144 : 72) * BITRATES[v1 ? 0 : 1][br] * 1000) / sampleRate) + pad;
  return { sampleRate, perFrame: v1 ? 1152 : 576, size };
}

async function nextAgrees(
  source: ByteSource,
  at: number,
  rate: number,
  peek: (pos: number, len: number) => Promise<Uint8Array>,
): Promise<boolean> {
  if (at >= source.size) return true;
  const h = frameHeader(await peek(at, 4), 0);
  return !!h && h.sampleRate === rate;
}

/** Finds the frames of an MP3 file, or returns null if it isn't one. Reads a few MB at a time. */
export async function mp3Frames(source: ByteSource): Promise<Mp3FrameIndex | null> {
  const STEP = 4 << 20;
  let at = 0;
  let buf = new Uint8Array(await source.slice(0, STEP).arrayBuffer());
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
    at = 10 + ((buf[6] << 21) | (buf[7] << 14) | (buf[8] << 7) | buf[9]) + (buf[5] & 0x10 ? 10 : 0);
  }
  let offsets = new Float64Array(1 << 16);
  let sizes = new Int32Array(1 << 16);
  let n = 0;
  let rate = 0;
  let perFrame = 0;
  let base = 0;
  const load = async (from: number) => {
    base = from;
    buf = new Uint8Array(await source.slice(from, from + STEP).arrayBuffer());
  };
  // Serves bytes already in the loaded chunk, so HTTP sources are not queried once per frame.
  const peek = async (pos: number, len: number): Promise<Uint8Array> =>
      pos + len <= base + buf.length
        ? buf.subarray(pos - base, pos - base + len)
        : new Uint8Array(await source.slice(pos, pos + len).arrayBuffer());
  if (at >= buf.length) await load(at);
  let misses = 0;
  while (at < source.size) {
    if (at + 4 > base + buf.length) {
      if (base + buf.length >= source.size) break;
      await load(at);
    }
    const h = frameHeader(buf, at - base);
    const ok =
      !!h &&
      (!rate ? await nextAgrees(source, at + h.size, h.sampleRate, peek) : h.sampleRate === rate);
    if (!ok) {
      if (n && ++misses > 64 << 10) break;
      at++;
      continue;
    }
    misses = 0;
    if (!rate) {
      rate = h.sampleRate;
      perFrame = h.perFrame;
    }
    if (n === offsets.length) {
      const o = new Float64Array(n * 2);
      const s = new Int32Array(n * 2);
      o.set(offsets);
      s.set(sizes);
      offsets = o;
      sizes = s;
    }
    offsets[n] = at;
    sizes[n++] = Math.min(h.size, source.size - at);
    at += h.size;
  }
  if (n < 2) return null;
  return {
    offsets: offsets.subarray(0, n),
    sizes: sizes.subarray(0, n),
    sampleRate: rate,
    perFrame,
  };
}

/** Mixes a decoded buffer to mono. */
export function mono(buf: AudioBuffer): Float32Array {
  const out = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const ch = buf.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += ch[i] / buf.numberOfChannels;
  }
  return out;
}

/** Shift of b against a within ±range of guess that best matches over a window. */
export function bestLag(
  a: Float32Array,
  b: Float32Array,
  guess: number,
  range: number,
  from: number,
  len: number,
): { lag: number; corr: number } {
  let best = guess;
  let top = -Infinity;
  let energy = 0;
  for (let i = from; i < from + len; i++) energy += b[i] * b[i];
  for (let lag = guess - range; lag <= guess + range; lag++) {
    let dot = 0;
    let ea = 0;
    for (let i = from; i < from + len; i++) {
      const x = a[i + lag] ?? 0;
      dot += x * b[i];
      ea += x * x;
    }
    const c = dot / Math.sqrt(ea * energy + 1e-20);
    if (c > top) {
      top = c;
      best = lag;
    }
  }
  return { lag: best, corr: top };
}

/** Decodes MP3 in pieces into 16 kHz mono to limit peak browser memory use. */
export async function decodeMp3(
  source: ByteSource,
  f: Mp3FrameIndex,
  onProgress?: (ratio: number) => void,
): Promise<Float32Array> {
  const ctx = new AudioContext({ sampleRate: RATE });
  try {
    const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
    const unit = f.sampleRate / gcd(f.sampleRate, RATE);
    const q = unit / gcd(unit, f.perFrame);
    const frames = (secs: number) =>
      Math.max(1, Math.round((secs * f.sampleRate) / f.perFrame / q)) * q;
    const n = f.offsets.length;
    const step = frames(PIECE);
    const back = frames(OVERLAP);
    const outRate = RATE / f.sampleRate;
    let out = new Float32Array(Math.ceil(n * f.perFrame * outRate) + RATE);
    let w = 0;
    let shift: number | null = null;
    for (let k = 0; k < n; k += step) {
      const k0 = Math.max(0, k - back);
      const k1 = Math.min(n, k + step);
      const a = f.offsets[k0];
      const b = f.offsets[k1 - 1] + f.sizes[k1 - 1];
      const piece = mono(await ctx.decodeAudioData(await source.slice(a, b).arrayBuffer()));
      if (k === 0) {
        out.set(piece.subarray(0, Math.min(piece.length, out.length)));
        w = piece.length;
      } else {
        const nominal = Math.round(k0 * f.perFrame * outRate);
        if (shift === null) {
          const range = 3000;
          const len = Math.round(0.25 * RATE);
          const hop = Math.round(0.05 * RATE);
          let from = -1;
          let top = 0;
          for (
            let i = Math.round(0.1 * RATE);
            i + len + range < Math.min(w - nominal, piece.length);
            i += hop
          ) {
            let e = 0;
            for (let j = i; j < i + len; j += 4) e += piece[j] * piece[j];
            if (e > top) {
              top = e;
              from = i;
            }
          }
          if (from >= 0) {
            const m = bestLag(out, piece, nominal, range, from, len);
            if (m.corr > 0.9) shift = m.lag - nominal;
          }
        }
        const skip = Math.max(0, w - (nominal + (shift ?? 0)));
        const add = piece.subarray(skip);
        if (w + add.length > out.length) {
          const o = new Float32Array(Math.ceil((w + add.length) * 1.1));
          o.set(out.subarray(0, w));
          out = o;
        }
        out.set(add, w);
        w += add.length;
      }
      onProgress?.(k1 / n);
    }
    return out.subarray(0, w);
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** Any audio file to 16 kHz mono: MP3 in pieces, anything else in one go. */
export async function decodeAudio(
  source: ByteSource,
  onProgress?: (ratio: number) => void,
): Promise<Float32Array> {
  const frames = await mp3Frames(source).catch(() => null);
  if (frames) {
    try {
      return await decodeMp3(source, frames, onProgress);
    } catch {
      // fall back to full decode
    }
  }
  const ctx = new AudioContext({ sampleRate: RATE });
  try {
    return mono(await ctx.decodeAudioData(await source.arrayBuffer()));
  } finally {
    await ctx.close().catch(() => {});
  }
}
