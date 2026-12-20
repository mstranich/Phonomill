import { CueHistoryService } from './cue-history.service';
import { EditableCue } from '../utils/subtitles';

const cue = (id: number): EditableCue => ({
  id,
  start: id,
  end: id + 1,
  lines: [`c${id}`],
  from: id,
  to: id,
  speaker: 0,
});

describe('CueHistoryService', () => {
  it('records discrete edits and undoes them', () => {
    const h = new CueHistoryService();
    const a = [cue(0)];
    const b = [cue(0), cue(1)];
    h.record(a, b);
    expect(h.canUndo()).toBe(true);
    expect(h.undo(b)).toEqual(a);
    expect(h.canRedo()).toBe(true);
    expect(h.redo(a)).toEqual(b);
  });

  it('commits a drag as one entry and drops it when nothing moved', () => {
    const h = new CueHistoryService();
    const base = [cue(0)];
    const moved = [cue(0), cue(1)];
    h.beginDrag(base);
    h.commit(moved);
    expect(h.canUndo()).toBe(true);
    expect(h.undo(moved)).toEqual(base);

    const h2 = new CueHistoryService();
    h2.beginDrag(base);
    h2.commit(base);
    expect(h2.canUndo()).toBe(false);
  });

  it('clears the redo stack on a new edit', () => {
    const h = new CueHistoryService();
    const a = [cue(0)];
    const b = [cue(0), cue(1)];
    const c = [cue(0)];
    h.record(a, b);
    h.undo(b);
    expect(h.canRedo()).toBe(true);
    h.record(a, c);
    expect(h.canRedo()).toBe(false);
  });
});
