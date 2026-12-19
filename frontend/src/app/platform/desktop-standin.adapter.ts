import { Injectable } from '@angular/core';
import { CaptureCapabilities, OpenedMedia, PlatformAdapter, SaveRequest } from './platform.tokens';

/**
 * Stand-in adapter used to verify the desktop build contract
 * until card 008-desktop connects the pywebview native bridge.
 */
@Injectable()
export class DesktopStandinAdapter implements PlatformAdapter {
  readonly target = 'desktop' as const;

  async openMedia(_accept?: string): Promise<OpenedMedia | null> {
    return null;
  }

  async getCaptureCapabilities(): Promise<CaptureCapabilities> {
    return {
      microphone: false,
      tabAudio: false,
    };
  }

  async save(_request: SaveRequest): Promise<boolean> {
    return false;
  }
}
