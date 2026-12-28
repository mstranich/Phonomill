import { HttpClient, HttpHeaders } from '@angular/common/http';
import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { first, firstValueFrom } from 'rxjs';

export interface BatchJob {
  id: string;
  name: string;
  status: string;
  size: number;
  duration: number | null;
  done: number;
  seconds: number;
  note: string;
  skip: boolean;
}

export interface OpenedBatchJob {
  ref: string;
  name: string;
  size: number;
  video: boolean;
  url: string;
}

@Injectable({ providedIn: 'root' })
export class BatchClient {
  private readonly http = inject(HttpClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly headers = new HttpHeaders({ 'X-Phonomill': '1' });

  readonly jobs = signal<BatchJob[]>([]);
  readonly error = signal<string | null>(null);

  refresh(): void {
    this.http
      .get<BatchJob[]>('/api/batch')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(
        (jobs) => {
          this.jobs.set(jobs);
          this.error.set(null);
        },
        () => this.error.set('Could not load the batch queue.'),
      );
  }

  private act(url: string, method: 'post' | 'put', body?: unknown): void {
    const headers = this.headers.set('Content-Type', 'application/json');
    const obs =
      method === 'post'
        ? this.http.post<BatchJob[]>(url, body ?? null, { headers })
        : this.http.put<BatchJob[]>(url, body ?? null, { headers });
    obs.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(
      (jobs) => {
        this.jobs.set(jobs);
        this.error.set(null);
      },
      () => this.error.set('Batch action failed.'),
    );
  }

  pause(id: string): void {
    this.act(`/api/batch/${id}/pause`, 'post');
  }

  resume(id: string): void {
    this.act(`/api/batch/${id}/resume`, 'post');
  }

  cancel(id: string): void {
    this.act(`/api/batch/${id}/cancel`, 'post');
  }

  retry(id: string): void {
    this.act(`/api/batch/${id}/retry`, 'post');
  }

  remove(id: string): void {
    this.act(`/api/batch/${id}/remove`, 'post');
  }

  clearFinished(): void {
    this.act('/api/batch/clear', 'post');
  }

  replace(id: string): void {
    this.act(`/api/batch/${id}/replace`, 'post');
  }

  reorder(order: string[]): void {
    this.act('/api/batch/order', 'put', { order });
  }

  async open(id: string): Promise<OpenedBatchJob | null> {
    try {
      return await firstValueFrom(
        this.http
          .post<OpenedBatchJob>('/api/batch/open', { id }, { headers: this.headers })
          .pipe(first(), takeUntilDestroyed(this.destroyRef)),
      );
    } catch {
      this.error.set('No finished output to open.');
      return null;
    }
  }
}
