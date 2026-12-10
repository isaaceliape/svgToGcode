/**
 * app.ts — UI for the SVG to G-code plotter page (index.html).
 * Imports svg2gcode.ts for parsing/G-code. Serial sending is handled by
 * the shared grbl-* components (see src/components) backed by
 * actions.ts + store.ts; this file keeps the SVG-side page glue.
 */
import * as S from './svg2gcode';
import './components/index';
import type { StatCardElement } from './components/primitives';
import { getState } from './store';
import { setJob, streamJob } from './actions';

const EXAMPLES: Record<string, string> = {
  star: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
    + '<path d="M50 5 L61 38 L96 38 L68 59 L79 92 L50 71 L21 92 L32 59 L4 38 L39 38 Z"/></svg>',
  spiral: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
    + '<path d="M50 50 C60 50 68 42 68 32 C68 20 56 12 44 14 C28 16 18 30 22 46 '
    + 'C26 62 42 70 58 66 C76 62 86 46 82 30 C78 14 62 4 46 8" fill="none"/></svg>',
  house: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 100">'
    + '<rect x="25" y="45" width="70" height="45"/>'
    + '<polygon points="20,48 60,15 100,48"/>'
    + '<rect x="52" y="62" width="16" height="28"/>'
    + '<circle cx="82" cy="62" r="7"/></svg>',
  hello: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 100">'
    + '<path d="M20 20 V80 M50 20 V80 M20 50 H50" fill="none"/>'
    + '<path d="M80 20 H120 M80 20 V80 M80 50 H110 M80 80 H120" fill="none"/>'
    + '<path d="M140 20 V80 H180" fill="none"/>'
    + '<path d="M200 20 V80 H240" fill="none"/>'
    + '<ellipse cx="270" cy="50" rx="18" ry="30" fill="none"/>'
    + '<path d="M15 90 C60 100 120 84 170 92 S260 96 290 88" fill="none"/>'
    + '<path d="M160 6 L166 12 L160 18 L154 12 Z" fill="none"/></svg>'
};

interface AppState {
  svgText: string;
  fileName: string;
  parsed: S.ParsedSvg | null;   // raw SVG units
  machine: S.MachineCoords | null; // mm polylines
  placement: S.Placement | null;
  display: S.Polyline[] | null; // plotted order (optimised), for the preview
  gcode: string;
  stats: S.GcodeStats | null;
  playhead: number;             // 0..1 fraction of draw segments shown
  playing: boolean;
}

const state: AppState = {
  svgText: '',
  fileName: '',
  parsed: null,
  machine: null,
  placement: null,
  display: null,
  gcode: '',
  stats: null,
  playhead: 1,
  playing: false
};

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const canvas = $('preview') as HTMLCanvasElement;
const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;

interface AllSettings extends S.MachineOpts, S.GcodeSettings {
  tolerance: number;
  fabricMode: boolean;
  fabricMarker: string;
  shirtColor: string;
  shirtWidth: number;
  shirtHeight: number;
  maxPrintWidth: number;
  maxPrintHeight: number;
  topOffset: number;
  fabricDrawFeed: number;
  penMode: 'z' | 'servo';
}

function num(v: string, def: number): number {
  const n = parseFloat(v);
  return isNaN(n) ? def : n;
}

function readSettings(): AllSettings {
  const penMode = ($('pen-mode') as HTMLSelectElement).value === 'servo' ? 'servo' as const : 'z' as const;
  return {
    workWidth: num(($('work-w') as HTMLInputElement).value, 200),
    workHeight: num(($('work-h') as HTMLInputElement).value, 200),
    scaleToFit: ($('scale-fit') as HTMLInputElement).checked,
    scale: num(($('scale') as HTMLInputElement).value, 1),
    offsetX: num(($('offset-x') as HTMLInputElement).value, 0),
    offsetY: num(($('offset-y') as HTMLInputElement).value, 0),
    flipY: ($('flip-y') as HTMLInputElement).checked,
    tolerance: num(($('tolerance') as HTMLInputElement).value, 0.5),
    travelFeed: num(($('travel-feed') as HTMLInputElement).value, 3000),
    drawFeed: num(($('draw-feed') as HTMLInputElement).value, 1000),
    optimizeTravel: ($('optimize-travel') as HTMLInputElement).checked,
    penUpZ: num(($('pen-up-z') as HTMLInputElement).value, 5),
    penDownZ: num(($('pen-down-z') as HTMLInputElement).value, 0),
    penMode,
    servoUp: num(($('servo-up') as HTMLInputElement).value, 0),
    servoDown: num(($('servo-down') as HTMLInputElement).value, 90),
    fabricMode: ($('fabric-mode') as HTMLInputElement).checked,
    fabricMarker: ($('fabric-marker') as HTMLSelectElement).value,
    shirtColor: ($('shirt-color') as HTMLSelectElement).value,
    shirtWidth: num(($('shirt-w') as HTMLInputElement).value, 500),
    shirtHeight: num(($('shirt-h') as HTMLInputElement).value, 690),
    maxPrintWidth: num(($('print-w') as HTMLInputElement).value, 280),
    maxPrintHeight: num(($('print-h') as HTMLInputElement).value, 350),
    topOffset: num(($('top-offset') as HTMLInputElement).value, 70),
    fabricDrawFeed: num(($('fabric-feed') as HTMLInputElement).value, 600)
  };
}

function setStatus(msg: string, isError?: boolean): void {
  const el = $('status');
  el.textContent = msg || '';
  el.className = isError ? 'error' : '';
}

function rebuild(): void {
  if (!state.svgText) return;
  const settings = readSettings();
  try {
    state.parsed = S.parseSvg(state.svgText, settings.tolerance);
    state.machine = S.toMachineCoords(state.parsed, settings);
    state.placement = null;
    let polylines = state.machine.polylines;
    let gcodeSettings: S.GcodeSettings = settings;
    if (settings.fabricMode && polylines.length) {
      // Place the design on the shirt chest, then generate G-code in
      // shirt coordinates (origin = bottom-left corner of the shirt).
      const bounds = machineBounds(polylines);
      const placement = S.shirtPlacement(bounds,
        { width: settings.shirtWidth, height: settings.shirtHeight },
        { maxPrintWidth: settings.maxPrintWidth,
          maxPrintHeight: settings.maxPrintHeight,
          topOffset: settings.topOffset });
      state.placement = placement;
      polylines = polylines.map((pl) => {
        return {
          closed: pl.closed,
          points: pl.points.map((p) => {
            return { x: p.x * placement.scale + placement.offsetX,
                     y: p.y * placement.scale + placement.offsetY };
          })
        };
      });
      gcodeSettings = Object.assign({}, settings, {
        fabric: { enabled: true, marker: settings.fabricMarker,
                  drawFeed: settings.fabricDrawFeed }
      });
    }
    const result = S.generateGcode(polylines, gcodeSettings);
    state.gcode = result.gcode;
    state.display = result.polylines || polylines; // plotted order (optimised), so the preview matches the G-code
    state.stats = result.stats;
    state.playhead = 1;
    state.playing = false;
    renderPreview();
    renderOutput();
    let msg = state.parsed.polylines.length + ' path(s) parsed from '
      + (state.fileName || 'SVG') + ' — ' + state.stats.lines + ' lines of G-code.';
    if (state.stats.travelSaved > 1) {
      msg += ' Path order optimised — saved about '
        + (state.stats.travelSaved / 1000).toFixed(2) + ' m of pen-up travel.';
    }
    if (state.placement) {
      msg += ' Placed on the shirt chest at '
        + Math.round(state.placement.width) + ' x '
        + Math.round(state.placement.height) + ' mm.';
    }
    if (state.parsed.textSkipped && state.parsed.textSkipped.length) {
      msg += ' Skipped characters the built-in font doesn\'t have: '
        + state.parsed.textSkipped.join(' ');
    }
    setStatus(msg);
  } catch (err) {
    setStatus('Could not parse that SVG: ' + (err as Error).message, true);
  }
}

function machineBounds(polylines: S.Polyline[]): S.DesignBounds {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  polylines.forEach((pl) => {
    pl.points.forEach((p) => {
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    });
  });
  return { minX, minY, maxX, maxY };
}

function renderOutput(): void {
  $('gcode').textContent = state.gcode || '; Load an SVG to generate G-code.';
  const st = state.stats;
  if (!st) return;
  const stat = (id: string): StatCardElement => $(id) as unknown as StatCardElement;
  stat('stat-paths').value = String(st.paths);
  stat('stat-lines').value = String(st.lines);
  stat('stat-draw').value = (st.drawLength / 1000).toFixed(2) + ' m';
  stat('stat-travel').value = (st.travelLength / 1000).toFixed(2) + ' m';
  stat('stat-time').value = formatTime(st.estSeconds);
  ($('download') as HTMLButtonElement).disabled = false;
  $('download').textContent = readSettings().fabricMode
    ? '⬇ Download fabric .gcode' : '⬇ Download .gcode';
  ($('copy') as HTMLButtonElement).disabled = false;
  // Make the generated G-code available to the serial send controls.
  setJob(state.fileName || 'drawing', state.gcode);
}

function formatTime(sec: number): string {
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return m > 0 ? m + 'm ' + s + 's' : s + 's';
}

type Mapper = (v: number) => number;

// T-shirt outline, in shirt-local mm (origin bottom-left, Y up).
// u/v are fractions of the shirt width/height.
function drawShirt(X: Mapper, Y: Mapper, _scale: number, settings: AllSettings): void {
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
  ctx.fillStyle = light ? '#e5e7eb' : '#232833';
  ctx.fill();
  ctx.strokeStyle = light ? '#94a3b8' : '#64748b';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = light ? '#64748b' : '#9aa3b2';
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillText('shirt ' + W + ' x ' + H + ' mm', X(0.18 * W) + 3, Y(0) - 5);
}

// ------------------------------------------------------------ preview canvas
function renderPreview(): void {
  const settings = readSettings();
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const pad = 24;
  // Fabric mode: the preview space is the shirt, not the work area.
  const spaceW = settings.fabricMode ? settings.shirtWidth : (settings.workWidth ?? 200);
  const spaceH = settings.fabricMode ? settings.shirtHeight : (settings.workHeight ?? 200);
  const scale = Math.min((W - pad * 2) / spaceW, (H - pad * 2) / spaceH);
  const ox = (W - spaceW * scale) / 2;
  const oy = (H - spaceH * scale) / 2;
  const X: Mapper = (x) => ox + x * scale;
  const Y: Mapper = (y) => oy + (spaceH - y) * scale; // machine Y up

  if (settings.fabricMode) {
    drawShirt(X, Y, scale, settings);
    if (state.placement) {
      // Dashed outline of the chest print area.
      const pa = state.placement.printArea;
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(X(pa.x), Y(pa.y + pa.height), pa.width * scale, pa.height * scale);
      ctx.setLineDash([]);
      ctx.fillStyle = '#f59e0b';
      ctx.font = '11px system-ui, sans-serif';
      ctx.fillText('print area ' + pa.width + ' x ' + pa.height + ' mm', X(pa.x) + 3, Y(pa.y + pa.height) - 5);
    }
  } else {
    // Work area outline
    ctx.strokeStyle = '#3b82f6';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(X(0), Y(spaceH), spaceW * scale, spaceH * scale);
    ctx.fillStyle = '#9aa3b2';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText('0,0', X(0) + 3, Y(0) - 5);
    ctx.fillText(spaceW + ' x ' + spaceH + ' mm', X(0) + 3, Y(spaceH) + 14);
  }

  if (!state.machine) return;
  const pls = state.display || state.machine.polylines;
  // Count total draw segments for the playhead.
  let totalSegs = 0;
  pls.forEach((pl) => { totalSegs += Math.max(0, pl.points.length - 1); });
  const segsToShow = Math.floor(totalSegs * state.playhead);
  let shown = 0;

  // Travel moves (dashed grey) — full path, faint.
  ctx.strokeStyle = '#64748b';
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
  ctx.strokeStyle = '#22d3ee';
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
      ctx.fillStyle = '#f472b6';
      ctx.beginPath();
      ctx.arc(X(pl.points[0].x), Y(pl.points[0].y), 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

// ------------------------------------------------------------ playback
let rafId: number | null = null;
function play(): void {
  if (!state.stats) return;
  stopPlay();
  state.playing = true;
  state.playhead = 0;
  $('play').textContent = '⏸ Pause';
  const start = performance.now();
  const duration = Math.min(15000, Math.max(2000, state.stats.estSeconds * 1000 * 0.25));
  function tick(now: number): void {
    const t = (now - start) / duration;
    state.playhead = Math.min(1, t);
    ($('progress') as HTMLInputElement).value = String(Math.round(state.playhead * 100));
    renderPreview();
    if (t < 1 && state.playing && rafId !== null) rafId = requestAnimationFrame(tick);
    else { state.playing = false; $('play').textContent = '▶ Play through'; }
  }
  rafId = requestAnimationFrame(tick);
}
function stopPlay(): void {
  state.playing = false;
  if (rafId !== null) cancelAnimationFrame(rafId);
  $('play').textContent = '▶ Play through';
}

// ------------------------------------------------------------ events
function loadSvg(text: string, name: string): void {
  state.svgText = text;
  state.fileName = name || 'SVG';
  rebuild();
}

$('file-input').addEventListener('change', function (this: HTMLInputElement, e) {
  const f = (e.target as HTMLInputElement).files![0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => { loadSvg(String(reader.result), f.name); };
  reader.readAsText(f);
});

const dz = $('dropzone');
['dragenter', 'dragover'].forEach((ev) => {
  dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); });
});
['dragleave', 'drop'].forEach((ev) => {
  dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); });
});
dz.addEventListener('drop', (e) => {
  const dragEvent = e as DragEvent;
  const f = dragEvent.dataTransfer!.files[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => { loadSvg(String(reader.result), f.name); };
  reader.readAsText(f);
});

document.querySelectorAll('[data-example]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.getAttribute('data-example') as string;
    loadSvg(EXAMPLES[key], 'example: ' + btn.textContent);
  });
});

// Type-your-own-text: builds a small SVG with a real <text> element and
// loads it through the same parser as a dropped file, so the built-in
// single-line font turns it into plottable strokes.
$('text-add').addEventListener('click', () => {
  const text = (($('text-input') as HTMLInputElement).value || '').trim();
  if (!text) { setStatus('Type a word first, then Add text.', true); return; }
  const size = num(($('text-size') as HTMLInputElement).value, 40);
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  loadSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 100">'
    + '<text x="10" y="65" font-size="' + size + '">' + esc + '</text></svg>',
    'text: ' + text);
});

document.querySelectorAll('input, select').forEach((el) => {
  el.addEventListener('input', rebuild);
  el.addEventListener('change', rebuild);
});

$('pen-mode').addEventListener('change', function (this: HTMLSelectElement) {
  $('servo-fields').style.display = this.value === 'servo' ? '' : 'none';
  $('z-fields').style.display = this.value === 'servo' ? 'none' : '';
});

// ------------------------------------------------------------ fabric mode
const MARKER_NOTES: Record<string, string> = {
  'Tulip fine-tip': 'Tulip fine-tip: no heat setting needed — let the ink dry for a day before wearing or washing. A good first choice on light cotton.',
  'Tulip dual-tip': 'Tulip dual-tip (fine + brush): no heat setting needed — let dry for a day. The brush tip lays down more ink, so keep the feed slow.',
  'ARTISTRO': 'ARTISTRO: let dry, then iron on the reverse to help set the ink for a more wash-resistant finish.',
  'Edding': 'Edding textile marker: let dry, then iron to heat-set — check the pen\u2019s own instructions for time and temperature.'
};
const SHIRT_SIZES: Record<string, { w: number; h: number }> = {
  S: { w: 460, h: 660 }, M: { w: 500, h: 690 },
  L: { w: 540, h: 720 }, XL: { w: 580, h: 750 }
};

function updateMarkerNote(): void {
  $('marker-note').textContent = MARKER_NOTES[($('fabric-marker') as HTMLSelectElement).value] || '';
}

$('fabric-mode').addEventListener('change', function (this: HTMLInputElement) {
  $('fabric-fields').style.display = this.checked ? '' : 'none';
  if (this.checked) updateMarkerNote();
  rebuild();
});

$('fabric-marker').addEventListener('change', updateMarkerNote);

$('shirt-size').addEventListener('change', function (this: HTMLSelectElement) {
  const size = SHIRT_SIZES[this.value];
  if (size) {
    ($('shirt-w') as HTMLInputElement).value = String(size.w);
    ($('shirt-h') as HTMLInputElement).value = String(size.h);
  }
  rebuild();
});
['shirt-w', 'shirt-h'].forEach((id) => {
  $(id).addEventListener('input', () => {
    ($('shirt-size') as HTMLSelectElement).value = 'custom';
  });
});

$('download').addEventListener('click', () => {
  const blob = new Blob([state.gcode], { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const base = (state.fileName || 'drawing').replace(/\.svg$/i, '');
  a.download = base + (readSettings().fabricMode ? '-fabric' : '') + '.gcode';
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); }, 1000);
});

$('copy').addEventListener('click', () => {
  navigator.clipboard.writeText(state.gcode).then(
    () => { setStatus('G-code copied to clipboard.'); },
    () => { setStatus('Copy failed — select the text manually.', true); });
});

$('play').addEventListener('click', () => {
  if (state.playing) { stopPlay(); state.playhead = 1; ($('progress') as HTMLInputElement).value = '100'; renderPreview(); }
  else play();
});
$('progress').addEventListener('input', function (this: HTMLInputElement) {
  stopPlay();
  state.playhead = parseInt(this.value, 10) / 100;
  renderPreview();
});

// ------------------------------------------------------------ USB serial
// The serial chrome (connect, machine buttons, send controls, progress,
// log) is rendered by the shared grbl-* components; this page only adds
// the fabric-specific safety confirm before sending.
const sendControls = document.querySelector('grbl-send-controls');
if (sendControls) {
  sendControls.addEventListener('send', (e) => {
    e.preventDefault();
    const job = getState().job;
    if (!job) return;
    const fabricOn = readSettings().fabricMode;
    if (!window.confirm('Send ' + job.lines + ' lines of G-code to the plotter?\n\n'
      + (fabricOn
        ? 'Check first: the shirt is flat and held down, the fabric marker is fitted, and the plot stays inside the print area.'
        : 'Check first: paper is in place, the pen is fitted, and the plot stays inside the work area.'))) return;
    streamJob(job.text);
  });
}

// Resize canvas to its displayed size (keeps preview crisp).
function fitCanvas(): void {
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.max(300, Math.round(rect.width * window.devicePixelRatio));
  canvas.height = Math.round(canvas.width * 0.62);
  renderPreview();
}
window.addEventListener('resize', fitCanvas);

// Start with the star example so the page is never empty.
fitCanvas();
loadSvg(EXAMPLES.star, 'example: Star');
