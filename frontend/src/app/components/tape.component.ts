import {
  AfterViewInit,
  Component,
  ElementRef,
  NgZone,
  OnDestroy,
  ViewChild,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { RangeSelectionMode, TranscriptTurn } from '../services/media-session.service';

export interface TapeRange {
  start: number;
  end: number;
}

const DRAG_THRESHOLD_PX = 5;
const MIN_RANGE_SECONDS = 0.05;

@Component({
  selector: 'app-tape',
  standalone: true,
  template: `
    <div
      #wrap
      class="tape-wrap"
      [class.two-click]="selectionMode() === 'two-click'"
      (pointerdown)="onWrapPointerDown($event)"
      (dblclick)="onWrapDoubleClick($event)"
      (contextmenu)="onWrapContextMenu($event)"
    >
      <div class="tape">
        <canvas #canvas class="tape-canvas"></canvas>
        @if (range(); as r) {
          <div
            class="range-band"
            [class.busy]="rangeBusy()"
            [style.left.%]="timeToPercent(r.start)"
            [style.width.%]="rangeWidthPercent(r)"
            aria-hidden="true"
          >
            <button
              type="button"
              class="range-handle start"
              aria-label="Adjust range start"
              (pointerdown)="onHandlePointerDown($event, 'start')"
            ></button>
            <button
              type="button"
              class="range-handle end"
              aria-label="Adjust range end"
              (pointerdown)="onHandlePointerDown($event, 'end')"
            ></button>
          </div>
        }
      </div>
      <div class="scale">
        @for (tick of ticks(); track tick.time) {
          <small [style.left.%]="tick.pct">{{ tick.label }}</small>
        }
      </div>
      <i class="head-line" [style.left.%]="playheadPercent()"></i>
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .tape-wrap {
      position: relative;
      cursor: pointer;
      user-select: none;
      overflow: hidden;
      background: #101113;
      border-radius: 9px;
      padding: 6px 10px 4px;
      box-shadow: inset 0 2px 6px rgb(0 0 0 / 0.8);
    }
    .tape {
      position: relative;
      height: 62px;
      overflow: hidden;
    }
    .tape-canvas {
      display: block;
      width: 100%;
      height: 100%;
    }
    .range-band {
      position: absolute;
      top: 0;
      bottom: 0;
      background: color-mix(in srgb, var(--tape-soft) 72%, transparent);
      border-left: 2px solid var(--tape);
      border-right: 2px solid var(--tape);
      z-index: 1;
      pointer-events: none;
      transition: background-color 150ms ease;
    }
    .range-band.busy {
      background: color-mix(in srgb, var(--tape) 18%, transparent);
    }
    .range-handle {
      position: absolute;
      top: 0;
      bottom: 0;
      width: 12px;
      padding: 0;
      border: 0;
      background: transparent;
      cursor: ew-resize;
      pointer-events: auto;
      touch-action: none;
    }
    .range-handle::after {
      content: '';
      position: absolute;
      top: 50%;
      transform: translateY(-50%);
      width: 4px;
      height: 22px;
      border-radius: 2px;
      background: var(--tape);
    }
    .range-handle.start {
      left: -6px;
    }
    .range-handle.start::after {
      left: 4px;
    }
    .range-handle.end {
      right: -6px;
    }
    .range-handle.end::after {
      right: 4px;
    }
    .range-handle:focus-visible {
      outline: 2px solid var(--tape);
      outline-offset: -2px;
    }
    .head-line {
      position: absolute;
      top: 0;
      bottom: 0;
      width: 2px;
      background: var(--signal);
      z-index: 2;
      pointer-events: none;
    }
    .scale {
      position: relative;
      height: 22px;
      overflow: hidden;
    }
    .scale small {
      position: absolute;
      top: 0;
      padding-left: 5px;
      font-size: 12px;
      color: #a0a4ad;
    }
  `,
})
export class TapeComponent implements AfterViewInit, OnDestroy {
  private readonly ngZone = inject(NgZone);
  @ViewChild('canvas', { static: true }) private canvasRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('wrap', { static: true }) private wrapRef!: ElementRef<HTMLElement>;

  readonly duration = input(0);
  readonly currentTime = input(0);
  readonly turns = input<TranscriptTurn[]>([]);
  readonly peaks = input<Float32Array | null>(null);
  readonly liveMode = input(false);
  readonly selectionMode = input<RangeSelectionMode>('drag');
  readonly range = input<TapeRange | null>(null);
  readonly rangeBusy = input(false);
  readonly seekRequested = output<number>();
  readonly rangeChanged = output<TapeRange | null>();

  private viewReady = false;
  private resizeObs: ResizeObserver | null = null;
  private readonly hostWidth = signal(1200);
  private pendingStart: number | null = null;
  private activeDrag:
    | { kind: 'create'; startX: number; anchorTime: number; moved: boolean }
    | { kind: 'handle'; edge: 'start' | 'end'; fixedTime: number }
    | null = null;

  private readonly onWindowPointerMove = (event: PointerEvent): void => {
    const drag = this.activeDrag;
    if (!drag) return;
    const t = this.clientXToTime(event.clientX);
    if (drag.kind === 'create') {
      if (!drag.moved && Math.abs(event.clientX - drag.startX) < DRAG_THRESHOLD_PX) {
        return;
      }
      drag.moved = true;
      const start = Math.min(drag.anchorTime, t);
      const end = Math.max(drag.anchorTime, t);
      if (end - start >= MIN_RANGE_SECONDS) {
        this.rangeChanged.emit({ start, end });
      }
      return;
    }
    const start = Math.min(drag.fixedTime, t);
    const end = Math.max(drag.fixedTime, t);
    if (end - start >= MIN_RANGE_SECONDS) {
      this.rangeChanged.emit({ start, end });
    }
  };

  private readonly onWindowPointerUp = (): void => {
    const drag = this.activeDrag;
    this.detachPointerListeners();
    if (!drag) return;
    this.activeDrag = null;
    if (drag.kind === 'create' && !drag.moved) {
      this.seekRequested.emit(drag.anchorTime);
    }
  };

  constructor() {
    effect(() => {
      this.turns();
      this.duration();
      this.peaks();
      this.liveMode();
      if (this.viewReady) {
        this.scheduleDraw();
      }
    });
    effect(() => {
      if (!this.range() || this.duration() <= 0) {
        this.pendingStart = null;
      }
    });
  }

  ngAfterViewInit(): void {
    this.viewReady = true;
    const el = this.wrapRef.nativeElement;
    if (el.clientWidth > 0) {
      this.hostWidth.set(el.clientWidth);
    }
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObs = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect?.width;
        if (w && w > 0) {
          this.hostWidth.set(Math.round(w));
          this.scheduleDraw();
        }
      });
      this.resizeObs.observe(el);
    }
    this.scheduleDraw();
  }

  ngOnDestroy(): void {
    this.resizeObs?.disconnect();
    this.detachPointerListeners();
  }

  protected spanSeconds(): number {
    const dur = this.duration();
    if (this.liveMode()) {
      return Math.max(460, dur);
    }
    return dur > 0 ? dur : 460;
  }

  protected playheadPercent(): number {
    const dur = this.duration();
    if (!dur || dur <= 0) return 0;
    const span = this.spanSeconds();
    return Math.min(100, Math.max(0, (this.currentTime() / span) * 100));
  }

  protected ticks(): Array<{ time: number; pct: number; label: string }> {
    const span = this.spanSeconds();
    const maxTicks = Math.max(4, Math.floor(this.hostWidth() / 46));
    const candidates = [2, 5, 10, 15, 30, 60, 120, 300, 600];
    let step = candidates.find((c) => span / c <= maxTicks) ?? 600;
    if (span >= 180 && step < 60 && this.hostWidth() >= 600) {
      step = 60;
    }
    const result: Array<{ time: number; pct: number; label: string }> = [];
    for (let t = 0; t < span; t += step) {
      const pct = (t / span) * 100;
      if (pct > 95) break;
      result.push({ time: t, pct, label: this.fmt(t) });
    }
    return result;
  }

  protected timeToPercent(time: number): number {
    const dur = this.duration();
    if (!dur || dur <= 0) return 0;
    const span = this.spanSeconds();
    return Math.min(100, Math.max(0, (time / span) * 100));
  }

  protected rangeWidthPercent(r: TapeRange): number {
    const dur = this.duration();
    if (!dur || dur <= 0) return 0;
    const span = this.spanSeconds();
    const startPct = Math.min(100, Math.max(0, (r.start / span) * 100));
    const endPct = Math.min(100, Math.max(0, (r.end / span) * 100));
    return Math.max(0, endPct - startPct);
  }

  protected onWrapPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    const dur = this.duration();
    if (!dur || dur <= 0) return;
    const target = this.clientXToTime(event.clientX);
    if (this.selectionMode() === 'two-click') {
      this.seekRequested.emit(target);
      return;
    }
    this.activeDrag = {
      kind: 'create',
      startX: event.clientX,
      anchorTime: target,
      moved: false,
    };
    this.attachPointerListeners();
  }

  protected onWrapDoubleClick(event: MouseEvent): void {
    if (this.selectionMode() !== 'two-click') return;
    const dur = this.duration();
    if (!dur || dur <= 0) return;
    const target = this.clientXToTime(event.clientX);
    this.pendingStart = target;
    const current = this.range();
    if (current && Math.abs(target - current.end) >= MIN_RANGE_SECONDS) {
      this.rangeChanged.emit({
        start: Math.min(target, current.end),
        end: Math.max(target, current.end),
      });
    }
  }

  protected onWrapContextMenu(event: MouseEvent): void {
    if (this.selectionMode() !== 'two-click') return;
    const dur = this.duration();
    if (!dur || dur <= 0) return;
    event.preventDefault();
    const target = this.clientXToTime(event.clientX);
    const anchor = this.pendingStart ?? this.range()?.start ?? this.currentTime();
    if (Math.abs(target - anchor) >= MIN_RANGE_SECONDS) {
      this.rangeChanged.emit({
        start: Math.min(anchor, target),
        end: Math.max(anchor, target),
      });
    }
  }

  protected onHandlePointerDown(event: PointerEvent, edge: 'start' | 'end'): void {
    if (event.button !== 0) return;
    const current = this.range();
    if (!current) return;
    event.stopPropagation();
    event.preventDefault();
    this.activeDrag = {
      kind: 'handle',
      edge,
      fixedTime: edge === 'start' ? current.end : current.start,
    };
    this.attachPointerListeners();
  }

  private clientXToTime(clientX: number): number {
    const dur = this.duration();
    if (!dur || dur <= 0) return 0;
    const el = this.wrapRef.nativeElement;
    const rect = el.getBoundingClientRect();
    const width = rect.width || 1;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / width));
    return Math.min(dur, ratio * this.spanSeconds());
  }

  private attachPointerListeners(): void {
    window.addEventListener('pointermove', this.onWindowPointerMove);
    window.addEventListener('pointerup', this.onWindowPointerUp);
    window.addEventListener('pointercancel', this.onWindowPointerUp);
  }

  private detachPointerListeners(): void {
    window.removeEventListener('pointermove', this.onWindowPointerMove);
    window.removeEventListener('pointerup', this.onWindowPointerUp);
    window.removeEventListener('pointercancel', this.onWindowPointerUp);
  }

  private scheduleDraw(): void {
    this.ngZone.runOutsideAngular(() => {
      requestAnimationFrame(() => this.draw());
    });
  }

  private draw(): void {
    const canvas = this.canvasRef.nativeElement;
    const width = canvas.clientWidth || 800;
    const height = canvas.clientHeight || 62;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const styles = getComputedStyle(document.documentElement);
    const spkColors = [0, 1, 2, 3, 4, 5].map(
      (i) => styles.getPropertyValue(`--spk${i}`).trim() || '#2b59c3',
    );
    const dur = this.duration();
    const span = this.spanSeconds();
    const turns = this.turns();
    const peaks = this.peaks();
    const mid = height / 2;

    if (!peaks || peaks.length === 0 || !dur || dur <= 0) return;

    const defaultColor = '#f1f3f5';
    const maxDrawWidth = Math.min(width, (dur / span) * width);
    const barCount = Math.max(20, Math.round(maxDrawWidth / 4));
    ctx.lineWidth = 2;
    for (let i = 0; i < barCount; i++) {
      const ratio = (i + 0.5) / barCount;
      const t = ratio * dur;
      const peakIdx = Math.min(peaks.length - 1, Math.floor(ratio * peaks.length));
      const turn = turns.find((tr) => t >= tr.start && t <= tr.end);
      ctx.strokeStyle = turn ? spkColors[turn.speaker % spkColors.length] : defaultColor;
      const x = (t / span) * width;
      const barH = Math.max(1, peaks[peakIdx] * 27);
      ctx.beginPath();
      ctx.moveTo(x, mid - barH);
      ctx.lineTo(x, mid + barH);
      ctx.stroke();
    }
  }

  private fmt(seconds: number): string {
    const s = Math.max(0, Math.floor(seconds));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }
}
