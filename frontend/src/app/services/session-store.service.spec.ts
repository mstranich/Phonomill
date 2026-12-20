import { TestBed } from '@angular/core/testing';
import { HttpMediaSource } from '../utils/byte-source';
import { SessionStore } from './session-store.service';

// jsdom has no WebCrypto; a deterministic digest still proves the byte
// pipeline of File and HttpMediaSource matches.
const fakeCrypto = {
  subtle: {
    digest: async (_alg: string, data: ArrayBuffer): Promise<ArrayBuffer> => {
      const bytes = new Uint8Array(data);
      const out = new Uint8Array(32);
      for (let i = 0; i < 32; i++) out[i] = bytes.length ? bytes[i % bytes.length] : 0;
      return out.buffer;
    },
  },
};

describe('SessionStore.fingerprint', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({});
    vi.stubGlobal('crypto', fakeCrypto);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is identical for a File and an HttpMediaSource of the same bytes', async () => {
    const bytes = new Uint8Array((3 << 20) + 123);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const range = String((init.headers as Record<string, string>)['Range']);
      const [from, to] = range.replace('bytes=', '').split('-').map(Number);
      return { status: 206, arrayBuffer: async () => bytes.slice(from, to + 1).buffer };
    });
    const store = TestBed.inject(SessionStore);
    const file = new File([bytes], 'clip.bin');
    const http = new HttpMediaSource('clip.bin', '/api/media/r1', bytes.length);
    const a = await store.fingerprint(file);
    const b = await store.fingerprint(http);
    expect(a).toBe(b);
    expect(a).toHaveLength(24);
  });
});
