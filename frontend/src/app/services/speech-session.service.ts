import { Injectable, computed, inject, signal } from '@angular/core';
import { MediaSource } from '../utils/byte-source';
import { encodeWav16k, labelled, splitAudio } from '../utils/cues';
import { decodeAudio } from '../utils/decode';
import { EngineClient } from './engine-client.service';
import { Diarizer, LanguageClient } from './language-client.service';
import { MediaSessionService } from './media-session.service';
import { PackageClient } from './package-client.service';
import { ProjectModel } from './project-sync.service';
import { LiveRecordingStore } from './live-recording-store.service';

export type SpeechState =
  | 'idle'
  | 'connecting'
  | 'transcribing'
  | 'recording'
  | 'paused'
  | 'finalizing';
export type LiveSource = 'mic' | 'tab';

interface ServerEvent {
  type: 'ready' | 'partial' | 'final' | 'done' | 'cancelled' | 'error';
  id?: number;
  text?: string;
  start?: number;
  end?: number;
  words?: Array<{ text: string; start: number; end: number }>;
  timing?: {
    features?: number;
    encoder?: number;
    decoder?: number;
    align?: number;
    tokens?: number;
  };
  latencyMs?: number;
  message?: string;
  identity?: ProjectModel | null;
}

const TARGET_RATE = 16000;

@Injectable({ providedIn: 'root' })
export class SpeechSessionService {
  private readonly session = inject(MediaSessionService);
  private readonly engine = inject(EngineClient);
  private readonly liveStore = inject(LiveRecordingStore);
  private readonly langClient = inject(LanguageClient);
  private readonly packages = inject(PackageClient);

  readonly state = signal<SpeechState>('idle');
  readonly rangeBusy = signal(false);
  readonly rangeProgress = signal(0);
  readonly tentativeText = signal('');
  readonly error = signal<string | null>(null);
  readonly completedSeconds = signal(0);
  readonly totalSeconds = signal(0);
  readonly elapsedSeconds = signal(0);
  readonly inputLevel = signal(0);
  readonly audioInputs = signal<Array<{ deviceId: string; label: string }>>([]);

  readonly busy = computed(() => this.state() !== 'idle' && this.state() !== 'paused');
  readonly recording = computed(() => this.state() === 'recording');
  readonly paused = computed(() => this.state() === 'paused');

  async refreshAudioInputs(): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      this.audioInputs.set(
        devices
          .filter((d) => d.kind === 'audioinput')
          .map((d, i) => {
            const raw = (d.label || `Microphone ${i + 1}`)
              .replace(/^Default\s*-\s*/i, '')
              .replace(/^Communications\s*-\s*/i, '');
            const label = raw.replace(/^Microphone:\s*/i, '') || 'Default';
            return { deviceId: d.deviceId, label };
          }),
      );
    } catch {
      this.audioInputs.set([]);
    }
  }

  private socket: WebSocket | null = null;
  private cancelled = false;
  private jobSeq = 0;
  private mediaStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private elapsedTimer: ReturnType<typeof setInterval> | null = null;
  private livePcmChunks: Float32Array[] = [];
  private activeSaveKey: string | null = null;
  private activeModel = 'q4';
  /** Identity reported by the server for the running file transcription. */
  private runModel: ProjectModel | undefined;
  private activeDocId = 0;
  private finalizePromise: Promise<void> | null = null;
  private resolveFinalize: (() => void) | null = null;
  private liveDiarizer: Diarizer | null = null;
  private liveSamplesCount = 0;
  private livePeakTimer: ReturnType<typeof setInterval> | null = null;
  private liveBaseOffsetSec = 0;
  private liveBaseElapsedSec = 0;
  private pausing = false;
  private liveDiarizeChain: Promise<void> = Promise.resolve();
  private liveReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private liveReconnectAttempts = 0;

  private canDiarize(): boolean {
    if (!this.session.speakersEnabled()) return false;
    const v = this.packages.inventory()['voice'];
    if (!v || !v.size) return true; // allow trying if inventory not yet fetched
    return v.have >= v.size;
  }

  private sliceAudio(pcm: Float32Array, t0: number, t1: number): Float32Array {
    const a = Math.max(0, Math.floor(t0 * TARGET_RATE));
    const b = Math.min(pcm.length, Math.ceil(t1 * TARGET_RATE));
    return b > a ? pcm.subarray(a, b) : new Float32Array(0);
  }

  private sliceLiveAudio(t0: number, t1: number): Float32Array {
    const a = Math.max(0, Math.floor(t0 * TARGET_RATE));
    const b = Math.min(this.liveSamplesCount, Math.ceil(t1 * TARGET_RATE));
    if (b <= a) return new Float32Array(0);
    const out = new Float32Array(b - a);
    let offset = 0;
    let cursor = 0;
    for (const chunk of this.livePcmChunks) {
      const cStart = cursor;
      const cEnd = cursor + chunk.length;
      cursor = cEnd;
      if (cEnd <= a) continue;
      if (cStart >= b) break;
      const subStart = Math.max(0, a - cStart);
      const subEnd = Math.min(chunk.length, b - cStart);
      out.set(chunk.subarray(subStart, subEnd), offset);
      offset += subEnd - subStart;
    }
    return out;
  }

  async transcribeFile(source: MediaSource, resume = false): Promise<void> {
    if (this.busy()) return;
    const seq = ++this.jobSeq;
    const docId = this.session.documentId();
    this.activeDocId = docId;
    const opts = this.engine.activeSpeechOptions();
    this.activeModel = opts.model;
    this.error.set(null);
    this.tentativeText.set('');
    this.completedSeconds.set(0);
    this.totalSeconds.set(0);
    this.cancelled = false;
    if (!resume) this.session.clearWords();
    // Unfinished until every chunk is in; autosave must not record a running job as complete.
    this.session.isPartial.set(true);
    this.runModel = undefined;
    this.state.set('connecting');

    let pcm: Float32Array;
    try {
      pcm = await decodeAudio(source);
    } catch (err) {
      if (seq !== this.jobSeq) return;
      this.error.set(
        `Could not decode audio: ${err instanceof Error ? err.message : 'unsupported file'}`,
      );
      this.state.set('idle');
      return;
    }

    if (seq !== this.jobSeq || this.cancelled) return;

    this.session.setWaveformFromPcm(pcm);
    const totalSec = pcm.length / TARGET_RATE;
    this.totalSeconds.set(totalSec);
    if (this.session.duration() <= 0) {
      this.session.duration.set(totalSec);
    }

    try {
      const ws = await this.openSocket();
      if (seq !== this.jobSeq || this.cancelled) {
        ws.close();
        return;
      }
      this.socket = ws;

      const waitReady = this.waitForEvent(ws, (e) => e.type === 'ready' || e.type === 'error');
      const lang = this.session.language();
      const style = this.session.style();
      ws.send(
        JSON.stringify({
          type: 'start',
          model: opts.model,
          gpu: opts.gpu,
          half: opts.half,
          decoderGpu: opts.decoderGpu,
          language: lang === 'auto' ? null : lang,
          input: 'chunks',
          mode: style,
          timestamps: true,
          partial: true,
        }),
      );
      const ready = await waitReady;
      this.runModel = ready.identity ?? undefined;
      if (seq !== this.jobSeq || this.cancelled) return;
      if (ready.type === 'error') {
        throw new Error(ready.message || 'Server rejected transcription request');
      }

      this.state.set('transcribing');
      this.engine.rightNotice.set('Saving as it goes');
      const runStartedAt = performance.now();
      let accAudioSec = 0;
      let accFeat = 0;
      let accEnc = 0;
      let accDec = 0;
      let accAlign = 0;
      let accTokens = 0;
      const diarizer = this.canDiarize()
        ? new Diarizer(
            (slice) => this.langClient.embedVoice(slice),
            this.session.diarizationThreshold(),
          )
        : null;
      this.session.setDiarizer(diarizer);

      const allChunks = splitAudio(pcm, TARGET_RATE);
      const doneBlocks = resume ? this.session.completedBlocks() : [];
      const remaining = resume
        ? allChunks.filter((c) => {
            const cStart = c.start / TARGET_RATE;
            const cEnd = (c.start + c.audio.length) / TARGET_RATE;
            return !doneBlocks.some(
              (b) => Math.abs(b.start - cStart) < 1e-3 && Math.abs(b.end - cEnd) < 1e-3,
            );
          })
        : [...allChunks];
      let doneSec = totalSec - remaining.reduce((sum, c) => sum + c.audio.length / TARGET_RATE, 0);
      this.completedSeconds.set(doneSec);

      while (remaining.length > 0 && !this.cancelled && seq === this.jobSeq) {
        const playhead = this.session.currentTime();
        const afterIdx = remaining.findIndex(
          (c) => (c.start + c.audio.length) / TARGET_RATE > playhead,
        );
        const [chunk] = remaining.splice(afterIdx >= 0 ? afterIdx : 0, 1);
        if (chunk.audio.length < 320) continue;

        const offsetSec = chunk.start / TARGET_RATE;
        const endSec = (chunk.start + chunk.audio.length) / TARGET_RATE;
        const done = this.waitForFinalForChunk(ws, offsetSec, endSec, seq, docId, diarizer, pcm);
        ws.send(chunk.audio.slice().buffer);
        const finalMsg = await done;
        if (seq !== this.jobSeq || this.session.documentId() !== docId) return;
        const chunkSec = chunk.audio.length / TARGET_RATE;
        doneSec += chunkSec;
        accAudioSec += chunkSec;
        if (finalMsg?.timing) {
          accFeat += finalMsg.timing.features ?? 0;
          accEnc += finalMsg.timing.encoder ?? 0;
          accDec += finalMsg.timing.decoder ?? 0;
          accAlign += finalMsg.timing.align ?? 0;
          accTokens += finalMsg.timing.tokens ?? 0;
        }
        const wallSec = Math.max(0.05, (performance.now() - runStartedAt) / 1000);
        this.engine.lastTiming.set({
          audioSec: accAudioSec,
          wallSec,
          featuresMs: accFeat,
          encoderMs: accEnc,
          decoderMs: accDec,
          alignMs: accAlign,
          tokens: accTokens,
        });
        this.completedSeconds.set(Math.min(totalSec, doneSec));
        this.tentativeText.set('');
      }

      if (!this.cancelled && seq === this.jobSeq && this.session.documentId() === docId) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'end' }));
        }
        const allDone = remaining.length === 0;
        this.session.isPartial.set(!allDone);
        this.engine.rightNotice.set(allDone ? 'Project saved' : '');
      }
    } catch (err) {
      if (!this.cancelled && seq === this.jobSeq) {
        this.engine.rightNotice.set('');
        void this.engine.refresh();
        const rawMsg = err instanceof Error ? err.message : 'Transcription disconnected';
        this.error.set(
          /lost|closed|connect/i.test(rawMsg)
            ? 'The connection to the server was lost. Everything up to that point is saved.'
            : rawMsg,
        );
        if (this.session.words().length > 0 || this.session.completedBlocks().length > 0) {
          this.session.isPartial.set(true);
        }
      }
    } finally {
      if (seq === this.jobSeq) {
        this.cleanupSocket();
        this.tentativeText.set('');
        this.state.set('idle');
        if (this.cancelled || this.session.isPartial()) {
          this.engine.rightNotice.set('');
        }
      }
    }
  }

  async startLive(source: LiveSource = 'mic', deviceId?: string): Promise<void> {
    if (this.busy()) return;
    const seq = ++this.jobSeq;
    const docId = this.session.documentId();
    this.activeDocId = docId;
    const opts = this.engine.activeSpeechOptions();
    this.activeModel = opts.model;
    this.activeSaveKey = `live-${Date.now()}|${opts.model}|auto|verbatim`;
    this.finalizePromise = new Promise<void>((resolve) => {
      this.resolveFinalize = resolve;
    });
    this.session.activeKey.set(this.activeSaveKey);
    this.session.pendingLiveDecision.set(false);
    this.session.clearWords();
    this.session.currentTime.set(0);
    this.session.duration.set(0);
    this.session.waveformPeaks.set(null);
    this.livePcmChunks = [];
    this.liveSamplesCount = 0;
    this.liveBaseOffsetSec = 0;
    this.liveBaseElapsedSec = 0;
    this.pausing = false;
    this.liveDiarizeChain = Promise.resolve();
    this.liveReconnectAttempts = 0;
    this.liveDiarizer = this.canDiarize()
      ? new Diarizer(
          (slice) => this.langClient.embedVoice(slice),
          this.session.diarizationThreshold(),
        )
      : null;
    this.session.setDiarizer(this.liveDiarizer);
    this.error.set(null);
    this.tentativeText.set('');
    this.elapsedSeconds.set(0);
    this.inputLevel.set(0);
    this.cancelled = false;
    this.state.set('connecting');

    await this.connectLiveStream(seq, source, deviceId, false);
  }

  async resumeLive(source: LiveSource = 'mic', deviceId?: string): Promise<void> {
    if (this.state() !== 'paused') return;
    this.session.pausePlayback();
    this.session.markTurnBreak();
    const seq = ++this.jobSeq;
    this.pausing = false;
    this.liveBaseOffsetSec = this.liveSamplesCount / TARGET_RATE;
    this.liveBaseElapsedSec = Math.max(this.elapsedSeconds(), Math.floor(this.liveBaseOffsetSec));
    this.liveDiarizeChain = Promise.resolve();
    this.liveReconnectAttempts = 0;
    this.finalizePromise = new Promise<void>((resolve) => {
      this.resolveFinalize = resolve;
    });
    this.error.set(null);
    this.tentativeText.set('');
    this.inputLevel.set(0);
    this.cancelled = false;
    this.state.set('connecting');

    await this.connectLiveStream(seq, source, deviceId, true);
  }

  private async connectLiveStream(
    seq: number,
    source: LiveSource,
    deviceId: string | undefined,
    isResume: boolean,
  ): Promise<void> {
    const opts = this.engine.activeSpeechOptions();
    const fallbackState: SpeechState = isResume ? 'paused' : 'idle';
    let stream: MediaStream;
    try {
      if (source === 'tab') {
        stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
      } else {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: deviceId ? { deviceId: { exact: deviceId } } : true,
        });
      }
    } catch (err) {
      if (seq !== this.jobSeq) return;
      this.error.set(
        `Capture permission denied or unavailable: ${err instanceof Error ? err.message : source}`,
      );
      this.state.set(fallbackState);
      return;
    }

    if (seq !== this.jobSeq || this.cancelled) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      stream.getTracks().forEach((t) => t.stop());
      this.error.set('Selected source has no audio track.');
      this.state.set(fallbackState);
      return;
    }

    this.mediaStream = stream;
    audioTracks[0].addEventListener('ended', () => {
      if (this.state() === 'recording') {
        void this.stopLive();
      }
    });

    try {
      await this.openLiveSocket(seq);
      this.beginAudioStreaming(stream);
      this.state.set('recording');
      this.engine.rightNotice.set('');
      void this.refreshAudioInputs();
      const startedAt = Date.now();
      this.elapsedTimer = setInterval(() => {
        const elapsed = this.liveBaseElapsedSec + (Date.now() - startedAt) / 1000;
        this.elapsedSeconds.set(Math.floor(elapsed));
        if (this.liveSamplesCount > 0) {
          const recDur = this.liveSamplesCount / TARGET_RATE;
          this.session.duration.set(recDur);
          this.session.currentTime.set(recDur);
        }
      }, 400);
      this.livePeakTimer = setInterval(() => {
        if (this.liveSamplesCount > 0) {
          const recDur = this.liveSamplesCount / TARGET_RATE;
          const full = this.sliceLiveAudio(0, recDur);
          this.session.setWaveformFromPcm(
            full,
            Math.min(320, Math.max(40, Math.round(recDur * 8))),
          );
        }
      }, 700);
    } catch (err) {
      if (seq === this.jobSeq) {
        this.cleanupCapture();
        this.cleanupSocket();
        this.error.set(err instanceof Error ? err.message : 'Could not start live dictation');
        this.state.set(fallbackState);
      }
    }
  }

  async pauseLive(): Promise<void> {
    if (this.state() !== 'recording') return;
    this.pausing = true;
    this.state.set('finalizing');
    this.cleanupCapture();
    this.liveBaseElapsedSec = this.elapsedSeconds();
    this.liveBaseOffsetSec = this.liveSamplesCount / TARGET_RATE;
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ type: 'end' }));
      if (this.finalizePromise) {
        await this.finalizePromise;
      }
    } else {
      await this.finishPause();
    }
  }

  async stopLive(): Promise<void> {
    if (this.state() === 'paused') {
      await this.finalizeLiveRecording(true);
      return;
    }
    if (this.state() !== 'recording') {
      if (this.state() === 'finalizing' && this.finalizePromise) {
        await this.finalizePromise;
      }
      return;
    }
    this.pausing = false;
    this.state.set('finalizing');
    this.cleanupCapture();
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ type: 'end' }));
      if (this.finalizePromise) {
        await this.finalizePromise;
      }
    } else {
      await this.finalizeLiveRecording(!this.session.isPartial());
    }
  }

  cancel(): void {
    const wasRange = this.rangeBusy();
    const wasTranscribing = this.state() === 'transcribing';
    this.jobSeq++;
    this.cancelled = true;
    this.cleanupCapture();
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      try {
        this.socket.send(JSON.stringify({ type: 'cancel' }));
      } catch {
        // ignore
      }
    }
    this.cleanupSocket();
    this.tentativeText.set('');
    this.pausing = false;
    this.liveBaseOffsetSec = 0;
    this.liveBaseElapsedSec = 0;
    this.rangeBusy.set(false);
    this.rangeProgress.set(0);
    if (
      wasTranscribing &&
      !wasRange &&
      (this.session.words().length > 0 || this.session.completedBlocks().length > 0)
    ) {
      this.session.isPartial.set(true);
    }
    this.state.set('idle');
  }

  private handleLiveEvent(msg: ServerEvent): void {
    if (msg.type === 'partial') {
      this.tentativeText.set(msg.text ?? '');
      if (msg.latencyMs && msg.latencyMs > 0) {
        this.engine.lastTiming.set({
          audioSec: (msg.end ?? 1) - (msg.start ?? 0),
          wallSec: msg.latencyMs / 1000,
          featuresMs: msg.timing?.features ?? 0,
          encoderMs: msg.timing?.encoder ?? 0,
          decoderMs: msg.timing?.decoder ?? 0,
          alignMs: msg.timing?.align ?? 0,
          tokens: msg.timing?.tokens ?? 0,
          liveUpdateSec: msg.latencyMs / 1000,
        });
      }
    } else if (msg.type === 'final') {
      this.tentativeText.set('');
      this.liveReconnectAttempts = 0;
      const words = this.extractWords(msg, this.liveBaseOffsetSec);
      const docId = this.activeDocId;
      const diarizer = this.liveDiarizer;
      if (msg.latencyMs && msg.latencyMs > 0) {
        this.engine.lastTiming.set({
          audioSec: (msg.end ?? 1) - (msg.start ?? 0),
          wallSec: msg.latencyMs / 1000,
          featuresMs: msg.timing?.features ?? 0,
          encoderMs: msg.timing?.encoder ?? 0,
          decoderMs: msg.timing?.decoder ?? 0,
          alignMs: msg.timing?.align ?? 0,
          tokens: msg.timing?.tokens ?? 0,
          liveUpdateSec: msg.latencyMs / 1000,
        });
      }
      this.liveDiarizeChain = this.liveDiarizeChain
        .catch(() => undefined)
        .then(async () => {
          if (diarizer && words.length > 0) {
            try {
              await diarizer.labelWords(words, (t0, t1) => this.sliceLiveAudio(t0, t1));
            } catch {
              // keep default speaker on embedding failure
            }
          }
          if (this.session.documentId() === docId) {
            if (diarizer) {
              this.session.ensureSpeakerCount(diarizer.speakerCount());
            }
            this.session.appendWordsForDocument(docId, words);
          }
        });
    } else if (msg.type === 'ready') {
      this.liveReconnectAttempts = 0;
    } else if (msg.type === 'error') {
      this.error.set(msg.message ?? 'Live transcription error');
    } else if (msg.type === 'done' || msg.type === 'cancelled') {
      if (this.pausing) {
        void this.finishPause();
      } else {
        void this.finalizeLiveRecording(msg.type === 'done');
      }
    }
  }

  private async finishPause(): Promise<void> {
    if (this.state() === 'paused' && !this.resolveFinalize) return;
    this.pausing = false;
    this.tentativeText.set('');
    this.cleanupCapture();
    this.cleanupSocket();
    await this.liveDiarizeChain.catch(() => undefined);

    let wavBlob: Blob | undefined;
    if (this.livePcmChunks.length > 0) {
      const totalLen = this.livePcmChunks.reduce((sum, c) => sum + c.length, 0);
      const merged = new Float32Array(totalLen);
      let pos = 0;
      for (const chunk of this.livePcmChunks) {
        merged.set(chunk, pos);
        pos += chunk.length;
      }
      wavBlob = encodeWav16k(merged, TARGET_RATE);
      this.session.attachRecordedAudio(wavBlob, merged);
    }

    if (
      this.activeSaveKey &&
      (this.session.words().length > 0 || Boolean(wavBlob)) &&
      this.session.documentId() === this.activeDocId
    ) {
      const peaksArr = this.session.waveformPeaks();
      const peaks = peaksArr ? Array.from(peaksArr, (v) => Math.round(v * 1000) / 1000) : undefined;
      await this.liveStore.saveRecording(
        {
          key: this.activeSaveKey,
          name: this.session.mediaName() ?? 'Live recording',
          model: this.activeModel,
          complete: false,
          durationSec: this.session.duration(),
          undecidedLive: true,
        },
        this.session.words(),
        this.session.speakers(),
        { ...(wavBlob ? { audioBlob: wavBlob } : {}), ...(peaks ? { peaks } : {}) },
      );
    }

    this.state.set('paused');
    const done = this.resolveFinalize;
    this.resolveFinalize = null;
    this.finalizePromise = null;
    done?.();
  }

  private async finalizeLiveRecording(complete: boolean): Promise<void> {
    if (this.state() === 'idle' && !this.resolveFinalize) return;
    this.pausing = false;
    this.liveBaseOffsetSec = 0;
    this.liveBaseElapsedSec = 0;
    this.tentativeText.set('');
    this.cleanupCapture();
    this.cleanupSocket();
    await this.liveDiarizeChain.catch(() => undefined);

    let wavBlob: Blob | undefined;
    if (this.livePcmChunks.length > 0) {
      const totalLen = this.livePcmChunks.reduce((sum, c) => sum + c.length, 0);
      const merged = new Float32Array(totalLen);
      let pos = 0;
      for (const chunk of this.livePcmChunks) {
        merged.set(chunk, pos);
        pos += chunk.length;
      }
      this.livePcmChunks = [];
      this.liveSamplesCount = 0;
      wavBlob = encodeWav16k(merged, TARGET_RATE);
      this.session.attachRecordedAudio(wavBlob, merged);
      this.session.currentTime.set(0);
    }

    if (
      this.activeSaveKey &&
      (this.session.words().length > 0 || Boolean(wavBlob)) &&
      this.session.documentId() === this.activeDocId
    ) {
      this.session.pendingLiveDecision.set(true);
      const peaksArr = this.session.waveformPeaks();
      const peaks = peaksArr ? Array.from(peaksArr, (v) => Math.round(v * 1000) / 1000) : undefined;
      await this.liveStore.saveRecording(
        {
          key: this.activeSaveKey,
          name: this.session.mediaName() ?? 'Live recording',
          model: this.activeModel,
          complete,
          durationSec: this.session.duration(),
          undecidedLive: true,
        },
        this.session.words(),
        this.session.speakers(),
        { ...(wavBlob ? { audioBlob: wavBlob } : {}), ...(peaks ? { peaks } : {}) },
      );
    }

    this.state.set('idle');
    const done = this.resolveFinalize;
    this.resolveFinalize = null;
    this.finalizePromise = null;
    done?.();
  }

  private async openLiveSocket(seq: number): Promise<void> {
    const opts = this.engine.activeSpeechOptions();
    const ws = await this.openSocket();
    if (seq !== this.jobSeq || this.cancelled) {
      ws.close();
      return;
    }
    this.socket = ws;

    ws.onmessage = (ev) => {
      if (seq !== this.jobSeq) return;
      try {
        const msg = JSON.parse(String(ev.data)) as ServerEvent;
        this.handleLiveEvent(msg);
      } catch {
        // ignore malformed event
      }
    };
    ws.onerror = () => {
      // handled in onclose without stopping live audio capture
    };
    ws.onclose = () => {
      if (this.socket === ws) {
        this.socket = null;
      }
      if (seq !== this.jobSeq || this.cancelled) return;
      if (this.state() === 'finalizing') {
        if (this.pausing) {
          void this.finishPause();
        } else {
          void this.finalizeLiveRecording(false);
        }
        return;
      }
      if (this.state() === 'recording') {
        // Keep recording audio locally even if the transcription socket drops.
        this.liveBaseOffsetSec = this.liveSamplesCount / TARGET_RATE;
        this.session.markTurnBreak();
        this.scheduleLiveReconnect(seq);
      }
    };

    const lang = this.session.language();
    const style = this.session.style();
    ws.send(
      JSON.stringify({
        type: 'start',
        model: opts.model,
        gpu: opts.gpu,
        half: opts.half,
        decoderGpu: opts.decoderGpu,
        language: lang === 'auto' ? null : lang,
        input: 'live',
        mode: style,
        timestamps: true,
        partial: true,
      }),
    );
  }

  private scheduleLiveReconnect(seq: number): void {
    if (this.liveReconnectTimer) {
      clearTimeout(this.liveReconnectTimer);
      this.liveReconnectTimer = null;
    }
    if (this.liveReconnectAttempts >= 3) {
      this.session.isPartial.set(true);
      this.error.set(
        'Live transcription disconnected. Audio recording is still running — click Stop when finished.',
      );
      return;
    }
    const attempt = ++this.liveReconnectAttempts;
    const delayMs = 1500 * attempt;
    this.liveReconnectTimer = setTimeout(() => {
      this.liveReconnectTimer = null;
      if (seq !== this.jobSeq || this.cancelled || this.state() !== 'recording') return;
      void this.openLiveSocket(seq).catch(() => {
        if (seq === this.jobSeq && !this.cancelled && this.state() === 'recording') {
          this.scheduleLiveReconnect(seq);
        }
      });
    }, delayMs);
  }

  private beginAudioStreaming(stream: MediaStream): void {
    const ctx = new AudioContext();
    this.audioCtx = ctx;
    const src = ctx.createMediaStreamSource(stream);
    this.sourceNode = src;
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    this.processor = proc;
    const ratio = ctx.sampleRate / TARGET_RATE;

    proc.onaudioprocess = (event) => {
      if (this.state() !== 'recording') return;
      const input = event.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
      this.inputLevel.set(Math.min(1, Math.sqrt(sum / input.length) * 4));

      const outLen = Math.floor(input.length / ratio);
      if (outLen <= 0) return;
      const resampled = new Float32Array(outLen);
      for (let i = 0; i < outLen; i++) {
        const pos = i * ratio;
        const idx = Math.floor(pos);
        const frac = pos - idx;
        const s0 = input[Math.min(input.length - 1, idx)];
        const s1 = input[Math.min(input.length - 1, idx + 1)];
        resampled[i] = s0 + (s1 - s0) * frac;
      }
      this.livePcmChunks.push(resampled);
      this.liveSamplesCount += resampled.length;
      const ws = this.socket;
      // Backpressure protection: skip live frame if socket buffer exceeds 256 KB
      if (ws && ws.readyState === WebSocket.OPEN && ws.bufferedAmount <= 256 * 1024) {
        ws.send(resampled.buffer);
      }
    };

    src.connect(proc);
    proc.connect(ctx.destination);
  }

  private openSocket(): Promise<WebSocket> {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}/v1/audio/transcriptions`;
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => resolve(ws);
      ws.onerror = () => reject(new Error('Could not connect to /v1/audio/transcriptions'));
    });
  }

  private waitForEvent(
    ws: WebSocket,
    predicate: (msg: ServerEvent) => boolean,
  ): Promise<ServerEvent> {
    return new Promise((resolve, reject) => {
      const prevMessage = ws.onmessage;
      const prevClose = ws.onclose;
      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as ServerEvent;
        if (predicate(msg)) {
          ws.onmessage = prevMessage;
          ws.onclose = prevClose;
          resolve(msg);
        }
      };
      ws.onclose = () => reject(new Error('WebSocket closed unexpectedly'));
    });
  }

  async retranscribeRange(
    source: MediaSource,
    rangeStart: number,
    rangeEnd: number,
    model: string,
    modelLabel?: string,
  ): Promise<boolean> {
    if (this.busy() || rangeEnd <= rangeStart) return false;
    const seq = ++this.jobSeq;
    const docId = this.session.documentId();
    this.activeDocId = docId;
    const opts = this.engine.activeSpeechOptions();
    this.error.set(null);
    this.tentativeText.set('');
    this.cancelled = false;
    this.rangeProgress.set(0);
    this.rangeBusy.set(true);
    this.state.set('connecting');

    try {
      const pcm = await decodeAudio(source);
      if (seq !== this.jobSeq || this.cancelled || this.session.documentId() !== docId) {
        return false;
      }
      const slice = this.sliceAudio(pcm, rangeStart, rangeEnd);
      if (slice.length < 320) {
        this.error.set('Selected range is too short to transcribe.');
        return false;
      }

      const ws = await this.openSocket();
      if (seq !== this.jobSeq || this.cancelled || this.session.documentId() !== docId) {
        ws.close();
        return false;
      }
      this.socket = ws;

      const waitReady = this.waitForEvent(ws, (e) => e.type === 'ready' || e.type === 'error');
      const lang = this.session.language();
      const style = this.session.style();
      ws.send(
        JSON.stringify({
          type: 'start',
          model,
          gpu: opts.gpu,
          half: opts.half,
          decoderGpu: opts.decoderGpu,
          language: lang === 'auto' ? null : lang,
          input: 'chunks',
          mode: style,
          timestamps: true,
          partial: false,
        }),
      );
      const ready = await waitReady;
      const runModel = ready.identity ?? undefined;
      if (seq !== this.jobSeq || this.cancelled || this.session.documentId() !== docId) {
        return false;
      }
      if (ready.type === 'error') {
        throw new Error(ready.message || 'Server rejected range transcription request');
      }

      this.state.set('transcribing');
      const chunks = splitAudio(slice, TARGET_RATE);
      const totalSamples = chunks.reduce((sum, c) => sum + c.audio.length, 0);
      let doneSamples = 0;
      const collected: Array<{ text: string; start: number; end: number }> = [];

      for (const chunk of chunks) {
        if (this.cancelled || seq !== this.jobSeq || this.session.documentId() !== docId) {
          return false;
        }
        if (chunk.audio.length < 320) continue;
        const offsetSec = rangeStart + chunk.start / TARGET_RATE;
        const chunkDone = new Promise<ServerEvent | null>((resolve, reject) => {
          ws.onmessage = (ev) => {
            if (seq !== this.jobSeq) {
              resolve(null);
              return;
            }
            const msg = JSON.parse(String(ev.data)) as ServerEvent;
            if (msg.type === 'final') {
              resolve(msg);
            } else if (msg.type === 'error') {
              reject(new Error(msg.message ?? 'Range transcription error'));
            } else if (msg.type === 'cancelled') {
              resolve(null);
            }
          };
          ws.onclose = () => {
            if (this.cancelled || seq !== this.jobSeq) resolve(null);
            else reject(new Error('Connection lost during range transcription'));
          };
        });
        ws.send(chunk.audio.slice().buffer);
        const finalMsg = await chunkDone;
        if (!finalMsg || this.cancelled || seq !== this.jobSeq || this.session.documentId() !== docId) {
          return false;
        }
        collected.push(...this.extractWords(finalMsg, offsetSec));
        doneSamples += chunk.audio.length;
        this.rangeProgress.set(
          totalSamples > 0 ? Math.min(100, Math.round((doneSamples / totalSamples) * 100)) : 100,
        );
      }

      if (this.cancelled || seq !== this.jobSeq || this.session.documentId() !== docId) {
        return false;
      }

      this.session.replaceRangeWords(docId, rangeStart, rangeEnd, collected, runModel, modelLabel);
      return true;
    } catch (err) {
      if (seq === this.jobSeq && !this.cancelled) {
        this.error.set(
          err instanceof Error ? err.message : 'Could not retranscribe the selected range.',
        );
      }
      return false;
    } finally {
      this.cleanupSocket();
      if (seq === this.jobSeq) {
        this.rangeBusy.set(false);
        this.rangeProgress.set(0);
        this.tentativeText.set('');
        this.state.set('idle');
      }
    }
  }

  private waitForFinalForChunk(
    ws: WebSocket,
    offsetSec: number,
    endSec: number,
    seq: number,
    docId: number,
    diarizer: Diarizer | null,
    pcm: Float32Array,
  ): Promise<ServerEvent | null> {
    return new Promise((resolve, reject) => {
      ws.onmessage = (ev) => {
        if (seq !== this.jobSeq) {
          resolve(null);
          return;
        }
        const msg = JSON.parse(String(ev.data)) as ServerEvent;
        if (msg.type === 'partial') {
          this.tentativeText.set(msg.text ?? '');
        } else if (msg.type === 'final') {
          const words = this.extractWords(msg, offsetSec);
          const commit = () => {
            if (diarizer) {
              this.session.ensureSpeakerCount(diarizer.speakerCount());
            }
            this.session.insertBlockWords(docId, offsetSec, endSec, words, this.runModel);
            resolve(msg);
          };
          if (diarizer && words.length > 0) {
            void diarizer
              .labelWords(words, (t0, t1) => this.sliceAudio(pcm, t0, t1))
              .then(commit, commit);
          } else {
            commit();
          }
        } else if (msg.type === 'error') {
          reject(new Error(msg.message ?? 'Chunk transcription error'));
        } else if (msg.type === 'cancelled') {
          resolve(null);
        }
      };
      ws.onclose = () => {
        if (this.cancelled || seq !== this.jobSeq) resolve(null);
        else reject(new Error('Connection lost during transcription'));
      };
    });
  }

  private extractWords(
    msg: ServerEvent,
    offsetSec: number,
  ): Array<{ text: string; start: number; end: number }> {
    const timed = labelled(msg);
    if (timed.length > 0) {
      return timed.map((w) => ({
        text: w.text,
        start: w.start + offsetSec,
        end: w.end + offsetSec,
      }));
    }
    if (msg.words && msg.words.length > 0) {
      return msg.words.map((w) => ({
        text: w.text,
        start: w.start + offsetSec,
        end: w.end + offsetSec,
      }));
    }
    const text = (msg.text ?? '').trim();
    if (!text) return [];
    return [
      {
        text,
        start: (msg.start ?? 0) + offsetSec,
        end: (msg.end ?? (msg.start ?? 0) + 1) + offsetSec,
      },
    ];
  }

  private cleanupCapture(): void {
    if (this.liveReconnectTimer) {
      clearTimeout(this.liveReconnectTimer);
      this.liveReconnectTimer = null;
    }
    if (this.elapsedTimer) {
      clearInterval(this.elapsedTimer);
      this.elapsedTimer = null;
    }
    if (this.livePeakTimer) {
      clearInterval(this.livePeakTimer);
      this.livePeakTimer = null;
    }
    this.inputLevel.set(0);
    this.processor?.disconnect();
    this.processor = null;
    this.sourceNode?.disconnect();
    this.sourceNode = null;
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((t) => t.stop());
      this.mediaStream = null;
    }
  }

  private cleanupSocket(): void {
    if (this.socket) {
      try {
        this.socket.onclose = null;
        this.socket.onmessage = null;
        this.socket.onerror = null;
        this.socket.close();
      } catch {
        // ignore
      }
      this.socket = null;
    }
  }
}
