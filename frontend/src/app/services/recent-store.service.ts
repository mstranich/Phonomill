import { Injectable, inject, signal } from '@angular/core';
import { PLATFORM_ADAPTER, ReferenceMedia } from '../platform/platform.tokens';
import { ProjectDoc } from './project-sync.service';

export interface RecentItem {
  id: string;
  name: string;
  durationSec?: number | null;
  openedAt: number;
  complete: boolean;
  speakerCount: number;
  mediaExists: boolean;
  projectExists: boolean;
}

interface MediaRefResponse {
  ref: string;
  name: string;
  size: number;
  video: boolean;
  url: string;
}

const REMOTE_STORAGE_KEY = 'phonomill-remote-recent';

export function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

/**
 * Stores and retrieves recent media/project entries.
 * - Desktop and local browser sessions (localhost / 127.0.0.1 / [::1]) share
 *   the server's atomic on-disk index via `/api/recent`.
 * - Remote browser sessions stay isolated in browser `localStorage` so they
 *   never mix client entries with the server's local filesystem paths.
 */
@Injectable({ providedIn: 'root' })
export class RecentStoreService {
  private readonly platform = inject(PLATFORM_ADAPTER);

  readonly items = signal<RecentItem[]>([]);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);

  isLocalMode(): boolean {
    if (this.platform.target === 'desktop') return true;
    if (typeof window === 'undefined' || !window.location) return true;
    return isLocalHostname(window.location.hostname);
  }

  async refresh(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      if (!this.isLocalMode()) {
        this.items.set(this.readRemoteItems());
        return;
      }
      const res = await fetch('/api/recent');
      if (!res.ok) {
        throw new Error(`Could not load recent projects (${res.status}).`);
      }
      const data = (await res.json()) as { items?: RecentItem[] };
      this.items.set(Array.isArray(data.items) ? data.items : []);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not load recent projects.');
    } finally {
      this.loading.set(false);
    }
  }

  async openMedia(item: RecentItem): Promise<ReferenceMedia | null> {
    if (!this.isLocalMode()) return null;
    this.error.set(null);
    try {
      const res = await fetch(`/api/recent/${encodeURIComponent(item.id)}/open`, {
        method: 'POST',
        headers: { 'X-Phonomill': '1' },
      });
      if (res.status === 404) {
        this.error.set(`"${item.name}" was not found on disk. Locate the file to reopen it.`);
        await this.refresh();
        return null;
      }
      if (!res.ok) {
        throw new Error(`Could not open "${item.name}" (${res.status}).`);
      }
      const media = (await res.json()) as MediaRefResponse;
      return {
        source: 'reference',
        name: media.name,
        ref: media.ref,
        url: media.url,
        size: media.size,
        video: media.video,
        release: () => {},
      };
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : `Could not open "${item.name}".`);
      return null;
    }
  }

  async loadProject(item: RecentItem): Promise<ProjectDoc | null> {
    if (!this.isLocalMode()) return null;
    this.error.set(null);
    try {
      const res = await fetch(`/api/recent/${encodeURIComponent(item.id)}/project`);
      if (res.status === 404) {
        this.error.set(`Transcript file for "${item.name}" was not found.`);
        await this.refresh();
        return null;
      }
      if (!res.ok) {
        throw new Error(`Could not load transcript for "${item.name}" (${res.status}).`);
      }
      return (await res.json()) as ProjectDoc;
    } catch (err) {
      this.error.set(
        err instanceof Error ? err.message : `Could not load transcript for "${item.name}".`,
      );
      return null;
    }
  }

  async relocate(item: RecentItem, ref: string): Promise<RecentItem | null> {
    if (!this.isLocalMode()) return null;
    this.error.set(null);
    try {
      const res = await fetch(`/api/recent/${encodeURIComponent(item.id)}/relocate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Phonomill': '1' },
        body: JSON.stringify({ ref }),
      });
      if (!res.ok) {
        throw new Error(`Could not update the location of "${item.name}" (${res.status}).`);
      }
      const updated = (await res.json()) as RecentItem;
      await this.refresh();
      return updated;
    } catch (err) {
      this.error.set(
        err instanceof Error ? err.message : `Could not update the location of "${item.name}".`,
      );
      return null;
    }
  }

  async remove(item: RecentItem): Promise<boolean> {
    this.error.set(null);
    if (!this.isLocalMode()) {
      const next = this.readRemoteItems().filter((it) => it.id !== item.id);
      this.writeRemoteItems(next);
      this.items.set(next);
      return true;
    }
    try {
      const res = await fetch(`/api/recent/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
        headers: { 'X-Phonomill': '1' },
      });
      if (!res.ok && res.status !== 404) {
        throw new Error(`Could not remove "${item.name}" from recents (${res.status}).`);
      }
      this.items.update((list) => list.filter((it) => it.id !== item.id));
      return true;
    } catch (err) {
      this.error.set(
        err instanceof Error ? err.message : `Could not remove "${item.name}" from recents.`,
      );
      return false;
    }
  }

  private readRemoteItems(): RecentItem[] {
    if (typeof localStorage === 'undefined') return [];
    try {
      const raw = localStorage.getItem(REMOTE_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as RecentItem[]) : [];
    } catch {
      return [];
    }
  }

  private writeRemoteItems(items: RecentItem[]): void {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(REMOTE_STORAGE_KEY, JSON.stringify(items));
    } catch {
      // Ignore quota or storage errors in remote browser sessions.
    }
  }
}
