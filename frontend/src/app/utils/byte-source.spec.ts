import { HttpMediaSource } from './byte-source';

describe('HttpMediaSource', () => {
  const fetchMock = vi.fn();

  function respond(status: number, body: Uint8Array): Response {
    return { status, arrayBuffer: async () => body.buffer } as unknown as Response;
  }

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('requests the clamped byte range', async () => {
    fetchMock.mockImplementation(async () => respond(206, new Uint8Array(200)));
    const source = new HttpMediaSource('clip.mp3', '/api/media/r1', 1000);
    const buffer = await source.slice(100, 300).arrayBuffer();
    expect(fetchMock).toHaveBeenCalledWith('/api/media/r1', {
      headers: { Range: 'bytes=100-299' },
    });
    expect(buffer.byteLength).toBe(200);
  });

  it('clamps ranges like Blob.slice', async () => {
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      const match = /bytes=(\d+)-(\d+)/.exec(String(headers['Range']));
      const from = Number(match?.[1]);
      const to = Number(match?.[2]);
      return respond(206, new Uint8Array(to - from + 1));
    });
    const source = new HttpMediaSource('clip.mp3', '/api/media/r1', 1000);
    await source.slice(-200).arrayBuffer();
    expect(fetchMock).toHaveBeenLastCalledWith('/api/media/r1', {
      headers: { Range: 'bytes=800-999' },
    });
    await source.slice(0, 5000).arrayBuffer();
    expect(fetchMock).toHaveBeenLastCalledWith('/api/media/r1', {
      headers: { Range: 'bytes=0-999' },
    });
    const empty = await source.slice(900, 100).arrayBuffer();
    expect(empty.byteLength).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not request anything for empty ranges', async () => {
    const source = new HttpMediaSource('clip.mp3', '/api/media/r1', 1000);
    const buffer = await source.slice(50, 50).arrayBuffer();
    expect(buffer.byteLength).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws on statuses other than 206', async () => {
    fetchMock.mockImplementation(async () => respond(200, new Uint8Array(10)));
    const source = new HttpMediaSource('clip.mp3', '/api/media/r1', 1000);
    await expect(source.slice(0, 10).arrayBuffer()).rejects.toThrow(/HTTP 200/);
    fetchMock.mockImplementation(async () => respond(404, new Uint8Array(0)));
    await expect(source.slice(0, 10).arrayBuffer()).rejects.toThrow(
      'The file is no longer available. Open it again.',
    );
  });

  it('throws when the server sends the wrong length', async () => {
    fetchMock.mockImplementation(async () => respond(206, new Uint8Array(4)));
    const source = new HttpMediaSource('clip.mp3', '/api/media/r1', 1000);
    await expect(source.slice(0, 10).arrayBuffer()).rejects.toThrow(/Expected 10 bytes/);
  });

  it('reads the whole file with arrayBuffer()', async () => {
    fetchMock.mockImplementation(async () => respond(206, new Uint8Array(1000)));
    const source = new HttpMediaSource('clip.mp3', '/api/media/r1', 1000);
    const buffer = await source.arrayBuffer();
    expect(fetchMock).toHaveBeenCalledWith('/api/media/r1', {
      headers: { Range: 'bytes=0-999' },
    });
    expect(buffer.byteLength).toBe(1000);
  });
});
