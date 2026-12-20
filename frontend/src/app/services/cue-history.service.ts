import { Injectable, computed, signal } from '@angular/core';
import { EditableCue, cuesEqual } from '../utils/subtitles';

const MAX_ENTRIES = 100;

/** Undo/redo stacks for cue edits. One drag commits as a single entry. */
@Injectable({ providedIn: 'root' })
export class CueHistoryService {
  private readonly past = signal<EditableCue[][]>([]);
  private readonly future = signal<EditableCue[][]>([]);
  private dragBase: EditableCue[] | null = null;

  readonly canUndo = computed(() => this.past().length > 0);
  readonly canRedo = computed(() => this.future().length > 0);

  reset(): void {
    this.past.set([]);
    this.future.set([]);
    this.dragBase = null;
  }

  /** Record one discrete edit (button, keyboard, text change). */
  record(before: EditableCue[], after: EditableCue[]): void {
    this.pushPast(before);
    this.future.set([]);
  }

  /** Start a drag; the base snapshot is kept until commit(). */
  beginDrag(base: EditableCue[]): void {
    this.dragBase = base;
  }

  /** Finish a drag as one history entry; drops the base if nothing moved. */
  commit(current: EditableCue[]): void {
    if (this.dragBase && !cuesEqual(this.dragBase, current)) {
      this.pushPast(this.dragBase);
      this.future.set([]);
    }
    this.dragBase = null;
  }

  cancelDrag(): void {
    this.dragBase = null;
  }

  undo(current: EditableCue[]): EditableCue[] | null {
    const past = this.past();
    if (!past.length) return null;
    this.pushFuture(current);
    this.past.set(past.slice(0, -1));
    return past[past.length - 1];
  }

  redo(current: EditableCue[]): EditableCue[] | null {
    const future = this.future();
    if (!future.length) return null;
    this.pushPast(current);
    this.future.set(future.slice(0, -1));
    return future[future.length - 1];
  }

  private pushPast(entry: EditableCue[]): void {
    const next = [...this.past(), entry].slice(-MAX_ENTRIES);
    this.past.set(next);
  }

  private pushFuture(entry: EditableCue[]): void {
    const next = [...this.future(), entry].slice(-MAX_ENTRIES);
    this.future.set(next);
  }
}
