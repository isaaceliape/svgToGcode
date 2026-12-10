/**
 * preview-canvas.ts — the stateful SVG preview: work-area/shirt frame,
 * toolpath rendering with a playhead, and the play-through toolbar.
 * Page glue feeds it settings + parsed data via properties; playback
 * and canvas sizing are internal.
 */
import * as S from '../svg2gcode';

export interface PreviewSettings {
  fabricMode: boolean;
  workWidth: number;
  workHeight: number;
  shirtWidth: number;
  shirtHeight: number;
  shirtColor: string;
}

export interface PreviewData {
  machine: S.MachineCoords | null;
  display: S.Polyline[] | null;
  placement: S.Placement | null;
  estSeconds: number;
}

type Mapper = (v: number) => number;

export class PreviewCanvasElement extends HTMLElement {
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private tokens: Record<string, string> = {};

  /** Read a CSS custom property from the canvas (theme-aware). */
  private token(name: string): string {
    if (!(name in this.tokens)) {
      this.tokens[name] = getComputedStyle(this.canvas).getPropertyValue(name).trim();
    }
    return this.tokens[name];
  }
  private resetTokens(): void {
    this.tokens = {};
  }
  private playBtn = document.createElement('button');
  private slider = document.createElement('input');
  private settings: PreviewSettings | null = null;
  private data: PreviewData | null = null;
  private playhead = 1; // 0..1 fraction of draw segments shown
  private playing = false;
  private rafId: number | null = null;

  constructor() {
    super();
    const wrap = document.createElement('div');
    wrap.className = 'preview-wrap';
    this.canvas.className = 'preview';
    wrap.appendChild(this.canvas);
    this.appendChild(wrap);

    const row = document.createElement('div');
    row.className = 'playback-row';
    this.playBtn.textContent = '▶ Play through';
    this.playBtn.disabled = true;
    this.playBtn.addEventListener('click', () => {
      if (this.playing) {
        this.stopPlay();
        this.playhead = 1;
        this.slider.value = '100';
        this.render();
      } else {
        this.play();
      }
    });
    this.slider.type = 'range';
    this.slider.min = '0';
    this.slider.max = '100';
    this.slider.value = '100';
    this.slider.addEventListener('input', () => {
      this.stopPlay();
      this.playhead = parseInt(this.slider.value, 10) / 100;
      this.render();
    });
    row.appendChild(this.playBtn);
    row.appendChild(this.slider);
    this.appendChild(row);

    this.ctx = this.canvas.getContext('2d') as CanvasRenderingContext2D;
  }

  connectedCallback(): void {
    this.fitCanvas();
    window.addEventListener('resize', this.onResize);
  }

  disconnectedCallback(): void {
    window.removeEventListener('resize', this.onResize);
    this.stopPlay();
  }

  private onResize = (): void => this.fitCanvas();

  /** Page glue: settings object controlling the frame/space. */
  setSettings(settings: PreviewSettings): void {
    this.settings = settings;
    this.render();
  }

  /** Page glue: parsed machine coords + plotted order + placement. */
  setData(data: PreviewData): void {
    this.data = data;
    this.stopPlay();
    this.playhead = 1;
    this.slider.value = '100';
    this.playBtn.disabled = !data.machine;
    this.render();
  }

  // Resize canvas to its displayed size (keeps preview crisp).
  private fitCanvas(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(300, Math.round(rect.width * window.devicePixelRatio));
    this.canvas.height = Math.round(this.canvas.width * 0.62);
    this.render();
  }

  private play(): void {
    if (!this.data) return;
    this.stopPlay();
    this.playing = true;
    this.playhead = 0;
    this.playBtn.textContent = '⏸ Pause';
    const start = performance.now();
    const duration = Math.min(15000, Math.max(2000, this.data.estSeconds * 1000 * 0.25));
    const tick = (now: number): void => {
      const t = (now - start) / duration;
      this.playhead = Math.min(1, t);
      this.slider.value = String(Math.round(this.playhead * 100));
      this.render();
      if (t < 1 && this.playing && this.rafId !== null) {
        this.rafId = requestAnimationFrame(tick);
      } else {
        this.playing = false;
        this.playBtn.textContent = '▶ Play through';
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopPlay(): void {
    this.playing = false;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.playBtn.textContent = '▶ Play through';
  }

  // T-shirt outline, in shirt-local mm (origin bottom-left, Y up).
  // X/Y map shirt mm onto canvas pixels.
  private drawShirt(X: Mapper, Y: Mapper, settings: PreviewSettings): void {
    const ctx = this.ctx;
    const W = settings.shirtWidth, H = settings.shirtHeight;
    const outline: [number, number][] = [
      [0.18, 0], [0.82, 0], [0.82, 0.68], [1.00, 0.78],
      [0.95, 0.92], [0.72, 0.86]
    ];
    ctx.beginPath();
    outline.forEach((pt, i) => {
      if (i === 0) ctx.moveTo(X(pt[0] * W), Y(pt[1] * H));
      else ctx.lineTo(X(pt[0] * W), Y(pt[1] * H));
    });
    // Collar dip, then the left side mirrors the right.
    ctx.quadraticCurveTo(X(0.50 * W), Y(0.78 * H), X(0.28 * W), Y(0.86 * H));
    ctx.lineTo(X(0.05 * W), Y(0.92 * H));
    ctx.lineTo(X(0.00 * W), Y(0.78 * H));
    ctx.lineTo(X(0.18 * W), Y(0.68 * H));
    ctx.closePath();
    const light = settings.shirtColor !== 'dark';
    ctx.fillStyle = this.token(light ? '--shirt-light-fill' : '--shirt-dark-fill');
    ctx.fill();
    ctx.strokeStyle = this.token(light ? '--shirt-light-stroke' : '--shirt-dark-stroke');
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = this.token(light ? '--shirt-light-text' : '--shirt-dark-text');
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText('shirt ' + W + ' x ' + H + ' mm', X(0.18 * W) + 3, Y(0) - 5);
  }

  private render(): void {
    this.resetTokens();
    const ctx = this.ctx;
    if (!this.settings) return;
    const settings = this.settings;
    const W = this.canvas.width, H = this.canvas.height;
    ctx.clearRect(0, 0, W, H);
    const pad = 24;
    // Fabric mode: the preview space is the shirt, not the work area.
    const spaceW = settings.fabricMode ? settings.shirtWidth : settings.workWidth;
    const spaceH = settings.fabricMode ? settings.shirtHeight : settings.workHeight;
    const scale = Math.min((W - pad * 2) / spaceW, (H - pad * 2) / spaceH);
    const ox = (W - spaceW * scale) / 2;
    const oy = (H - spaceH * scale) / 2;
    const X: Mapper = (x) => ox + x * scale;
    const Y: Mapper = (y) => oy + (spaceH - y) * scale; // machine Y up

    if (settings.fabricMode) {
      this.drawShirt(X, Y, settings);
      const placement = this.data ? this.data.placement : null;
      if (placement) {
        // Dashed outline of the chest print area.
        const pa = placement.printArea;
        ctx.strokeStyle = this.token('--canvas-print-area');
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(X(pa.x), Y(pa.y + pa.height), pa.width * scale, pa.height * scale);
        ctx.setLineDash([]);
        ctx.fillStyle = this.token('--canvas-print-area');
        ctx.font = '11px system-ui, sans-serif';
        ctx.fillText('print area ' + pa.width + ' x ' + pa.height + ' mm', X(pa.x) + 3, Y(pa.y + pa.height) - 5);
      }
    } else {
      // Work area outline
      ctx.strokeStyle = this.token('--canvas-area');
      ctx.lineWidth = 1.5;
      ctx.strokeRect(X(0), Y(spaceH), spaceW * scale, spaceH * scale);
      ctx.fillStyle = this.token('--canvas-label');
      ctx.font = '11px system-ui, sans-serif';
      ctx.fillText('0,0', X(0) + 3, Y(0) - 5);
      ctx.fillText(spaceW + ' x ' + spaceH + ' mm', X(0) + 3, Y(spaceH) + 14);
    }

    if (!this.data || !this.data.machine) return;
    const pls = this.data.display || this.data.machine.polylines;
    // Count total draw segments for the playhead.
    let totalSegs = 0;
    pls.forEach((pl) => { totalSegs += Math.max(0, pl.points.length - 1); });
    const segsToShow = Math.floor(totalSegs * this.playhead);
    let shown = 0;

    // Travel moves (dashed grey) — full path, faint.
    ctx.strokeStyle = this.token('--canvas-travel');
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    let cur: S.Point = { x: 0, y: 0 };
    pls.forEach((pl) => {
      if (!pl.points.length) return;
      ctx.beginPath();
      ctx.moveTo(X(cur.x), Y(cur.y));
      ctx.lineTo(X(pl.points[0].x), Y(pl.points[0].y));
      ctx.stroke();
      cur = pl.points[pl.points.length - 1];
    });
    ctx.setLineDash([]);

    // Drawing moves (cyan), up to the playhead.
    ctx.strokeStyle = this.token('--canvas-draw');
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    pls.forEach((pl) => {
      ctx.beginPath();
      for (let i = 0; i < pl.points.length; i++) {
        if (i > 0) {
          if (shown >= segsToShow) break;
          shown++;
        }
        const p = pl.points[i];
        if (i === 0) ctx.moveTo(X(p.x), Y(p.y)); else ctx.lineTo(X(p.x), Y(p.y));
      }
      ctx.stroke();
      // Start dot for each path.
      if (pl.points.length) {
        ctx.fillStyle = this.token('--canvas-path-dot');
        ctx.beginPath();
        ctx.arc(X(pl.points[0].x), Y(pl.points[0].y), 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }
}
