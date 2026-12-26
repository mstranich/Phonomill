import { Injectable, inject } from '@angular/core';
import { FsDirectoryHandle, FsFileHandle, LocalFolderService } from '../services/local-folder.service';
import {
  CaptureCapabilities,
  OpenedMedia,
  PlatformAdapter,
  SaveBinaryRequest,
  SaveRequest,
} from './platform.tokens';

type SavePickerWindow = Window & {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    startIn?: FsDirectoryHandle | FsFileHandle;
  }) => Promise<FsFileHandle>;
};

function tryInjectLocalFolders(): LocalFolderService | null {
  try {
    return inject(LocalFolderService, { optional: true });
  } catch {
    return null;
  }
}

@Injectable()
export class BrowserPlatformAdapter implements PlatformAdapter {
  readonly target = 'browser' as const;
  private readonly localFolders = tryInjectLocalFolders();

  openMedia(accept = 'audio/*,video/*'): Promise<OpenedMedia | null> {
    if (this.localFolders?.supported()) {
      return this.localFolders.pickMedia(accept);
    }
    return this.openSingleFile(accept);
  }

  openSingleFile(accept = 'audio/*,video/*'): Promise<OpenedMedia | null> {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.addEventListener('change', () => {
        const file = input.files?.[0];
        if (!file) {
          resolve(null);
          return;
        }
        resolve({
          source: 'file',
          name: file.name,
          file,
          objectUrl: URL.createObjectURL(file),
        });
      });
      input.addEventListener('cancel', () => resolve(null));
      input.click();
    });
  }

  async saveBinary(request: SaveBinaryRequest): Promise<boolean> {
    const url = URL.createObjectURL(request.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = request.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  }

  async getCaptureCapabilities(): Promise<CaptureCapabilities> {
    const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    return {
      microphone: Boolean(media?.getUserMedia),
      tabAudio: Boolean(media?.getDisplayMedia),
    };
  }

  async save(request: SaveRequest): Promise<boolean> {
    const savePicker =
      typeof window !== 'undefined' && window.isSecureContext
        ? (window as SavePickerWindow).showSaveFilePicker
        : undefined;
    if (typeof savePicker === 'function') {
      try {
        const startIn = this.localFolders?.activeDirectory() ?? undefined;
        const handle = await savePicker({ suggestedName: request.filename, startIn });
        const writable = await handle.createWritable();
        await writable.write(request.content);
        await writable.close();
        return true;
      } catch (err) {
        if (
          typeof err === 'object' &&
          err !== null &&
          (err as { name?: string }).name === 'AbortError'
        ) {
          return false;
        }
        throw err;
      }
    }
    const blob = new Blob([request.content], { type: request.mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = request.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  }
}
