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

  it('replaces words in a range, keeps external edited cues and speakers, records model provenance, and supports undo', () => {
    const modelA = { id: 'aaaa1111bbbb2222', key: 'q4', repo: 'r', revision: 'v1' };
    const modelB = { id: 'cccc3333dddd4444', key: 'large-q4', repo: 'r', revision: 'v2' };
    const docId = service.documentId();

    service.insertBlockWords(
      docId,
      0,
      10,
      [
        { text: 'keep', start: 0.5, end: 1.0, speaker: 0 },
        { text: 'old', start: 2.2, end: 3.0, speaker: 1 },
        { text: 'end', start: 6.0, end: 7.0, speaker: 1 },
      ],
      modelA,
    );
    service.setCues([
      { id: 1, start: 0.5, end: 1.0, lines: ['Keep edited'], from: 0, to: 0, speaker: 0 },
      { id: 2, start: 2.2, end: 3.0, lines: ['Old cue'], from: 1, to: 1, speaker: 1 },
      { id: 3, start: 6.0, end: 7.0, lines: ['End edited'], from: 2, to: 2, speaker: 1 },
    ]);

    service.replaceRangeWords(
      docId,
      2.0,
      4.0,
      [
        { text: 'new', start: 2.1, end: 2.6 },
        { text: 'words', start: 2.7, end: 3.4 },
      ],
      modelB,
      'Accurate (large-q4)',
    );

    expect(service.words().map((w) => w.text)).toEqual(['keep', 'new', 'words', 'end']);
    expect(service.words()[0].speaker).toBe(0);
    expect(service.words()[1].speaker).toBe(1);
    expect(service.words()[1].model).toBe(modelB.id);
    expect(service.words()[2].model).toBe(modelB.id);
    expect(service.words()[3].speaker).toBe(1);
    expect(service.words()[3].model).toBe(modelA.id);
    expect(service.knownModels()[modelB.id]).toEqual(modelB);

    const cues = service.editedCues()!;
    expect(cues.some((c) => c.id === 1 && c.lines[0] === 'Keep edited')).toBe(true);
    expect(cues.some((c) => c.id === 3 && c.lines[0] === 'End edited')).toBe(true);
    expect(cues.some((c) => c.id === 2)).toBe(false);

    expect(service.canUndoRange()).toBe(true);
    expect(service.undoRangeRetranscription()).toBe(true);
    expect(service.words().map((w) => w.text)).toEqual(['keep', 'old', 'end']);
    expect(service.editedCues()?.map((c) => c.id)).toEqual([1, 2, 3]);
    expect(service.canUndoRange()).toBe(false);
  });

  it('persists range selection mode preference', () => {
    service.setRangeSelectionMode('two-click');
    expect(service.rangeSelectionMode()).toBe('two-click');
    service.setRangeSelectionMode('drag');
    expect(service.rangeSelectionMode()).toBe('drag');
  });

  it('starts a new turn after markTurnBreak even without a time gap', () => {
    service.appendWords([{ text: 'before', start: 0, end: 1, speaker: 0 }]);
    service.markTurnBreak();
    service.appendWords([{ text: 'after', start: 1, end: 2, speaker: 0 }]);

    expect(service.turns().length).toBe(2);
    expect(service.turns()[0].words.map((w) => w.text)).toEqual(['before']);
    expect(service.turns()[1].words.map((w) => w.text)).toEqual(['after']);

    // Following words stay in the resumed turn.
    service.appendWords([{ text: 'more', start: 2.1, end: 3, speaker: 0 }]);
    expect(service.turns().length).toBe(2);
    expect(service.turns()[1].words.map((w) => w.text)).toEqual(['after', 'more']);
  });

  it('keeps words and turns sorted chronologically when appendWords arrives out of order', () => {
    service.appendWords([
      { text: 'first', start: 10, end: 11, speaker: 0 },
      { text: 'third', start: 30, end: 31, speaker: 1 },
    ]);
    service.appendWords([{ text: 'second', start: 20, end: 21, speaker: 2 }]);

    expect(service.words().map((w) => w.text)).toEqual(['first', 'second', 'third']);
    expect(service.words().map((w) => w.id)).toEqual([0, 1, 2]);
    expect(service.turns().map((t) => t.start)).toEqual([10, 20, 30]);
  });

  it('does not generate duplicate Speaker N labels after merging speakers', () => {
    service.ensureSpeakerCount(5);
    service.mergeSpeakers(1, 0); // removes Speaker 2; length 4, contains Speaker 5
    expect(service.speakers()).toEqual(['Speaker 1', 'Speaker 3', 'Speaker 4', 'Speaker 5']);

    service.ensureSpeakerCount(5);
    const names = service.speakers();
    expect(names.length).toBe(5);
    expect(new Set(names.map((s) => s.toLowerCase())).size).toBe(names.length);
    expect(names[4]).toBe('Speaker 6');
  });
});
