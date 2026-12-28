import {
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  OnInit,
  ViewChild,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CdkContextMenuTrigger, CdkMenu, CdkMenuItem } from '@angular/cdk/menu';
import { Router, RouterLink } from '@angular/router';
import { TapeComponent, TapeRange } from '../components/tape.component';
import { PLATFORM_ADAPTER } from '../platform/platform.tokens';
import { LanguageClient } from '../services/language-client.service';
import { CueHistoryService } from '../services/cue-history.service';
import { EditorView, MediaSessionService, TranscriptTurn } from '../services/media-session.service';
import { EngineClient } from '../services/engine-client.service';
import { PackageClient } from '../services/package-client.service';
import { ProjectSync } from '../services/project-sync.service';
import { LiveRecordingStore } from '../services/live-recording-store.service';
import { LiveSource, SpeechSessionService } from '../services/speech-session.service';
import { SubtitleCue } from '../utils/cues';
import {
  CueLimits,
  DEFAULT_LIMITS,
  EditableCue,
  cueText,
  cueWarnings,
  cuesEqual,
  derivedCues,
  mergeNext,
  setEnd,
  setStart,
  splitAtTime,
  setText,
} from '../utils/subtitles';

const LIMITS_KEY = 'phonomill-ng:cue-limits';

const LIMIT_FIELDS: Array<[keyof CueLimits, number, number]> = [
  ['maxLineChars', 12, 96],
  ['maxLines', 1, 4],
  ['minDuration', 0.1, 5],
  ['maxDuration', 1, 60],
  ['maxCps', 5, 40],
];

function validLimits(limits: CueLimits): boolean {
  return (
    limits.minDuration < limits.maxDuration &&
    LIMIT_FIELDS.every(([field, min, max]) => {
      const value = limits[field];
      return Number.isFinite(value) && value >= min && value <= max;
    })
  );
}

@Component({
  selector: 'app-editor',
  standalone: true,
  imports: [RouterLink, TapeComponent, CdkContextMenuTrigger, CdkMenu, CdkMenuItem],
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
        <div class="row title">
          @if (session.mode() === 'live' && !session.pendingLiveDecision()) {
            <select
              aria-label="Source"
              [value]="selectedSourceValue()"
              [disabled]="speech.busy()"
              (change)="onLiveSourceChange($event)"
            >
              @if (speech.audioInputs().length === 0) {
                <option value="mic:">Default</option>
              } @else {
                @for (mic of speech.audioInputs(); track mic.deviceId) {
                  <option [value]="'mic:' + mic.deviceId">{{ mic.label }}</option>
                }
              }
              <option value="tab:">Tab or window</option>
            </select>
            @if (speech.recording()) {
              <button type="button" class="btn" (click)="speech.pauseLive()">Pause</button>
              <button type="button" class="btn stop record" (click)="speech.stopLive()">
                Stop
              </button>
            } @else if (speech.paused()) {
              <button type="button" class="btn primary" (click)="resumeLive()">Resume</button>
              <button type="button" class="btn" (click)="speech.stopLive()">Stop</button>
            } @else {
              <button
                type="button"
                class="btn record"
                [disabled]="speech.busy()"
                (click)="startLive()"
              >
                {{ speech.state() === 'finalizing' ? 'Stopping…' : 'Record' }}
              </button>
            }
            <h1 class="clock" aria-label="Recording time">
              {{ formatClock(speech.elapsedSeconds()) }}
            </h1>
            @if (speech.paused()) {
              <span class="paused-badge" role="status">Paused</span>
            }
            @if (speech.recording()) {
              <span
                class="level"
                role="meter"
                aria-label="Input level"
                [attr.aria-valuenow]="Math.round(speech.inputLevel() * 100)"
                aria-valuemin="0"
                aria-valuemax="100"
              >
                @for (bar of levelBars; track bar) {
                  <i [class.on]="speech.inputLevel() * 16 > bar"></i>
                }
              </span>
            }
            <span class="fill"></span>
            <span class="menu-wrap">
              <button
                type="button"
                class="btn menu"
                [attr.aria-expanded]="openMenu() === 'options'"
                (click)="toggleMenu('options', $event)"
              >
                Options <span class="quiet">{{ optionsSummary() }}</span>
              </button>
              @if (openMenu() === 'options') {
                <div class="popover-menu" (click)="$event.stopPropagation()">
                  <label class="row">
                    <span class="fill">Language</span>
                    <select
                      aria-label="Language"
                      [value]="session.language()"
                      [disabled]="speech.busy()"
                      (change)="onLanguageChange($event)"
                    >
                      <option value="auto">Detect language</option>
                      <option value="en">English</option>
                      <option value="es">Spanish</option>
                      <option value="fr">French</option>
                      <option value="de">German</option>
                      <option value="it">Italian</option>
                      <option value="pt">Portuguese</option>
                      <option value="zh">Chinese</option>
                      <option value="ja">Japanese</option>
                    </select>
                  </label>
                  <label class="row">
                    <span class="fill">Style</span>
                    <select
                      aria-label="Style"
                      [value]="session.style()"
                      [disabled]="speech.busy()"
                      (change)="onStyleChange($event)"
                    >
                      <option value="verbatim">Verbatim</option>
                      <option value="clean">Clean</option>
                    </select>
                  </label>
                  <label class="check">
                    <input
                      type="checkbox"
                      [checked]="session.speakersEnabled()"
                      [disabled]="speech.busy()"
                      (change)="onSpeakersToggle($event)"
                    />
                    Separate speakers
                  </label>
                  @if (session.speakersEnabled()) {
                    <label class="threshold-field">
                      Speaker sensitivity ({{ session.diarizationThreshold().toFixed(2) }})
                      <input
                        type="range"
                        min="0.15"
                        max="0.85"
                        step="0.02"
                        [value]="session.diarizationThreshold()"
                        (input)="onDiarizationThresholdChange($event)"
                      />
                      <span class="threshold-scale" aria-hidden="true">
                        <small>Fewer</small>
                        <small>More</small>
                      </span>
                    </label>
                  }
                </div>
              }
            </span>
          } @else {
            @if (editingTitle()) {
              <input
                type="text"
                class="spk-rename-input"
                aria-label="Recording name"
                [value]="titleDraft()"
                (input)="titleDraft.set($any($event.target).value)"
                (keydown.enter)="commitTitleRename()"
                (keydown.escape)="cancelTitleRename()"
                (blur)="commitTitleRename()"
              />
            } @else if (
              session.mode() === 'saved' ||
              (session.mode() === 'live' && !speech.recording())
            ) {
              <h1
                class="editable-title"
                title="Click to rename"
                (click)="startTitleRename()"
              >
                {{ session.mediaName() }}
              </h1>
            } @else {
              <h1>{{ session.mediaName() }}</h1>
            }
            <small>
              {{ formatDurationMeta(session.duration()) }}
              @if (session.isPartial() && session.words().length > 0) {
                · {{ transcribedPercent() }}% transcribed
              }
              @if (saveStatusLabel(); as status) {
                · {{ status }}
              }
            </small>
            @if (true) {
              <span class="fill"></span>
              @if (session.mode() === 'saved') {
                <button
                  type="button"
                  class="btn primary"
                  [disabled]="!session.activeKey()"
                  (click)="saveRecordingToDisk()"
                >
                  Save…
                </button>
              }
              @if (
                session.file() &&
                !speech.busy() &&
                !speech.error() &&
                session.isPartial() &&
                session.words().length > 0
              ) {
                <button
                  type="button"
                  class="btn primary"
                  [disabled]="projects.loading()"
                  (click)="resumeFile()"
                  [title]="'Transcribe remaining blocks with ' + modelName(selectedModel())"
                >
                  Transcribe missing
                </button>
                <button
                  type="button"
                  class="btn"
                  [disabled]="projects.loading()"
                  (click)="retranscribeFromMenu()"
                  [title]="'Replace all words using ' + modelName(selectedModel())"
                >
                  Retranscribe all
                </button>
              } @else if (
                session.file() &&
                !speech.busy() &&
                session.words().length > 0
              ) {
                <button
                  type="button"
                  class="btn"
                  [disabled]="projects.loading()"
                  (click)="retranscribeFromMenu()"
                  [title]="'Replace all words using ' + modelName(selectedModel())"
                >
                  Retranscribe all
                </button>
              }
              @if (
                session.file() &&
                !speech.busy() &&
                session.words().length === 0 &&
                !modelDownloading()
              ) {
                <button
                  type="button"
                  class="btn primary"
                  [disabled]="projects.loading()"
                  (click)="transcribeFile()"
                >
                  Transcribe
                </button>
              }
              @if (session.mode() !== 'saved') {
              <span class="menu-wrap">
                <button
                  type="button"
                  class="btn menu"
                  [attr.aria-expanded]="openMenu() === 'options'"
                  (click)="toggleMenu('options', $event)"
                >
                  Options <span class="quiet">{{ optionsSummary() }}</span>
                </button>
                @if (openMenu() === 'options') {
                  <div class="popover-menu" (click)="$event.stopPropagation()">
                    <label class="row">
                      <span class="fill">Language</span>
                      <select
                        aria-label="Language"
                        [value]="session.language()"
                        [disabled]="speech.busy()"
                        (change)="onLanguageChange($event)"
                      >
                        <option value="auto">Detect language</option>
                        <option value="en">English</option>
                        <option value="es">Spanish</option>
                        <option value="fr">French</option>
                        <option value="de">German</option>
                        <option value="it">Italian</option>
                        <option value="pt">Portuguese</option>
                        <option value="zh">Chinese</option>
                        <option value="ja">Japanese</option>
                      </select>
                    </label>
                    <label class="row">
                      <span class="fill">Style</span>
                      <select
                        aria-label="Style"
                        [value]="session.style()"
                        [disabled]="speech.busy()"
                        (change)="onStyleChange($event)"
                      >
                        <option value="verbatim">Verbatim</option>
                        <option value="clean">Clean</option>
                      </select>
                    </label>
                    <label class="check">
                      <input
                        type="checkbox"
                        [checked]="session.speakersEnabled()"
                        [disabled]="speech.busy()"
                        (change)="onSpeakersToggle($event)"
                      />
                      Separate speakers
                    </label>
                    @if (session.speakersEnabled()) {
                      <label class="threshold-field">
                        Speaker sensitivity ({{ session.diarizationThreshold().toFixed(2) }})
                        <input
                          type="range"
                          min="0.15"
                          max="0.85"
                          step="0.02"
                          [value]="session.diarizationThreshold()"
                          (input)="onDiarizationThresholdChange($event)"
                        />
                        <span class="threshold-scale" aria-hidden="true">
                          <small>Fewer</small>
                          <small>More</small>
                        </span>
                      </label>
                    }
                  </div>
                }
              </span>
              }
            }
          }
        </div>

        @if (session.pendingLiveDecision() && !speech.busy()) {
          <section class="card pad row">
            <div class="fill">
              <h2>Keep this recording?</h2>
              <small>
                @if (platform.target === 'desktop') {
                  Save lets you choose where to store the audio and transcript on this computer.
                } @else {
                  Save stores the audio and text in this browser. You can decide later from Home.
                }
              </small>
            </div>
            <button type="button" class="btn" (click)="discardLiveRecording()">Discard</button>
            <button type="button" class="btn primary" (click)="keepLiveRecording()">Save</button>
          </section>
        }

        @if (liveStore.error()) {
          <section class="card pad row alert" role="alert">
            <span class="err fill">{{ liveStore.error() }}</span>
            <button type="button" class="btn" (click)="liveStore.error.set(null)">Dismiss</button>
          </section>
        }

        @if (projects.status() === 'conflict' || projects.status() === 'error') {
          <section class="card pad row alert" role="alert">
            <span class="err fill">
              @if (projects.status() === 'conflict') {
                Another client changed this project. Your edits are kept — reload to see theirs or
                overwrite to save yours.
              } @else {
                Project save failed
              }
            </span>
            @if (projects.status() === 'conflict') {
              <button type="button" class="btn" (click)="reloadProject()">Reload</button>
              <button type="button" class="btn primary" (click)="overwriteProject()">
                Overwrite
              </button>
            }
            @if (projects.status() === 'error') {
              <button type="button" class="btn" (click)="retryProject()">Retry</button>
            }
          </section>
        }

        @if (exportError()) {
          <section class="card pad row alert" role="alert">
            <span class="err fill">{{ exportError() }}</span>
            <button type="button" class="btn" (click)="exportError.set(null)">Dismiss</button>
          </section>
        }

        @if (translator.error()) {
          <section class="card pad row alert" role="alert">
            <span class="err fill">{{ translator.error() }}</span>
            <button type="button" class="btn" (click)="translator.error.set(null)">Dismiss</button>
          </section>
        }

        @if (modelChoice(); as choice) {
          <section class="card pad row alert" role="alertdialog" aria-labelledby="model-choice">
            <div class="fill">
              <b id="model-choice">This file was started with {{ modelName(choice.started) }}</b>
              <br />
              <small>
                {{ modelName(choice.selected) }} is selected now. Mixing models in one transcript
                makes it uneven, so continue with the original model or start over.
              </small>
            </div>
            <button type="button" class="btn primary" (click)="resumeWithStartedModel()">
              Continue with {{ modelName(choice.started) }}
            </button>
            <button type="button" class="btn" (click)="retranscribeWithSelected()">
              Start over with {{ modelName(choice.selected) }}
            </button>
            <button type="button" class="btn" (click)="modelChoice.set(null)">Cancel</button>
          </section>
        }

        @if (speech.error()) {
          <section class="card pad row alert" role="alert">
            <div class="fill">
              <b class="err">{{ errorHeadline() }}</b>
              <br />
              <small>{{ speech.error() }}</small>
            </div>
            @if (session.isPartial() && session.words().length > 0 && session.mode() === 'file') {
              <button type="button" class="btn primary" (click)="resumeFile()">Resume</button>
            } @else {
              <button type="button" class="btn" (click)="speech.error.set(null)">Dismiss</button>
            }
          </section>
        }

        @if (speech.state() === 'transcribing' || speech.state() === 'connecting') {
          <section class="card pad row">
            <b class="busy">Transcribing</b>
            <div class="fill">
              <div
                class="bar"
                role="progressbar"
                [attr.aria-valuenow]="transcribePercent()"
                aria-valuemin="0"
                aria-valuemax="100"
                aria-label="Progress"
              >
                <i [style.width.%]="transcribePercent()"></i>
              </div>
            </div>
            <span>
              {{ formatClock(speech.completedSeconds()) }} of
              {{ formatClock(speech.totalSeconds() || session.duration()) }}
            </span>
            <button type="button" class="btn" (click)="speech.cancel()">Pause</button>
            <button type="button" class="btn" (click)="cancelAndReset()">Cancel</button>
          </section>
        }

        @if (session.objectUrl() && session.isVideo()) {
          <div class="stage">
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
              @if (activeCue(); as cue) {
                <p>
                  <span class="cue-lines">{{ cue.text }}</span>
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

            @if (modelDownloading(); as dl) {
              <section class="card active">
                <h2>Getting the speech model ready</h2>
                <div
                  class="bar"
                  role="progressbar"
                  [attr.aria-valuenow]="dl.pct"
                  aria-valuemin="0"
                  aria-valuemax="100"
                  aria-label="Progress"
                >
                  <i [style.width.%]="dl.pct"></i>
                </div>
                <span>
                  {{ dl.gotMb }} of {{ dl.totalMb }} MB. Transcription starts when the download
                  finishes. You can play the video meanwhile.
                </span>
              </section>
            } @else {
              <section class="card active" aria-label="Active subtitle">
                <div class="row">
                  @if (activeCue(); as cue) {
                    <span [class]="'chip s' + (cue.speaker % 6)">
                      {{ session.speakerName(cue.speaker) }}
                    </span>
                    <span class="quiet">
                      {{ formatCueTime(cue.start) }} – {{ formatCueTime(cue.end) }}
                    </span>
                  } @else if (session.activeTurn(); as turn) {
                    <span [class]="'chip s' + (turn.speaker % 6)">
                      {{ session.speakerName(turn.speaker) }}
                    </span>
                    <span class="quiet">
                      {{ formatCueTime(turn.start) }} – {{ formatCueTime(turn.end) }}
                    </span>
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
                    [disabled]="session.cues().length === 0"
                    (click)="jumpCue(-1)"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    class="btn"
                    [disabled]="session.cues().length === 0"
                    (click)="jumpCue(1)"
                  >
                    Next
                  </button>
                  <button
                    type="button"
                    class="btn"
                    [disabled]="editIndex() === null"
                    (click)="splitCue()"
                    title="Split at playhead (S)"
                  >
                    Split
                  </button>
                  <button
                    type="button"
                    class="btn"
                    [disabled]="!canMerge()"
                    (click)="mergeCue()"
                    title="Merge with next (M)"
                  >
                    Merge
                  </button>
                  <button
                    type="button"
                    class="btn"
                    [disabled]="!history.canUndo()"
                    (click)="undoCue()"
                    title="Undo (Ctrl+Z)"
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    class="btn"
                    [disabled]="!history.canRedo()"
                    (click)="redoCue()"
                    title="Redo (Ctrl+Y)"
                  >
                    Redo
                  </button>
                </div>
                @if (cueWarns().length > 0) {
                  <small class="warn">{{ cueWarns().join(' · ') }}</small>
                }
                <p>
                  @if (activeCueWords().length > 0) {
                    @for (w of activeCueWords(); track w.id) {
                      <span
                        class="w"
                        [class.now]="w.id === activeWordId()"
                        (click)="session.seek(w.start)"
                        >{{ w.text }}</span>{{ ' ' }}
                    }
                  } @else if (speech.tentativeText()) {
                    <span class="tent">{{ speech.tentativeText() }}</span>
                  } @else if (session.words().length === 0) {
                    <span class="quiet">Words appear here as they are recognized.</span>
                  }
                </p>
                <small
                  >Click a word to hear that moment. Shift-click to select words and change the
                  speaker.</small
                >
              </section>
            }
          </div>
        } @else if (modelDownloading(); as dl) {
          <section class="card active">
            <h2>Getting the speech model ready</h2>
            <div
              class="bar"
              role="progressbar"
              [attr.aria-valuenow]="dl.pct"
              aria-valuemin="0"
              aria-valuemax="100"
              aria-label="Progress"
            >
              <i [style.width.%]="dl.pct"></i>
            </div>
            <span>
              {{ dl.gotMb }} of {{ dl.totalMb }} MB. Transcription starts when the download
              finishes.
            </span>
          </section>
        }

        <section class="card tape" aria-label="Tape">
          <app-tape
            [duration]="session.duration()"
            [currentTime]="session.currentTime()"
            [turns]="session.turns()"
            [peaks]="session.waveformPeaks()"
            [liveMode]="session.mode() === 'live'"
            [selectionMode]="session.rangeSelectionMode()"
            [range]="selectedRange()"
            [rangeBusy]="speech.rangeBusy()"
            (seekRequested)="session.seek($event)"
            (rangeChanged)="onRangeChanged($event)"
          />
        </section>

        @if (selectedRange(); as r) {
          <div class="row range-bar" role="region" aria-label="Selected range">
            <span class="range-time">
              <b>{{ formatClock(r.start) }} – {{ formatClock(r.end) }}</b>
              <small class="quiet">({{ formatClock(r.end - r.start) }})</small>
            </span>
            <select
              aria-label="Range model"
              [value]="rangeModel()"
              [disabled]="speech.rangeBusy()"
              (change)="onRangeModelChange($event)"
            >
              <option value="q4">Fast (q4)</option>
              <option value="large-q4">Accurate (large-q4)</option>
            </select>
            @if (speech.rangeBusy()) {
              <small class="quiet range-progress">Retranscribing… {{ speech.rangeProgress() }}%</small>
              <button type="button" class="btn" (click)="speech.cancel()">Cancel</button>
            } @else {
              <button
                type="button"
                class="btn primary"
                [disabled]="!session.file() || speech.busy()"
                (click)="retranscribeSelectedRange()"
              >
                Retranscribe range
              </button>
            }
            <button
              type="button"
              class="btn"
              [disabled]="speech.rangeBusy()"
              (click)="clearSelectedRange()"
            >
              Clear
            </button>
          </div>
        }

        @if (session.canUndoRange()) {
          <div class="row range-undo-bar" role="status" aria-live="polite">
            <span class="fill quiet">{{ session.lastRangeAction() }}</span>
            <button
              type="button"
              class="btn"
              (click)="session.undoRangeRetranscription()"
            >
              Undo
            </button>
          </div>
        }

        @if (!speech.recording() && (session.mode() !== 'live' || session.objectUrl())) {
          <div class="row">
            <button
              type="button"
              class="btn play"
              [disabled]="!session.objectUrl()"
              (click)="togglePlay()"
            >
              <svg class="ico s" viewBox="0 0 24 24" aria-hidden="true">
                <path [attr.d]="session.playing() ? 'M8 5v14M16 5v14' : 'M7 4l12 8-12 8z'" />
              </svg>
              {{ session.playing() ? 'Pause' : 'Play' }}
            </button>
            <span>
              <b>{{ formatClock(session.currentTime()) }}</b>
              <span class="quiet"> / {{ formatClock(session.duration()) }}</span>
            </span>
            <label class="row quiet">
              Speed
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
                <option value="3">3×</option>
              </select>
            </label>
            <label class="check quiet">
              <input
                type="checkbox"
                [checked]="session.skipPauses()"
                (change)="onSkipPausesChange($event)"
              />
              Skip pauses
            </label>
            @for (spk of session.speakers().slice(0, 20); track $index; let si = $index) {
              <button
                type="button"
                [class]="'chip chip-btn s' + (si % 6)"
                [class.selected]="isSpeakerSelected(si)"
                (click)="toggleSpeakerSelection(si)"
                [cdkContextMenuTriggerFor]="speakerCtxMenu"
                [cdkContextMenuTriggerData]="{ speakerIndex: si }"
                title="Click to select for merge · Right-click for options"
              >
                {{ spk }}
              </button>
            }
            @if (session.speakers().length > 20) {
              <span class="menu-wrap">
                <button
                  type="button"
                  class="btn"
                  [attr.aria-expanded]="openMenu() === 'speakers'"
                  (click)="toggleMenu('speakers', $event)"
                >
                  Speakers ({{ session.speakers().length }})
                </button>
                @if (openMenu() === 'speakers') {
                  <div class="popover-menu speakers-pop" (click)="$event.stopPropagation()">
                    @if (session.speakers().length > 20) {
                      <small class="quiet">
                        Many speakers detected — try lowering Speaker sensitivity in Options.
                      </small>
                    }
                    @if (selectedSpeakers().length >= 2) {
                      <div class="row">
                        <small class="quiet fill">{{ selectedSpeakers().length }} selected</small>
                        <button
                          type="button"
                          class="btn primary"
                          (click)="mergeSelectedInto(selectedSpeakers()[0])"
                        >
                          Merge into {{ session.speakerName(selectedSpeakers()[0]) }}
                        </button>
                        <button type="button" class="btn" (click)="selectedSpeakers.set([])">
                          Clear
                        </button>
                      </div>
                    }
                    <div class="speakers-grid">
                      @for (spk of session.speakers(); track $index; let si = $index) {
                        <button
                          type="button"
                          [class]="'chip chip-btn s' + (si % 6)"
                          [class.selected]="isSpeakerSelected(si)"
                          (click)="toggleSpeakerSelection(si)"
                          [cdkContextMenuTriggerFor]="speakerCtxMenu"
                          [cdkContextMenuTriggerData]="{ speakerIndex: si }"
                          title="Click to select for merge · Right-click for options"
                        >
                          {{ spk }}
                        </button>
                      }
                    </div>
                  </div>
                }
              </span>
            }
          </div>
        }

        <section class="card views" aria-label="Transcript" #viewsCard>
          <div class="row head">
            <div class="seg" role="tablist" aria-label="Transcript view">
              <button
                type="button"
                role="tab"
                [attr.aria-selected]="view() === 'script'"
                [attr.tabindex]="view() === 'script' ? 0 : -1"
                (keydown)="onTabKeydown($event, 'script')"
                (click)="view.set('script')"
              >
                Script
              </button>
              <button
                type="button"
                role="tab"
                [attr.aria-selected]="view() === 'timeline'"
                [attr.tabindex]="view() === 'timeline' ? 0 : -1"
                (keydown)="onTabKeydown($event, 'timeline')"
                (click)="view.set('timeline')"
              >
                Timeline
              </button>
              <button
                type="button"
                role="tab"
                [attr.aria-selected]="view() === 'tracks'"
                [attr.tabindex]="view() === 'tracks' ? 0 : -1"
                (keydown)="onTabKeydown($event, 'tracks')"
                (click)="view.set('tracks')"
              >
                Tracks
              </button>
            </div>
            <span class="fill"></span>

            <span class="menu-wrap">
              <button
                type="button"
                class="btn menu"
                [attr.aria-expanded]="openMenu() === 'translate'"
                (click)="toggleMenu('translate', $event)"
              >
                Translate
              </button>
              @if (openMenu() === 'translate') {
                <div class="popover-menu list" (click)="$event.stopPropagation()">
                  <button type="button" class="btn" (click)="translateTo('')">Off</button>
                  <button
                    type="button"
                    class="btn"
                    [disabled]="translator.busy() || session.turns().length === 0"
                    (click)="translateTo('en')"
                  >
                    English
                  </button>
                  <button
                    type="button"
                    class="btn"
                    [disabled]="translator.busy() || session.turns().length === 0"
                    (click)="translateTo('es')"
                  >
                    Spanish
                  </button>
                  <button
                    type="button"
                    class="btn"
                    [disabled]="translator.busy() || session.turns().length === 0"
                    (click)="translateTo('fr')"
                  >
                    French
                  </button>
                  <button
                    type="button"
                    class="btn"
                    [disabled]="translator.busy() || session.turns().length === 0"
                    (click)="translateTo('de')"
                  >
                    German
                  </button>
                </div>
              }
            </span>

            <span class="menu-wrap">
              <button
                type="button"
                class="btn menu"
                [attr.aria-expanded]="openMenu() === 'export'"
                (click)="toggleMenu('export', $event)"
              >
                {{ copied() ? 'Copied' : 'Export' }}
              </button>
              @if (openMenu() === 'export') {
                <div class="popover-menu list" (click)="$event.stopPropagation()">
                  <label class="check">
                    <input
                      type="checkbox"
                      [checked]="session.includeSpeakerLabelsInSrt()"
                      (change)="onIncludeSpeakersInSrtToggle($event)"
                    />
                    Include speaker labels in SRT
                  </label>
                  <hr class="menu-sep" />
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
                    Export transcript JSON
                  </button>
                  @if (session.mode() === 'live' || session.mode() === 'saved') {
                    <button
                      type="button"
                      class="btn"
                      [disabled]="!session.activeKey()"
                      (click)="exportAudio()"
                    >
                      Save audio
                    </button>
                  }
                  <button
                    type="button"
                    class="btn"
                    [disabled]="session.words().length === 0"
                    (click)="copyText()"
                  >
                    {{ copied() ? 'Copied' : 'Copy text' }}
                  </button>
                </div>
              }
            </span>

            <button
              type="button"
              class="btn"
              aria-label="Full screen"
              title="Toggle full screen"
              [attr.aria-pressed]="fullscreen()"
              (click)="toggleFullscreen()"
            >
              <svg class="ico s" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />
              </svg>
              <span>{{ fullscreen() ? 'Exit' : 'Expand' }}</span>
            </button>
          </div>

          @if (selectionRange(); as range) {
            <div class="row head" style="background: var(--tape-soft)">
              <small>Selected words {{ range.start + 1 }}–{{ range.end + 1 }}</small>
              <span class="fill"></span>
              @for (spk of session.speakers(); track $index; let si = $index) {
                <button
                  type="button"
                  class="btn"
                  [disabled]="projects.loading()"
                  (click)="assignSelection(si)"
                >
                  {{ spk }}
                </button>
              }
              <button
                type="button"
                class="btn"
                [disabled]="projects.loading()"
                (click)="assignSelectionNew()"
              >
                + New speaker
              </button>
              <button type="button" class="btn" (click)="selectionRange.set(null)">Clear</button>
            </div>
          }

          @if (selectedSpeakers().length >= 2) {
            <div class="tracks-bar">
              <small class="quiet fill">
                {{ selectedSpeakers().length }} speakers selected
              </small>
              <button
                type="button"
                class="btn primary"
                (click)="mergeSelectedInto(selectedSpeakers()[0])"
              >
                Merge into {{ session.speakerName(selectedSpeakers()[0]) }}
              </button>
              @if (session.canUndoSpeaker()) {
                <button type="button" class="btn" (click)="session.undoSpeakerAction()">
                  Undo
                </button>
              }
              <button type="button" class="btn" (click)="selectedSpeakers.set([])">Clear</button>
            </div>
          }

          <div class="vbody" role="tabpanel" tabindex="0">
            @switch (view()) {
              @case ('script') {
                <div class="script">
                  @for (turn of session.turns(); track turn.id; let isLast = $last) {
                    <div>
                      @if (
                        editingSpeakerIndex() === turn.speaker &&
                        editingSpeakerTurnId() === turn.id
                      ) {
                        <input
                          type="text"
                          class="spk-rename-input"
                          style="width: 140px; display: inline-block"
                          [value]="editingSpeakerValue()"
                          [attr.aria-label]="'Rename ' + session.speakerName(turn.speaker)"
                          (input)="onRenameSpeakerInput($event)"
                          (keydown)="onRenameSpeakerKeydown($event, turn.speaker)"
                          (blur)="commitRenameSpeaker(turn.speaker)"
                          autofocus
                        />
                      } @else {
                        <button
                          type="button"
                          [class]="'chip chip-btn s' + (turn.speaker % 6)"
                          [class.selected]="isSpeakerSelected(turn.speaker)"
                          [disabled]="projects.loading()"
                          (click)="onSpeakerBadgeClick(turn.speaker, $event, turn.id)"
                          [cdkContextMenuTriggerFor]="speakerCtxMenu"
                          [cdkContextMenuTriggerData]="{ speakerIndex: turn.speaker }"
                          title="Click to rename · Ctrl+click to select · Right-click to merge"
                        >
                          {{ session.speakerName(turn.speaker) }}
                        </button>
                      }
                      {{ ' ' }}<small>{{ formatClock(turn.start) }}</small>
                      <p [attr.title]="wordsModelTitle(turn.words)">
                        @for (w of turn.words; track w.id) {
                          <span
                            class="w"
                            [class.now]="session.mode() !== 'live' && w.id === activeWordId()"
                            [class.sel]="isWordSelected(w.id)"
                            [attr.title]="wordsModelTitle([w])"
                            (click)="onWordClick(w.id, w.start, $event)"
                            >{{ w.text }}</span>{{ ' ' }}
                        }
                        @if (isLast && speech.tentativeText()) {
                          <span class="tent">{{ speech.tentativeText() }}</span>
                        }
                      </p>
                      @if (translations()[turn.id]; as tr) {
                        <p class="quiet" style="font-size: 16px">{{ tr }}</p>
                      }
                    </div>
                  } @empty {
                    @if (speech.tentativeText()) {
                      <p>
                        <span class="tent">{{ speech.tentativeText() }}</span>
                      </p>
                    } @else {
                      <p class="quiet">
                        {{
                          session.mode() === 'live'
                            ? 'Press Record when you are ready. Faint words may still change.'
                            : 'Words appear here as they are recognized.'
                        }}
                      </p>
                    }
                  }
                </div>
              }
              @case ('timeline') {
                @let win = timelineWindow();
                <div class="tracks-bar">
                  <button
                    type="button"
                    class="btn"
                    [disabled]="editIndex() === null"
                    (click)="splitCue()"
                    title="Split at playhead (S)"
                  >
                    Split
                  </button>
                  <button
                    type="button"
                    class="btn"
                    [disabled]="!canMerge()"
                    (click)="mergeCue()"
                    title="Merge with next (M)"
                  >
                    Merge
                  </button>
                  <button
                    type="button"
                    class="btn"
                    [disabled]="!history.canUndo()"
                    (click)="undoCue()"
                    title="Undo (Ctrl+Z)"
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    class="btn"
                    [disabled]="!history.canRedo()"
                    (click)="redoCue()"
                    title="Redo (Ctrl+Y)"
                  >
                    Redo
                  </button>
                </div>
                <div class="lanes">
                  <div class="scale">
                    @for (tk of windowTicks(win.from, win.to); track tk.time) {
                      <small [style.left.%]="tk.pct">{{ tk.label }}</small>
                    }
                  </div>
                  <div class="words" style="margin-left: 120px">
                    @for (w of timelineWords(); track w.id; let idx = $index) {
                      <i
                        [class]="'s' + (w.speaker % 6)"
                        [style.--c]="'var(--spk' + (w.speaker % 6) + ')'"
                        [style.left.%]="winX(w.start, win)"
                        [style.width.%]="
                          Math.max(0.4, winX(w.end, win) - winX(w.start, win) - 0.15)
                        "
                      ></i>
                      <span
                        class="w"
                        [class.now]="w.id === activeWordId()"
                        [style.left.%]="winX(w.start, win)"
                        [style.top.px]="14 + (idx % 5) * 25"
                        [attr.title]="wordsModelTitle([w])"
                        (click)="session.seek(w.start)"
                        >{{ w.text }}</span
                      >
                    }
                  </div>
                  <div class="cuelane" #cueLane>
                    @for (c of editBase(); track c.id; let ci = $index) {
                      <button
                        type="button"
                        class="cuebar"
                        [class.on]="editIndex() === ci"
                        [style.left.%]="winX(c.start, win)"
                        [style.width.%]="Math.max(0.6, winX(c.end, win) - winX(c.start, win))"
                        [attr.aria-label]="
                          'Cue ' +
                          (ci + 1) +
                          ', ' +
                          formatCueTime(c.start) +
                          ' to ' +
                          formatCueTime(c.end) +
                          ', ' +
                          cueText(c.lines)
                        "
                        [attr.title]="cueModelTitle(c)"
                        (click)="onCueSelect($event, ci)"
                      >
                        <span>{{ cueText(c.lines) }}</span>
                        <i
                          class="edge l"
                          (pointerdown)="onCueEdgeDrag($event, ci, 'start')"
                          title="Drag to move start"
                        ></i>
                        <i
                          class="edge r"
                          (pointerdown)="onCueEdgeDrag($event, ci, 'end')"
                          title="Drag to move end"
                        ></i>
                      </button>
                    }
                  </div>
                  <i
                    class="head-line"
                    [style.left]="
                      'calc(120px + (100% - 120px) * ' +
                      winX(session.currentTime(), win) / 100 +
                      ')'
                    "
                  ></i>
                </div>
                @if (editIndex() !== null) {
                  <label class="cue-edit">
                    <textarea
                      aria-label="Subtitle text"
                      rows="2"
                      [value]="cueEditText()"
                      (focus)="onFocusCueTextEdit()"
                      (input)="onCueTextEditInput($event)"
                      (blur)="commitCueTextEdit()"
                      (keydown)="onCueTextEditKeydown($event)"
                    ></textarea>
                  </label>
                }
                <details class="limits">
                  <summary>Subtitle limits</summary>
                  <div class="limit-grid">
                    <label>
                      Max line chars
                      <input
                        type="number"
                        [min]="12"
                        [max]="96"
                        [value]="limits().maxLineChars"
                        (change)="onLimitChange('maxLineChars', $event)"
                      />
                    </label>
                    <label>
                      Max lines
                      <input
                        type="number"
                        [min]="1"
                        [max]="4"
                        [value]="limits().maxLines"
                        (change)="onLimitChange('maxLines', $event)"
                      />
                    </label>
                    <label>
                      Min duration
                      <input
                        type="number"
                        step="0.1"
                        [min]="0.1"
                        [max]="5"
                        [value]="limits().minDuration"
                        (change)="onLimitChange('minDuration', $event)"
                      />
                    </label>
                    <label>
                      Max duration
                      <input
                        type="number"
                        step="0.5"
                        [min]="1"
                        [max]="60"
                        [value]="limits().maxDuration"
                        (change)="onLimitChange('maxDuration', $event)"
                      />
                    </label>
                    <label>
                      Max CPS
                      <input
                        type="number"
                        [min]="5"
                        [max]="40"
                        [value]="limits().maxCps"
                        (change)="onLimitChange('maxCps', $event)"
                      />
                    </label>
                    <button type="button" (click)="resetLimits()">Reset</button>
                  </div>
                </details>
              }
              @case ('tracks') {
                @let twin = tracksWindow();
                <div class="tracks-bar">
                  <small class="quiet">
                    Click to play · Shift+click or 1–9 to assign · Shift+↑/↓ to move lane · R to
                    rename
                  </small>
                  @if (session.canUndoSpeaker()) {
                    <span class="fill"></span>
                    <small class="quiet">{{ session.lastSpeakerAction() }}</small>
                    <button type="button" class="btn" (click)="session.undoSpeakerAction()">
                      Undo
                    </button>
                  }
                </div>
                <div class="lanes">
                  <div class="scale">
                    @for (tk of windowTicks(twin.from, twin.to); track tk.time) {
                      <small [style.left.%]="tk.pct">{{ tk.label }}</small>
                    }
                  </div>
                  @for (spk of session.speakers(); track $index; let si = $index) {
                    <div class="lane">
                      <div class="lane-head">
                        @if (editingSpeakerIndex() === si) {
                          <input
                            type="text"
                            class="spk-rename-input"
                            [value]="editingSpeakerValue()"
                            [attr.aria-label]="'Rename ' + spk"
                            (input)="onRenameSpeakerInput($event)"
                            (keydown)="onRenameSpeakerKeydown($event, si)"
                            (blur)="commitRenameSpeaker(si)"
                            autofocus
                          />
                        } @else {
                          <button
                            type="button"
                            [class]="'chip chip-btn s' + (si % 6)"
                            [disabled]="projects.loading()"
                            (click)="promptRenameSpeaker(si)"
                            title="Click to rename speaker"
                          >
                            {{ spk }}
                          </button>
                        }
                        @if (session.speakers().length > 1) {
                          <select
                            class="merge-select"
                            [attr.aria-label]="'Merge ' + spk + ' into'"
                            (change)="onMergeSpeakerSelect(si, $event)"
                          >
                            <option value="">Merge…</option>
                            @for (other of session.speakers(); track $index; let oi = $index) {
                              @if (oi !== si) {
                                <option [value]="oi">{{ other }}</option>
                              }
                            }
                          </select>
                        }
                      </div>
                      <div class="lane-clips">
                        @for (turn of clipsForSpeaker(si); track turn.id) {
                          <button
                            type="button"
                            [class]="'clip s' + (si % 6)"
                            [class.on]="
                              selectedTrackClipId() === turn.id || activeCue()?.start === turn.start
                            "
                            [class.inherited]="isTurnInherited(turn)"
                            [style.left.%]="clipX(turn.start, twin)"
                            [style.width.%]="
                              Math.max(0.5, clipX(turn.end, twin) - clipX(turn.start, twin) - 0.2)
                            "
                            (click)="onClipClick(turn, $event)"
                            [attr.aria-label]="
                              spk +
                              (isTurnInherited(turn) ? ', inherited speaker' : '') +
                              ', ' +
                              formatClock(turn.start) +
                              ' to ' +
                              formatClock(turn.end) +
                              ': ' +
                              turnText(turn)
                            "
                            [attr.title]="trackClipTitle(turn)"
                          >
                            <svg
                              viewBox="0 0 1000 60"
                              preserveAspectRatio="none"
                              fill="none"
                              aria-hidden="true"
                            >
                              <path
                                [attr.d]="clipWavePath(turn)"
                                stroke="var(--c)"
                                stroke-width="2"
                                vector-effect="non-scaling-stroke"
                              />
                            </svg>
                            <span>{{ turnText(turn) }}</span>
                          </button>
                        }
                      </div>
                    </div>
                  }
                  <i
                    class="head-line"
                    [style.left]="
                      'calc(120px + (100% - 120px) * ' +
                      winX(session.currentTime(), twin) / 100 +
                      ')'
                    "
                  ></i>
                </div>
              }
            }
          </div>
        </section>
      </div>
    }
    <ng-template #speakerCtxMenu let-speakerIndex="speakerIndex">
      <div class="cdk-speaker-menu" cdkMenu>
        <button
          type="button"
          cdkMenuItem
          (cdkMenuItemTriggered)="promptRenameSpeaker(speakerIndex, null)"
        >
          Rename {{ session.speakerName(speakerIndex) }}
        </button>
        @if (mergeSelectionTargets(speakerIndex).length >= 2) {
          <button
            type="button"
            cdkMenuItem
            class="primary"
            (cdkMenuItemTriggered)="mergeSelectedInto(speakerIndex)"
          >
            Merge {{ mergeSelectionTargets(speakerIndex).length }} selected into
            {{ session.speakerName(speakerIndex) }}
          </button>
        }
        <button
          type="button"
          cdkMenuItem
          (cdkMenuItemTriggered)="toggleSpeakerSelection(speakerIndex)"
        >
          {{ isSpeakerSelected(speakerIndex) ? 'Deselect' : 'Select for merge' }}
        </button>
      </div>
    </ng-template>
  `,
  styles: `
    :host {
      display: block;
      height: 100%;
    }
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
      height: clamp(190px, 32vh, 290px);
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
      font-size: 20px;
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
      min-height: 32px;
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
    .float .video p {
      font-size: 14px;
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
      font-size: 26px;
      line-height: 1.4;
      flex: 1;
      max-width: 46ch;
    }
    .tape {
      position: relative;
      overflow: hidden;
    }
    .views {
      flex: 1 0 250px;
      display: flex;
      flex-direction: column;
      min-height: 250px;
    }
    .editor > .views {
      flex: 1 0 250px;
    }
    .vbody {
      flex: 1;
      overflow: auto;
      min-height: 0;
      flex-basis: 0;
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
      margin-top: 3px;
    }
    .chip-btn {
      cursor: pointer;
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
    .w.sel {
      background: var(--tape-soft);
      outline: 1px solid var(--tape);
    }
    .tent {
      color: var(--graphite);
    }
    .lanes {
      position: relative;
      min-width: 1120px;
    }
    .lanes .scale {
      position: relative;
      height: 22px;
      margin-left: 120px;
    }
    .lanes .scale small {
      position: absolute;
      padding-left: 5px;
      font-size: 12px;
      color: var(--graphite);
    }
    .lane {
      display: grid;
      grid-template-columns: 120px 1fr;
      border-top: 1px solid var(--rule);
      align-items: center;
    }
    .lane-head {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 6px;
      padding: 8px 10px 8px 14px;
      min-width: 0;
    }
    .lane-clips {
      position: relative;
      overflow: hidden;
      height: 80px;
    }
    .merge-select {
      max-width: 100%;
      font-size: 12px;
      padding: 2px 6px;
      min-height: 26px;
      border: 1px solid var(--rule);
      border-radius: 6px;
      background: var(--card);
      color: var(--graphite);
    }
    .spk-rename-input {
      max-width: 100%;
      width: 100%;
      font-size: 12px;
      padding: 2px 6px;
      min-height: 26px;
      border: 1px solid var(--tape);
      border-radius: 6px;
      background: var(--card);
      color: var(--ink);
    }
    .tracks-bar {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 14px;
      border-bottom: 1px solid var(--rule);
    }
    .menu-sep {
      border: 0;
      border-top: 1px solid var(--rule);
      margin: 4px 0;
    }
    .speakers-pop {
      max-height: 280px;
      overflow-y: auto;
      min-width: 240px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .speakers-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .chip.selected {
      outline: 2px solid var(--tape);
      background: var(--tape-soft);
    }
    .threshold-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
      width: 100%;
    }
    .threshold-field input[type='range'] {
      width: 100%;
      margin: 0;
    }
    .threshold-scale {
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      color: var(--graphite);
    }
    .clip.inherited {
      border-style: dashed;
      opacity: 0.85;
    }
    .clip {
      --c: var(--spk0);
      position: absolute;
      top: 6px;
      bottom: 6px;
      padding: 0;
      border: 1px solid var(--c);
      border-radius: 8px;
      background: var(--card);
      color: var(--ink);
      overflow: hidden;
      text-align: left;
      font-size: 13px;
    }
    .clip.s1 {
      --c: var(--spk1);
    }
    .clip.s2 {
      --c: var(--spk2);
    }
    .clip.s3 {
      --c: var(--spk3);
    }
    .clip.s4 {
      --c: var(--spk4);
    }
    .clip.s5 {
      --c: var(--spk5);
    }
    .clip.on {
      background: var(--tape-soft);
      outline: 1px solid var(--c);
    }
    .clip svg {
      display: block;
      width: 100%;
      height: 38px;
    }
    .clip span {
      display: block;
      padding: 0 7px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .words {
      position: relative;
      height: 144px;
    }
    .words .w {
      position: absolute;
      white-space: nowrap;
      font-size: 15px;
      margin: 0;
    }
    .words i {
      position: absolute;
      top: 0;
      height: 3px;
      border-radius: 2px;
      background: var(--c);
    }
    .cue-lines {
      white-space: pre-line;
    }
    .cuelane {
      position: relative;
      margin-left: 120px;
      height: 30px;
      border-top: 1px solid var(--rule);
    }
    .cuebar {
      position: absolute;
      top: 3px;
      bottom: 3px;
      overflow: hidden;
      border: 1px solid var(--tape);
      border-radius: 6px;
      background: var(--tape-soft);
      color: var(--ink);
      font: inherit;
      font-size: 12px;
      padding: 0;
      text-align: left;
      cursor: grab;
    }
    .cuebar.on {
      outline: 2px solid var(--tape);
    }
    .cuebar span {
      display: block;
      padding: 2px 8px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      pointer-events: none;
    }
    .cuebar .edge {
      position: absolute;
      top: 0;
      bottom: 0;
      width: 8px;
      cursor: ew-resize;
      pointer-events: auto;
    }
    .cuebar .edge.l {
      left: 0;
    }
    .cuebar .edge.r {
      right: 0;
    }
    .warn {
      color: var(--signal);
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
    .cue-edit textarea {
      width: 100%;
      box-sizing: border-box;
      margin-top: 6px;
      padding: 6px 8px;
      border: 1px solid var(--tape);
      border-radius: 6px;
      background: var(--tape-soft);
      color: var(--ink);
      font: inherit;
      font-size: 13px;
      resize: vertical;
    }
    .limits {
      margin-top: 6px;
      font-size: 12px;
    }
    .limits summary {
      cursor: pointer;
    }
    .limit-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: end;
      margin-top: 6px;
    }
    .limit-grid label {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .limit-grid input {
      width: 90px;
      font: inherit;
      font-size: 12px;
    }
    .level {
      display: flex;
      gap: 3px;
    }
    .level i {
      width: 5px;
      height: 20px;
      border-radius: 2px;
      background: var(--rule);
    }
    .level i.on {
      background: var(--ok);
    }
    .clock {
      font-size: 24px;
      font-weight: 650;
    }
    .paused-badge {
      display: inline-flex;
      align-items: center;
      padding: 3px 9px;
      border-radius: 999px;
      background: var(--tape-soft);
      color: var(--tape);
      font-size: 13px;
      font-weight: 600;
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
      .video p {
        font-size: 15px;
      }
      .active > p {
        font-size: 22px;
      }
      .float .video {
        width: min(240px, 60vw);
        right: 14px;
      }
      .views {
        min-height: 340px;
      }
    }
    .range-bar,
    .range-undo-bar {
      flex-wrap: wrap;
      gap: 10px;
      padding: 8px 12px;
      border: 1px solid var(--rule);
      border-radius: 8px;
      background: var(--card);
    }
    .range-time {
      display: inline-flex;
      align-items: baseline;
      gap: 6px;
      font-variant-numeric: tabular-nums;
    }
    .range-progress {
      font-variant-numeric: tabular-nums;
    }
  `,
})
export class EditorComponent implements OnInit {
  protected readonly Math = Math;
  protected readonly cueText = cueText;
  protected readonly session = inject(MediaSessionService);
  protected readonly speech = inject(SpeechSessionService);
  protected readonly liveStore = inject(LiveRecordingStore);
  protected readonly projects = inject(ProjectSync);
  protected readonly translator = inject(LanguageClient);
  protected readonly packages = inject(PackageClient);
  private readonly engine = inject(EngineClient);
  /** Set while asking how to resume a file started with another model. */
  protected readonly modelChoice = signal<{ started: string; selected: string } | null>(null);
  protected readonly history = inject(CueHistoryService);
  private readonly platform = inject(PLATFORM_ADAPTER);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  @ViewChild('mediaEl') private mediaEl?: ElementRef<HTMLMediaElement>;
  @ViewChild('viewsCard') private viewsCard?: ElementRef<HTMLElement>;
  @ViewChild('cueLane') private cueLane?: ElementRef<HTMLElement>;
  protected readonly view = signal<EditorView>('script');
  protected readonly selectedCue = signal<number | null>(null);
  protected readonly cueEditTarget = signal<{ idx: number; text: string } | null>(null);
  protected readonly limits = signal<CueLimits>({ ...DEFAULT_LIMITS });
  protected readonly dragState = signal<{
    idx: number;
    edge: 'start' | 'end';
    base: EditableCue[];
    moved: boolean;
  } | null>(null);
  protected readonly liveSource = signal<LiveSource>('mic');
  protected readonly selectedDeviceId = signal('');
  protected readonly copied = signal(false);
  protected readonly exportError = signal<string | null>(null);
  protected readonly fullscreen = signal(false);
  protected readonly editingTitle = signal(false);
  protected readonly titleDraft = signal('');
  protected readonly saveStatusLabel = computed(() => {
    const mode = this.session.mode();
    const sync = this.projects.status();
    if (sync === 'saving') return 'Saving…';
    if (sync === 'saved') return 'Saved';
    if (sync === 'error') return 'Save failed';
    if (sync === 'conflict') return 'Conflict';
    if (mode === 'saved') return 'Saved in app';
    if (mode === 'live' && this.session.pendingLiveDecision()) return 'Unsaved';
    return null;
  });
  protected readonly openMenu = signal<'options' | 'translate' | 'export' | 'speakers' | null>(
    null,
  );
  protected readonly selectedTrackClipId = signal<number | null>(null);
  protected readonly editingSpeakerIndex = signal<number | null>(null);
  protected readonly editingSpeakerTurnId = signal<number | null>(null);
  protected readonly editingSpeakerValue = signal<string>('');
  protected readonly selectedSpeakers = signal<number[]>([]);
  protected readonly selectionRange = signal<{ start: number; end: number } | null>(null);
  protected readonly selectedRange = signal<TapeRange | null>(null);
  protected readonly rangeModel = signal<string>('large-q4');
  private readonly keyboardRangeStart = signal<number | null>(null);
  private rangeModelPicked = false;
  protected readonly translations = signal<Record<number, string>>({});
  protected readonly levelBars = Array.from({ length: 16 }, (_, i) => i);

  private anchorWordId: number | null = null;

  protected readonly modelDownloading = computed(() => {
    const prog = this.packages.progress();
    for (const k of ['q4', 'large-q4']) {
      const p = prog[k];
      if (p) {
        return {
          pct: p.total ? Math.round((p.got / p.total) * 100) : 0,
          gotMb: Math.round(p.got / 1e6),
          totalMb: Math.round(p.total / 1e6),
        };
      }
    }
    return null;
  });

  protected readonly activeCue = computed<SubtitleCue | null>(() => {
    const cues = this.session.cues();
    if (!cues.length) return null;
    const t = this.session.currentTime();
    for (const c of cues) {
      if (t >= c.start && t <= c.end) return c;
    }
    for (let i = cues.length - 1; i >= 0; i--) {
      if (cues[i].start <= t) return cues[i];
    }
    return cues[0];
  });

  protected readonly activeCueWords = computed(() => {
    const cue = this.activeCue();
    if (!cue) return [];
    return this.session
      .words()
      .filter((w) => w.start >= cue.start - 1e-3 && w.end <= cue.end + 1e-3);
  });

  /** Editable cue list: current edits, or the cues derived from words. */
  protected readonly editBase = computed<EditableCue[]>(
    () => this.session.editedCues() ?? derivedCues(this.session.words()),
  );

  /** Index the editing commands act on: selection while the playhead is inside it, else active. */
  protected readonly editIndex = computed<number | null>(() => {
    const cues = this.session.cues();
    const active = this.activeCue();
    const activeIdx = active ? cues.indexOf(active) : null;
    const sel = this.selectedCue();
    if (
      sel !== null &&
      sel >= 0 &&
      sel < cues.length &&
      (activeIdx === null || sel === activeIdx)
    ) {
      return sel;
    }
    return activeIdx;
  });

  protected readonly cueWarns = computed<string[]>(() => {
    const idx = this.editIndex();
    if (idx === null) return [];
    const cues = this.editBase();
    const cue = cues[idx];
    if (!cue) return [];
    return cueWarnings(
      cue,
      idx > 0 ? cues[idx - 1] : null,
      idx + 1 < cues.length ? cues[idx + 1] : null,
      this.limits(),
    );
  });

  protected readonly canMerge = computed(
    () => this.editIndex() !== null && this.editIndex()! < this.editBase().length - 1,
  );

  protected readonly timelineWindow = computed(() => {
    const dur = Math.max(20, this.session.duration() || 20);
    const span = Math.min(dur, 20);
    const center = this.session.currentTime();
    const from = Math.max(0, Math.min(dur - span, center - span * 0.4));
    return { from, to: from + span };
  });

  protected readonly timelineWords = computed(() => {
    const { from, to } = this.timelineWindow();
    return this.session.words().filter((w) => w.end >= from && w.start <= to);
  });

  protected readonly tracksWindow = computed(() => {
    const dur = Math.max(58, this.session.duration() || 58);
    const span = Math.min(dur, 58);
    const center = this.session.currentTime();
    const from = Math.max(0, Math.min(dur - span, center - span * 0.5));
    return { from, to: from + span };
  });

  /** Subtitle-sized clips for the visible part of Tracks. */
  protected readonly trackClips = computed<TranscriptTurn[]>(() => {
    const { from, to } = this.tracksWindow();
    const cues = this.session.cues().filter((c) => c.end >= from && c.start <= to);
    if (!cues.length) return [];
    const first = cues[0].start;
    const last = cues[cues.length - 1].end;
    const words = this.session.words().filter((w) => w.end >= first && w.start <= last);
    return cues
      .map((c) => {
        const own = words.filter(
          (w) => w.speaker === c.speaker && w.start >= c.start - 1e-3 && w.end <= c.end + 1e-3,
        );
        return { ...c, id: own[0]?.id ?? -1, words: own };
      })
      .filter((c) => c.words.length > 0);
  });

  constructor() {
    this.session.seek$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((time) => {
      const el = this.mediaEl?.nativeElement;
      if (el) {
        el.currentTime = time;
      }
    });
    effect(() => {
      this.session.documentId();
      this.history.reset();
      this.selectedCue.set(null);
      this.selectedRange.set(null);
      this.keyboardRangeStart.set(null);
      this.rangeModelPicked = false;
    });
    effect(() => {
      const activeId = this.activeWordId();
      if (activeId >= 0 && typeof document !== 'undefined') {
        const el = document.querySelector('.script .w.now');
        el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    });
  }

  ngOnInit(): void {
    this.limits.set(this.loadLimits());
    void this.speech.refreshAudioInputs().then(() => {
      const mics = this.speech.audioInputs();
      if (mics.length > 0 && !this.selectedDeviceId()) {
        this.selectedDeviceId.set(mics[0].deviceId);
      }
    });
  }

  @HostListener('document:click')
  onDocumentClick(): void {
    if (this.openMenu() !== null) {
      this.openMenu.set(null);
    }
  }

  protected toggleMenu(
    which: 'options' | 'translate' | 'export' | 'speakers',
    event: MouseEvent,
  ): void {
    event.stopPropagation();
    this.openMenu.update((cur) => (cur === which ? null : which));
  }

  protected optionsSummary(): string {
    const langMap: Record<string, string> = {
      auto: 'Detect language',
      en: 'English',
      es: 'Spanish',
      fr: 'French',
      de: 'German',
      it: 'Italian',
      pt: 'Portuguese',
      zh: 'Chinese',
      ja: 'Japanese',
    };
    const lang = langMap[this.session.language()] ?? this.session.language();
    return this.session.speakersEnabled() ? `${lang}, speakers` : lang;
  }

  protected errorHeadline(): string {
    if (this.session.isPartial() && this.session.words().length > 0) {
      return `Transcription stopped at ${this.formatClock(this.speech.completedSeconds())}`;
    }
    return 'Transcription stopped';
  }

  protected selectedSourceValue(): string {
    return this.liveSource() === 'tab' ? 'tab:' : `mic:${this.selectedDeviceId()}`;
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

  protected winX(t: number, win: { from: number; to: number }): number {
    const span = Math.max(0.1, win.to - win.from);
    return Math.max(-5, Math.min(105, ((t - win.from) / span) * 100));
  }

  protected windowTicks(
    from: number,
    to: number,
  ): Array<{ time: number; pct: number; label: string }> {
    const span = Math.max(1, to - from);
    const gap = span > 30 ? 10 : 5;
    const first = Math.ceil(from / gap);
    const count = Math.max(0, Math.ceil(to / gap) - first);
    return Array.from({ length: count }, (_, i) => (first + i) * gap).map((t) => ({
      time: t,
      pct: ((t - from) / span) * 100,
      label: this.formatClock(t),
    }));
  }

  /** Not clamped: a clip cut by the window edge keeps its real width and waveform scale. */
  protected clipX(t: number, win: { from: number; to: number }): number {
    return ((t - win.from) / Math.max(0.1, win.to - win.from)) * 100;
  }

  protected clipsForSpeaker(speakerIndex: number): TranscriptTurn[] {
    return this.trackClips().filter((c) => c.speaker === speakerIndex);
  }

  protected clipWavePath(turn: TranscriptTurn): string {
    const peaks = this.session.waveformPeaks();
    const dur = this.session.duration();
    const n = Math.max(3, Math.round((turn.end - turn.start) * 5));
    let d = '';
    for (let i = 0; i < n; i++) {
      const ratio = (i + 0.5) / n;
      const t = turn.start + ratio * (turn.end - turn.start);
      let amp = 0.35;
      if (peaks && peaks.length > 0 && dur > 0) {
        const idx = Math.min(peaks.length - 1, Math.max(0, Math.floor((t / dur) * peaks.length)));
        amp = peaks[idx];
      }
      const h = Math.max(1.5, amp * 26);
      const x = ((i + 0.5) / n) * 1000;
      d += `M${x.toFixed(1)} ${(30 - h).toFixed(1)}v${(2 * h).toFixed(1)}`;
    }
    return d;
  }

  protected turnText(turn: TranscriptTurn): string {
    return turn.words.map((w) => w.text).join(' ');
  }

  protected promptRenameSpeaker(index: number, turnId: number | null = null): void {
    this.editingSpeakerIndex.set(index);
    this.editingSpeakerTurnId.set(turnId);
    this.editingSpeakerValue.set(this.session.speakerName(index));
  }

  protected isSpeakerSelected(index: number): boolean {
    return this.selectedSpeakers().includes(index);
  }

  protected toggleSpeakerSelection(index: number): void {
    this.selectedSpeakers.update((cur) =>
      cur.includes(index) ? cur.filter((i) => i !== index) : [...cur, index],
    );
  }

  protected onSpeakerBadgeClick(index: number, event: MouseEvent, turnId: number): void {
    if (event.ctrlKey || event.metaKey || event.shiftKey) {
      event.preventDefault();
      this.toggleSpeakerSelection(index);
      return;
    }
    this.promptRenameSpeaker(index, turnId);
  }

  protected mergeSelectionTargets(targetIndex: number): number[] {
    const cur = this.selectedSpeakers();
    return cur.includes(targetIndex) ? cur : [...cur, targetIndex];
  }

  protected mergeSelectedInto(targetIndex: number): void {
    const sources = this.selectedSpeakers().filter((i) => i !== targetIndex);
    this.selectedSpeakers.set([]);
    if (!sources.length) return;
    this.session.mergeMultipleSpeakers(sources, targetIndex);
  }

  protected onRenameSpeakerInput(event: Event): void {
    this.editingSpeakerValue.set((event.target as HTMLInputElement).value);
  }

  protected onRenameSpeakerKeydown(event: KeyboardEvent, index: number): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.commitRenameSpeaker(index);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.editingSpeakerIndex.set(null);
    }
  }

  protected commitRenameSpeaker(index: number): void {
    if (this.editingSpeakerIndex() !== index) return;
    const next = this.editingSpeakerValue().trim();
    this.editingSpeakerIndex.set(null);
    if (next) {
      this.session.ensureSpeakerCount(index + 1);
      this.session.renameSpeaker(index, next);
    }
  }

  protected onClipClick(turn: TranscriptTurn, event: MouseEvent): void {
    this.selectedTrackClipId.set(turn.id);
    if (event.shiftKey) {
      const count = Math.max(2, this.session.speakers().length);
      this.session.ensureSpeakerCount(count);
      this.session.reassignTurnSpeaker(turn, (turn.speaker + 1) % count);
      return;
    }
    this.session.seek(turn.start);
  }

  private thresholdDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  protected onDiarizationThresholdChange(event: Event): void {
    const raw = Number((event.target as HTMLInputElement).value);
    const clamped = Math.max(0.15, Math.min(0.85, Number.isFinite(raw) ? raw : 0.42));
    this.session.diarizationThreshold.set(clamped);
    if (this.thresholdDebounceTimer !== null) {
      clearTimeout(this.thresholdDebounceTimer);
    }
    this.thresholdDebounceTimer = setTimeout(() => {
      this.thresholdDebounceTimer = null;
      this.session.regroupSpeakers(clamped);
    }, 1000);
  }

  protected onIncludeSpeakersInSrtToggle(event: Event): void {
    this.session.includeSpeakerLabelsInSrt.set((event.target as HTMLInputElement).checked);
  }

  protected onMergeSpeakerSelect(fromIndex: number, event: Event): void {
    const el = event.target as HTMLSelectElement;
    const raw = el.value;
    el.value = '';
    if (!raw) return;
    const toIndex = Number(raw);
    if (Number.isInteger(toIndex)) {
      this.session.mergeSpeakers(fromIndex, toIndex);
    }
  }

  protected isTurnInherited(turn: TranscriptTurn): boolean {
    return turn.words.length > 0 && turn.words.every((w) => w.inherited);
  }

  protected onTabKeydown(event: KeyboardEvent, current: EditorView): void {
    const order: EditorView[] = ['script', 'timeline', 'tracks'];
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = order[(order.indexOf(current) + step + order.length) % order.length];
    this.view.set(next);
  }

  protected async reloadProject(): Promise<void> {
    const doc = await this.projects.reload();
    if (doc) this.session.applyProject(doc);
  }

  protected async overwriteProject(): Promise<void> {
    await this.projects.overwrite();
  }

  protected retryProject(): void {
    void this.projects.retry();
  }

  protected async exportSrt(): Promise<void> {
    this.openMenu.set(null);
    const base = (this.session.mediaName() ?? 'transcript').replace(/\.[^.]+$/, '');
    await this.saveExport(`${base}.srt`, this.session.buildSrt(), 'text/plain;charset=utf-8');
  }

  protected startTitleRename(): void {
    this.titleDraft.set(this.session.mediaName() ?? '');
    this.editingTitle.set(true);
  }

  protected async commitTitleRename(): Promise<void> {
    if (!this.editingTitle()) return;
    const next = this.titleDraft().trim();
    this.editingTitle.set(false);
    if (next && next !== this.session.mediaName()) {
      await this.session.renameCurrent(next);
    }
  }

  protected cancelTitleRename(): void {
    this.editingTitle.set(false);
  }

  protected async saveRecordingToDisk(): Promise<void> {
    const key = this.session.activeKey();
    const doc = key ? await this.liveStore.loadRecording(key) : null;
    if (!doc?.audioBlob) {
      await this.exportJson();
      return;
    }
    const base = (this.session.mediaName() || doc.name || 'recording').replace(/\.[^.]+$/, '');
    const ext = this.audioExtension(doc.audioBlob.type);
    const projectJson = JSON.stringify({
      version: 1,
      media: { name: `${base}.${ext}` },
      duration: doc.durationSec ?? this.session.duration(),
      model: doc.model || this.engine.activeSpeechOptions().model,
      models: [],
      language: doc.language || this.session.language(),
      words: doc.words.map((w) => ({
        text: w.text,
        start: w.start,
        end: w.end,
        speaker: w.speaker,
      })),
      speakers: [...doc.speakers],
      completed: doc.complete
        ? [{ start: 0, end: doc.durationSec ?? this.session.duration() }]
        : [],
      complete: doc.complete,
      savedAt: Date.now(),
      revision: 0,
    });
    const saved = await this.saveBinaryExport(`${base}.${ext}`, doc.audioBlob, projectJson);
    if (saved && typeof saved === 'object' && saved.source === 'reference') {
      if (key) await this.liveStore.deleteRecording(key);
      this.session.pendingLiveDecision.set(false);
      this.session.openReference(saved);
    }
  }

  protected async exportJson(): Promise<void> {
    this.openMenu.set(null);
    const base = (this.session.mediaName() ?? 'transcript').replace(/\.[^.]+$/, '');
    await this.saveExport(
      `${base}.json`,
      this.session.buildJson(),
      'application/json;charset=utf-8',
    );
  }

  protected async exportAudio(): Promise<void> {
    this.openMenu.set(null);
    const key = this.session.activeKey();
    if (!key) return;
    const doc = await this.liveStore.loadRecording(key);
    if (!doc?.audioBlob) {
      this.exportError.set('No audio is available to save for this recording.');
      return;
    }
    const base = (doc.name || this.session.mediaName() || 'recording').replace(/\.[^.]+$/, '');
    const ext = this.audioExtension(doc.audioBlob.type);
    await this.saveBinaryExport(`${base}.${ext}`, doc.audioBlob);
  }

  private audioExtension(mimeType: string): string {
    const t = mimeType.toLowerCase();
    if (t.includes('wav')) return 'wav';
    if (t.includes('ogg')) return 'ogg';
    if (t.includes('mp4') || t.includes('m4a')) return 'm4a';
    if (t.includes('mpeg') || t.includes('mp3')) return 'mp3';
    return 'webm';
  }

  private async saveBinaryExport(
    filename: string,
    blob: Blob,
    projectJson?: string,
  ): Promise<import('../platform/platform.tokens').ReferenceMedia | boolean | null> {
    try {
      if (this.platform.saveBinary) {
        return await this.platform.saveBinary({ filename, blob, projectJson });
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return true;
    } catch (err) {
      this.exportError.set(err instanceof Error ? err.message : 'Could not save the audio file.');
      return null;
    }
  }

  private async saveExport(filename: string, content: string, mimeType: string): Promise<void> {
    try {
      await this.platform.save({ filename, content, mimeType });
    } catch (err) {
      this.exportError.set(err instanceof Error ? err.message : 'Could not save the file.');
    }
  }

  protected formatClock(seconds: number): string {
    const s = Math.max(0, Math.floor(seconds));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  protected formatCueTime(seconds: number): string {
    const s = Math.max(0, seconds);
    const m = Math.floor(s / 60);
    const r = (s % 60).toFixed(1).padStart(4, '0');
    return `${m}:${r}`;
  }

  protected formatDurationMeta(seconds: number): string {
    if (!seconds || seconds <= 0) return '0:00';
    if (this.session.mode() === 'live') return this.formatClock(seconds);
    if (seconds >= 60) {
      const mins = seconds / 60;
      return mins >= 10 ? `${Math.round(mins)} min` : `${mins.toFixed(1)} min`;
    }
    return `${Math.round(seconds)} s`;
  }

  protected onLiveSourceChange(event: Event): void {
    const raw = (event.target as HTMLSelectElement).value;
    if (raw.startsWith('tab:')) {
      this.liveSource.set('tab');
      this.selectedDeviceId.set('');
    } else {
      this.liveSource.set('mic');
      this.selectedDeviceId.set(raw.slice(4));
    }
  }

  protected onLanguageChange(event: Event): void {
    this.session.language.set((event.target as HTMLSelectElement).value);
  }

  protected onStyleChange(event: Event): void {
    this.session.style.set((event.target as HTMLSelectElement).value as 'verbatim' | 'clean');
  }

  protected onSpeakersToggle(event: Event): void {
    this.session.speakersEnabled.set((event.target as HTMLInputElement).checked);
  }

  protected onSkipPausesChange(event: Event): void {
    this.session.skipPauses.set((event.target as HTMLInputElement).checked);
  }

  protected onWordClick(id: number, start: number, event: MouseEvent): void {
    if (event.shiftKey && this.anchorWordId !== null) {
      this.selectionRange.set({
        start: Math.min(this.anchorWordId, id),
        end: Math.max(this.anchorWordId, id),
      });
      return;
    }
    this.anchorWordId = id;
    this.selectionRange.set(null);
    this.session.seek(start);
  }

  protected isWordSelected(id: number): boolean {
    const r = this.selectionRange();
    return r !== null && id >= r.start && id <= r.end;
  }

  protected assignSelection(speakerIndex: number): void {
    const r = this.selectionRange();
    if (!r) return;
    this.session.assignWordRangeSpeaker(r.start, r.end, speakerIndex);
    this.selectionRange.set(null);
  }

  protected assignSelectionNew(): void {
    const newIdx = this.session.addSpeaker();
    this.assignSelection(newIdx);
  }

  protected async copyText(): Promise<void> {
    this.openMenu.set(null);
    const text = this.session
      .turns()
      .map((t) => `${this.session.speakerName(t.speaker)}: ${this.turnText(t)}`)
      .join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 1500);
    } catch (err) {
      this.exportError.set(
        err instanceof Error ? err.message : 'Could not copy text to the clipboard.',
      );
    }
  }

  protected toggleFullscreen(): void {
    const el = this.viewsCard?.nativeElement;
    if (!el || typeof document === 'undefined') return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
      this.fullscreen.set(false);
    } else {
      void el.requestFullscreen?.();
      this.fullscreen.set(true);
    }
  }

  protected async translateTo(to: string): Promise<void> {
    this.openMenu.set(null);
    if (!to) {
      this.translations.set({});
      return;
    }
    const from = this.session.language() === 'auto' ? 'en' : this.session.language();
    const next: Record<number, string> = {};
    for (const turn of this.session.turns()) {
      const translated = await this.translator.translate(this.turnText(turn), from, to);
      if (translated) next[turn.id] = translated;
    }
    this.translations.set(next);
  }

  protected readonly selectedModel = computed(() => this.engine.activeSpeechOptions().model);

  protected retranscribeFromMenu(): void {
    this.openMenu.set(null);
    this.transcribeFile();
  }

  protected resumeMissingFromMenu(): void {
    this.openMenu.set(null);
    this.resumeFile();
  }

  protected transcribeFile(): void {
    const file = this.session.file();
    if (!file || !this.confirmRetranscribe()) return;
    void this.speech.transcribeFile(file, false);
  }

  protected transcribedPercent(): number {
    const dur = this.session.duration();
    if (dur <= 0) return 0;
    const done = this.session
      .completedBlocks()
      .reduce((sum, b) => sum + Math.max(0, b.end - b.start), 0);
    return Math.min(100, Math.round((done / dur) * 100));
  }

  protected resumeFile(): void {
    const file = this.session.file();
    if (!file) return;
    const selected = this.engine.activeSpeechOptions().model;
    const started = this.session.transcribedWith().find((key) => key !== selected);
    if (started) {
      this.modelChoice.set({ started, selected });
      return;
    }
    void this.speech.transcribeFile(file, true);
  }

  protected async resumeWithStartedModel(): Promise<void> {
    const choice = this.modelChoice();
    const file = this.session.file();
    this.modelChoice.set(null);
    if (!choice || !file) return;
    const loaded = await this.engine.load({
      ...this.engine.activeSpeechOptions(),
      model: choice.started,
      idleSeconds: this.engine.engine()?.idleSeconds ?? null,
    });
    if (!loaded) {
      this.engine.openModelDialog();
      return;
    }
    void this.speech.transcribeFile(file, true);
  }

  protected resumeMissingWithSelected(): void {
    const file = this.session.file();
    this.modelChoice.set(null);
    if (!file) return;
    void this.speech.transcribeFile(file, true);
  }

  protected retranscribeWithSelected(): void {
    const file = this.session.file();
    this.modelChoice.set(null);
    if (!file || !this.confirmRetranscribe()) return;
    void this.speech.transcribeFile(file, false);
  }

  protected modelName(key: string): string {
    return key === 'large-q4' ? 'Cohere Transcribe 2B' : key === 'q4' ? 'Nano' : key;
  }

  protected wordsModelTitle(words: readonly { model?: string }[]): string | null {
    const known = this.session.knownModels();
    const names: string[] = [];
    for (const w of words) {
      const key = w.model ? known[w.model]?.key : undefined;
      if (!key) continue;
      const name = this.modelName(key);
      if (!names.includes(name)) names.push(name);
    }
    if (names.length === 0) {
      const fallback = this.session.projectModel();
      if (!fallback) return null;
      names.push(this.modelName(fallback));
    }
    return names.join(', ');
  }

  protected cueModelTitle(cue: EditableCue): string | null {
    return this.wordsModelTitle(this.session.words().slice(cue.from, cue.to));
  }

  protected trackClipTitle(turn: TranscriptTurn): string {
    const parts: string[] = [];
    const model = this.wordsModelTitle(turn.words);
    if (model) parts.push(model);
    if (this.isTurnInherited(turn)) parts.push('Inherited speaker');
    parts.push('Click to play · Shift-click to change speaker');
    return parts.join(' · ');
  }

  protected cancelAndReset(): void {
    this.speech.cancel();
  }

  protected startLive(): void {
    void this.speech.startLive(this.liveSource(), this.selectedDeviceId() || undefined);
  }

  protected resumeLive(): void {
    void this.speech.resumeLive(this.liveSource(), this.selectedDeviceId() || undefined);
  }

  protected async keepLiveRecording(): Promise<void> {
    const key = this.session.activeKey();
    const doc = key ? await this.liveStore.loadRecording(key) : null;
    if (this.platform.target === 'desktop' && doc?.audioBlob) {
      const base = (doc.name || this.session.mediaName() || 'recording').replace(/\.[^.]+$/, '');
      const ext = this.audioExtension(doc.audioBlob.type);
      const projectJson = JSON.stringify({
        version: 1,
        media: { name: `${base}.${ext}` },
        duration: doc.durationSec ?? this.session.duration(),
        model: doc.model || this.engine.activeSpeechOptions().model,
        models: [],
        language: doc.language || this.session.language(),
        words: doc.words.map((w) => ({
          text: w.text,
          start: w.start,
          end: w.end,
          speaker: w.speaker,
        })),
        speakers: [...doc.speakers],
        completed: doc.complete ? [{ start: 0, end: doc.durationSec ?? this.session.duration() }] : [],
        complete: doc.complete,
        savedAt: Date.now(),
        revision: 0,
      });
      const saved = await this.saveBinaryExport(`${base}.${ext}`, doc.audioBlob, projectJson);
      if (!saved) return;
      if (typeof saved === 'object' && saved.source === 'reference') {
        if (key) await this.liveStore.deleteRecording(key);
        this.session.pendingLiveDecision.set(false);
        this.session.openReference(saved);
        return;
      }
    }
    this.session.pendingLiveDecision.set(false);
    this.session.mode.set('saved');
    if (doc) {
      await this.liveStore.saveRecording(
        {
          key: doc.key,
          name: doc.name,
          model: doc.model,
          language: doc.language,
          complete: doc.complete,
          durationSec: doc.durationSec,
          undecidedLive: false,
        },
        doc.words,
        doc.speakers,
        { audioBlob: doc.audioBlob, peaks: doc.peaks },
      );
    }
  }

  protected async discardLiveRecording(): Promise<void> {
    const key = this.session.activeKey();
    this.session.pendingLiveDecision.set(false);
    if (key) {
      await this.liveStore.deleteRecording(key);
    }
    await this.router.navigateByUrl('/home');
  }

  protected transcribePercent(): number {
    const total = this.speech.totalSeconds() || this.session.duration();
    if (!total || total <= 0) return 0;
    return Math.min(100, Math.round((this.speech.completedSeconds() / total) * 100));
  }

  protected jumpCue(delta: number): void {
    const cues = this.session.cues();
    if (!cues.length) return;
    const current = this.activeCue();
    const idx = current ? cues.findIndex((c) => c.start === current.start) : 0;
    const next = Math.min(cues.length - 1, Math.max(0, idx + delta));
    this.session.seek(cues[next].start);
  }

  /** Record one discrete edit and adopt the result; no-op edits are skipped. */
  private applyEdit(base: EditableCue[], next: EditableCue[] | null): void {
    if (!next || cuesEqual(base, next)) return;
    this.history.record(base, next);
    this.session.setCues(next);
  }

  protected splitCue(): void {
    const idx = this.editIndex();
    if (idx === null) return;
    const base = this.editBase();
    this.applyEdit(base, splitAtTime(base, idx, this.session.currentTime(), this.session.words()));
  }

  protected mergeCue(): void {
    const idx = this.editIndex();
    if (idx === null) return;
    const base = this.editBase();
    this.applyEdit(base, mergeNext(base, idx));
  }

  protected moveStart(idx: number, delta: number): void {
    const base = this.editBase();
    const cue = base[idx];
    if (!cue) return;
    this.applyEdit(base, setStart(base, idx, cue.start + delta));
  }

  protected moveEnd(idx: number, delta: number): void {
    const base = this.editBase();
    const cue = base[idx];
    if (!cue) return;
    this.applyEdit(base, setEnd(base, idx, cue.end + delta));
  }

  protected onRangeChanged(range: TapeRange | null): void {
    if (range && !this.selectedRange() && !this.rangeModelPicked) {
      const current = this.engine.activeSpeechOptions().model;
      this.rangeModel.set(current === 'large-q4' ? 'q4' : 'large-q4');
    }
    this.selectedRange.set(range);
    if (range) {
      this.keyboardRangeStart.set(null);
    }
  }

  protected onRangeModelChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.rangeModelPicked = true;
    this.rangeModel.set(value === 'q4' ? 'q4' : 'large-q4');
  }

  protected clearSelectedRange(): void {
    this.selectedRange.set(null);
    this.keyboardRangeStart.set(null);
  }

  protected async retranscribeSelectedRange(): Promise<void> {
    const r = this.selectedRange();
    const source = this.session.file();
    if (!r || !source || this.speech.busy()) return;
    const model = this.rangeModel();
    const label = model === 'large-q4' ? 'Accurate (large-q4)' : 'Fast (q4)';
    await this.speech.retranscribeRange(source, r.start, r.end, model, label);
  }

  protected undoCue(): void {
    const current = this.session.editedCues();
    if (!current) return;
    const prev = this.history.undo(current);
    if (prev) this.session.setCues(prev);
  }

  protected redoCue(): void {
    const current = this.session.editedCues();
    if (!current) return;
    const next = this.history.redo(current);
    if (next) this.session.setCues(next);
  }

  protected readonly cueEditText = computed<string>(() => {
    const target = this.cueEditTarget();
    if (target) return target.text;
    const idx = this.editIndex();
    if (idx === null) return '';
    const cue = this.editBase()[idx];
    return cue ? cueText(cue.lines) : '';
  });

  protected onFocusCueTextEdit(): void {
    const idx = this.editIndex();
    if (idx === null) return;
    const cue = this.editBase()[idx];
    this.cueEditTarget.set({ idx, text: cue ? cueText(cue.lines) : '' });
  }

  protected onCueTextEditInput(event: Event): void {
    const text = (event.target as HTMLTextAreaElement).value;
    const idx = this.cueEditTarget()?.idx ?? this.editIndex();
    if (idx === null) return;
    this.cueEditTarget.set({ idx, text });
  }

  /** Commit the draft to the cue that was being edited, as one undo entry. */
  protected commitCueTextEdit(): void {
    const target = this.cueEditTarget();
    this.cueEditTarget.set(null);
    if (!target) return;
    const base = this.editBase();
    this.applyEdit(base, setText(base, target.idx, target.text.split('\n')));
  }

  protected onCueTextEditKeydown(event: KeyboardEvent): void {
    if (event.ctrlKey && event.key === 'Enter') {
      event.preventDefault();
      this.commitCueTextEdit();
    }
  }

  protected onLimitChange(field: keyof CueLimits, event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    const next = { ...this.limits(), [field]: value };
    if (!validLimits(next)) return;
    this.limits.set(next);
    this.saveLimits(next);
  }

  protected resetLimits(): void {
    this.limits.set({ ...DEFAULT_LIMITS });
    this.saveLimits({ ...DEFAULT_LIMITS });
  }

  private loadLimits(): CueLimits {
    if (typeof window === 'undefined') return { ...DEFAULT_LIMITS };
    const raw = window.localStorage.getItem(LIMITS_KEY);
    if (!raw) return { ...DEFAULT_LIMITS };
    try {
      const parsed = JSON.parse(raw) as Partial<CueLimits>;
      const next = { ...DEFAULT_LIMITS, ...parsed };
      return validLimits(next) ? next : { ...DEFAULT_LIMITS };
    } catch {
      return { ...DEFAULT_LIMITS };
    }
  }

  private saveLimits(limits: CueLimits): void {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(LIMITS_KEY, JSON.stringify(limits));
  }

  /** Confirm before replacing words; on accept, drop stale cue edits and history. */
  protected confirmRetranscribe(): boolean {
    if (!this.session.editedCues() || typeof window === 'undefined') return true;
    if (
      !window.confirm('Re-transcribing replaces the words. Your cue edits will be lost. Continue?')
    ) {
      return false;
    }
    this.session.resetCueEdits();
    this.history.reset();
    return true;
  }

  @HostListener('document:keydown', ['$event'])
  onGlobalKeydown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (target && (target.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName))) {
      return;
    }
    if (event.key === 'Escape' && this.openMenu()) {
      event.preventDefault();
      this.openMenu.set(null);
      return;
    }
    if (event.key === 'Escape' && (this.selectedRange() || this.keyboardRangeStart() !== null)) {
      event.preventDefault();
      this.clearSelectedRange();
      return;
    }
    if (this.projects.loading()) return;
    if (!event.ctrlKey && !event.metaKey && !event.altKey) {
      const lower = event.key.toLowerCase();
      if (lower === 'i' && this.session.duration() > 0) {
        event.preventDefault();
        const t = this.session.currentTime();
        const current = this.selectedRange();
        if (current) {
          this.onRangeChanged({ start: Math.min(t, current.end), end: Math.max(t, current.end) });
        } else {
          this.keyboardRangeStart.set(t);
        }
        return;
      }
      if (lower === 'o' && this.session.duration() > 0) {
        event.preventDefault();
        const t = this.session.currentTime();
        const anchor = this.keyboardRangeStart() ?? this.selectedRange()?.start ?? 0;
        if (Math.abs(t - anchor) >= 0.05) {
          this.onRangeChanged({ start: Math.min(anchor, t), end: Math.max(anchor, t) });
        }
        return;
      }
    }
    if (event.ctrlKey || event.metaKey) {
      const key = event.key.toLowerCase();
      if (key === 'z') {
        event.preventDefault();
        if (event.shiftKey) {
          this.redoCue();
        } else if (this.view() === 'tracks' && this.session.canUndoSpeaker()) {
          this.session.undoSpeakerAction();
        } else if (this.session.canUndoRange()) {
          this.session.undoRangeRetranscription();
        } else {
          this.undoCue();
        }
        return;
      } else if (key === 'y') {
        event.preventDefault();
        this.redoCue();
        return;
      } else if (key === 's') {
        event.preventDefault();
        if (this.session.mode() === 'saved' || this.session.pendingLiveDecision()) {
          void this.saveRecordingToDisk();
        } else {
          void this.projects.flush();
        }
        return;
      }
    }
    if (
      event.key === ' ' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !(target && /^(BUTTON|A)$/.test(target.tagName)) &&
      !this.speech.recording() &&
      this.session.objectUrl()
    ) {
      event.preventDefault();
      this.togglePlay();
      return;
    }
    if (this.view() === 'tracks') {
      const clips = this.trackClips();
      if (!clips.length) return;
      const curIdx = clips.findIndex((c) => c.id === this.selectedTrackClipId());
      const activeIdx = curIdx >= 0 ? curIdx : 0;
      const clip = clips[activeIdx];
      const key = event.key;
      if (key === 'ArrowLeft' || key === 'ArrowRight') {
        event.preventDefault();
        const delta = key === 'ArrowRight' ? 1 : -1;
        const nextIdx = Math.max(0, Math.min(clips.length - 1, activeIdx + delta));
        this.selectedTrackClipId.set(clips[nextIdx].id);
        this.session.seek(clips[nextIdx].start);
      } else if (event.shiftKey && (key === 'ArrowUp' || key === 'ArrowDown')) {
        event.preventDefault();
        const count = this.session.speakers().length;
        if (count > 1) {
          const delta = key === 'ArrowDown' ? 1 : -1;
          const nextSpk = (clip.speaker + delta + count) % count;
          this.session.reassignTurnSpeaker(clip, nextSpk);
        }
      } else if (/^[1-9]$/.test(key)) {
        const spkIdx = Number(key) - 1;
        if (spkIdx < this.session.speakers().length) {
          event.preventDefault();
          this.session.reassignTurnSpeaker(clip, spkIdx);
        }
      } else if (key.toLowerCase() === 'r') {
        event.preventDefault();
        this.promptRenameSpeaker(clip.speaker);
      }
      return;
    }
    // Editing shortcuts act only in the Timeline view with a loaded project.
    if (this.view() !== 'timeline') return;
    const idx = this.editIndex();
    if (idx === null) return;
    const step = 0.1;
    const key = event.key.toLowerCase();
    if (key === 's') {
      event.preventDefault();
      this.splitCue();
    } else if (key === 'm') {
      event.preventDefault();
      this.mergeCue();
    } else if (event.key === '[') {
      event.preventDefault();
      this.moveStart(idx, -step);
    } else if (event.key === ']') {
      event.preventDefault();
      this.moveStart(idx, step);
    } else if (event.key === ',') {
      event.preventDefault();
      this.moveEnd(idx, -step);
    } else if (event.key === '.') {
      event.preventDefault();
      this.moveEnd(idx, step);
    }
  }

  protected onCueSelect(event: MouseEvent, idx: number): void {
    event.stopPropagation();
    this.selectedCue.set(idx);
    const cue = this.editBase()[idx];
    if (cue) this.session.seek(cue.start);
  }

  protected onCueEdgeDrag(event: PointerEvent, idx: number, edge: 'start' | 'end'): void {
    event.stopPropagation();
    event.preventDefault();
    this.selectedCue.set(idx);
    const base = this.editBase();
    this.history.beginDrag(base);
    this.dragState.set({ idx, edge, base, moved: false });
  }

  @HostListener('document:pointermove', ['$event'])
  onDragMove(event: PointerEvent): void {
    const drag = this.dragState();
    if (!drag) return;
    const rect = this.cueLane?.nativeElement.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const win = this.timelineWindow();
    const time = win.from + ((event.clientX - rect.left) / rect.width) * (win.to - win.from);
    const cue = drag.base[drag.idx];
    if (!cue) return;
    const next =
      drag.edge === 'start'
        ? setStart(drag.base, drag.idx, time)
        : setEnd(drag.base, drag.idx, time);
    const current = this.session.editedCues();
    if (!current || !cuesEqual(current, next)) this.session.setCues(next);
    if (!drag.moved) this.dragState.set({ ...drag, moved: true });
  }

  @HostListener('document:pointerup')
  onDragUp(): void {
    const drag = this.dragState();
    if (!drag) return;
    this.dragState.set(null);
    if (drag.moved) this.history.commit(this.session.editedCues() ?? drag.base);
    else this.history.cancelDrag();
  }
}
