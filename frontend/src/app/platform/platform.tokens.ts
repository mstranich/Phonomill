import { InjectionToken } from '@angular/core';
import { ProjectStore } from '../services/project-sync.service';

export type PlatformTarget = 'browser' | 'desktop';

export type OpenedMedia =
  | {
      source: 'file';
      name: string;
      file: File;
      objectUrl?: string;
    }
  | {
      source: 'folder-file';
      name: string;
      id: string;
      file: File;
      store: ProjectStore;
    }
  | {
      source: 'reference';
      name: string;
      ref: string;
      url: string;
      size: number;
      video: boolean;
      release(): void;
    };

export type ReferenceMedia = Extract<OpenedMedia, { source: 'reference' }>;

export interface CaptureCapabilities {
  readonly microphone: boolean;
  readonly tabAudio: boolean;
}

export interface SaveRequest {
  readonly filename: string;
  readonly content: string;
  readonly mimeType: string;
}

export interface BatchAdded {
  readonly id: string;
  readonly name: string;
}

export interface PlatformAdapter {
  readonly target: PlatformTarget;
  openMedia(accept?: string): Promise<OpenedMedia | null>;
  getCaptureCapabilities(): Promise<CaptureCapabilities>;
  save(request: SaveRequest): Promise<boolean>;
  addToBatch?(): Promise<BatchAdded[] | null>;
  addFolderToBatch?(): Promise<BatchAdded[] | null>;
  pickWatchFolder?(): Promise<string | null>;
  minimizeToTray?(): Promise<void>;
  quitApp?(): Promise<void>;
}

export const PLATFORM_ADAPTER = new InjectionToken<PlatformAdapter>('PLATFORM_ADAPTER');
