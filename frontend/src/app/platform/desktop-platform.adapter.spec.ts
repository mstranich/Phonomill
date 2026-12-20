import { BrowserPlatformAdapter } from './browser-platform.adapter';
import { DesktopPlatformAdapter } from './desktop-platform.adapter';

interface FakeBridge {
  open_media: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
}

function fakeBridge(): FakeBridge {
  return {
    open_media: vi.fn(async () => ({
      ref: 'r1',
      name: 'clip.mp3',
      size: 100,
      video: false,
      url: '/api/media/r1',
    })),
    save: vi.fn(async () => true),
    release: vi.fn(async () => undefined),
  };
}

function setBridge(bridge: FakeBridge | null): void {
  (window as unknown as { pywebview?: { api: unknown } }).pywebview = bridge
    ? { api: bridge }
    : undefined;
}

describe('DesktopPlatformAdapter', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    setBridge(null);
  });

  it('opens media through the bridge', async () => {
    const bridge = fakeBridge();
    setBridge(bridge);
    const adapter = new DesktopPlatformAdapter();
    const media = await adapter.openMedia();
    expect(media).toMatchObject({
      source: 'reference',
      name: 'clip.mp3',
      ref: 'r1',
      url: '/api/media/r1',
      size: 100,
      video: false,
    });
    if (media?.source === 'reference') media.release();
    expect(bridge.release).toHaveBeenCalledWith('r1');
  });

  it('returns null when the picker is cancelled', async () => {
    const bridge = fakeBridge();
    bridge.open_media.mockResolvedValue(null);
    setBridge(bridge);
    const adapter = new DesktopPlatformAdapter();
    expect(await adapter.openMedia()).toBeNull();
  });

  it('saves through the bridge', async () => {
    const bridge = fakeBridge();
    setBridge(bridge);
    const adapter = new DesktopPlatformAdapter();
    const ok = await adapter.save({ filename: 'a.srt', content: 'x', mimeType: 'text/plain' });
    expect(ok).toBe(true);
    expect(bridge.save).toHaveBeenCalledWith('a.srt', 'x');
  });

  it('propagates bridge rejections as Errors without falling back', async () => {
    const browserSpy = vi
      .spyOn(BrowserPlatformAdapter.prototype, 'openMedia')
      .mockResolvedValue(null);
    const bridge = fakeBridge();
    bridge.open_media.mockRejectedValue(new Error('boom'));
    setBridge(bridge);
    const adapter = new DesktopPlatformAdapter();
    await expect(adapter.openMedia()).rejects.toThrow('boom');
    bridge.open_media.mockRejectedValue('plain failure');
    await expect(adapter.openMedia()).rejects.toThrow('Could not open the media file.');
    expect(browserSpy).not.toHaveBeenCalled();
  });

  it('waits for pywebviewready when the bridge is not there yet', async () => {
    setBridge(null);
    const adapter = new DesktopPlatformAdapter();
    const pending = adapter.openMedia();
    const bridge = fakeBridge();
    setBridge(bridge);
    window.dispatchEvent(new Event('pywebviewready'));
    const media = await pending;
    expect(media?.source).toBe('reference');
    expect(bridge.open_media).toHaveBeenCalled();
  });

  it('falls back to the browser adapter when the bridge is missing', async () => {
    vi.useFakeTimers();
    setBridge(null);
    const browserSpy = vi
      .spyOn(BrowserPlatformAdapter.prototype, 'openMedia')
      .mockResolvedValue(null);
    const adapter = new DesktopPlatformAdapter();
    const pending = adapter.openMedia();
    await vi.advanceTimersByTimeAsync(2000);
    expect(browserSpy).toHaveBeenCalled();
    expect(await pending).toBeNull();
  });

  it('re-checks the bridge after an earlier miss instead of caching the fallback', async () => {
    vi.useFakeTimers();
    setBridge(null);
    const browserSpy = vi
      .spyOn(BrowserPlatformAdapter.prototype, 'openMedia')
      .mockResolvedValue(null);
    const adapter = new DesktopPlatformAdapter();
    const first = adapter.openMedia();
    await vi.advanceTimersByTimeAsync(2000);
    expect(await first).toBeNull();
    expect(browserSpy).toHaveBeenCalledTimes(1);
    const bridge = fakeBridge();
    setBridge(bridge);
    const media = await adapter.openMedia();
    expect(media?.source).toBe('reference');
    expect(bridge.open_media).toHaveBeenCalled();
    expect(browserSpy).toHaveBeenCalledTimes(1);
  });

  it('probes capture capabilities like the browser adapter', async () => {
    vi.spyOn(BrowserPlatformAdapter.prototype, 'getCaptureCapabilities').mockResolvedValue({
      microphone: true,
      tabAudio: false,
    });
    const adapter = new DesktopPlatformAdapter();
    expect(await adapter.getCaptureCapabilities()).toEqual({
      microphone: true,
      tabAudio: false,
    });
  });
});
