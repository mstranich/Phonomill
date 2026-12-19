import {
  AfterViewInit,
  Component,
  ElementRef,
  NgZone,
  ViewChild,
  effect,
  inject,
  input,
  output,
} from '@angular/core';
import { TranscriptTurn } from '../services/media-session.service';

@Component({
  selector: 'app-tape',
  standalone: true,
  template: `
    <div class="tape-wrap" (pointerdown)="onSeekPointer($event)">
      <div class="tape">
        <canvas #canvas class="tape-canvas"></canvas>
        <div class="head-line" [style.left.%]="playheadPercent()"></div>
      </div>
      <div class="scale">
        @for (tick of ticks(); track tick.time) {
          <small [style.left.%]="tick.pct">{{ tick.label }}</small>
        }
      </div>
    </div>
  `,
  styles: `
    .tape-wrap {
      cursor: pointer;
      user-select: none;
    }
    .tape {
      position: relative;
      height: 62px;
      background: var(--paper);
      border-bottom: 1px solid var(--rule);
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
      top: 2px;
      padding-left: 4px;
      font-size: 12px;
      color: var(--graphite);
    }
  `,
})
export class TapeComponent implements AfterViewInit {
  private readonly ngZone = inject(NgZone);
  @ViewChild('canvas', { static: true }) private canvasRef!: ElementRef<HTMLCanvasElement>;

  readonly duration = input(0);
  readonly currentTime = input(0);
  readonly turns = input<TranscriptTurn[]>([]);
  readonly peaks = input<Float32Array | null>(null);
  readonly seekRequested = output<number>();

  private viewReady = false;

  constructor() {
    effect(() => {
      this.turns();
      this.duration();
      this.peaks();
      if (this.viewReady) {
        this.scheduleDraw();
      }
    });
  }

  ngAfterViewInit(): void {
    this.viewReady = true;
    this.scheduleDraw();
  }

  protected playheadPercent(): number {
    const dur = this.duration();
    if (!dur || dur <= 0) return 0;
    return Math.min(100, Math.max(0, (this.currentTime() / dur) * 100));
  }

  protected ticks(): Array<{ time: number; pct: number; label: string }> {
    const dur = this.duration();
    if (!dur || dur <= 0) return [{ time: 0, pct: 0, label: '0:00' }];
    const count = 6;
    const result: Array<{ time: number; pct: number; label: string }> = [];
    for (let i = 0; i < count; i++) {
      const t = (dur * i) / count;
      result.push({ time: t, pct: (i / count) * 100, label: this.fmt(t) });
    }
    return result;
  }

  protected onSeekPointer(event: PointerEvent): void {
    const dur = this.duration();
    if (!dur || dur <= 0) return;
    const el = event.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    this.seekRequested.emit(ratio * dur);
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
    const turns = this.turns();
    const peaks = this.peaks();
    const mid = height / 2;

    // Baseline
    ctx.strokeStyle = styles.getPropertyValue('--rule').trim() || '#d9dce1';
    ctx.beginPath();
    ctx.moveTo(0, mid);
    ctx.lineTo(width, mid);
    ctx.stroke();

    if (!peaks || peaks.length === 0 || !dur || dur <= 0) return;

    const defaultColor = styles.getPropertyValue('--graphite').trim() || '#5f6670';
    const bins = peaks.length;
    ctx.lineWidth = Math.max(1.5, width / bins - 0.5);
    for (let i = 0; i < bins; i++) {
      const t = (i / bins) * dur;
      const turn = turns.find((tr) => t >= tr.start && t <= tr.end);
      ctx.strokeStyle = turn ? spkColors[turn.speaker % spkColors.length] : defaultColor;
      const x = (i / bins) * width;
      const barH = Math.max(1.5, peaks[i] * (height * 0.44));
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
