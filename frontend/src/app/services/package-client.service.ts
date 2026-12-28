import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { catchError, firstValueFrom, of } from 'rxjs';

export interface PackageInfo {
  have: number;
  size: number;
}

export interface DownloadProgress {
  got: number;
  total: number;
}

@Injectable({ providedIn: 'root' })
export class PackageClient {
  private readonly http = inject(HttpClient);
  private readonly headers = new HttpHeaders({ 'X-Phonomill': '1' });

  readonly inventory = signal<Record<string, PackageInfo>>({});
  readonly progress = signal<Record<string, DownloadProgress | null>>({});
  readonly error = signal<string | null>(null);

  async refresh(): Promise<void> {
    const data = await firstValueFrom(
      this.http.get<Record<string, PackageInfo>>('/api/models').pipe(catchError(() => of({}))),
    );
    this.inventory.set(data);
  }

  async download(key: string): Promise<boolean> {
    this.error.set(null);
    this.progress.update((p) => ({
      ...p,
      [key]: { got: 0, total: this.inventory()[key]?.size ?? 1 },
    }));
    try {
      const res = await fetch(`/api/models/${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: { 'X-Phonomill': '1' },
      });
      if (!res.ok || !res.body) {
        this.error.set(`Download failed (${res.status})`);
        return false;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const msg = JSON.parse(line) as { got?: number; total?: number; error?: string };
          if (msg.error) {
            this.error.set(msg.error);
            return false;
          }
          if (msg.got != null && msg.total != null) {
            this.progress.update((p) => ({ ...p, [key]: { got: msg.got!, total: msg.total! } }));
          }
        }
      }
      return true;
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Download failed');
      return false;
    } finally {
      this.progress.update((p) => ({ ...p, [key]: null }));
      await this.refresh();
    }
  }

  async remove(key: string): Promise<boolean> {
    this.error.set(null);
    try {
      await firstValueFrom(
        this.http.delete(`/api/models/${encodeURIComponent(key)}`, { headers: this.headers }),
      );
      await this.refresh();
      return true;
    } catch (err) {
      if (err instanceof HttpErrorResponse) {
        const detail = typeof err.error?.detail === 'string' ? err.error.detail : err.message;
        this.error.set(`${err.status}: ${detail}`);
      } else {
        this.error.set(err instanceof Error ? err.message : 'Remove failed');
      }
      await this.refresh();
      return false;
    }
  }
}
