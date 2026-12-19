import { Injectable, computed, inject, signal } from '@angular/core';
import { encodeWav16k, labelled, splitAudio } from '../utils/cues';
import { decodeAudio } from '../utils/decode';
import { EngineClient } from './engine-client.service';
import { MediaSessionService } from './media-session.service';
import { SessionStore } from './session-store.service';

export type SpeechState = 'idle' | 'connecting' | 'transcribing' | 'recording' | 'finalizing';
export type LiveSource = 'mic' | 'tab';

interface ServerEvent {
  type: 'ready' | 'partial' | 'final' | 'done' | 'cancelled' | 'error';
  id?: number;
  text?: string;
  start?: number;
  end?: number;
  words?: Array<{ text: string; start: number; end: number }>;
  message?: string;
}

const TARGET_RATE = 16000;

@Injectable({ providedIn: 'root' })
export class SpeechSessionService {
  private readonly session = inject(MediaSessionService);
  private readonly engine = inject(EngineClient);
  private readonly store = inject(SessionStore);

  readonly state = signal<SpeechState>('idle');
  readonly tentativeText = signal('');
  readonly error = signal<string | null>(null);
  readonly completedSeconds = signal(0);
  readonly totalSeconds = signal(0);
  readonly elapsedSeconds = signal(0);
  readonly inputLevel = signal(0);

  readonly busy = computed(() => this.state() !== 'idle');
  readonly recording = computed(() => this.state() === 'recording');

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
  private activeDocId = 0;
  private finalizePromise: Promise<void> | null = null;
  private resolveFinalize: (() => void) | null = null;

  async transcribeFile(file: File, resume = false): Promise<void> {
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
    if (!resume) {
      this.session.clearWords();
      this.session.isPartial.set(false);
    }
    this.state.set('connecting');

    let pcm: Float32Array;
    try {
      pcm = await decodeAudio(file);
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
    const peaksArr = this.session.waveformPeaks();
    const peaks = peaksArr ? Array.from(peaksArr, (v) => Math.round(v * 1000) / 1000) : undefined;
    const totalSec = pcm.length / TARGET_RATE;
    this.totalSeconds.set(totalSec);
    if (this.session.duration() <= 0) {
      this.session.duration.set(totalSec);
    }

    const fp = await this.store.fingerprint(file).catch(() => `${file.name}-${file.size}`);
    const saveKey = `${fp}|${opts.model}|auto|verbatim`;
    this.activeSaveKey = saveKey;
    this.session.activeKey.set(saveKey);

    try {
      const ws = await this.openSocket();
      if (seq !== this.jobSeq || this.cancelled) {
        ws.close();
        return;
      }
      this.socket = ws;

      const waitReady = this.waitForEvent(ws, (e) => e.type === 'ready' || e.type === 'error');
      ws.send(
        JSON.stringify({
          type: 'start',
          model: opts.model,
          gpu: opts.gpu,
          half: opts.half,
          decoderGpu: opts.decoderGpu,
          input: 'chunks',
          mode: 'verbatim',
          timestamps: true,
          partial: true,
        }),
      );
      const ready = await waitReady;
      if (seq !== this.jobSeq || this.cancelled) return;
      if (ready.type === 'error') {
        throw new Error(ready.message || 'Server rejected transcription request');
      }

      this.state.set('transcribing');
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
        const done = this.waitForFinalForChunk(ws, offsetSec, endSec, seq, docId);
        ws.send(chunk.audio.slice().buffer);
        await done;
        if (seq !== this.jobSeq || this.session.documentId() !== docId) return;
        doneSec += chunk.audio.length / TARGET_RATE;
        this.completedSeconds.set(Math.min(totalSec, doneSec));
        this.tentativeText.set('');
        void this.store.saveTranscript(
          { key: saveKey, name: file.name, model: opts.model, complete: false },
          this.session.words(),
          this.session.speakers(),
          { preserveComplete: true, peaks, completedBlocks: this.session.completedBlocks() },
        );
      }

      if (!this.cancelled && seq === this.jobSeq && this.session.documentId() === docId) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'end' }));
        }
        const allDone = remaining.length === 0;
        this.session.isPartial.set(!allDone);
        await this.store.saveTranscript(
          { key: saveKey, name: file.name, model: opts.model, complete: allDone },
          this.session.words(),
          this.session.speakers(),
          { peaks, completedBlocks: this.session.completedBlocks() },
        );
      }
    } catch (err) {
      if (!this.cancelled && seq === this.jobSeq) {
        this.error.set(err instanceof Error ? err.message : 'Transcription disconnected');
      }
    } finally {
      if (seq === this.jobSeq) {
        this.cleanupSocket();
        this.tentativeText.set('');
        this.state.set('idle');
      }
    }
  }

  async startLive(source: LiveSource = 'mic'): Promise<void> {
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
    this.session.clearWords();
    this.session.currentTime.set(0);
    this.session.duration.set(0);
    this.livePcmChunks = [];
    this.error.set(null);
    this.tentativeText.set('');
    this.elapsedSeconds.set(0);
    this.inputLevel.set(0);
    this.cancelled = false;
    this.state.set('connecting');

    let stream: MediaStream;
    try {
      if (source === 'tab') {
        stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
      } else {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
    } catch (err) {
      if (seq !== this.jobSeq) return;
      this.error.set(
        `Capture permission denied or unavailable: ${err instanceof Error ? err.message : source}`,
      );
      this.state.set('idle');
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
      this.state.set('idle');
      return;
    }

    this.mediaStream = stream;
    audioTracks[0].addEventListener('ended', () => {
      if (this.state() === 'recording') {
        void this.stopLive();
      }
    });

    try {
      const ws = await this.openSocket();
      if (seq !== this.jobSeq || this.cancelled) {
        ws.close();
        this.cleanupCapture();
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
        if (seq === this.jobSeq) this.error.set('Live WebSocket connection error.');
      };
      ws.onclose = () => {
        if (
          seq === this.jobSeq &&
          (this.state() === 'recording' || this.state() === 'finalizing')
        ) {
          void this.finalizeLiveRecording(false);
        }
      };

      ws.send(
        JSON.stringify({
          type: 'start',
          model: opts.model,
          gpu: opts.gpu,
          half: opts.half,
          decoderGpu: opts.decoderGpu,
          input: 'live',
          mode: 'verbatim',
          timestamps: true,
          partial: true,
        }),
      );

      this.beginAudioStreaming(stream, ws);
      this.state.set('recording');
      const startedAt = Date.now();
      this.elapsedTimer = setInterval(() => {
        this.elapsedSeconds.set(Math.floor((Date.now() - startedAt) / 1000));
      }, 500);
    } catch (err) {
      if (seq === this.jobSeq) {
        this.cleanupCapture();
        this.cleanupSocket();
        this.error.set(err instanceof Error ? err.message : 'Could not start live dictation');
        this.state.set('idle');
      }
    }
  }

  async stopLive(): Promise<void> {
    if (this.state() !== 'recording') {
      if (this.state() === 'finalizing' && this.finalizePromise) {
        await this.finalizePromise;
      }
      return;
    }
    this.state.set('finalizing');
    this.cleanupCapture();
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ type: 'end' }));
      if (this.finalizePromise) {
        await this.finalizePromise;
      }
    } else {
      await this.finalizeLiveRecording(true);
    }
  }

  cancel(): void {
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
    if (
      wasTranscribing &&
      (this.session.words().length > 0 || this.session.completedBlocks().length > 0)
    ) {
      this.session.isPartial.set(true);
    }
    this.state.set('idle');
  }

  private handleLiveEvent(msg: ServerEvent): void {
    if (msg.type === 'partial') {
      this.tentativeText.set(msg.text ?? '');
    } else if (msg.type === 'final') {
      this.tentativeText.set('');
      const words = this.extractWords(msg, 0);
      this.session.appendWordsForDocument(this.activeDocId, words);
    } else if (msg.type === 'error') {
      this.error.set(msg.message ?? 'Live transcription error');
    } else if (msg.type === 'done' || msg.type === 'cancelled') {
      void this.finalizeLiveRecording(msg.type === 'done');
    }
  }

  private async finalizeLiveRecording(complete: boolean): Promise<void> {
    if (this.state() === 'idle' && !this.resolveFinalize) return;
    this.tentativeText.set('');
    this.cleanupCapture();
    this.cleanupSocket();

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
      await this.store.saveTranscript(
        {
          key: this.activeSaveKey,
          name: this.session.mediaName() ?? 'Live recording',
          model: this.activeModel,
          complete,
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

  private beginAudioStreaming(stream: MediaStream, ws: WebSocket): void {
    const ctx = new AudioContext();
    this.audioCtx = ctx;
    const src = ctx.createMediaStreamSource(stream);
    this.sourceNode = src;
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    this.processor = proc;
    const ratio = ctx.sampleRate / TARGET_RATE;

    proc.onaudioprocess = (event) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const input = event.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
      this.inputLevel.set(Math.min(1, Math.sqrt(sum / input.length) * 4));

      const outLen = Math.floor(input.length / ratio);
      if (outLen <= 0) return;
      const resampled = new Float32Array(outLen);
      for (let i = 0; i < outLen; i++) {
        resampled[i] = input[Math.min(input.length - 1, Math.floor(i * ratio))];
      }
      this.livePcmChunks.push(resampled);
      ws.send(resampled.buffer);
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

  private waitForFinalForChunk(
    ws: WebSocket,
    offsetSec: number,
    endSec: number,
    seq: number,
    docId: number,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      ws.onmessage = (ev) => {
        if (seq !== this.jobSeq) {
          resolve();
          return;
        }
        const msg = JSON.parse(String(ev.data)) as ServerEvent;
        if (msg.type === 'partial') {
          this.tentativeText.set(msg.text ?? '');
        } else if (msg.type === 'final') {
          const words = this.extractWords(msg, offsetSec);
          this.session.insertBlockWords(docId, offsetSec, endSec, words);
          resolve();
        } else if (msg.type === 'error') {
          reject(new Error(msg.message ?? 'Chunk transcription error'));
        } else if (msg.type === 'cancelled') {
          resolve();
        }
      };
      ws.onclose = () => {
        if (this.cancelled || seq !== this.jobSeq) resolve();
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
    if (this.elapsedTimer) {
      clearInterval(this.elapsedTimer);
      this.elapsedTimer = null;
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
