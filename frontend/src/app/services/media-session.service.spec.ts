import { TestBed } from '@angular/core/testing';
import { ReferenceMedia } from '../platform/platform.tokens';
import { MediaSessionService } from './media-session.service';

describe('MediaSessionService', () => {
  let service: MediaSessionService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(MediaSessionService);
  });

  it('clears words cleanly between takes (B6)', () => {
    service.appendWords([{ text: 'first', start: 0, end: 1 }]);
    expect(service.words().length).toBe(1);
    service.clearWords();
    expect(service.words().length).toBe(0);
  });

  it('renames and reassigns speakers (B7)', () => {
    service.appendWords([
      { text: 'hello', start: 0, end: 1, speaker: 0 },
      { text: 'world', start: 1.1, end: 2, speaker: 0 },
    ]);
    service.renameSpeaker(0, 'Alice');
    expect(service.speakerName(0)).toBe('Alice');
    const turn = service.turns()[0];
    service.reassignTurnSpeaker(turn, 1);
    expect(service.words().every((w) => w.speaker === 1)).toBe(true);
  });

  it('openReference plays the URL directly and releases the reference once', async () => {
    const release = vi.fn();
    const media: ReferenceMedia = {
      source: 'reference',
      name: 'clip.mp3',
      ref: 'r1',
      url: '/api/media/r1',
      size: 100,
      video: false,
      release,
    };
    const createUrl = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:test');
    try {
      service.openReference(media);
      expect(service.objectUrl()).toBe('/api/media/r1');
      service.openLocalFile(new File([new Uint8Array(4)], 'other.wav'));
      // Release happens after the outgoing session flushes, never synchronously.
      await new Promise((r) => setTimeout(r, 0));
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      URL.createObjectURL = createUrl;
    }
  });
});
