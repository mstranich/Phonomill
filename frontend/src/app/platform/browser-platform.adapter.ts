import { Injectable } from '@angular/core';
import { CaptureCapabilities, OpenedMedia, PlatformAdapter, SaveRequest } from './platform.tokens';

@Injectable()
export class BrowserPlatformAdapter implements PlatformAdapter {
  readonly target = 'browser' as const;

  openMedia(accept = 'audio/*,video/*'): Promise<OpenedMedia | null> {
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

  async getCaptureCapabilities(): Promise<CaptureCapabilities> {
    const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    return {
      microphone: Boolean(media?.getUserMedia),
      tabAudio: Boolean(media?.getDisplayMedia),
    };
  }

  async save(request: SaveRequest): Promise<boolean> {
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
