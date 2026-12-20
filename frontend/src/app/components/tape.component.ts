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
import { TranscriptTurn } from '../services/media-session.service';

@Component({
  selector: 'app-tape',
  standalone: true,
  template: `
    <div #wrap class="tape-wrap" (pointerdown)="onSeekPointer($event)">
      <div class="tape">
        <canvas #canvas class="tape-canvas"></canvas>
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
    .head-line {
      position: absolute;
      top: 0;
      bottom: 0;
      width: 2px;
      background: var(--ink);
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
      color: var(--graphite);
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
  readonly seekRequested = output<number>();

  private viewReady = false;
  private resizeObs: ResizeObserver | null = null;
  private readonly hostWidth = signal(1200);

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

  protected onSeekPointer(event: PointerEvent): void {
    const dur = this.duration();
    if (!dur || dur <= 0) return;
    const el = event.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const target = Math.min(dur, ratio * this.spanSeconds());
    this.seekRequested.emit(target);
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

    const defaultColor = styles.getPropertyValue('--graphite').trim() || '#5f6670';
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
