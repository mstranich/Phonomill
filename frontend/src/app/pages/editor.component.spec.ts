import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PLATFORM_ADAPTER, PlatformAdapter } from '../platform/platform.tokens';
import { EngineClient } from '../services/engine-client.service';
import { MediaSessionService } from '../services/media-session.service';
import { SpeechSessionService } from '../services/speech-session.service';
import { EditorComponent } from './editor.component';

const nano = { id: 'n1', key: 'q4', repo: 'org/nano', revision: 'r1' };
const large = { id: 'l1', key: 'large-q4', repo: 'org/large', revision: 'r2' };

describe('EditorComponent resume with another model', () => {
  let editor: {
    resumeFile(): void;
    resumeWithStartedModel(): Promise<void>;
    resumeMissingWithSelected(): void;
    retranscribeWithSelected(): void;
    modelChoice(): { started: string; selected: string } | null;
    wordsModelTitle(words: readonly { model?: string }[]): string | null;
    cueModelTitle(cue: { from: number; to: number }): string | null;
    trackClipTitle(turn: { words: readonly { model?: string }[] }): string;
  };
  let engine: EngineClient;
  let speech: SpeechSessionService;
  let session: MediaSessionService;
  let transcribe: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    const platform: PlatformAdapter = {
      target: 'browser',
      openMedia: vi.fn().mockResolvedValue(null),
      getCaptureCapabilities: vi.fn().mockResolvedValue({ microphone: true, tabAudio: true }),
      save: vi.fn().mockResolvedValue(true),
    };
    await TestBed.configureTestingModule({
      imports: [EditorComponent],
      providers: [
        provideHttpClient(),
        provideRouter([]),
        { provide: PLATFORM_ADAPTER, useValue: platform },
      ],
    }).compileComponents();
    editor = TestBed.createComponent(EditorComponent).componentInstance as unknown as typeof editor;
    engine = TestBed.inject(EngineClient);
    speech = TestBed.inject(SpeechSessionService);
    session = TestBed.inject(MediaSessionService);
    URL.createObjectURL = vi.fn(() => 'blob:x') as unknown as typeof URL.createObjectURL;
    session.openLocalFile(new File([new Uint8Array(8)], 'clip.wav', { type: 'audio/wav' }));
    session.insertBlockWords(session.documentId(), 0, 2, [{ text: 'one', start: 0, end: 1 }], nano);
    session.isPartial.set(true);
    transcribe = vi.spyOn(speech, 'transcribeFile').mockResolvedValue();
    engine.engine.set({ selected: { model: 'large-q4' } } as never);
  });

  it('asks before resuming with a model other than the one that started the file', () => {
    editor.resumeFile();
    expect(editor.modelChoice()).toEqual({ started: 'q4', selected: 'large-q4' });
    expect(transcribe).not.toHaveBeenCalled();
  });

  it('loads the starting model, then resumes', async () => {
    const load = vi.spyOn(engine, 'load').mockResolvedValue(true);
    editor.resumeFile();
    await editor.resumeWithStartedModel();
    expect(load.mock.calls[0][0].model).toBe('q4');
    expect(transcribe).toHaveBeenCalledWith(expect.anything(), true);
  });

  it('starts over with the selected model', () => {
    editor.resumeFile();
    editor.retranscribeWithSelected();
    expect(transcribe).toHaveBeenCalledWith(expect.anything(), false);
    expect(editor.modelChoice()).toBeNull();
  });

  it('resumes directly with the same model', () => {
    engine.engine.set({ selected: { model: 'q4' } } as never);
    editor.resumeFile();
    expect(editor.modelChoice()).toBeNull();
    expect(transcribe).toHaveBeenCalledWith(expect.anything(), true);
  });

  it('resumes only missing parts with the selected model after the mismatch prompt', () => {
    editor.resumeFile();
    editor.resumeMissingWithSelected();
    expect(transcribe).toHaveBeenCalledWith(expect.anything(), true);
    expect(editor.modelChoice()).toBeNull();
  });

  it('shows human-readable model names on hover without exposing identifiers', () => {
    session.insertBlockWords(session.documentId(), 2, 4, [{ text: 'two', start: 2, end: 3 }], large);
    const words = session.words();
    expect(editor.wordsModelTitle([words[0]])).toBe('Nano');
    expect(editor.wordsModelTitle([words[1]])).toBe('Cohere Transcribe 2B');
    expect(editor.cueModelTitle({ from: 0, to: 2 })).toBe('Nano, Cohere Transcribe 2B');
    expect(editor.trackClipTitle({ words })).toBe(
      'Nano, Cohere Transcribe 2B · Click to play · Shift-click to change speaker',
    );
    expect(editor.cueModelTitle({ from: 0, to: 2 })).not.toContain('n1');
    expect(editor.cueModelTitle({ from: 0, to: 2 })).not.toContain('l1');
  });
});
