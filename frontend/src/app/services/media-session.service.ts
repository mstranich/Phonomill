import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { Subject } from 'rxjs';
import { ReferenceMedia } from '../platform/platform.tokens';
import { ByteSource, HttpMediaSource, MediaSource } from '../utils/byte-source';
import { decodeAudio } from '../utils/decode';
import { formatSrt } from '../utils/cues';
import { EditableCue, cueText, derivedCues, validCueEdits } from '../utils/subtitles';
import { EngineClient } from './engine-client.service';
import {
  ProjectCue,
  ProjectDoc,
  ProjectModel,
  ProjectStore,
  ProjectSync,
} from './project-sync.service';
import { blockModelKeys, packModels, unpackModel } from '../utils/provenance';
import { Diarizer, DEFAULT_JOIN_THRESHOLD } from './language-client.service';
import { LiveRecordingStore } from './live-recording-store.service';

export type VideoMode = 'inline' | 'pip' | 'hidden';
export type EditorView = 'script' | 'timeline' | 'tracks';
export type SessionMode = 'file' | 'live' | 'saved';
export type RangeSelectionMode = 'drag' | 'two-click';

export const RANGE_SELECTION_MODE_KEY = 'phonomill-ng:range-selection-mode';

function readRangeSelectionMode(): RangeSelectionMode {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(RANGE_SELECTION_MODE_KEY) : null;
    return raw === 'two-click' ? 'two-click' : 'drag';
  } catch {
    return 'drag';
  }
}

export interface TranscriptWord {
  readonly id: number;
  text: string;
  start: number;
  end: number;
  speaker: number;
  /** Identity id of the speech model that produced the word. */
  model?: string;
  /** True when the speaker was inherited from a neighboring phrase rather than embedded. */
  inherited?: boolean;
  /** True when the user manually assigned or merged this word's speaker. */
  manualSpeaker?: boolean;
  /** True when this word begins a new paragraph/segment (e.g. after resuming a paused recording). */
  paragraphBreak?: boolean;
}

export interface CompletedBlock {
  start: number;
  end: number;
  model?: string;
}

export interface TranscriptTurn {
  readonly id: number;
  speaker: number;
  start: number;
  end: number;
  words: TranscriptWord[];
}

export interface SavedSegmentInput {
  start: number;
  end: number;
  text: string;
  words?: Array<{ text: string; start: number; end: number; speaker?: number }>;
}

function toProjectCue(cue: EditableCue): ProjectCue {
  return {
    id: cue.id,
    start: cue.start,
    end: cue.end,
    lines: cue.lines,
    from: cue.from,
    to: cue.to,
    speaker: cue.speaker,
  };
}

@Injectable({ providedIn: 'root' })
export class MediaSessionService {
  private readonly liveStore = inject(LiveRecordingStore);
  private readonly engine = inject(EngineClient);
  private readonly projects = inject(ProjectSync);

  constructor() {
    effect(() => {
      const ref = this.projects.ref();
      if (!ref) return;
      const words = this.words();
      const blocks = this.completedBlocks();
      const known = this.knownModels();
      const packed = packModels(words, blocks, known);
      this.projects.schedule({
        version: 1,
        media: { name: this.mediaName() ?? '' },
        duration: this.duration(),
        // The model that started the file, not whichever one is selected now.
        model:
          blockModelKeys(blocks, known)[0] ??
          untracked(() => this.projectModel() ?? this.engine.activeSpeechOptions().model),
        models: packed.models,
        language: this.language(),
        words: words.map((w) => ({
          text: w.text,
          start: w.start,
          end: w.end,
          speaker: w.speaker,
          ...packed.word(w),
        })),
        speakers: [...this.speakers()],
        completed: blocks.map((b) => ({ start: b.start, end: b.end, ...packed.block(b) })),
        complete: !this.isPartial(),
        cues: (this.editedCues() ?? []).map(toProjectCue),
        savedAt: Date.now(),
        revision: 0,
      });
    });

    effect(() => {
      const mode = this.mode();
      const key = this.activeKey();
      const cues = this.editedCues();
      if (mode !== 'saved' || !key || !cues) return;
      void this.liveStore.updateCues(key, cues.map(toProjectCue));
    });
  }

  readonly documentId = signal(0);
  readonly activeKey = signal<string | null>(null);
  readonly isPartial = signal(false);
  readonly mode = signal<SessionMode>('file');
  readonly mediaName = signal<string | null>(null);
  readonly objectUrl = signal<string | null>(null);
  readonly isVideo = signal(false);
  readonly file = signal<MediaSource | null>(null);
  readonly waveformPeaks = signal<Float32Array | null>(null);

  readonly playing = signal(false);
  readonly currentTime = signal(0);
  readonly duration = signal(0);
  readonly playbackRate = signal(1);
  readonly skipPauses = signal(false);
  readonly language = signal<string>('auto');
  readonly style = signal<'verbatim' | 'clean'>('verbatim');
  readonly speakersEnabled = signal<boolean>(true);
  readonly diarizationThreshold = signal<number>(DEFAULT_JOIN_THRESHOLD);
  readonly includeSpeakerLabelsInSrt = signal<boolean>(false);
  readonly canRegroupSpeakers = signal<boolean>(false);
  readonly lastSpeakerAction = signal<string | null>(null);
  readonly canUndoSpeaker = signal<boolean>(false);
  readonly rangeSelectionMode = signal<RangeSelectionMode>(readRangeSelectionMode());
  readonly canUndoRange = signal<boolean>(false);
  readonly lastRangeAction = signal<string | null>(null);
  private activeDiarizer: Diarizer | null = null;
  private speakerUndoStack: Array<{ words: TranscriptWord[]; speakers: string[]; label: string }> =
    [];
  private pendingTurnBreak = false;
  private rangeUndoStack: Array<{
    words: TranscriptWord[];
    completedBlocks: CompletedBlock[];
    editedCues: EditableCue[] | null;
    knownModels: Record<string, ProjectModel>;
    label: string;
  }> = [];

  setRangeSelectionMode(mode: RangeSelectionMode): void {
    const next: RangeSelectionMode = mode === 'two-click' ? 'two-click' : 'drag';
    this.rangeSelectionMode.set(next);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(RANGE_SELECTION_MODE_KEY, next);
      }
    } catch {
      // ignore storage errors
    }
  }
  readonly pendingLiveDecision = signal<boolean>(false);
  readonly videoMode = signal<VideoMode>('inline');

  readonly words = signal<TranscriptWord[]>([]);
  readonly completedBlocks = signal<CompletedBlock[]>([]);
  /** Speech models seen in this document, by identity id. */
  readonly knownModels = signal<Record<string, ProjectModel>>({});
  /** Catalog key stored in an opened project that has no per-block model data. */
  readonly projectModel = signal<string | null>(null);
  /** Catalog keys of the models behind the completed blocks. */
  readonly transcribedWith = computed(() => {
    const keys = blockModelKeys(this.completedBlocks(), this.knownModels());
    const legacy = this.projectModel();
    return keys.length || !legacy || !this.completedBlocks().length ? keys : [legacy];
  });
  readonly speakers = signal<string[]>(['Speaker 1', 'Speaker 2']);
  readonly editedCues = signal<EditableCue[] | null>(null);

  readonly hasActiveDocument = computed(() => this.mediaName() !== null);

  readonly seek$ = new Subject<number>();

  private audioEl: HTMLAudioElement | null = null;
  private activeReference: ReferenceMedia | null = null;

  readonly cues = computed(() => {
    const edited = this.editedCues();
    const source = edited ?? derivedCues(this.words());
    return source.map((c) => ({
      speaker: c.speaker,
      start: c.start,
      end: c.end,
      text: cueText(c.lines),
    }));
  });

  setCues(cues: EditableCue[]): void {
    this.editedCues.set(cues);
  }

  resetCueEdits(): void {
    this.editedCues.set(null);
  }

  readonly activeWordIndex = computed(() => {
    const t = this.currentTime();
    const list = this.words();
    if (!list.length) return -1;
    for (let i = 0; i < list.length; i++) {
      if (t >= list[i].start && t <= list[i].end) return i;
      if (t < list[i].start) return Math.max(0, i - 1);
    }
    return list.length - 1;
  });

  readonly turns = computed<TranscriptTurn[]>(() => {
    const list = this.words();
    const result: TranscriptTurn[] = [];
    for (const w of list) {
      const prev = result[result.length - 1];
      if (!prev || w.paragraphBreak || prev.speaker !== w.speaker || w.start - prev.end > 1.8) {
        result.push({
          id: result.length,
          speaker: w.speaker,
          start: w.start,
          end: w.end,
          words: [w],
        });
      } else {
        prev.words.push(w);
        prev.end = Math.max(prev.end, w.end);
      }
    }
    return result;
  });

  readonly activeTurn = computed<TranscriptTurn | null>(() => {
    const idx = this.activeWordIndex();
    if (idx < 0) return null;
    const word = this.words()[idx];
    return this.turns().find((turn) => word.start >= turn.start && word.end <= turn.end) ?? null;
  });

  readonly activeSubtitle = computed(() => {
    const t = this.currentTime();
    const list = this.cues();
    if (!list.length) return '';
    for (const cue of list) {
      if (t >= cue.start && t <= cue.end) return cue.text;
    }
    return '';
  });

  openLocalFile(file: File): void {
    const url = URL.createObjectURL(file);
    const video = file.type.startsWith('video/') || /\.(mp4|webm|mkv|mov|m4v)$/i.test(file.name);
    this.openDocument(file, url, video);
  }

  openFolderFile(file: File, id: string, store: ProjectStore): void {
    const url = URL.createObjectURL(file);
    const video = file.type.startsWith('video/') || /\.(mp4|webm|mkv|mov|m4v)$/i.test(file.name);
    this.openDocument(file, url, video);
    const docId = this.documentId();
    void this.projects.beginStore(id, store).then((doc) => {
      if (docId !== this.documentId()) return;
      if (doc) this.applyProject(doc);
    });
  }

  openReference(media: ReferenceMedia): void {
    const source = new HttpMediaSource(media.name, media.url, media.size);
    // References are persisted exclusively as `.json` projects via ProjectSync.
    this.openDocument(source, media.url, media.video);
    this.activeReference = media;
    const docId = this.documentId();
    void this.projects.begin(media.ref, media.release).then((doc) => {
      if (docId !== this.documentId()) return;
      if (doc) this.applyProject(doc);
    });
  }

  applyProject(doc: ProjectDoc): void {
    const models = doc.models ?? [];
    this.knownModels.set(Object.fromEntries(models.map((m) => [m.id, m])));
    this.projectModel.set(doc.model || null);
    this.words.set(
      doc.words.map((w, i) => ({
        id: i,
        text: w.text,
        start: w.start,
        end: w.end,
        speaker: w.speaker,
        model: unpackModel(models, w.model),
      })),
    );
    this.speakers.set(doc.speakers.length ? [...doc.speakers] : ['Speaker 1']);
    this.completedBlocks.set(
      doc.completed.map((b) => ({
        start: b.start,
        end: b.end,
        model: unpackModel(models, b.model),
      })),
    );
    this.isPartial.set(!doc.complete);
    // An empty language would be rejected by the next transcription.
    this.language.set(doc.language || 'auto');
    if (doc.duration > this.duration()) this.duration.set(doc.duration);
    this.editedCues.set(validCueEdits(doc.cues, doc.words.length));
  }

  private openDocument(source: MediaSource, url: string, video: boolean): void {
    this.stopAudioElement();
    this.releaseDocument();
    this.engine.rightNotice.set('');
    this.engine.lastTiming.set(null);
    this.documentId.update((n) => n + 1);
    this.activeKey.set(null);
    this.isPartial.set(false);
    this.pendingLiveDecision.set(false);
    this.mode.set('file');
    this.mediaName.set(source.name);
    this.file.set(source);
    this.objectUrl.set(url);
    this.isVideo.set(video);
    this.waveformPeaks.set(null);
    this.videoMode.set('inline');
    this.playing.set(false);
    this.currentTime.set(0);
    this.duration.set(0);
    this.words.set([]);
    this.completedBlocks.set([]);
    this.knownModels.set({});
    this.projectModel.set(null);
    this.speakers.set(['Speaker 1']);
    this.editedCues.set(null);
    if (!video) {
      this.attachAudioElement(url);
    }
    const docId = this.documentId();
    void this.decodeWaveform(source, docId);
  }

  private async decodeWaveform(source: MediaSource, docId: number): Promise<void> {
    if (
      typeof AudioContext === 'undefined' &&
      typeof (globalThis as { webkitAudioContext?: unknown }).webkitAudioContext === 'undefined'
    ) {
      return;
    }
    try {
      const pcm = await decodeAudio(source);
      if (docId !== this.documentId()) return;
      this.setWaveformFromPcm(pcm);
      if (this.duration() <= 0) {
        this.duration.set(pcm.length / 16000);
      }
    } catch {
      // ignore decode errors here; transcription reports unsupported media
    }
  }

  openSavedDocument(
    key: string,
    title: string,
    words: readonly TranscriptWord[],
    speakers: readonly string[],
    audioBlob?: Blob,
    peaks?: number[],
    complete = true,
    completedBlocks?: CompletedBlock[],
    durationSec?: number,
    undecidedLive = false,
    cues?: ProjectCue[],
  ): void {
    this.stopAudioElement();
    this.releaseDocument();
    this.engine.rightNotice.set('');
    this.engine.lastTiming.set(null);
    this.documentId.update((n) => n + 1);
    this.activeKey.set(key);
    this.isPartial.set(!complete);
    this.pendingLiveDecision.set(undecidedLive);
    this.mode.set(undecidedLive ? 'live' : 'saved');
    this.mediaName.set(title);
    this.file.set(null);
    this.isVideo.set(false);
    this.waveformPeaks.set(peaks && peaks.length > 0 ? new Float32Array(peaks) : null);
    this.playing.set(false);
    this.currentTime.set(0);
    this.words.set(words.map((w, i) => ({ ...w, id: i })));
    this.completedBlocks.set(completedBlocks ? [...completedBlocks] : []);
    this.speakers.set(speakers.length > 0 ? [...speakers] : ['Speaker 1']);
    this.editedCues.set(
      cues && cues.length > 0 ? validCueEdits(cues, words.length) : null,
    );
    const maxEnd = words.reduce((m, w) => Math.max(m, w.end), 0);
    this.duration.set(durationSec && durationSec > maxEnd ? durationSec : maxEnd);
    if (audioBlob) {
      const url = URL.createObjectURL(audioBlob);
      this.objectUrl.set(url);
      this.attachAudioElement(url);
    } else {
      this.objectUrl.set(null);
    }
  }

  openLiveSession(label?: string): void {
    const now = new Date();
    const datePart = now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    const timePart = now.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const defaultLabel = label ?? `Recording ${datePart}, ${timePart}`;
    this.stopAudioElement();
    this.releaseDocument();
    this.engine.rightNotice.set('');
    this.engine.lastTiming.set(null);
    this.documentId.update((n) => n + 1);
    this.activeKey.set(null);
    this.isPartial.set(false);
    this.pendingLiveDecision.set(false);
    this.mode.set('live');
    this.mediaName.set(defaultLabel);
    this.file.set(null);
    this.isVideo.set(false);
    this.waveformPeaks.set(null);
    this.playing.set(false);
    this.currentTime.set(0);
    this.duration.set(0);
    this.words.set([]);
    this.completedBlocks.set([]);
    this.knownModels.set({});
    this.projectModel.set(null);
    this.speakers.set(['Speaker 1']);
    this.editedCues.set(null);
  }

  async renameCurrent(name: string): Promise<void> {
    const trimmed = name.trim();
    if (!trimmed) return;
    this.mediaName.set(trimmed);
    const key = this.activeKey();
    if (key) {
      await this.liveStore.renameRecording(key, trimmed);
    }
  }

  ensureSpeakerCount(count: number): void {
    if (count <= this.speakers().length) return;
    this.speakers.update((cur) => {
      const next = [...cur];
      let n = next.length + 1;
      while (next.length < count) {
        while (next.some((s) => s.trim().toLowerCase() === `speaker ${n}`)) {
          n++;
        }
        next.push(`Speaker ${n}`);
        n++;
      }
      return next;
    });
  }

  attachRecordedAudio(wavBlob: Blob, pcm: Float32Array): void {
    this.stopAudioElement();
    this.releaseDocument();
    const base = (this.mediaName() || 'recording').replace(/\.[^.]+$/, '');
    this.file.set(new File([wavBlob], `${base}.wav`, { type: wavBlob.type || 'audio/wav' }));
    const url = URL.createObjectURL(wavBlob);
    this.objectUrl.set(url);
    this.isVideo.set(false);
    this.setWaveformFromPcm(pcm);
    if (pcm.length > 0) {
      this.duration.set(Math.max(this.duration(), pcm.length / 16000));
    }
    this.attachAudioElement(url);
  }

  setWaveformFromPcm(pcm: Float32Array, bins = 400): void {
    if (!pcm.length) {
      this.waveformPeaks.set(null);
      return;
    }
    const peaks = new Float32Array(bins);
    const step = pcm.length / bins;
    let maxPeak = 0;
    for (let i = 0; i < bins; i++) {
      const start = Math.floor(i * step);
      const end = Math.min(pcm.length, Math.floor((i + 1) * step));
      let peak = 0;
      for (let j = start; j < end; j++) {
        const a = Math.abs(pcm[j]);
        if (a > peak) peak = a;
      }
      peaks[i] = peak;
      if (peak > maxPeak) maxPeak = peak;
    }
    if (maxPeak > 0) {
      for (let i = 0; i < bins; i++) peaks[i] /= maxPeak;
    }
    this.waveformPeaks.set(peaks);
  }

  clearWords(): void {
    this.words.set([]);
    this.completedBlocks.set([]);
    this.knownModels.set({});
    this.projectModel.set(null);
    this.pendingTurnBreak = false;
    this.setDiarizer(null);
    this.speakerUndoStack = [];
    this.rangeUndoStack = [];
    this.canUndoRange.set(false);
    this.lastRangeAction.set(null);
    this.lastSpeakerAction.set(null);
    this.canUndoSpeaker.set(false);
  }

  private pushSpeakerUndo(label: string): void {
    this.speakerUndoStack.push({
      words: this.words().map((w) => ({ ...w })),
      speakers: [...this.speakers()],
      label,
    });
    if (this.speakerUndoStack.length > 20) {
      this.speakerUndoStack.shift();
    }
    this.lastSpeakerAction.set(label);
    this.canUndoSpeaker.set(true);
  }

  undoSpeakerAction(): boolean {
    const snap = this.speakerUndoStack.pop();
    if (!snap) return false;
    this.words.set(snap.words);
    this.speakers.set(snap.speakers);
    this.syncCueSpeakers();
    this.canUndoSpeaker.set(this.speakerUndoStack.length > 0);
    this.lastSpeakerAction.set(
      this.speakerUndoStack.length > 0
        ? this.speakerUndoStack[this.speakerUndoStack.length - 1].label
        : null,
    );
    const key = this.activeKey();
    if (key && this.mode() !== 'file') {
      void this.liveStore.updateSpeakers(key, this.words(), this.speakers());
    }
    return true;
  }

  setDiarizer(diarizer: Diarizer | null): void {
    this.activeDiarizer = diarizer;
    this.canRegroupSpeakers.set(diarizer !== null);
  }

  regroupSpeakers(threshold: number): void {
    const clamped = Math.max(0.15, Math.min(0.85, Number(threshold) || DEFAULT_JOIN_THRESHOLD));
    this.diarizationThreshold.set(clamped);
    const diarizer = this.activeDiarizer;
    if (!diarizer) return;
    this.pushSpeakerUndo(`Regrouped speakers (${clamped.toFixed(2)})`);
    const nextWords = this.words().map((w) => ({ ...w }));
    diarizer.regroup(nextWords, clamped);
    this.words.set(nextWords);
    const needed = Math.max(
      1,
      diarizer.speakerCount(),
      ...nextWords.map((w) => w.speaker + 1),
    );
    this.ensureSpeakerCount(needed);
    if (this.speakers().length > needed) {
      this.speakers.update((list) => list.slice(0, needed));
    }
    this.syncCueSpeakers();
    const key = this.activeKey();
    if (key && this.mode() !== 'file') {
      void this.liveStore.updateSpeakers(key, this.words(), this.speakers());
    }
  }

  insertBlockWords(
    docId: number,
    blockStart: number,
    blockEnd: number,
    newWords: Array<{ text: string; start: number; end: number; speaker?: number }>,
    model?: ProjectModel,
  ): void {
    if (docId !== this.documentId()) return;
    if (model && !this.knownModels()[model.id]) {
      this.knownModels.update((known) => ({ ...known, [model.id]: model }));
    }
    let maxEnd = Math.max(this.duration(), blockEnd);
    this.words.update((existing) => {
      const kept = existing.filter((w) => w.end <= blockStart + 1e-3 || w.start >= blockEnd - 1e-3);
      const added = newWords
        .filter((w) => w.text.trim().length > 0)
        .map((w) => {
          if (w.end > maxEnd) maxEnd = w.end;
          return {
            id: 0,
            text: w.text,
            start: w.start,
            end: w.end,
            speaker: w.speaker ?? 0,
            model: model?.id,
          };
        });
      const merged = [...kept, ...added].sort((a, b) => a.start - b.start);
      return merged.map((w, idx) => ({ ...w, id: idx }));
    });
    this.completedBlocks.update((blocks) => {
      const others = blocks.filter(
        (b) => !(Math.abs(b.start - blockStart) < 1e-3 && Math.abs(b.end - blockEnd) < 1e-3),
      );
      return [...others, { start: blockStart, end: blockEnd, model: model?.id }].sort(
        (a, b) => a.start - b.start,
      );
    });
    if (maxEnd > this.duration()) {
      this.duration.set(maxEnd);
    }
  }

  replaceRangeWords(
    docId: number,
    rangeStart: number,
    rangeEnd: number,
    newWords: Array<{ text: string; start: number; end: number; speaker?: number }>,
    model?: ProjectModel,
    modelLabel?: string,
  ): void {
    if (docId !== this.documentId()) return;
    if (rangeEnd <= rangeStart) return;

    const prevWords = this.words();
    const prevBlocks = this.completedBlocks();
    const prevCues = this.editedCues();
    const prevKnown = this.knownModels();

    const label = modelLabel
      ? `Retranscribed range with ${modelLabel}`
      : model?.key
        ? `Retranscribed range with ${model.key}`
        : 'Retranscribed range';

    this.rangeUndoStack.push({
      words: prevWords.map((w) => ({ ...w })),
      completedBlocks: prevBlocks.map((b) => ({ ...b })),
      editedCues: prevCues ? prevCues.map((c) => ({ ...c, lines: [...c.lines] })) : null,
      knownModels: { ...prevKnown },
      label,
    });
    if (this.rangeUndoStack.length > 20) {
      this.rangeUndoStack.shift();
    }
    this.canUndoRange.set(true);
    this.lastRangeAction.set(label);

    if (model && !prevKnown[model.id]) {
      this.knownModels.update((known) => ({ ...known, [model.id]: model }));
    }

    const eps = 1e-3;
    const isInside = (w: TranscriptWord) => w.end > rangeStart + eps && w.start < rangeEnd - eps;
    const replaced = prevWords.filter(isInside);
    const kept = prevWords.filter((w) => !isInside(w));

    let fallbackSpeaker = 0;
    if (replaced.length > 0) {
      fallbackSpeaker = replaced[0].speaker;
    } else if (kept.length > 0) {
      const before = kept.filter((w) => w.end <= rangeStart + eps);
      fallbackSpeaker = before.length > 0 ? before[before.length - 1].speaker : kept[0].speaker;
    }

    const added: TranscriptWord[] = newWords
      .filter((w) => w.text.trim().length > 0)
      .map((w) => ({
        id: 0,
        text: w.text,
        start: w.start,
        end: w.end,
        speaker: w.speaker ?? fallbackSpeaker,
        model: model?.id,
      }));

    const merged = [...kept, ...added]
      .sort((a, b) => a.start - b.start)
      .map((w, idx) => ({ ...w, id: idx }));

    this.words.set(merged);

    const nextBlocks: CompletedBlock[] = [];
    for (const b of prevBlocks) {
      if (b.end <= rangeStart + eps || b.start >= rangeEnd - eps) {
        nextBlocks.push(b);
      } else {
        if (b.start < rangeStart - eps) {
          nextBlocks.push({ ...b, end: rangeStart });
        }
        if (b.end > rangeEnd + eps) {
          nextBlocks.push({ ...b, start: rangeEnd });
        }
      }
    }
    nextBlocks.push({ start: rangeStart, end: rangeEnd, model: model?.id });
    nextBlocks.sort((a, b) => a.start - b.start);
    this.completedBlocks.set(nextBlocks);

    if (prevCues !== null) {
      const findWordIndex = (t: number, preferEnd: boolean): number => {
        if (!merged.length) return 0;
        let best = 0;
        let bestDiff = Infinity;
        for (let i = 0; i < merged.length; i++) {
          const wt = preferEnd ? merged[i].end : merged[i].start;
          const diff = Math.abs(wt - t);
          if (diff < bestDiff) {
            bestDiff = diff;
            best = i;
          }
        }
        return best;
      };

      const keptCues: EditableCue[] = prevCues
        .filter((c) => c.end <= rangeStart + eps || c.start >= rangeEnd - eps)
        .map((c) => {
          const from = findWordIndex(c.start, false);
          const to = Math.max(from, findWordIndex(c.end, true));
          return { ...c, lines: [...c.lines], from, to };
        });

      let nextCueId = prevCues.reduce((max, c) => Math.max(max, c.id), 0) + 1;
      const rangeCues: EditableCue[] = derivedCues(added).map((c) => {
        const from = findWordIndex(c.start, false);
        const to = Math.max(from, findWordIndex(c.end, true));
        return {
          ...c,
          id: nextCueId++,
          from,
          to,
        };
      });

      const nextCues = [...keptCues, ...rangeCues].sort((a, b) => a.start - b.start);
      this.editedCues.set(nextCues);
    }

    let maxEnd = Math.max(this.duration(), rangeEnd);
    for (const w of added) {
      if (w.end > maxEnd) maxEnd = w.end;
    }
    if (maxEnd > this.duration()) {
      this.duration.set(maxEnd);
    }

    const key = this.activeKey();
    if (key && this.mode() !== 'file') {
      void this.liveStore.updateSpeakers(key, this.words(), this.speakers());
      const cues = this.editedCues();
      if (cues) {
        void this.liveStore.updateCues(key, cues.map(toProjectCue));
      }
    }
  }

  undoRangeRetranscription(): boolean {
    const snap = this.rangeUndoStack.pop();
    if (!snap) return false;
    this.words.set(snap.words);
    this.completedBlocks.set(snap.completedBlocks);
    this.editedCues.set(snap.editedCues);
    this.knownModels.set(snap.knownModels);
    this.canUndoRange.set(this.rangeUndoStack.length > 0);
    this.lastRangeAction.set(
      this.rangeUndoStack.length > 0
        ? this.rangeUndoStack[this.rangeUndoStack.length - 1].label
        : null,
    );
    const key = this.activeKey();
    if (key && this.mode() !== 'file') {
      void this.liveStore.updateSpeakers(key, this.words(), this.speakers());
      const cues = this.editedCues();
      if (cues) {
        void this.liveStore.updateCues(key, cues.map(toProjectCue));
      }
    }
    return true;
  }

  appendWordsForDocument(
    docId: number,
    newWords: Array<{ text: string; start: number; end: number; speaker?: number }>,
  ): void {
    if (docId !== this.documentId()) return;
    this.appendWords(newWords);
  }

  markTurnBreak(): void {
    this.pendingTurnBreak = true;
  }

  pausePlayback(): void {
    if (this.audioEl && !this.audioEl.paused) {
      this.audioEl.pause();
    }
    this.playing.set(false);
  }

  appendWords(
    newWords: Array<{ text: string; start: number; end: number; speaker?: number }>,
  ): void {
    if (!newWords.length) return;
    let maxEnd = this.duration();
    this.words.update((existing) => {
      let nextId = existing.length > 0 ? existing[existing.length - 1].id + 1 : 0;
      const added: TranscriptWord[] = newWords
        .filter((w) => w.text.trim().length > 0)
        .map((w) => {
          if (w.end > maxEnd) maxEnd = w.end;
          return {
            id: nextId++,
            text: w.text,
            start: w.start,
            end: w.end,
            speaker: w.speaker ?? 0,
          };
        });
      if (added.length > 0 && this.pendingTurnBreak) {
        added[0].paragraphBreak = true;
        this.pendingTurnBreak = false;
      }
      if (added.length === 0) return existing;
      if (existing.length > 0 && added[0].start < existing[existing.length - 1].start) {
        return [...existing, ...added]
          .sort((a, b) => a.start - b.start)
          .map((w, idx) => ({ ...w, id: idx }));
      }
      return [...existing, ...added];
    });
    if (maxEnd > this.duration()) {
      this.duration.set(maxEnd);
    }
  }

  togglePlay(): void {
    if (!this.isVideo() && this.audioEl) {
      if (this.audioEl.paused) {
        void this.audioEl.play();
      } else {
        this.audioEl.pause();
      }
      return;
    }
    this.seek$.next(this.currentTime());
  }

  setPlaybackRate(rate: number): void {
    this.playbackRate.set(rate);
    if (this.audioEl) {
      this.audioEl.playbackRate = rate;
    }
  }

  seek(time: number): void {
    const dur = this.duration();
    const clamped = Math.max(0, dur > 0 ? Math.min(dur, time) : time);
    this.currentTime.set(clamped);
    if (!this.isVideo() && this.audioEl) {
      this.audioEl.currentTime = clamped;
    }
    this.seek$.next(clamped);
  }

  openRemoteAudio(title: string, url: string): void {
    this.stopAudioElement();
    this.releaseDocument();
    this.documentId.update((n) => n + 1);
    this.activeKey.set(null);
    this.isPartial.set(false);
    this.mode.set('saved');
    this.mediaName.set(title);
    this.file.set(null);
    this.objectUrl.set(url);
    this.isVideo.set(false);
    this.waveformPeaks.set(null);
    this.playing.set(false);
    this.currentTime.set(0);
    this.duration.set(0);
    this.words.set([]);
    this.completedBlocks.set([]);
    this.knownModels.set({});
    this.projectModel.set(null);
    this.speakers.set(['Speaker 1', 'Speaker 2']);
    this.attachAudioElement(url);
  }

  nextNonSilentTime(t: number): number | null {
    if (!this.skipPauses()) return null;
    const list = this.words();
    if (!list.length) return null;
    for (let i = 0; i < list.length - 1; i++) {
      const gapStart = list[i].end + 0.15;
      const gapEnd = list[i + 1].start - 0.1;
      if (gapEnd - gapStart > 0.8 && t >= gapStart && t < gapEnd) {
        return gapEnd;
      }
    }
    return null;
  }

  addSpeaker(): number {
    let newIndex = 0;
    this.speakers.update((list) => {
      newIndex = list.length;
      return [...list, `Speaker ${list.length + 1}`];
    });
    const key = this.activeKey();
    if (key && this.mode() !== 'file') {
      void this.liveStore.updateSpeakers(key, this.words(), this.speakers());
    }
    return newIndex;
  }

  assignWordRangeSpeaker(startId: number, endId: number, speakerIndex: number): void {
    this.pushSpeakerUndo(`Assigned selection to ${this.speakerName(speakerIndex)}`);
    const lo = Math.min(startId, endId);
    const hi = Math.max(startId, endId);
    this.words.update((list) =>
      list.map((w) =>
        w.id >= lo && w.id <= hi
          ? { ...w, speaker: speakerIndex, manualSpeaker: true, inherited: false }
          : w,
      ),
    );
    this.syncCueSpeakers();
    const key = this.activeKey();
    if (key && this.mode() !== 'file') {
      void this.liveStore.updateSpeakers(key, this.words(), this.speakers());
    }
  }

  /** Edited cues take their speaker from the first word they cover. */
  private syncCueSpeakers(): void {
    this.editedCues.update((cues) => {
      if (!cues) return cues;
      const words = this.words();
      return cues.map((c) => ({ ...c, speaker: words[c.from]?.speaker ?? c.speaker }));
    });
  }

  mergeSpeakers(fromIndex: number, toIndex: number): void {
    const list = this.speakers();
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= list.length ||
      toIndex >= list.length
    ) {
      return;
    }
    const targetAfterRemoval = toIndex > fromIndex ? toIndex - 1 : toIndex;
    this.pushSpeakerUndo(`Merged ${list[fromIndex]} into ${list[toIndex]}`);
    this.words.update((words) =>
      words.map((w) => {
        if (w.speaker === fromIndex) {
          return { ...w, speaker: targetAfterRemoval, manualSpeaker: true, inherited: false };
        }
        if (w.speaker > fromIndex) {
          return { ...w, speaker: w.speaker - 1 };
        }
        return w;
      }),
    );
    this.speakers.update((cur) => cur.filter((_, i) => i !== fromIndex));
    this.syncCueSpeakers();
    const key = this.activeKey();
    if (key && this.mode() !== 'file') {
      void this.liveStore.updateSpeakers(key, this.words(), this.speakers());
    }
  }

  mergeMultipleSpeakers(sourceIndices: readonly number[], targetIndex: number): void {
    const list = this.speakers();
    if (targetIndex < 0 || targetIndex >= list.length) return;
    const sources = new Set(
      sourceIndices.filter((i) => i !== targetIndex && i >= 0 && i < list.length),
    );
    if (sources.size === 0) return;
    this.pushSpeakerUndo(`Merged ${sources.size + 1} speakers into ${list[targetIndex]}`);
    const remap = new Map<number, number>();
    let nextIdx = 0;
    for (let i = 0; i < list.length; i++) {
      if (sources.has(i)) continue;
      remap.set(i, nextIdx++);
    }
    const targetAfter = remap.get(targetIndex) ?? 0;
    this.words.update((words) =>
      words.map((w) => {
        if (sources.has(w.speaker)) {
          return { ...w, speaker: targetAfter, manualSpeaker: true, inherited: false };
        }
        const mapped = remap.get(w.speaker);
        return mapped !== undefined && mapped !== w.speaker ? { ...w, speaker: mapped } : w;
      }),
    );
    this.speakers.update((cur) => cur.filter((_, i) => !sources.has(i)));
    this.syncCueSpeakers();
    const key = this.activeKey();
    if (key && this.mode() !== 'file') {
      void this.liveStore.updateSpeakers(key, this.words(), this.speakers());
    }
  }

  renameSpeaker(index: number, name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    const existing = this.speakers().findIndex(
      (item, i) => i !== index && item.trim().toLowerCase() === trimmed.toLowerCase(),
    );
    if (existing >= 0) {
      this.mergeSpeakers(index, existing);
      return;
    }
    this.pushSpeakerUndo(`Renamed ${this.speakerName(index)} to ${trimmed}`);
    this.speakers.update((list) => list.map((item, i) => (i === index ? trimmed : item)));
    const key = this.activeKey();
    if (key && this.mode() !== 'file') {
      void this.liveStore.updateSpeakers(key, this.words(), this.speakers());
    }
  }

  reassignTurnSpeaker(turn: TranscriptTurn, speakerIndex: number): void {
    this.pushSpeakerUndo(`Moved clip to ${this.speakerName(speakerIndex)}`);
    const ids = new Set(turn.words.map((w) => w.id));
    this.words.update((list) =>
      list.map((w) =>
        ids.has(w.id) ? { ...w, speaker: speakerIndex, manualSpeaker: true, inherited: false } : w,
      ),
    );
    this.syncCueSpeakers();
    const key = this.activeKey();
    if (key && this.mode() !== 'file') {
      void this.liveStore.updateSpeakers(key, this.words(), this.speakers());
    }
  }

  speakerName(index: number): string {
    return this.speakers()[index] ?? `Speaker ${index + 1}`;
  }

  buildSrt(includeSpeakers = this.includeSpeakerLabelsInSrt()): string {
    return formatSrt(this.cues(), {
      includeSpeakers,
      speakerNames: this.speakers(),
    });
  }

  buildJson(): string {
    return JSON.stringify(
      {
        title: this.mediaName(),
        speakers: this.speakers(),
        turns: this.turns().map((t) => ({
          speaker: t.speaker,
          start: t.start,
          end: t.end,
          text: t.words.map((w) => w.text).join(' '),
          words: t.words.map((w) => ({
            text: w.text,
            start: w.start,
            end: w.end,
            speaker: w.speaker,
            ...(w.inherited ? { inherited: true } : {}),
          })),
        })),
      },
      null,
      2,
    );
  }

  private attachAudioElement(url: string): void {
    if (typeof Audio === 'undefined') return;
    const el = new Audio(url);
    el.playbackRate = this.playbackRate();
    el.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(el.duration) && el.duration > 0) {
        this.duration.set(el.duration);
      }
    });
    el.addEventListener('timeupdate', () => {
      const skipTo = this.nextNonSilentTime(el.currentTime);
      if (skipTo !== null) {
        el.currentTime = skipTo;
        this.currentTime.set(skipTo);
        return;
      }
      this.currentTime.set(el.currentTime);
    });
    el.addEventListener('play', () => this.playing.set(true));
    el.addEventListener('pause', () => this.playing.set(false));
    el.addEventListener('ended', () => this.playing.set(false));
    this.audioEl = el;
  }

  private stopAudioElement(): void {
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.src = '';
      this.audioEl = null;
    }
  }

  private releaseDocument(): void {
    this.activeReference = null;
    // Close the outgoing session: flush any pending save, then release its
    // reference. Never blocks the incoming document.
    this.projects.closeCurrent();
    const prev = this.objectUrl();
    if (prev) {
      if (prev.startsWith('blob:')) {
        URL.revokeObjectURL(prev);
      }
      this.objectUrl.set(null);
    }
  }
}
