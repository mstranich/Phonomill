import { Injectable, signal } from '@angular/core';

export interface YtDlpStatus {
  enabled: boolean;
  available: boolean;
  source: 'python' | 'manual' | 'path' | 'none';
  version: string | null;
  path: string | null;
  message: string;
  hasStatusToReport: boolean;
}

export interface OnlineStorageSummary {
  downloadsDir: string;
  usedBytes: number;
  fileCount: number;
}

export interface OnlineStatusResponse {
  ytDlp: YtDlpStatus;
  hasStatusToReport: boolean;
  storage: OnlineStorageSummary;
}

export interface OnlinePreviewItem {
  id: string;
  title: string;
  url: string;
  durationSec?: number | null;
  channel?: string;
  date?: string | null;
}

export interface OnlineSpotifyMatch {
  title: string;
  podcast: string;
  url: string;
  artwork?: string | null;
  durationSec?: number | null;
  date?: string | null;
}

export interface YouTubeSearchResult {
  id: string;
  title: string;
  url: string;
  channel?: string;
  durationSec?: number | null;
  thumbnail?: string | null;
}

export interface YouTubeSearchResponse {
  source: 'youtube';
  query: string;
  results: YouTubeSearchResult[];
  error?: string;
  code?: string;
  suggestTabCapture?: boolean;
}

export interface OnlinePreview {
  source: 'youtube' | 'spotify' | 'rss' | 'audio';
  url: string;
  title?: string;
  channel?: string;
  durationSec?: number | null;
  thumbnail?: string | null;
  isPlaylist?: boolean;
  askPlaylistChoice?: boolean;
  noMatch?: boolean;
  suggestTabCapture?: boolean;
  message?: string;
  error?: string;
  code?: string;
  items?: OnlinePreviewItem[];
  matches?: OnlineSpotifyMatch[];
}

export interface OnlineBatchOptions {
  exportSrt: boolean;
  diarize: boolean;
  model?: string | null;
  sensitivity?: number | null;
}

export interface OnlineDownloadJob {
  id: string;
  title: string;
  url: string;
  source: string;
  mode: 'editor' | 'batch';
  format: 'audio' | 'video';
  status: 'downloading' | 'completed' | 'failed' | 'cancelled';
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  currentItem: number;
  totalItems: number;
  destinationDir: string;
  files: string[];
  error: string | null;
  suggestTabCapture: boolean;
  createdAt: number;
}

export interface StartOnlineDownloadPayload {
  url: string;
  title: string;
  source: string;
  mode: 'editor' | 'batch';
  format: 'audio' | 'video';
  destinationDir: string;
  filename?: string;
  items?: Array<{ url: string; title: string }>;
  batchOptions?: OnlineBatchOptions;
}

@Injectable({ providedIn: 'root' })
export class OnlineClientService {
  readonly status = signal<OnlineStatusResponse | null>(null);
  readonly downloads = signal<OnlineDownloadJob[]>([]);
  readonly storage = signal<OnlineStorageSummary | null>(null);

  private pollTimer: ReturnType<typeof setInterval> | null = null;

  async refreshStatus(): Promise<OnlineStatusResponse | null> {
    try {
      const res = await fetch('/api/online/status');
      if (!res.ok) return null;
      const data = (await res.json()) as OnlineStatusResponse;
      this.status.set(data);
      this.storage.set(data.storage);
      return data;
    } catch {
      return null;
    }
  }

  async refreshDownloads(): Promise<void> {
    try {
      const res = await fetch('/api/online/downloads');
      if (!res.ok) return;
      const data = (await res.json()) as {
        downloads: OnlineDownloadJob[];
        storage: OnlineStorageSummary;
      };
      this.downloads.set(data.downloads ?? []);
      this.storage.set(data.storage ?? null);
      this.syncPolling();
    } catch {
      // Ignore transient poll failures.
    }
  }

  async searchYoutube(query: string): Promise<YouTubeSearchResponse> {
    const res = await fetch('/api/online/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Phonomill': '1' },
      body: JSON.stringify({ query, source: 'youtube' }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body?.detail || `Search failed (${res.status})`);
    }
    return body as YouTubeSearchResponse;
  }

  async preview(
    url: string,
    playlistMode: 'ask' | 'single' | 'playlist' = 'ask',
  ): Promise<OnlinePreview> {
    const res = await fetch('/api/online/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Phonomill': '1' },
      body: JSON.stringify({ url, playlistMode }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body?.detail || `Preview failed (${res.status})`);
    }
    return body as OnlinePreview;
  }

  async startDownload(payload: StartOnlineDownloadPayload): Promise<OnlineDownloadJob> {
    const res = await fetch('/api/online/downloads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Phonomill': '1' },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body?.detail || `Download failed (${res.status})`);
    }
    await this.refreshDownloads();
    void this.refreshStatus();
    return body as OnlineDownloadJob;
  }

  async cancelDownload(id: string): Promise<void> {
    const res = await fetch(`/api/online/downloads/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      headers: { 'X-Phonomill': '1' },
    });
    if (res.ok) {
      const data = (await res.json()) as {
        downloads: OnlineDownloadJob[];
        storage: OnlineStorageSummary;
      };
      this.downloads.set(data.downloads ?? []);
      this.storage.set(data.storage ?? null);
      this.syncPolling();
      void this.refreshStatus();
    }
  }

  async openDownload(
    id: string,
  ): Promise<{ ref: string; name: string; url: string; size: number; video: boolean } | null> {
    const res = await fetch(`/api/online/downloads/${encodeURIComponent(id)}/open`, {
      method: 'POST',
      headers: { 'X-Phonomill': '1' },
    });
    if (!res.ok) return null;
    return (await res.json()) as {
      ref: string;
      name: string;
      url: string;
      size: number;
      video: boolean;
    };
  }

  async clearFinishedDownloads(): Promise<void> {
    const res = await fetch('/api/online/downloads/clear', {
      method: 'POST',
      headers: { 'X-Phonomill': '1' },
    });
    if (res.ok) {
      const data = (await res.json()) as {
        downloads: OnlineDownloadJob[];
        storage: OnlineStorageSummary;
      };
      this.downloads.set(data.downloads ?? []);
      this.storage.set(data.storage ?? null);
      this.syncPolling();
      void this.refreshStatus();
    }
  }

  async removeDownload(id: string): Promise<void> {
    const res = await fetch(`/api/online/downloads/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { 'X-Phonomill': '1' },
    });
    if (res.ok) {
      const data = (await res.json()) as {
        downloads: OnlineDownloadJob[];
        storage: OnlineStorageSummary;
      };
      this.downloads.set(data.downloads ?? []);
      this.storage.set(data.storage ?? null);
      this.syncPolling();
      void this.refreshStatus();
    }
  }

  async proxyFetch(url: string): Promise<Response> {
    return fetch('/api/online/proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Phonomill': '1' },
      body: JSON.stringify({ url }),
    });
  }

  private syncPolling(): void {
    const hasActive = this.downloads().some((j) => j.status === 'downloading');
    if (hasActive && this.pollTimer === null) {
      this.pollTimer = setInterval(() => {
        void this.refreshDownloads();
        void this.refreshStatus();
      }, 1500);
    } else if (!hasActive && this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
