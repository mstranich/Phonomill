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

  it('merges speakers and auto-merges on duplicate rename', () => {
    service.appendWords([
      { text: 'one', start: 0, end: 1, speaker: 0 },
      { text: 'two', start: 1.2, end: 2, speaker: 1 },
      { text: 'three', start: 2.2, end: 3, speaker: 2 },
    ]);
    service.ensureSpeakerCount(3);
    service.renameSpeaker(0, 'Alice');
    service.renameSpeaker(1, 'Bob');
    service.renameSpeaker(2, 'Charlie');

    // Rename Charlie -> Alice merges speaker 2 into speaker 0
    service.renameSpeaker(2, 'Alice');
    expect(service.speakers()).toEqual(['Alice', 'Bob']);
    expect(service.words().map((w) => w.speaker)).toEqual([0, 1, 0]);

    // Merge Alice (0) into Bob (1) -> Bob becomes index 0
    service.mergeSpeakers(0, 1);
    expect(service.speakers()).toEqual(['Bob']);
    expect(service.words().every((w) => w.speaker === 0)).toBe(true);
    expect(service.canUndoSpeaker()).toBe(true);

    // Undo restores Alice and Bob
    expect(service.undoSpeakerAction()).toBe(true);
    expect(service.speakers()).toEqual(['Alice', 'Bob']);
    expect(service.words().map((w) => w.speaker)).toEqual([0, 1, 0]);
  });

  it('merges multiple selected speakers into a target with a single undo', () => {
    service.appendWords([
      { text: 'a', start: 0, end: 1, speaker: 0 },
      { text: 'b', start: 1.2, end: 2, speaker: 1 },
      { text: 'c', start: 2.2, end: 3, speaker: 2 },
      { text: 'd', start: 3.2, end: 4, speaker: 3 },
    ]);
    service.ensureSpeakerCount(4);
    service.renameSpeaker(0, 'Alice');
    service.renameSpeaker(1, 'Bob');
    service.renameSpeaker(2, 'Carol');
    service.renameSpeaker(3, 'Dan');

    service.mergeMultipleSpeakers([1, 2], 0);
    expect(service.speakers()).toEqual(['Alice', 'Dan']);
    expect(service.words().map((w) => w.speaker)).toEqual([0, 0, 0, 1]);

    expect(service.undoSpeakerAction()).toBe(true);
    expect(service.speakers()).toEqual(['Alice', 'Bob', 'Carol', 'Dan']);
    expect(service.words().map((w) => w.speaker)).toEqual([0, 1, 2, 3]);
  });

  it('exports JSON with speaker IDs and SRT with optional speaker labels', () => {
    service.appendWords([
      { text: 'hello', start: 0, end: 1, speaker: 0 },
      { text: 'hi', start: 1.5, end: 2.5, speaker: 1 },
    ]);
    service.renameSpeaker(0, 'Alice');
    service.renameSpeaker(1, 'Bob');

    const json = JSON.parse(service.buildJson());
    expect(json.speakers).toEqual(['Alice', 'Bob']);
    expect(json.turns[0].speaker).toBe(0);
    expect(json.turns[0].words[0].speaker).toBe(0);
    expect(json.turns[1].speaker).toBe(1);

    const unlabeled = service.buildSrt(false);
    expect(unlabeled).not.toContain('Alice:');
    expect(unlabeled).not.toContain('Bob:');

    const labeled = service.buildSrt(true);
    expect(labeled).toContain('Alice: hello');
    expect(labeled).toContain('Bob: hi');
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
