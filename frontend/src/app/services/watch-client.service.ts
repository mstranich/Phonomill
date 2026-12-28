import { Injectable, signal } from '@angular/core';

export type WatchStatus = 'watching' | 'paused' | 'disconnected';
export type WatchOutputMode = 'beside' | 'folder';
export type WatchFormat = 'srt' | 'project';

export interface WatchRule {
  readonly id: string;
  readonly path: string;
  readonly enabled: boolean;
  readonly extensions: string[] | 'all';
  readonly recursive: boolean;
  readonly profile: Record<string, unknown>;
  readonly formats: WatchFormat[];
  readonly output_mode: WatchOutputMode;
  readonly output_dir: string | null;
  readonly include_existing: boolean;
  readonly hydrate_cloud?: boolean;
  readonly status: WatchStatus;
  readonly syncing_count: number;
  readonly error: string | null;
}

export interface WatchRuleInput {
  readonly path?: string;
  readonly enabled?: boolean;
  readonly extensions?: string[] | 'all';
  readonly recursive?: boolean;
  readonly profile?: Record<string, unknown>;
  readonly formats?: WatchFormat[];
  readonly output_mode?: WatchOutputMode;
  readonly output_dir?: string | null;
  readonly include_existing?: boolean;
  readonly hydrate_cloud?: boolean;
}

const MUTATION_HEADERS = {
  'Content-Type': 'application/json',
  'X-Phonomill': '1',
};

async function readError(response: Response, fallback: string): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return fallback;
    try {
      const parsed = JSON.parse(text) as { detail?: string };
      if (parsed && typeof parsed.detail === 'string') return parsed.detail;
    } catch {
      // plain text response
    }
    return text;
  } catch {
    return fallback;
  }
}

@Injectable({ providedIn: 'root' })
export class WatchClientService {
  readonly rules = signal<WatchRule[]>([]);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);

  async list(): Promise<WatchRule[]> {
    this.loading.set(true);
    try {
      const response = await fetch('/api/watch');
      if (!response.ok) {
        throw new Error(`Could not load watched folders (${response.status}).`);
      }
      const data = (await response.json()) as WatchRule[];
      this.rules.set(data);
      this.error.set(null);
      return data;
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not load watched folders.');
      return this.rules();
    } finally {
      this.loading.set(false);
    }
  }

  async create(input: WatchRuleInput): Promise<WatchRule> {
    const response = await fetch('/api/watch', {
      method: 'POST',
      headers: MUTATION_HEADERS,
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw new Error(await readError(response, `Could not add watched folder (${response.status}).`));
    }
    const created = (await response.json()) as WatchRule;
    this.rules.update((items) => [...items, created]);
    return created;
  }

  async update(ruleId: string, patch: WatchRuleInput): Promise<WatchRule> {
    const response = await fetch(`/api/watch/${encodeURIComponent(ruleId)}`, {
      method: 'PATCH',
      headers: MUTATION_HEADERS,
      body: JSON.stringify(patch),
    });
    if (!response.ok) {
      throw new Error(
        await readError(response, `Could not update watched folder (${response.status}).`),
      );
    }
    const updated = (await response.json()) as WatchRule;
    this.rules.update((items) => items.map((item) => (item.id === updated.id ? updated : item)));
    return updated;
  }

  async remove(ruleId: string): Promise<void> {
    const response = await fetch(`/api/watch/${encodeURIComponent(ruleId)}`, {
      method: 'DELETE',
      headers: { 'X-Phonomill': '1' },
    });
    if (!response.ok) {
      throw new Error(
        await readError(response, `Could not remove watched folder (${response.status}).`),
      );
    }
    const remaining = (await response.json()) as WatchRule[];
    this.rules.set(remaining);
  }
}
