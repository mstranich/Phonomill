import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ReferenceMedia } from '../platform/platform.tokens';
import { MediaSessionService } from './media-session.service';
import { ProjectSync } from './project-sync.service';
import { EditableCue, parseSrt } from '../utils/subtitles';

const edited: EditableCue[] = [
  { id: 0, start: 0, end: 9, lines: ['stale'], from: 0, to: 0, speaker: 0 },
];

describe('cue edit document lifecycle', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
  });

  it('opening a saved document clears previous cue edits', () => {
    const session = TestBed.inject(MediaSessionService);
    session.setCues(edited);
    session.openSavedDocument(
      'k',
      'Doc',
      [{ id: 0, text: 'one', start: 0, end: 1, speaker: 0 }],
      ['Speaker 1'],
    );
    expect(session.editedCues()).toBeNull();
  });

  it('opening a live session clears previous cue edits', () => {
    const session = TestBed.inject(MediaSessionService);
    session.setCues(edited);
    session.openLiveSession('Take');
    expect(session.editedCues()).toBeNull();
  });

  it('opening a local file clears previous cue edits', () => {
    const session = TestBed.inject(MediaSessionService);
    session.setCues(edited);
    const create = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:clip') as unknown as typeof URL.createObjectURL;
    try {
      const file = new File([new Uint8Array(8)], 'clip.wav', { type: 'audio/wav' });
      session.openLocalFile(file);
    } finally {
      URL.createObjectURL = create;
    }
    expect(session.editedCues()).toBeNull();
  });

  it('cues fall back to buildCues when no edits are active', () => {
    const session = TestBed.inject(MediaSessionService);
    session.openSavedDocument(
      'k',
      'Doc',
      [
        { id: 0, text: 'Hello', start: 0, end: 1, speaker: 0 },
        { id: 1, text: 'world', start: 1.1, end: 2, speaker: 0 },
      ],
      ['Speaker 1'],
    );
    expect(session.cues().length).toBeGreaterThan(0);
    expect(session.editedCues()).toBeNull();
  });
});

describe('cue edit regressions', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const words = [
    { id: 0, text: 'Hello', start: 0, end: 1, speaker: 0 },
    { id: 1, text: 'world', start: 1.1, end: 2, speaker: 0 },
  ];

  it('falls back to derived cues when loaded edits reference missing words', async () => {
    vi.stubGlobal('fetch', async () => ({
      status: 200,
      ok: true,
      json: async () => ({
        version: 1,
        media: { name: 'clip.wav' },
        duration: 2,
        model: 'q4',
        language: 'auto',
        words,
        speakers: ['Speaker 1'],
        completed: [],
        complete: true,
        cues: [{ id: 0, start: 0, end: 2, lines: ['x'], from: 0, to: 99, speaker: 0 }],
        savedAt: 0,
        revision: 0,
      }),
    }));
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
    const session = TestBed.inject(MediaSessionService);
    const create = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:test') as unknown as typeof URL.createObjectURL;
    try {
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
      expect(session.editedCues()).toBeNull();
    } finally {
      URL.createObjectURL = create;
    }
  });

  it('reflects speaker reassignment in edited cues', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
    const session = TestBed.inject(MediaSessionService);
    session.openSavedDocument('k', 'Doc', words, ['Speaker 1', 'Speaker 2']);
    session.setCues([{ id: 0, start: 0, end: 1, lines: ['Hello'], from: 0, to: 0, speaker: 0 }]);
    session.assignWordRangeSpeaker(0, 0, 1);
    expect(session.editedCues()?.[0].speaker).toBe(1);
  });

  it('exports edited two-line cues through an SRT round trip', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
    const session = TestBed.inject(MediaSessionService);
    session.openSavedDocument('k', 'Doc', words, ['Speaker 1']);
    session.setCues([
      { id: 0, start: 0, end: 1.234, lines: ['Hello', 'world'], from: 0, to: 1, speaker: 0 },
    ]);
    const parsed = parseSrt(session.buildSrt());
    expect(parsed.length).toBe(1);
    expect(parsed[0].start).toBe(0);
    expect(parsed[0].end).toBe(1.234);
    expect(parsed[0].text).toBe('Hello\nworld');
  });
});

describe('opening an unedited project writes nothing', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const stored = (cues: unknown[], language = 'auto'): Record<string, unknown> => ({
    version: 1,
    media: { name: 'clip.wav' },
    duration: 2,
    model: 'q4',
    language,
    words: [
      { text: 'Hello', start: 0, end: 1, speaker: 0 },
      { text: 'world', start: 1.1, end: 2, speaker: 0 },
    ],
    speakers: ['Speaker 1'],
    completed: [],
    complete: true,
    cues,
    savedAt: 0,
    revision: 0,
  });

  const openStored = async (cues: unknown[], language = 'auto'): Promise<unknown[]> => {
    const puts: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        puts.push(init.body);
        return { status: 200, ok: true, json: async () => stored(cues, language) } as Response;
      }
      return { status: 200, ok: true, json: async () => stored(cues, language) } as Response;
    });
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
    const session = TestBed.inject(MediaSessionService);
    const sync = TestBed.inject(ProjectSync);
    const create = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:test') as unknown as typeof URL.createObjectURL;
    try {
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
      await sync.flush();
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      URL.createObjectURL = create;
    }
    return puts;
  };

  it('does not PUT when the stored project has cues []', async () => {
    const puts = await openStored([]);
    expect(puts).toHaveLength(0);
  });

  it('does not PUT when the stored project has cues', async () => {
    const cues = [{ id: 0, start: 0, end: 2, lines: ['Hello world'], from: 0, to: 1, speaker: 0 }];
    const puts = await openStored(cues);
    expect(puts).toHaveLength(0);
  });

  it('falls back to detection when the project has no language', async () => {
    await openStored([], '');
    expect(TestBed.inject(MediaSessionService).language()).toBe('auto');
  });
});
