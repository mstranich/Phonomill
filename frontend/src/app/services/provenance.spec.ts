import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { blockModelKeys, packModels, unpackModel } from '../utils/provenance';
import { MediaSessionService } from './media-session.service';
import { ProjectDoc, ProjectModel, ProjectSync } from './project-sync.service';
import { SessionStore } from './session-store.service';
import { SpeechSessionService } from './speech-session.service';

const nano: ProjectModel = { id: 'n1', key: 'q4', repo: 'org/nano', revision: 'r1' };
const large: ProjectModel = { id: 'l1', key: 'large-q4', repo: 'org/large', revision: 'r2' };

function stored(): ProjectDoc {
  return {
    version: 1,
    media: { name: 'clip.wav' },
    duration: 4,
    model: 'q4',
    models: [nano],
    language: 'auto',
    words: [{ text: 'one', start: 0.1, end: 0.5, speaker: 0, model: 0 }],
    speakers: ['Speaker 1'],
    completed: [{ start: 0, end: 2, model: 0 }],
    complete: false,
    savedAt: 0,
    revision: 3,
  };
}

async function openStored(doc: ProjectDoc): Promise<MediaSessionService> {
  vi.stubGlobal('fetch', async () => ({ status: 200, ok: true, json: async () => doc }));
  TestBed.configureTestingModule({ providers: [provideHttpClient()] });
  const session = TestBed.inject(MediaSessionService);
  URL.createObjectURL = vi.fn(() => 'blob:test') as unknown as typeof URL.createObjectURL;
  session.openReference({
    source: 'reference',
    name: 'clip.wav',
    ref: 'rA',
    url: '/api/media/rA',
    size: 10,
    video: false,
    release: vi.fn(),
  });
  await new Promise((r) => setTimeout(r, 0));
  return session;
}

describe('model provenance', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('packs words and blocks into an indexed models list and back', () => {
    const known = { n1: nano, l1: large };
    const words = [{ model: 'l1' }, { model: 'n1' }, {}];
    const blocks = [{ model: 'n1' }, { model: 'l1' }];
    const packed = packModels(words, blocks, known);
    expect(packed.models).toEqual([nano, large]);
    expect(words.map(packed.word)).toEqual([{ model: 1 }, { model: 0 }, {}]);
    expect(unpackModel(packed.models, 1)).toBe('l1');
    expect(unpackModel(undefined, 0)).toBeUndefined();
    expect(blockModelKeys(blocks, known)).toEqual(['q4', 'large-q4']);
  });

  it('keeps the starting model and records the new one when another model adds a block', async () => {
    const session = await openStored(stored());
    const projects = TestBed.inject(ProjectSync);
    const schedule = vi.spyOn(projects, 'schedule');
    expect(session.transcribedWith()).toEqual(['q4']);
    expect(session.words()[0].model).toBe('n1');

    session.insertBlockWords(
      session.documentId(),
      2,
      4,
      [{ text: 'two', start: 2.1, end: 2.6 }],
      large,
    );
    TestBed.tick();
    const doc = schedule.mock.lastCall![0];
    expect(doc.model).toBe('q4');
    expect(doc.models).toEqual([nano, large]);
    expect(doc.words.map((w) => w.model)).toEqual([0, 1]);
    expect(doc.completed.map((b) => b.model)).toEqual([0, 1]);
    expect(session.transcribedWith()).toEqual(['q4', 'large-q4']);
  });

  it('treats an older project without model data as made by its stored model', async () => {
    const doc = stored();
    delete doc.models;
    doc.words = doc.words.map(({ model: _m, ...w }) => w);
    doc.completed = doc.completed.map(({ model: _m, ...b }) => b);
    const session = await openStored(doc);
    expect(session.transcribedWith()).toEqual(['q4']);
  });

  it('marks a running transcription unfinished and tags its words with the server model', async () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
    const speech = TestBed.inject(SpeechSessionService);
    const session = TestBed.inject(MediaSessionService);
    const store = TestBed.inject(SessionStore);
    vi.spyOn(store, 'saveTranscript').mockResolvedValue();
    vi.spyOn(store, 'fingerprint').mockResolvedValue('fp');
    const partialAtFinal: boolean[] = [];
    const fakeWs = {
      readyState: WebSocket.OPEN,
      onmessage: null as ((ev: { data: string }) => void) | null,
      onclose: null,
      onerror: null,
      send: vi.fn((payload: string | ArrayBuffer) => {
        if (typeof payload === 'string') {
          if ((JSON.parse(payload) as { type: string }).type === 'start') {
            queueMicrotask(() =>
              fakeWs.onmessage?.({
                data: JSON.stringify({ type: 'ready', model: 'large-q4', identity: large }),
              }),
            );
          }
          return;
        }
        partialAtFinal.push(session.isPartial());
        queueMicrotask(() =>
          fakeWs.onmessage?.({
            data: JSON.stringify({
              type: 'final',
              text: 'Hi.',
              words: [{ text: 'Hi', start: 0.1, end: 0.4 }],
            }),
          }),
        );
      }),
      close: vi.fn(),
    };
    const pcm = new Float32Array(16000 * 70);
    const origCtx = globalThis.AudioContext;
    globalThis.AudioContext = class {
      decodeAudioData = vi.fn().mockResolvedValue({
        numberOfChannels: 1,
        length: pcm.length,
        getChannelData: () => pcm,
      });
      close = vi.fn().mockResolvedValue(undefined);
    } as unknown as typeof AudioContext;
    vi.spyOn(
      speech as unknown as { openSocket: () => Promise<WebSocket> },
      'openSocket',
    ).mockResolvedValue(fakeWs as unknown as WebSocket);
    URL.createObjectURL = vi.fn(() => 'blob:clip') as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
    try {
      const file = new File([new Uint8Array(64)], 'clip.wav', { type: 'audio/wav' });
      session.openLocalFile(file);
      await speech.transcribeFile(file, false);
      expect(partialAtFinal.length).toBeGreaterThan(1);
      expect(partialAtFinal.every(Boolean)).toBe(true);
      expect(session.isPartial()).toBe(false);
      expect(session.words().every((w) => w.model === 'l1')).toBe(true);
      expect(session.transcribedWith()).toEqual(['large-q4']);
    } finally {
      globalThis.AudioContext = origCtx;
    }
  });
});
