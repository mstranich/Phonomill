import { InjectionToken } from '@angular/core';

export type PlatformTarget = 'browser' | 'desktop';

export interface OpenedMedia {
  readonly source: 'file' | 'reference';
  readonly name: string;
  readonly file?: File;
  readonly ref?: string;
  readonly objectUrl?: string;
}

export interface CaptureCapabilities {
  readonly microphone: boolean;
  readonly tabAudio: boolean;
}

export interface SaveRequest {
  readonly filename: string;
  readonly content: string;
  readonly mimeType: string;
}

export interface PlatformAdapter {
  readonly target: PlatformTarget;
  openMedia(accept?: string): Promise<OpenedMedia | null>;
  getCaptureCapabilities(): Promise<CaptureCapabilities>;
  save(request: SaveRequest): Promise<boolean>;
}

export const PLATFORM_ADAPTER = new InjectionToken<PlatformAdapter>('PLATFORM_ADAPTER');
