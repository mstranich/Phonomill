// Read-only byte access shared by File, Blob and HTTP-backed media sources.

export interface ByteSource {
  readonly size: number;
  slice(start?: number, end?: number): { arrayBuffer(): Promise<ArrayBuffer> };
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type MediaSource = ByteSource & { readonly name: string };

/** Reads media over HTTP with Range requests; clamps ranges like Blob.slice. */
export class HttpMediaSource implements MediaSource {
  constructor(
    readonly name: string,
    private readonly url: string,
    readonly size: number,
  ) {}

  slice(start?: number, end?: number): { arrayBuffer(): Promise<ArrayBuffer> } {
    return { arrayBuffer: () => this.read(start, end) };
  }

  arrayBuffer(): Promise<ArrayBuffer> {
    return this.read(0, this.size);
  }

  private async read(start: number | undefined, end: number | undefined): Promise<ArrayBuffer> {
    let from = Math.trunc(start ?? 0);
    let to = Math.trunc(end ?? this.size);
    from = from < 0 ? Math.max(this.size + from, 0) : Math.max(from, 0);
    to = to < 0 ? Math.max(this.size + to, 0) : Math.max(to, 0);
    to = Math.min(to, this.size);
    if (to <= from) return new ArrayBuffer(0);
    // A Range request must come back as 206; anything else means wrong bytes.
    const response = await fetch(this.url, { headers: { Range: `bytes=${from}-${to - 1}` } });
    if (response.status === 404 || response.status === 410) {
      throw new Error('The file is no longer available. Open it again.');
    }
    if (response.status !== 206) {
      throw new Error(`Could not read the media (HTTP ${response.status}).`);
    }
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength !== to - from) {
      throw new Error(`Expected ${to - from} bytes, received ${buffer.byteLength}.`);
    }
    return buffer;
  }
}
