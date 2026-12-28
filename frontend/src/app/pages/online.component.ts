import { Component, OnInit, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { MediaSessionService } from '../services/media-session.service';
import { PLATFORM_ADAPTER } from '../platform/platform.tokens';
import {
  OnlineClientService,
  OnlineDownloadJob,
  OnlinePreview,
  OnlineSpotifyMatch,
  YouTubeSearchResult,
} from '../services/online-client.service';

type SearchSource = 'auto' | 'podcasts' | 'youtube' | 'rss' | 'spotify';

interface PodcastResult {
  collectionId?: number;
  collectionName: string;
  artistName: string;
  artworkUrl100?: string;
  artworkUrl60?: string;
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
  imports: [FormsModule, RouterLink],
  template: `
    <div class="page">
      <h1>Online</h1>

      @if (isDesktop) {
        <form class="row" (ngSubmit)="search()">
        <select
          name="source"
          aria-label="Source"
          [ngModel]="selectedSource()"
          (ngModelChange)="onSourceChange($event)"
        >
          <option value="auto">Auto / Link</option>
          <option value="podcasts">Podcasts (Apple)</option>
          <option value="youtube">YouTube</option>
          <option value="rss">RSS / Audio</option>
          <option value="spotify">Spotify</option>
        </select>
        <input
          class="fill"
          type="search"
          name="query"
          aria-label="Link or podcast name"
          [placeholder]="inputPlaceholder()"
          [ngModel]="query()"
          (ngModelChange)="query.set($event)"
        />
        @if (!query().trim() && !loading()) {
          <button type="button" class="btn primary" (click)="pasteFromClipboard()">
            Paste
          </button>
        } @else {
          <button type="submit" class="btn primary" [disabled]="loading()">
            {{ loading() ? 'Loading…' : submitLabel() }}
          </button>
        }
      </form>
      <small>
        Nothing is requested until you search or preview a link. Downloads stay on this computer.
      </small>
      } @else {
        <section class="card pad readonly-banner" role="note">
          <span>Read-only in the browser. Open the desktop app to search, paste URLs, or start downloads.</span>
        </section>
      }
      <div class="sr-only" aria-live="polite">{{ liveAnnouncement() }}</div>

      @if (youtubeNotice(); as yn) {
        <div
          class="card pad"
          [class.alert]="youtubeNoticeEscalated()"
          [class.err]="youtubeNoticeEscalated()"
          [attr.role]="youtubeNoticeEscalated() ? 'alert' : 'status'"
        >
          <div class="row">
            <span class="fill">{{ yn.message }}</span>
            <button type="button" class="btn" (click)="goCaptureTab()">Capture tab audio</button>
            <a class="btn primary" routerLink="/settings">Go to Settings</a>
          </div>
        </div>
      }

      @if (error()) {
        <div class="card pad alert err" role="alert">
          <div class="row">
            <span class="fill">{{ error() }}</span>
            @if (errorOffersPodcastSearch()) {
              <button type="button" class="btn" (click)="searchPodcastsInstead()">
                Search Podcasts instead
              </button>
            }
            @if (errorSuggestsTabCapture()) {
              <button type="button" class="btn" (click)="goCaptureTab()">Capture tab audio</button>
            }
            @if (errorCode() === 'youtube_disabled' || errorCode() === 'yt_dlp_missing') {
              <a class="btn primary" routerLink="/settings">Go to Settings</a>
            }
          </div>
        </div>
      }

      @if (preview(); as p) {
        <section class="card pad">
          @if (p.askPlaylistChoice) {
            <h2>This YouTube link includes a playlist</h2>
            <p>{{ p.message }}</p>
            <div class="row">
              <button type="button" class="btn primary" (click)="resolvePlaylistChoice('single')">
                Single video
              </button>
              <button type="button" class="btn" (click)="resolvePlaylistChoice('playlist')">
                Full playlist
              </button>
            </div>
          } @else if (p.source === 'spotify') {
            <h2>{{ p.title || 'Spotify episode' }}</h2>
            <p>{{ p.message }}</p>
            @if (p.matches && p.matches.length > 0) {
              <table class="grid">
                <thead>
                  <tr>
                    <th scope="col">Episode</th>
                    <th scope="col">Podcast</th>
                    <th scope="col">Length</th>
                    <th scope="col"></th>
                  </tr>
                </thead>
                <tbody>
                  @for (m of p.matches; track m.url) {
                    <tr>
                      <td class="name">
                        <div class="row">
                          @if (m.artwork) {
                            <img class="art" [src]="m.artwork" alt="" width="40" height="40" />
                          }
                          <span>{{ m.title }}</span>
                        </div>
                      </td>
                      <td>{{ m.podcast }}</td>
                      <td>{{ formatEpDur(m.durationSec ?? undefined) }}</td>
                      <td>
                        <button type="button" class="btn primary" (click)="confirmSpotifyMatch(m)">
                          Use this episode
                        </button>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            } @else if (p.suggestTabCapture) {
              <button type="button" class="btn" (click)="goCaptureTab()">Capture tab audio</button>
            }
          } @else {
            <div class="row">
              @if (p.thumbnail) {
                <img class="art" [src]="p.thumbnail" alt="" width="64" height="64" />
              }
              <div class="fill">
                <h2>{{ p.title || 'Online media' }}</h2>
                <small>
                  {{ p.source.toUpperCase() }}
                  @if (p.channel) { · {{ p.channel }} }
                  @if (p.durationSec) { · {{ formatEpDur(p.durationSec) }} }
                  @if (p.isPlaylist && p.items) { · {{ p.items.length }} items }
                </small>
              </div>
              <button type="button" class="btn" (click)="preview.set(null)">Close</button>
            </div>

            <div class="field">
              <div><b>Format</b></div>
              <div class="row">
                <label class="row">
                  <input type="radio" name="fmt" value="audio" [(ngModel)]="format" />
                  Audio only
                </label>
                <label class="row">
                  <input type="radio" name="fmt" value="video" [(ngModel)]="format" />
                  Audio + video
                </label>
              </div>
            </div>

            <div class="field">
              <div><b>Destination mode</b></div>
              @if (isMultiItem()) {
                <small>Multiple items are sent to Batch using one destination folder.</small>
              } @else {
                <div class="row">
                  <label class="row">
                    <input
                      type="radio"
                      name="mode"
                      value="editor"
                      [ngModel]="targetMode()"
                      (ngModelChange)="targetMode.set($event)"
                    />
                    Open in Editor
                  </label>
                  <label class="row">
                    <input
                      type="radio"
                      name="mode"
                      value="batch"
                      [ngModel]="targetMode()"
                      (ngModelChange)="targetMode.set($event)"
                    />
                    Send to Batch
                  </label>
                </div>
              }
            </div>

            <div class="field">
              <div>
                <b>{{ effectiveMode() === 'editor' ? 'Save as folder & filename' : 'Destination folder' }}</b>
                <small>
                  {{ effectiveMode() === 'editor'
                    ? 'Creates name.phonomill.json beside the downloaded file.'
                    : 'All resulting files are saved in this folder.' }}
                </small>
              </div>
              <div class="row">
                <input
                  class="fill"
                  type="text"
                  name="destDir"
                  aria-label="Destination folder"
                  placeholder="Destination folder"
                  [ngModel]="destinationDir()"
                  (ngModelChange)="destinationDir.set($event)"
                />
                @if (platform.pickWatchFolder) {
                  <button type="button" class="btn" (click)="browseDestinationFolder()">
                    Browse…
                  </button>
                }
                @if (effectiveMode() === 'editor') {
                  <input
                    type="text"
                    name="filename"
                    aria-label="Filename (optional)"
                    placeholder="Filename (optional)"
                    [(ngModel)]="filename"
                  />
                }
              </div>
            </div>

            @if (effectiveMode() === 'batch') {
              <div class="field">
                <div><b>Batch transcription options</b></div>
                <div class="row wrap">
                  <label class="row">
                    <input type="checkbox" name="exportSrt" [(ngModel)]="exportSrt" />
                    Generate .srt
                  </label>
                  <label class="row">
                    <input type="checkbox" name="diarize" [(ngModel)]="diarize" />
                    Identify speakers
                  </label>
                  <select name="batchModel" aria-label="Model" [(ngModel)]="batchModel">
                    <option value="">Default model</option>
                    <option value="q4">Nano</option>
                    <option value="large-q4">Cohere Transcribe 2B</option>
                  </select>
                  <label class="row" title="Higher values separate speakers more strictly (default 0.42)">
                    Speaker sensitivity
                    <input
                      type="number"
                      name="sensitivity"
                      aria-label="Speaker sensitivity"
                      min="0.1"
                      max="0.95"
                      step="0.02"
                      style="width: 72px"
                      [(ngModel)]="sensitivity"
                    />
                  </label>
                </div>
              </div>
            }

            <div class="row" style="margin-top: 12px">
              <span class="fill"></span>
              <button
                type="button"
                class="btn primary"
                [disabled]="startingDownload()"
                (click)="startFromPreview()"
              >
                {{
                  startingDownload()
                    ? 'Starting…'
                    : effectiveMode() === 'editor'
                      ? 'Download and transcribe'
                      : 'Add to Batch'
                }}
              </button>
            </div>
          }
        </section>
      }

      @if (youtubeResults().length > 0) {
        <section class="card">
          <div class="pad"><h2>YouTube videos</h2></div>
          <table class="grid">
            <thead>
              <tr>
                <th scope="col">Video</th>
                <th scope="col">Channel</th>
                <th scope="col">Length</th>
                <th scope="col"></th>
              </tr>
            </thead>
            <tbody>
              @for (v of youtubeResults(); track v.url) {
                <tr>
                  <td class="name">
                    <div class="media-cell">
                      @if (v.thumbnail) {
                        <img class="art" [src]="v.thumbnail" alt="" width="64" height="36" />
                      }
                      <span>{{ v.title }}</span>
                    </div>
                  </td>
                  <td>{{ v.channel || '—' }}</td>
                  <td>{{ formatEpDur(v.durationSec ?? undefined) }}</td>
                  <td>
                    <button
                      type="button"
                      class="btn"
                      [disabled]="loading()"
                      (click)="loadPreview(v.url, 'ask')"
                    >
                      Preview
                    </button>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </section>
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
                  <td class="name">
                    <div class="media-cell">
                      @if (p.artworkUrl100 || p.artworkUrl60) {
                        <img
                          class="art"
                          [src]="p.artworkUrl100 || p.artworkUrl60"
                          alt=""
                          width="44"
                          height="44"
                        />
                      }
                      <span>{{ p.collectionName }}</span>
                    </div>
                  </td>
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

      @if (online.downloads().length > 0 || (online.storage()?.fileCount ?? 0) > 0) {
        <section class="card">
          <div class="row pad">
            <h2 class="fill">Downloads</h2>
            @if (online.storage(); as st) {
              <small>Storage used: {{ formatBytes(st.usedBytes) }} ({{ st.fileCount }} files)</small>
            }
            @if (hasFinishedDownloads()) {
              <button
                type="button"
                class="btn"
                title="Remove finished entries from this list (keeps files on disk)"
                (click)="online.clearFinishedDownloads()"
              >
                Clear finished
              </button>
            }
          </div>
          @if (online.downloads().length > 0) {
            <table class="grid">
              <thead>
                <tr>
                  <th scope="col">Item</th>
                  <th scope="col">Progress</th>
                  <th scope="col">Status</th>
                  <th scope="col"></th>
                </tr>
              </thead>
              <tbody>
                @for (d of online.downloads(); track d.id) {
                  <tr>
                    <td class="name">
                      <div>{{ d.title }}</div>
                      @if (d.status === 'failed' && d.error) {
                        <small class="err">{{ d.error }}</small>
                      }
                    </td>
                    <td>
                      @if (d.status === 'downloading') {
                        @if (d.percent > 0) {
                          <progress [value]="d.percent" max="100"></progress>
                          <small>
                            {{ d.percent }}%
                            @if (d.totalItems > 1) { · {{ d.currentItem }}/{{ d.totalItems }} }
                            @if (d.downloadedBytes > 0) { · {{ formatBytes(d.downloadedBytes) }} }
                          </small>
                        } @else {
                          <small>Starting…</small>
                        }
                      } @else if (d.status === 'completed') {
                        <small>100%</small>
                      } @else {
                        <small>—</small>
                      }
                    </td>
                    <td>{{ formatDownloadStatus(d.status) }}</td>
                    <td>
                      <div class="row">
                        @if (d.status === 'downloading') {
                          <button type="button" class="btn" (click)="online.cancelDownload(d.id)">
                            Cancel
                          </button>
                        } @else {
                          @if (d.status === 'failed' && d.suggestTabCapture) {
                            <button type="button" class="btn" (click)="goCaptureTab()">
                              Capture tab
                            </button>
                          } @else if (d.status === 'completed' && d.mode === 'editor') {
                            <button type="button" class="btn primary" (click)="openInEditor(d)">
                              Open in Editor
                            </button>
                          } @else if (d.status === 'completed' && d.mode === 'batch') {
                            <a class="btn" routerLink="/batch">View in Batch</a>
                          }
                          <button
                            type="button"
                            class="btn"
                            title="Remove from list (keeps file on disk)"
                            (click)="online.removeDownload(d.id)"
                          >
                            Remove
                          </button>
                        }
                      </div>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          }
        </section>
      }
    </div>
  `,
  styles: `
    .media-cell {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: nowrap;
    }
    .media-cell span {
      min-width: 0;
    }
    .art {
      border-radius: 6px;
      object-fit: cover;
      flex: 0 0 auto;
    }
    .wrap {
      flex-wrap: wrap;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }
  `,
})
export class OnlineComponent implements OnInit {
  protected readonly online = inject(OnlineClientService);
  protected readonly platform = inject(PLATFORM_ADAPTER);
  protected readonly isDesktop = this.platform.target === 'desktop';
  private readonly session = inject(MediaSessionService);
  private readonly router = inject(Router);

  protected readonly selectedSource = signal<SearchSource>('auto');
  protected readonly query = signal('');
  protected readonly autoOpenJobId = signal<string | null>(null);
  protected format: 'audio' | 'video' = 'audio';
  protected readonly targetMode = signal<'editor' | 'batch'>('editor');
  protected readonly destinationDir = signal('');
  protected filename = '';
  protected exportSrt = true;
  protected diarize = false;
  protected batchModel = '';
  protected sensitivity = 0.42;

  protected readonly loading = signal(false);
  protected readonly startingDownload = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly errorCode = signal<string | null>(null);
  protected readonly errorSuggestsTabCapture = signal(false);
  protected readonly errorOffersPodcastSearch = signal(false);
  protected readonly youtubeNoticeEscalated = signal(false);
  protected readonly liveAnnouncement = signal('');
  protected readonly preview = signal<OnlinePreview | null>(null);
  protected readonly results = signal<PodcastResult[]>([]);
  protected readonly youtubeResults = signal<YouTubeSearchResult[]>([]);
  protected readonly episodes = signal<EpisodeItem[]>([]);
  protected readonly selectedPodcastName = signal('');
  protected readonly downloadingUrl = signal<string | null>(null);

  protected readonly isLinkOnlySource = computed(() => {
    const s = this.selectedSource();
    return s === 'rss' || s === 'spotify';
  });

  protected readonly inputPlaceholder = computed(() => {
    switch (this.selectedSource()) {
      case 'youtube':
        return 'Paste a YouTube link or search videos';
      case 'rss':
        return 'Paste an RSS feed or audio link';
      case 'spotify':
        return 'Paste a Spotify episode link';
      case 'podcasts':
        return 'Search podcasts by name';
      default:
        return 'Paste a link or search podcasts';
    }
  });

  protected readonly submitLabel = computed(() =>
    this.isLinkOnlySource() || this.isUrl(this.query()) ? 'Preview' : 'Search',
  );

  constructor() {
    effect(() => {
      const targetId = this.autoOpenJobId();
      if (!targetId) return;
      const job = this.online.downloads().find((d) => d.id === targetId);
      if (job && job.status === 'completed') {
        this.autoOpenJobId.set(null);
        void this.openInEditor(job);
      } else if (job && (job.status === 'failed' || job.status === 'cancelled')) {
        this.autoOpenJobId.set(null);
      }
    });
  }

  protected readonly youtubeNotice = computed(() => {
    if (this.selectedSource() !== 'youtube') return null;
    const yt = this.online.status()?.ytDlp;
    if (!yt) return null;
    if (!yt.enabled) {
      return {
        message:
          'YouTube downloads are turned off by default. Enable yt-dlp in Settings only for content you own or may download.',
      };
    }
    if (!yt.available) {
      return {
        message:
          'YouTube is enabled, but yt-dlp was not found. Install it or set a manual path in Settings.',
      };
    }
    return null;
  });

  protected readonly isMultiItem = computed(() => {
    const p = this.preview();
    return Boolean(p && (p.isPlaylist || (p.items && p.items.length > 1)));
  });

  protected readonly effectiveMode = computed<'editor' | 'batch'>(() =>
    this.isMultiItem() ? 'batch' : this.targetMode(),
  );

  protected readonly hasFinishedDownloads = computed(() =>
    this.online.downloads().some((d) => d.status !== 'downloading'),
  );

  async ngOnInit(): Promise<void> {
    const st = await this.online.refreshStatus();
    if (st?.storage?.downloadsDir && !this.destinationDir()) {
      this.destinationDir.set(st.storage.downloadsDir);
    }
    await this.online.refreshDownloads();
  }

  protected isUrl(value: string): boolean {
    return /^https?:\/\//i.test(value.trim());
  }

  protected onSourceChange(source: SearchSource): void {
    this.selectedSource.set(source);
    this.youtubeNoticeEscalated.set(false);
    this.error.set(null);
    this.errorCode.set(null);
    this.errorSuggestsTabCapture.set(false);
    this.errorOffersPodcastSearch.set(false);
  }

  protected async searchPodcastsInstead(): Promise<void> {
    this.selectedSource.set('podcasts');
    await this.search();
  }

  protected async pasteFromClipboard(): Promise<void> {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (text) {
        this.query.set(text);
      }
    } catch {
      // Clipboard access denied or unavailable; ignore gracefully.
    }
  }

  protected async search(): Promise<void> {
    const q = this.query().trim();
    if (!q) {
      this.liveAnnouncement.set('Enter a link or podcast name first.');
      return;
    }
    this.error.set(null);
    this.errorCode.set(null);
    this.errorSuggestsTabCapture.set(false);
    this.errorOffersPodcastSearch.set(false);
    this.preview.set(null);

    const source = this.selectedSource();
    if (source === 'youtube' && this.youtubeNotice()) {
      this.youtubeNoticeEscalated.set(true);
      return;
    }

    if (this.isLinkOnlySource() && !this.isUrl(q)) {
      const label =
        source === 'youtube' ? 'YouTube' : source === 'spotify' ? 'Spotify' : 'RSS / Audio';
      this.error.set(
        `${label} requires a pasted link (https://...). To search by keyword, switch to Podcasts (Apple).`,
      );
      this.errorOffersPodcastSearch.set(true);
      return;
    }

    if (this.isUrl(q)) {
      this.youtubeResults.set([]);
      await this.loadPreview(q, 'ask');
      return;
    }

    if (source === 'youtube') {
      this.loading.set(true);
      this.results.set([]);
      this.episodes.set([]);
      this.liveAnnouncement.set('Searching YouTube…');
      try {
        const data = await this.online.searchYoutube(q);
        if (data.error) {
          this.error.set(data.error);
          this.errorCode.set(data.code ?? null);
          this.errorSuggestsTabCapture.set(Boolean(data.suggestTabCapture));
          this.youtubeResults.set([]);
          return;
        }
        this.youtubeResults.set(data.results ?? []);
        this.liveAnnouncement.set(
          data.results.length === 0
            ? 'No YouTube videos matched that search.'
            : `Found ${data.results.length} YouTube videos.`,
        );
        if (data.results.length === 0) {
          this.error.set('No YouTube videos matched that search.');
        }
      } catch (err) {
        this.error.set(err instanceof Error ? err.message : 'YouTube search failed');
      } finally {
        this.loading.set(false);
      }
      return;
    }

    this.loading.set(true);
    this.youtubeResults.set([]);
    this.liveAnnouncement.set('Searching podcasts…');
    this.episodes.set([]);
    try {
      const res = await fetch(
        `https://itunes.apple.com/search?media=podcast&entity=podcast&limit=12&term=${encodeURIComponent(q)}`,
      );
      if (!res.ok) throw new Error(`Directory returned ${res.status}`);
      const data = (await res.json()) as { results?: PodcastResult[] };
      const list = (data.results ?? []).filter((r) => Boolean(r.feedUrl || r.collectionId));
      this.results.set(list);
      this.liveAnnouncement.set(
        list.length === 0 ? 'No podcasts matched that search.' : `Found ${list.length} podcasts.`,
      );
      if (list.length === 0) {
        this.error.set('No podcasts matched that search.');
      }
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Podcast search failed');
    } finally {
      this.loading.set(false);
    }
  }

  protected async resolvePlaylistChoice(mode: 'single' | 'playlist'): Promise<void> {
    const current = this.preview();
    if (!current) return;
    await this.loadPreview(current.url, mode);
  }

  protected async loadPreview(url: string, playlistMode: 'ask' | 'single' | 'playlist'): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const data = await this.online.preview(url, playlistMode);
      if (data.error) {
        this.error.set(data.error);
        this.errorCode.set(data.code ?? null);
        this.errorSuggestsTabCapture.set(Boolean(data.suggestTabCapture));
        this.preview.set(null);
        return;
      }
      this.preview.set(data);
      this.liveAnnouncement.set(`Preview ready: ${data.title || data.url}`);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not preview link.');
    } finally {
      this.loading.set(false);
    }
  }

  protected confirmSpotifyMatch(match: OnlineSpotifyMatch): void {
    this.preview.set({
      source: 'audio',
      url: match.url,
      title: match.title,
      channel: match.podcast,
      durationSec: match.durationSec,
      thumbnail: match.artwork,
      isPlaylist: false,
      items: [],
    });
  }

  protected async startFromPreview(): Promise<void> {
    const p = this.preview();
    if (!p) return;
    this.startingDownload.set(true);
    this.error.set(null);
    try {
      const mode = this.effectiveMode();
      const started = await this.online.startDownload({
        url: p.url,
        title: p.title || p.url,
        source: p.source,
        mode,
        format: this.format,
        destinationDir: this.destinationDir().trim(),
        filename: mode === 'editor' ? this.filename.trim() : undefined,
        items:
          p.items && p.items.length > 0
            ? p.items.map((i) => ({ url: i.url, title: i.title }))
            : undefined,
        batchOptions:
          mode === 'batch'
            ? {
                exportSrt: this.exportSrt,
                diarize: this.diarize,
                model: this.batchModel || null,
                sensitivity: this.sensitivity,
              }
            : undefined,
      });
      if (mode === 'editor') {
        this.autoOpenJobId.set(started.id);
      }
      this.preview.set(null);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not start download.');
    } finally {
      this.startingDownload.set(false);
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
    this.downloadingUrl.set(ep.url);
    this.error.set(null);
    try {
      const res = await fetch(ep.url).catch(() => this.online.proxyFetch(ep.url));
      if (!res.ok) throw new Error(`Host answered ${res.status}`);
      const blob = await res.blob();
      const ext = ep.url.split('.').pop()?.split('?')[0] || 'mp3';
      const safeName = `${ep.title.replace(/[^\w\s.-]+/g, '').trim() || 'episode'}.${ext}`;
      const file = new File([blob], safeName, { type: blob.type || 'audio/mpeg' });
      this.session.openLocalFile(file);
      await this.router.navigateByUrl('/editor');
    } catch {
      this.session.openRemoteAudio(ep.title, ep.url);
      await this.router.navigateByUrl('/editor');
    } finally {
      this.downloadingUrl.set(null);
    }
  }

  protected async openInEditor(job: OnlineDownloadJob): Promise<void> {
    const opened = await this.online.openDownload(job.id);
    if (!opened) return;
    this.session.openReference({
      source: 'reference',
      name: opened.name,
      ref: opened.ref,
      url: opened.url,
      size: opened.size,
      video: opened.video,
      release: () => {},
    });
    await this.router.navigateByUrl('/editor');
  }

  protected formatDownloadStatus(status: OnlineDownloadJob['status']): string {
    switch (status) {
      case 'downloading':
        return 'Downloading';
      case 'completed':
        return 'Completed';
      case 'failed':
        return 'Failed';
      case 'cancelled':
        return 'Cancelled';
      default:
        return status;
    }
  }

  protected async goCaptureTab(): Promise<void> {
    await this.router.navigateByUrl('/');
  }

  protected async browseDestinationFolder(): Promise<void> {
    const picked = await this.platform.pickWatchFolder?.();
    if (picked) this.destinationDir.set(picked);
  }

  private async readRssFeed(url: string): Promise<{ name: string; episodes: EpisodeItem[] }> {
    const res = await fetch(url).catch(() => this.online.proxyFetch(url));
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

  protected formatBytes(bytes: number | null | undefined): string {
    if (!bytes || bytes <= 0) return '0 MB';
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
    return `${Math.max(0.1, bytes / 1e6).toFixed(1)} MB`;
  }
}
