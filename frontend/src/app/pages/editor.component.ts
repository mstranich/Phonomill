import { Component, DestroyRef, ElementRef, ViewChild, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { TapeComponent } from '../components/tape.component';
import { PLATFORM_ADAPTER } from '../platform/platform.tokens';
import { EditorView, MediaSessionService, TranscriptTurn } from '../services/media-session.service';
import { LiveSource, SpeechSessionService } from '../services/speech-session.service';

@Component({
  selector: 'app-editor',
  standalone: true,
  imports: [RouterLink, TapeComponent],
  template: `
    @if (!session.hasActiveDocument()) {
      <section class="page first">
        <h1>Editor</h1>
        <div class="card pad row">
          <p class="fill quiet">
            Open a local media file or saved transcript from Home to start editing.
          </p>
          <a class="btn primary" routerLink="/home">Go to Home</a>
        </div>
      </section>
    } @else {
      <div
        class="editor"
        [class.float]="session.videoMode() === 'pip'"
        [class.nov]="!session.isVideo() || session.videoMode() === 'hidden'"
      >
        <header class="title row">
          @if (session.mode() === 'live') {
            <select
              aria-label="Live audio source"
              [value]="liveSource()"
              [disabled]="speech.busy()"
              (change)="onLiveSourceChange($event)"
            >
              <option value="mic">Microphone</option>
              <option value="tab">Tab audio</option>
            </select>
            @if (speech.recording()) {
              <button type="button" class="btn stop" (click)="speech.stopLive()">Stop</button>
            } @else {
              <button
                type="button"
                class="btn record"
                [disabled]="speech.busy()"
                (click)="startLive()"
              >
                {{ speech.state() === 'finalizing' ? 'Finalizing…' : 'Record' }}
              </button>
            }
            <h1 class="clock">{{ formatTime(speech.elapsedSeconds()) }}</h1>
            <div class="level" role="meter" aria-label="Input level">
              @for (bar of levelBars; track bar) {
                <i [class.on]="speech.inputLevel() * 16 > bar"></i>
              }
            </div>
            <span class="fill"></span>
          } @else {
            <h1>{{ session.mediaName() }}</h1>
            <small class="quiet">{{ formatTime(session.duration()) }}</small>
            <span class="fill"></span>
            @if (session.mode() === 'file' && session.file()) {
              @if (speech.state() === 'transcribing' || speech.state() === 'connecting') {
                <button type="button" class="btn" (click)="speech.cancel()">Cancel</button>
              } @else {
                @if (session.isPartial() && session.words().length > 0) {
                  <button type="button" class="btn primary" (click)="resumeFile()">Resume</button>
                }
                <button
                  type="button"
                  class="btn"
                  [class.primary]="!(session.isPartial() && session.words().length > 0)"
                  (click)="transcribeFile()"
                >
                  Transcribe
                </button>
              }
            }
          }
        </header>

        @if (speech.error()) {
          <div class="card pad alert row" role="alert">
            <span class="err fill">{{ speech.error() }}</span>
            <button type="button" class="btn" (click)="speech.error.set(null)">Dismiss</button>
          </div>
        }

        @if (speech.state() === 'transcribing' || speech.state() === 'connecting') {
          <div class="card pad row">
            <small class="quiet">
              {{
                speech.state() === 'connecting'
                  ? 'Decoding audio…'
                  : 'Transcribing ' +
                    formatTime(speech.completedSeconds()) +
                    ' / ' +
                    formatTime(speech.totalSeconds())
              }}
            </small>
            <div class="bar fill">
              <i [style.width.%]="transcribePercent()"></i>
            </div>
          </div>
        }

        @if (session.objectUrl() && session.isVideo()) {
          <section class="stage">
            <div class="video">
              <video
                #mediaEl
                [src]="session.objectUrl()"
                (loadedmetadata)="onMetadata()"
                (timeupdate)="onTimeUpdate()"
                (play)="session.playing.set(true)"
                (pause)="session.playing.set(false)"
                (ended)="session.playing.set(false)"
              ></video>
              @if (session.activeSubtitle()) {
                <p>
                  <span>{{ session.activeSubtitle() }}</span>
                </p>
              }
              <div class="v-controls">
                <button
                  type="button"
                  class="btn"
                  (click)="session.videoMode.set(session.videoMode() === 'pip' ? 'inline' : 'pip')"
                >
                  {{ session.videoMode() === 'pip' ? 'Dock' : 'Float' }}
                </button>
                <button
                  type="button"
                  class="btn"
                  (click)="
                    session.videoMode.set(session.videoMode() === 'hidden' ? 'inline' : 'hidden')
                  "
                >
                  {{ session.videoMode() === 'hidden' ? 'Show' : 'Hide' }}
                </button>
              </div>
            </div>

            <div class="active card">
              <div class="row">
                @if (session.activeTurn(); as turn) {
                  <span class="chip" [class.s1]="turn.speaker % 2 === 1">
                    {{ session.speakerName(turn.speaker) }}
                  </span>
                  <small class="quiet"
                    >{{ formatTime(turn.start) }} – {{ formatTime(turn.end) }}</small
                  >
                } @else {
                  <span class="quiet">Active subtitle</span>
                }
                <span class="fill"></span>
                @if (session.videoMode() === 'hidden') {
                  <button type="button" class="btn" (click)="session.videoMode.set('inline')">
                    Show video
                  </button>
                }
                <button
                  type="button"
                  class="btn"
                  [disabled]="session.turns().length === 0"
                  (click)="jumpTurn(-1)"
                >
                  Previous
                </button>
                <button
                  type="button"
                  class="btn"
                  [disabled]="session.turns().length === 0"
                  (click)="jumpTurn(1)"
                >
                  Next
                </button>
              </div>
              <p>
                @if (session.activeSubtitle()) {
                  {{ session.activeSubtitle() }}
                } @else if (speech.tentativeText()) {
                  <span class="tent">{{ speech.tentativeText() }}</span>
                } @else if (session.words().length === 0) {
                  <span class="quiet">Click Transcribe or Record to start streaming words.</span>
                }
              </p>
            </div>
          </section>
        }

        <section class="card">
          <app-tape
            [duration]="session.duration()"
            [currentTime]="session.currentTime()"
            [turns]="session.turns()"
            [peaks]="session.waveformPeaks()"
            (seekRequested)="session.seek($event)"
          />
        </section>

        @if (session.mode() !== 'live' || (session.objectUrl() && !speech.recording())) {
          <div class="row">
            <button
              type="button"
              class="btn"
              [disabled]="!session.objectUrl()"
              (click)="togglePlay()"
            >
              {{ session.playing() ? 'Pause' : 'Play' }}
            </button>
            <span
              ><b>{{ formatTime(session.currentTime()) }}</b>
              <span class="quiet">/ {{ formatTime(session.duration()) }}</span></span
            >
            <label class="row quiet"
              >Speed
              <select
                aria-label="Playback speed"
                [value]="session.playbackRate()"
                (change)="onRateChange($event)"
              >
                <option value="0.75">0.75×</option>
                <option value="1">1×</option>
                <option value="1.25">1.25×</option>
                <option value="1.5">1.5×</option>
                <option value="2">2×</option>
              </select>
            </label>
            <span class="fill"></span>
            @for (spk of session.speakers(); track $index; let si = $index) {
              <span class="chip" [class.s1]="si % 2 === 1">{{ spk }}</span>
            }
          </div>
        }

        <section class="views card">
          <div class="row head">
            <div class="seg" role="tablist" aria-label="Transcript view">
              <button
                type="button"
                role="tab"
                [attr.aria-selected]="view() === 'script'"
                (click)="view.set('script')"
              >
                Script
              </button>
              <button
                type="button"
                role="tab"
                [attr.aria-selected]="view() === 'timeline'"
                (click)="view.set('timeline')"
              >
                Timeline
              </button>
              <button
                type="button"
                role="tab"
                [attr.aria-selected]="view() === 'tracks'"
                (click)="view.set('tracks')"
              >
                Tracks
              </button>
            </div>
            <span class="fill"></span>
            <button
              type="button"
              class="btn"
              [disabled]="session.turns().length === 0"
              (click)="exportSrt()"
            >
              Export SRT
            </button>
            <button
              type="button"
              class="btn"
              [disabled]="session.turns().length === 0"
              (click)="exportJson()"
            >
              Export JSON
            </button>
          </div>
          <div class="vbody">
            @switch (view()) {
              @case ('script') {
                <div class="script">
                  @for (turn of session.turns(); track turn.id) {
                    <div>
                      <div class="row">
                        <span class="chip" [class.s1]="turn.speaker % 2 === 1">
                          {{ session.speakerName(turn.speaker) }}
                        </span>
                        <small class="quiet">{{ formatTime(turn.start) }}</small>
                      </div>
                      <p>
                        @for (w of turn.words; track w.id) {
                          <span
                            class="w"
                            [class.now]="w.id === activeWordId()"
                            (click)="session.seek(w.start)"
                          >
                            {{ w.text }}
                          </span>
                          {{ ' ' }}
                        }
                      </p>
                    </div>
                  } @empty {
                    <p class="quiet">No segments available yet.</p>
                  }
                  @if (speech.tentativeText()) {
                    <p class="tent">{{ speech.tentativeText() }}</p>
                  }
                </div>
              }
              @case ('timeline') {
                <div class="timeline-wrap">
                  <div class="timeline-inner" [style.width.px]="timelineWidth()">
                    <div class="head-line" [style.left.%]="playheadPercent()"></div>
                    @for (w of session.words(); track w.id) {
                      <button
                        type="button"
                        class="t-word"
                        [class.now]="w.id === activeWordId()"
                        [style.left.%]="wordLeft(w.start)"
                        [style.top.px]="(w.speaker % 2) * 56 + 18"
                        (click)="session.seek(w.start)"
                      >
                        {{ w.text }}
                      </button>
                    } @empty {
                      <p class="quiet pad">Timeline will populate as words arrive.</p>
                    }
                  </div>
                </div>
              }
              @case ('tracks') {
                <div class="lanes">
                  @for (spk of session.speakers(); track $index; let si = $index) {
                    <div class="lane">
                      <input
                        type="text"
                        class="spk-input"
                        [value]="spk"
                        [attr.aria-label]="'Rename speaker ' + (si + 1)"
                        (change)="onRenameSpeaker(si, $event)"
                      />
                      <div class="lane-body">
                        @for (turn of turnsForSpeaker(si); track turn.id) {
                          <button
                            type="button"
                            class="clip"
                            [class.s1]="si % 2 === 1"
                            [style.left.%]="wordLeft(turn.start)"
                            [style.width.%]="turnWidth(turn)"
                            (click)="cycleTurnSpeaker(turn)"
                            title="Click to reassign speaker"
                          >
                            <span>{{ turnText(turn) }}</span>
                          </button>
                        }
                      </div>
                    </div>
                  }
                </div>
              }
            }
          </div>
        </section>
      </div>
    }
  `,
  styles: `
    .editor {
      min-height: 100%;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .editor > * {
      flex: none;
    }
    .title {
      min-height: 42px;
    }
    .title h1 {
      font-size: 20px;
    }
    .stage {
      display: flex;
      gap: 14px;
      height: clamp(190px, 30vh, 270px);
    }
    .video {
      position: relative;
      height: 100%;
      aspect-ratio: 16 / 9;
      border-radius: 10px;
      overflow: hidden;
      background: #262d36;
    }
    .video video {
      width: 100%;
      height: 100%;
      display: block;
      object-fit: contain;
    }
    .video p {
      position: absolute;
      left: 8%;
      right: 8%;
      bottom: 7%;
      text-align: center;
      color: #fff;
      font-size: 18px;
      line-height: 1.5;
      font-weight: 550;
      pointer-events: none;
    }
    .video p span {
      background: rgb(0 0 0 / 0.72);
      padding: 2px 8px;
      box-decoration-break: clone;
      -webkit-box-decoration-break: clone;
    }
    .v-controls {
      position: absolute;
      top: 8px;
      right: 8px;
      display: flex;
      gap: 6px;
    }
    .v-controls .btn {
      min-height: 30px;
      padding: 3px 10px;
      font-size: 13px;
    }
    .float .video {
      position: fixed;
      right: 34px;
      bottom: 54px;
      z-index: 4;
      width: 320px;
      height: auto;
      box-shadow: var(--shadow);
    }
    .float .stage,
    .nov .stage {
      height: auto;
      min-height: 120px;
    }
    .nov .video {
      display: none;
    }
    .active {
      flex: 1;
      padding: 16px 20px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      overflow: auto;
    }
    .active > p {
      font-size: 24px;
      line-height: 1.4;
      flex: 1;
      max-width: 48ch;
    }
    .chip {
      --c: var(--spk0);
      display: inline-block;
      border: 1px solid var(--c);
      border-radius: 10px;
      background: var(--card);
      color: var(--c);
      padding: 3px 8px;
      font-size: 12px;
      line-height: 1.2;
      font-weight: 600;
      white-space: nowrap;
    }
    .chip.s1 {
      --c: var(--spk1);
    }
    .seg {
      display: inline-flex;
      border: 1px solid var(--rule);
      border-radius: 8px;
      background: var(--card);
      overflow: hidden;
    }
    .seg button {
      min-height: 34px;
      border: 0;
      background: none;
      padding: 5px 14px;
      color: var(--graphite);
    }
    .seg button + button {
      border-left: 1px solid var(--rule);
    }
    .seg button:hover {
      color: var(--ink);
    }
    .seg [aria-selected='true'] {
      background: var(--tape-soft);
      color: var(--ink);
      font-weight: 600;
    }
    .views {
      flex: 1 0 240px;
      display: flex;
      flex-direction: column;
      min-height: 240px;
    }
    .vbody {
      flex: 1;
      overflow: auto;
      min-height: 0;
    }
    .script {
      padding: 14px 20px 24px;
      display: grid;
      gap: 14px;
    }
    .script p {
      font-size: 20px;
      line-height: 1.45;
      max-width: 75ch;
      margin-top: 4px;
    }
    .w {
      border-radius: 3px;
      padding: 0 2px;
      margin: 0 -2px;
      cursor: pointer;
    }
    .w:hover {
      background: var(--tape-soft);
    }
    .w.now {
      background: var(--tape);
      color: var(--on-tape);
    }
    .timeline-wrap {
      overflow-x: auto;
      height: 100%;
    }
    .timeline-inner {
      position: relative;
      height: 160px;
      min-width: 100%;
    }
    .head-line {
      position: absolute;
      top: 0;
      bottom: 0;
      width: 2px;
      background: var(--ink);
      z-index: 2;
      pointer-events: none;
    }
    .t-word {
      position: absolute;
      border: 1px solid var(--rule);
      border-radius: 4px;
      background: var(--card);
      padding: 2px 6px;
      font-size: 13px;
      white-space: nowrap;
    }
    .t-word.now {
      background: var(--tape);
      border-color: var(--tape);
      color: var(--on-tape);
    }
    .lanes {
      min-width: 720px;
    }
    .lane {
      display: grid;
      grid-template-columns: 140px 1fr;
      border-top: 1px solid var(--rule);
      align-items: center;
      padding: 6px 12px;
      gap: 12px;
    }
    .spk-input {
      min-height: 32px;
      padding: 4px 8px;
      font-size: 13px;
    }
    .lane-body {
      position: relative;
      height: 52px;
      background: var(--paper);
      border-radius: 6px;
    }
    .clip {
      --c: var(--spk0);
      position: absolute;
      top: 6px;
      bottom: 6px;
      padding: 0 6px;
      border: 1px solid var(--c);
      border-radius: 6px;
      background: var(--card);
      color: var(--ink);
      overflow: hidden;
      text-align: left;
      font-size: 12px;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .clip.s1 {
      --c: var(--spk1);
    }
    .tent {
      color: var(--graphite);
    }
    .btn.record {
      min-width: 96px;
      font-weight: 650;
    }
    .btn.record:not(.stop)::before {
      content: '';
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--signal);
    }
    .btn.stop::before {
      content: '';
      width: 9px;
      height: 9px;
      border-radius: 2px;
      background: currentColor;
    }
    .clock {
      font-size: 20px;
      font-weight: 650;
    }
    .level {
      display: flex;
      gap: 3px;
    }
    .level i {
      width: 5px;
      height: 18px;
      border-radius: 2px;
      background: var(--rule);
    }
    .level i.on {
      background: var(--ok);
    }
    @media (max-width: 860px) {
      .stage {
        flex-direction: column;
        height: auto;
      }
      .video {
        width: 100%;
        height: auto;
      }
      .float .video {
        width: min(240px, 60vw);
        right: 14px;
      }
    }
  `,
})
export class EditorComponent {
  protected readonly session = inject(MediaSessionService);
  protected readonly speech = inject(SpeechSessionService);
  private readonly platform = inject(PLATFORM_ADAPTER);
  private readonly destroyRef = inject(DestroyRef);

  @ViewChild('mediaEl') private mediaEl?: ElementRef<HTMLMediaElement>;
  protected readonly view = signal<EditorView>('script');
  protected readonly liveSource = signal<LiveSource>('mic');
  protected readonly levelBars = Array.from({ length: 16 }, (_, i) => i);

  constructor() {
    this.session.seek$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((time) => {
      const el = this.mediaEl?.nativeElement;
      if (el) {
        el.currentTime = time;
      }
    });
  }

  protected activeWordId(): number {
    const idx = this.session.activeWordIndex();
    return idx >= 0 ? (this.session.words()[idx]?.id ?? -1) : -1;
  }

  protected onMetadata(): void {
    const el = this.mediaEl?.nativeElement;
    if (el && Number.isFinite(el.duration)) {
      this.session.duration.set(el.duration);
      el.playbackRate = this.session.playbackRate();
      if (this.session.currentTime() > 0) {
        el.currentTime = this.session.currentTime();
      }
      if (this.session.playing()) {
        void el.play();
      }
    }
  }

  protected onTimeUpdate(): void {
    const el = this.mediaEl?.nativeElement;
    if (el) {
      this.session.currentTime.set(el.currentTime);
    }
  }

  protected togglePlay(): void {
    if (this.session.isVideo()) {
      const el = this.mediaEl?.nativeElement;
      if (!el) return;
      if (el.paused) {
        void el.play();
      } else {
        el.pause();
      }
      return;
    }
    this.session.togglePlay();
  }

  protected onRateChange(event: Event): void {
    const rate = Number((event.target as HTMLSelectElement).value) || 1;
    this.session.setPlaybackRate(rate);
    const el = this.mediaEl?.nativeElement;
    if (el) {
      el.playbackRate = rate;
    }
  }

  protected playheadPercent(): number {
    const dur = this.session.duration();
    return dur > 0 ? Math.min(100, (this.session.currentTime() / dur) * 100) : 0;
  }

  protected timelineWidth(): number {
    return Math.max(960, Math.round(this.session.duration() * 48));
  }

  protected wordLeft(time: number): number {
    const dur = this.session.duration();
    return dur > 0 ? (time / dur) * 100 : 0;
  }

  protected turnWidth(turn: TranscriptTurn): number {
    const dur = this.session.duration();
    if (!dur || dur <= 0) return 5;
    return Math.max(2, ((turn.end - turn.start) / dur) * 100);
  }

  protected turnsForSpeaker(speakerIndex: number): TranscriptTurn[] {
    return this.session.turns().filter((t) => t.speaker === speakerIndex);
  }

  protected turnText(turn: TranscriptTurn): string {
    return turn.words.map((w) => w.text).join(' ');
  }

  protected onRenameSpeaker(index: number, event: Event): void {
    this.session.renameSpeaker(index, (event.target as HTMLInputElement).value);
  }

  protected cycleTurnSpeaker(turn: TranscriptTurn): void {
    const count = Math.max(1, this.session.speakers().length);
    this.session.reassignTurnSpeaker(turn, (turn.speaker + 1) % count);
  }

  protected async exportSrt(): Promise<void> {
    const base = (this.session.mediaName() ?? 'transcript').replace(/\.[^.]+$/, '');
    await this.platform.save({
      filename: `${base}.srt`,
      content: this.session.buildSrt(),
      mimeType: 'text/plain;charset=utf-8',
    });
  }

  protected async exportJson(): Promise<void> {
    const base = (this.session.mediaName() ?? 'transcript').replace(/\.[^.]+$/, '');
    await this.platform.save({
      filename: `${base}.json`,
      content: this.session.buildJson(),
      mimeType: 'application/json;charset=utf-8',
    });
  }

  protected formatTime(seconds: number): string {
    const s = Math.max(0, Math.floor(seconds));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  protected onLiveSourceChange(event: Event): void {
    this.liveSource.set((event.target as HTMLSelectElement).value as LiveSource);
  }

  protected transcribeFile(): void {
    const file = this.session.file();
    if (file) {
      void this.speech.transcribeFile(file, false);
    }
  }

  protected resumeFile(): void {
    const file = this.session.file();
    if (file) {
      void this.speech.transcribeFile(file, true);
    }
  }

  protected startLive(): void {
    void this.speech.startLive(this.liveSource());
  }

  protected transcribePercent(): number {
    const total = this.speech.totalSeconds();
    if (!total || total <= 0) return 0;
    return Math.min(100, Math.round((this.speech.completedSeconds() / total) * 100));
  }

  protected jumpTurn(delta: number): void {
    const turns = this.session.turns();
    if (!turns.length) return;
    const current = this.session.activeTurn();
    const idx = current ? turns.findIndex((t) => t.id === current.id) : 0;
    const next = Math.min(turns.length - 1, Math.max(0, idx + delta));
    this.session.seek(turns[next].start);
  }
}
