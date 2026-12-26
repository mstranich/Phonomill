import { Injectable } from '@angular/core';
import { BrowserPlatformAdapter } from './browser-platform.adapter';
import {
  BatchAddOptions,
  BatchAdded,
  CaptureCapabilities,
  OpenedMedia,
  PlatformAdapter,
  ReferenceMedia,
  SaveBinaryRequest,
  SaveRequest,
} from './platform.tokens';

interface MediaRef {
  readonly ref: string;
  readonly name: string;
  readonly size: number;
  readonly video: boolean;
  readonly url: string;
}

interface NativeBridge {
  open_media(): Promise<MediaRef | null>;
  save(filename: string, content: string): Promise<boolean>;
  save_binary(
    filename: string,
    base64Data: string,
    projectJson?: string | null,
  ): Promise<MediaRef | null>;
  release(ref: string): Promise<unknown>;
  add_to_batch(options?: BatchAddOptions): Promise<BatchAdded[] | null>;
  add_folder_to_batch(options?: BatchAddOptions): Promise<BatchAdded[] | null>;
  pick_watch_folder(): Promise<string | null>;
  pick_executable(): Promise<string | null>;
  minimize_to_tray(): Promise<void>;
  quit_app(): Promise<void>;
}

type BridgeWindow = Window & { pywebview?: { api?: NativeBridge } };

const BRIDGE_WAIT_MS = 2000;

/**
 * Desktop adapter for the pywebview window. Falls back to the browser
 * adapter when the native bridge is missing, for example when /desktop/
 * is opened in a normal browser.
 */
@Injectable()
export class DesktopPlatformAdapter implements PlatformAdapter {
  readonly target = 'desktop' as const;

  private readonly browser = new BrowserPlatformAdapter();

  async openMedia(accept?: string): Promise<OpenedMedia | null> {
    const bridge = await this.resolveBridge();
    if (!bridge) return this.browser.openMedia(accept);
    try {
      const media = await bridge.open_media();
      if (!media) return null;
      return {
        source: 'reference',
        name: media.name,
        ref: media.ref,
        url: media.url,
        size: media.size,
        video: media.video,
        release: () => {
          void bridge.release(media.ref).catch(() => {});
        },
      };
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : 'Could not open the media file.');
    }
  }

  async getCaptureCapabilities(): Promise<CaptureCapabilities> {
    return this.browser.getCaptureCapabilities();
  }

  async save(request: SaveRequest): Promise<boolean> {
    const bridge = await this.resolveBridge();
    if (!bridge) return this.browser.save(request);
    try {
      return await bridge.save(request.filename, request.content);
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : 'Could not save the file.');
    }
  }

  async saveBinary(request: SaveBinaryRequest): Promise<ReferenceMedia | boolean | null> {
    const bridge = await this.resolveBridge();
    if (!bridge) return this.browser.saveBinary(request);
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(new Error('Could not read the audio data.'));
      reader.readAsDataURL(request.blob);
    });
    try {
      const media = await bridge.save_binary(request.filename, base64, request.projectJson ?? null);
      if (!media) return null;
      return {
        source: 'reference',
        name: media.name,
        ref: media.ref,
        url: media.url,
        size: media.size,
        video: media.video,
        release: () => {
          void bridge.release(media.ref).catch(() => {});
        },
      };
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : 'Could not save the audio file.');
    }
  }

  async addToBatch(options?: BatchAddOptions): Promise<BatchAdded[] | null> {
    const bridge = await this.resolveBridge();
    if (!bridge) return null;
    try {
      return await bridge.add_to_batch(options);
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : 'Could not add files to the batch.');
    }
  }

  async addFolderToBatch(options?: BatchAddOptions): Promise<BatchAdded[] | null> {
    const bridge = await this.resolveBridge();
    if (!bridge) return null;
    try {
      return await bridge.add_folder_to_batch(options);
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : 'Could not add a folder to the batch.');
    }
  }

  async pickWatchFolder(): Promise<string | null> {
    const bridge = await this.resolveBridge();
    if (!bridge) return null;
    try {
      return await bridge.pick_watch_folder();
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : 'Could not pick a folder to watch.');
    }
  }

  async pickExecutable(): Promise<string | null> {
    const bridge = await this.resolveBridge();
    if (!bridge) return null;
    try {
      return await bridge.pick_executable();
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : 'Could not pick an executable file.');
    }
  }

  async minimizeToTray(): Promise<void> {
    const bridge = await this.resolveBridge();
    if (!bridge) return;
    await bridge.minimize_to_tray();
  }

  async quitApp(): Promise<void> {
    const bridge = await this.resolveBridge();
    if (!bridge) return;
    await bridge.quit_app();
  }

  private async resolveBridge(): Promise<NativeBridge | null> {
    const existing = (window as BridgeWindow).pywebview?.api;
    if (existing) return existing;
    const ready = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), BRIDGE_WAIT_MS);
      const onReady = () => {
        clearTimeout(timer);
        window.removeEventListener('pywebviewready', onReady);
        resolve(true);
      };
      window.addEventListener('pywebviewready', onReady);
    });
    return ready ? ((window as BridgeWindow).pywebview?.api ?? null) : null;
  }
}
