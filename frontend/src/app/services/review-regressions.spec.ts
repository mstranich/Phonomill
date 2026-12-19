import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { MediaSessionService } from './media-session.service';
import { SessionStore, parseLegacyTranscript } from './session-store.service';
import { SpeechSessionService } from './speech-session.service';

describe('Review regressions (C1-C3, E1-E7)', () => {
  it('C1: renameSpeaker calls updateSpeakers with activeKey', () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient()],
    });
    const store = TestBed.inject(SessionStore);
    const session = TestBed.inject(MediaSessionService);
    const spy = vi.spyOn(store, 'updateSpeakers').mockResolvedValue();

    session.openSavedDocument(
      'doc-key',
      'Sample',
      [
        { id: 0, text: 'one', start: 0, end: 1, speaker: 0 },
        { id: 1, text: 'two', start: 1, end: 2, speaker: 0 },
      ],
      ['Speaker 1', 'Speaker 2'],
    );
    session.renameSpeaker(0, 'Alice');
    expect(spy).toHaveBeenCalledWith('doc-key', session.words(), ['Alice', 'Speaker 2']);
  });

  it('C3: stale documentId writes are ignored when document changes', () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient()],
    });
    const session = TestBed.inject(MediaSessionService);
    session.openLiveSession('Take 1');
    const oldDocId = session.documentId();

    session.openLiveSession('Take 2');
    expect(session.documentId()).toBeGreaterThan(oldDocId);

    session.appendWordsForDocument(oldDocId, [{ text: 'stale', start: 0, end: 1 }]);
    expect(session.words().length).toBe(0);

    session.appendWordsForDocument(session.documentId(), [{ text: 'fresh', start: 0, end: 1 }]);
    expect(session.words().length).toBe(1);
    expect(session.words()[0].text).toBe('fresh');
  });

  it('C2: SpeechSessionService stopLive awaits finalization latch', async () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient()],
    });
    const speech = TestBed.inject(SpeechSessionService);
    const session = TestBed.inject(MediaSessionService);
    session.openLiveSession('Live test');

    let settled = false;
    const fakeWs = {
      readyState: WebSocket.OPEN,
      send: vi.fn(),
      close: vi.fn(),
    } as unknown as WebSocket;

    const priv = speech as unknown as {
      socket: WebSocket | null;
      state: { set(v: string): void };
      finalizePromise: Promise<void> | null;
      resolveFinalize: (() => void) | null;
    };
    priv.socket = fakeWs;
    priv.state.set('recording');
    priv.finalizePromise = new Promise<void>((resolve) => {
      priv.resolveFinalize = resolve;
    });

    const stopPromise = speech.stopLive().then(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(settled).toBe(false);
    priv.resolveFinalize?.();
    await stopPromise;
    expect(settled).toBe(true);
  });

  it('E1/E2/E3: insertBlockWords keeps time order and tracks completed blocks without duplicating pauses', () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient()],
    });
    const session = TestBed.inject(MediaSessionService);
    session.openLiveSession('70s clip');
    const docId = session.documentId();

    // Seek to 52 s -> second block [35, 70] arrives first
    session.insertBlockWords(docId, 35, 70, [{ text: 'second', start: 36, end: 37 }]);
    // First block [0, 35] with trailing 9 s pause (last word at 26 s) arrives second
    session.insertBlockWords(docId, 0, 35, [{ text: 'first', start: 4, end: 26 }]);

    expect(session.words().map((w) => w.text)).toEqual(['first', 'second']);
    expect(session.completedBlocks()).toEqual([
      { start: 0, end: 35 },
      { start: 35, end: 70 },
    ]);

    // Re-inserting [0, 35] replaces instead of duplicating
    session.insertBlockWords(docId, 0, 35, [{ text: 'first', start: 4, end: 26 }]);
    expect(session.words().length).toBe(2);
  });

  it('E4/E6: parseLegacyTranscript restores named speakers, word assignments, original date and model from key', () => {
    const doc = parseLegacyTranscript(
      {
        key: 'abc123|large-q4|en|verbatim',
        name: 'interview.wav',
        savedAt: 1700000000000,
        complete: true,
      },
      [
        {
          key: 'abc123|large-q4|en|verbatim',
          start: 0,
          end: 10,
          words: [
            { text: 'Hello', start: 0.5, end: 1.0 },
            { text: 'there', start: 1.2, end: 1.8 },
          ],
        },
      ],
      {
        key: 'abc123|large-q4|en|verbatim',
        state: { clusters: [{ name: 'Alice' }, { name: 'Bob' }] },
        labels: [[0, [0, 1]]],
      },
    );

    expect(doc.model).toBe('large-q4');
    expect(doc.savedAt).toBe(1700000000000);
    expect(doc.speakers).toEqual(['Alice', 'Bob']);
    expect(doc.words.map((w) => w.speaker)).toEqual([0, 1]);
    expect(doc.completedBlocks).toEqual([{ start: 0, end: 10 }]);
  });

  it('E5: deleteTranscript remembers removed keys in localStorage', async () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient()],
    });
    const store = TestBed.inject(SessionStore);
    localStorage.removeItem('earforge-ng:deleted');
    await store.deleteTranscript('legacy-key-1');
    expect(store.getDeletedKeys().has('legacy-key-1')).toBe(true);
  });

  it('E7: cancel during transcribing marks document partial for immediate Resume', () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient()],
    });
    const speech = TestBed.inject(SpeechSessionService);
    const session = TestBed.inject(MediaSessionService);
    session.openLiveSession('Partial clip');
    session.insertBlockWords(session.documentId(), 0, 35, [{ text: 'hello', start: 1, end: 2 }]);
    speech.state.set('transcribing');

    speech.cancel();
    expect(session.isPartial()).toBe(true);
  });
});
