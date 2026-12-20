import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { MediaSessionService } from '../services/media-session.service';

interface PodcastResult {
  collectionId?: number;
  collectionName: string;
  artistName: string;
  feedUrl?: string;
  releaseDate?: string;
  trackCount?: number;
}

interface EpisodeItem {
  title: string;
  url: string;
  date?: number;
  durationSec?: number;
  podcast: string;
}

@Component({
  selector: 'app-online',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="page">
      <h1>Online</h1>

      <form class="row" (ngSubmit)="search()">
        <input
          class="fill"
          type="search"
          name="query"
          aria-label="Link or podcast name"
          placeholder="Paste a link or search podcasts"
          [(ngModel)]="query"
        />
        <button type="submit" class="btn primary" [disabled]="loading()">
          {{ loading() ? 'Searching…' : 'Search' }}
        </button>
      </form>
      <small>
        Nothing is requested until you search or add a link. Podcast search uses the Apple
        directory. Downloads stay on this computer.
      </small>

      @if (error()) {
        <div class="card pad alert err" role="alert">{{ error() }}</div>
      }

      @if (episodes().length > 0) {
        <section class="card">
          <div class="row pad">
            <h2 class="fill">{{ selectedPodcastName() || 'Episodes' }}</h2>
            @if (results().length > 0) {
              <button type="button" class="btn" (click)="episodes.set([])">Back to podcasts</button>
            }
          </div>
          <table class="grid">
            <thead>
              <tr>
                <th scope="col">Episode</th>
                <th scope="col">Published</th>
                <th scope="col">Length</th>
                <th scope="col"></th>
              </tr>
            </thead>
            <tbody>
              @for (ep of episodes(); track ep.url) {
                <tr>
                  <td class="name">{{ ep.title }}</td>
                  <td>{{ formatEpDate(ep.date) }}</td>
                  <td>{{ formatEpDur(ep.durationSec) }}</td>
                  <td>
                    <button
                      type="button"
                      class="btn"
                      [disabled]="downloadingUrl() !== null"
                      (click)="openEpisode(ep)"
                    >
                      {{ downloadingUrl() === ep.url ? 'Opening…' : 'Open' }}
                    </button>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </section>
      } @else if (results().length > 0) {
        <section class="card">
          <div class="pad"><h2>Podcasts</h2></div>
          <table class="grid">
            <thead>
              <tr>
                <th scope="col">Podcast</th>
                <th scope="col">Publisher</th>
                <th scope="col">Latest episode</th>
                <th scope="col"></th>
              </tr>
            </thead>
            <tbody>
              @for (p of results(); track p.collectionName + p.artistName) {
                <tr>
                  <td class="name">{{ p.collectionName }}</td>
                  <td>{{ p.artistName }}</td>
                  <td>{{ formatPodcastLatest(p) }}</td>
                  <td>
                    <button
                      type="button"
                      class="btn"
                      [disabled]="loading()"
                      (click)="loadEpisodes(p)"
                    >
                      Episodes
                    </button>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </section>
      }

      <section class="card">
        <div class="pad"><h2>Links from other services</h2></div>
        <div class="field">
          <div>
            <b>YouTube</b>
            <small>
              Needs yt-dlp, installed separately. Use it for content you own or may download.
            </small>
          </div>
          <button type="button" class="btn" disabled>Coming soon</button>
        </div>
        <div class="field">
          <div>
            <b>Spotify</b>
            <small>
              Finds the same episode in its public feed. If there is none, record the tab from Home.
            </small>
          </div>
          <button type="button" class="btn" disabled>Coming soon</button>
        </div>
      </section>
    </div>
  `,
})
export class OnlineComponent {
  private readonly session = inject(MediaSessionService);
  private readonly router = inject(Router);

  protected query = '';
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly results = signal<PodcastResult[]>([]);
  protected readonly episodes = signal<EpisodeItem[]>([]);
  protected readonly selectedPodcastName = signal('');
  protected readonly downloadingUrl = signal<string | null>(null);

  protected isUrl(value: string): boolean {
    return /^https?:\/\//i.test(value.trim());
  }

  protected isAudioUrl(url: string): boolean {
    try {
      return /\.(mp3|m4a|aac|mp4|ogg|oga|opus|wav|flac|webm)$/i.test(new URL(url).pathname);
    } catch {
      return false;
    }
  }

  protected async search(): Promise<void> {
    const q = this.query.trim();
    if (!q) return;
    this.error.set(null);

    if (this.isUrl(q)) {
      if (this.isAudioUrl(q)) {
        const name = q.split('/').pop()?.split('?')[0] || 'Remote audio';
        await this.fetchAndOpenAudio(name, q);
        return;
      }
      this.loading.set(true);
      try {
        const feed = await this.readRssFeed(q);
        this.selectedPodcastName.set(feed.name);
        this.episodes.set(feed.episodes);
      } catch (err) {
        this.error.set(err instanceof Error ? err.message : 'Could not read RSS feed.');
      } finally {
        this.loading.set(false);
      }
      return;
    }

    this.loading.set(true);
    this.episodes.set([]);
    try {
      const res = await fetch(
        `https://itunes.apple.com/search?media=podcast&entity=podcast&limit=5&term=${encodeURIComponent(q)}`,
      );
      if (!res.ok) throw new Error(`Directory returned ${res.status}`);
      const data = (await res.json()) as { results?: PodcastResult[] };
      const list = (data.results ?? []).filter((r) => Boolean(r.feedUrl || r.collectionId));
      this.results.set(list);
      if (list.length === 0) {
        this.error.set('No podcasts matched that search.');
      }
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Podcast search failed');
    } finally {
      this.loading.set(false);
    }
  }

  protected async loadEpisodes(p: PodcastResult): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    this.selectedPodcastName.set(p.collectionName);
    try {
      if (p.collectionId) {
        const res = await fetch(
          `https://itunes.apple.com/lookup?id=${p.collectionId}&entity=podcastEpisode&limit=50`,
        );
        if (res.ok) {
          const data = (await res.json()) as {
            results?: Array<{
              trackName?: string;
              episodeUrl?: string;
              releaseDate?: string;
              trackTimeMillis?: number;
            }>;
          };
          const eps = (data.results ?? [])
            .filter((r) => Boolean(r.episodeUrl))
            .map((r) => ({
              title: r.trackName || 'Untitled',
              url: r.episodeUrl!,
              date: r.releaseDate ? Date.parse(r.releaseDate) || undefined : undefined,
              durationSec: r.trackTimeMillis ? r.trackTimeMillis / 1000 : undefined,
              podcast: p.collectionName,
            }));
          if (eps.length > 0) {
            this.episodes.set(eps);
            return;
          }
        }
      }
      if (p.feedUrl) {
        const feed = await this.readRssFeed(p.feedUrl);
        this.episodes.set(feed.episodes);
        return;
      }
      this.error.set('No episodes found for this podcast.');
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not load episodes.');
    } finally {
      this.loading.set(false);
    }
  }

  protected async openEpisode(ep: EpisodeItem): Promise<void> {
    await this.fetchAndOpenAudio(ep.title, ep.url);
  }

  private async fetchAndOpenAudio(title: string, url: string): Promise<void> {
    this.downloadingUrl.set(url);
    this.error.set(null);
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Host answered ${res.status}`);
      const blob = await res.blob();
      const ext = url.split('.').pop()?.split('?')[0] || 'mp3';
      const safeName = `${title.replace(/[^\w\s.-]+/g, '').trim() || 'episode'}.${ext}`;
      const file = new File([blob], safeName, { type: blob.type || 'audio/mpeg' });
      this.session.openLocalFile(file);
      await this.router.navigateByUrl('/editor');
    } catch {
      this.session.openRemoteAudio(title, url);
      await this.router.navigateByUrl('/editor');
    } finally {
      this.downloadingUrl.set(null);
    }
  }

  private async readRssFeed(url: string): Promise<{ name: string; episodes: EpisodeItem[] }> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Feed host answered ${res.status}`);
    const text = await res.text();
    const xml = new DOMParser().parseFromString(text, 'application/xml');
    const ch = xml.querySelector('channel');
    if (!ch || xml.querySelector('parsererror')) {
      throw new Error('That address is not a readable podcast RSS feed.');
    }
    const name = ch.querySelector(':scope > title')?.textContent?.trim() || 'Podcast';
    const episodes: EpisodeItem[] = [];
    for (const item of Array.from(ch.querySelectorAll(':scope > item'))) {
      const encUrl = item.querySelector('enclosure')?.getAttribute('url');
      if (!encUrl) continue;
      const title = item.querySelector('title')?.textContent?.trim() || 'Untitled';
      const pub = item.querySelector('pubDate')?.textContent?.trim();
      const durText = item.getElementsByTagName('itunes:duration')[0]?.textContent?.trim();
      episodes.push({
        title,
        url: encUrl,
        date: pub ? Date.parse(pub) || undefined : undefined,
        durationSec: this.parseItunesDuration(durText),
        podcast: name,
      });
    }
    return { name, episodes };
  }

  private parseItunesDuration(raw: string | undefined): number | undefined {
    if (!raw) return undefined;
    const n = raw
      .trim()
      .split(':')
      .reduce((acc, p) => acc * 60 + Number(p), 0);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }

  protected formatPodcastLatest(p: PodcastResult): string {
    if (p.releaseDate) {
      const ts = Date.parse(p.releaseDate);
      if (Number.isFinite(ts)) {
        return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
      }
    }
    return p.trackCount ? `${p.trackCount} episodes` : '—';
  }

  protected formatEpDate(ts: number | undefined): string {
    if (!ts) return '—';
    return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }

  protected formatEpDur(sec: number | undefined): string {
    if (!sec || sec <= 0) return '—';
    return `${Math.max(1, Math.round(sec / 60))} min`;
  }
}
