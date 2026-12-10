/**
 * app.ts — UI for the SVG to G-code plotter page (index.html).
 * Imports svg2gcode.ts for parsing/G-code and serial.ts for USB streaming.
 */
import * as S from './svg2gcode';
import * as Serial from './serial';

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

let renderOutput: () => void = function (): void {
  $('gcode').textContent = state.gcode || '; Load an SVG to generate G-code.';
  const st = state.stats;
  if (!st) return;
  $('stat-paths').textContent = String(st.paths);
  $('stat-lines').textContent = String(st.lines);
  $('stat-draw').textContent = (st.drawLength / 1000).toFixed(2) + ' m';
  $('stat-travel').textContent = (st.travelLength / 1000).toFixed(2) + ' m';
  $('stat-time').textContent = formatTime(st.estSeconds);
  ($('download') as HTMLButtonElement).disabled = false;
  $('download').textContent = readSettings().fabricMode
    ? '⬇ Download fabric .gcode' : '⬇ Download .gcode';
  ($('copy') as HTMLButtonElement).disabled = false;
  ($('play') as HTMLButtonElement).disabled = false;
};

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

// ------------------------------------------------------------ USB serial (GRBL)
let serialConn: Serial.SerialPortConnection | null = null;
let serialStreaming = false;
let serialPaused = false;

function logSerial(text: string): void {
  const el = $('serial-log');
  if (el.textContent.indexOf('Serial log — connect') === 0) el.textContent = '';
  el.textContent += text + '\n';
  // Keep the log bounded so a long plot does not grow the page forever.
  const lines = el.textContent.split('\n');
  if (lines.length > 300) el.textContent = lines.slice(-300).join('\n');
  el.scrollTop = el.scrollHeight;
}

function setSerialStatus(text: string, mode: string): void {
  $('serial-status').textContent = text;
  $('serial-dot').className = 'dot' + (mode === 'on' ? ' on' : mode === 'busy' ? ' busy' : '');
}

function updateSerialButtons(): void {
  const connected = !!(serialConn && serialConn.connected);
  const send = $('serial-send') as HTMLButtonElement;
  const pause = $('serial-pause') as HTMLButtonElement;
  const cancel = $('serial-cancel') as HTMLButtonElement;
  const home = $('serial-home') as HTMLButtonElement;
  const unlock = $('serial-unlock') as HTMLButtonElement;
  const disconnect = $('serial-disconnect') as HTMLButtonElement;
  const connect = $('serial-connect') as HTMLButtonElement;
  connect.disabled = connected || serialStreaming;
  disconnect.disabled = !connected;
  send.disabled = !connected || !state.gcode || serialStreaming;
  pause.disabled = !serialStreaming;
  cancel.disabled = !serialStreaming;
  home.disabled = !connected || serialStreaming;
  unlock.disabled = !connected || serialStreaming;
  pause.textContent = serialPaused ? '▶ Resume' : '⏸ Pause';
}

function serialProgress(sent: number, total: number): void {
  const pct = total ? Math.round(sent / total * 100) : 0;
  ($('serial-progress') as HTMLProgressElement).value = pct;
  $('serial-progress-label').textContent = pct + '%';
  if (total) setSerialStatus('Plotting… ' + sent + ' / ' + total + ' lines', 'busy');
}

$('serial-connect').addEventListener('click', async () => {
  if (!Serial.isSerialSupported()) {
    setSerialStatus('Web Serial is not supported in this browser — use Chrome or Edge.', '');
    logSerial('Web Serial is not supported here. Use Chrome or Edge, served over https:// or http://localhost (not file://).');
    return;
  }
  setSerialStatus('Choose the plotter port…', 'busy');
  logSerial('Opening the port picker — pick the USB serial port for your plotter.');
  try {
    const conn = new Serial.SerialPortConnection({
      onLog: (text) => { logSerial('← ' + text); },
      onStatus: () => { /* status is driven below */ },
      onProgress: serialProgress
    });
    await conn.connect(parseInt(($('baud') as HTMLSelectElement).value, 10) || Serial.DEFAULT_BAUD);
    serialConn = conn;
    setSerialStatus('Connected — ' + (($('baud') as HTMLSelectElement).value || Serial.DEFAULT_BAUD) + ' baud', 'on');
    logSerial('Connected. Waiting for the GRBL greeting… (GRBL resets when the port opens.)');
    updateSerialButtons();
  } catch (err) {
    const e = err as Error;
    if (e && (e.name === 'NotFoundError' || e.name === 'AbortError')) {
      setSerialStatus('Not connected — no port selected.', '');
      logSerial('No port selected.');
    } else {
      setSerialStatus('Could not connect: ' + e.message, '');
      logSerial('Connect failed: ' + e.message);
    }
    updateSerialButtons();
  }
});

$('serial-disconnect').addEventListener('click', async () => {
  if (!serialConn) return;
  try { await serialConn.disconnect(); } catch (err) { logSerial('Disconnect: ' + (err as Error).message); }
  serialConn = null;
  serialStreaming = false;
  serialPaused = false;
  setSerialStatus('Not connected', '');
  logSerial('Disconnected.');
  ($('serial-progress') as HTMLProgressElement).value = 0;
  $('serial-progress-label').textContent = '0%';
  updateSerialButtons();
});

$('serial-send').addEventListener('click', async () => {
  if (!serialConn || !state.gcode || serialStreaming) return;
  const lines = Serial.prepareLines(state.gcode);
  const fabricOn = readSettings().fabricMode;
  if (!window.confirm('Send ' + lines.length + ' lines of G-code to the plotter?\n\n'
    + (fabricOn
      ? 'Check first: the shirt is flat and held down, the fabric marker is fitted, and the plot stays inside the print area.'
      : 'Check first: paper is in place, the pen is fitted, and the plot stays inside the work area.'))) return;
  serialStreaming = true;
  serialPaused = false;
  ($('serial-progress') as HTMLProgressElement).value = 0;
  $('serial-progress-label').textContent = '0%';
  setSerialStatus('Plotting… 0 / ' + lines.length + ' lines', 'busy');
  logSerial('Sending ' + lines.length + ' lines…');
  updateSerialButtons();
  try {
    const result = await serialConn.stream(state.gcode);
    if (result.cancelled) {
      setSerialStatus('Cancelled after ' + result.sent + ' / ' + result.total + ' lines.', '');
      logSerial('Cancelled after ' + result.sent + ' lines. Pen is up at the end of the file — check the plotter before restarting.');
    } else {
      setSerialStatus('Done — ' + result.sent + ' lines sent.', 'on');
      logSerial('Done — plot finished, ' + result.sent + ' lines acknowledged by GRBL.');
    }
  } catch (err) {
    setSerialStatus('Plot stopped: ' + (err as Error).message, '');
    logSerial('Plot stopped: ' + (err as Error).message + ' — check the plotter (alarm / error) before sending again.');
  }
  serialStreaming = false;
  serialPaused = false;
  updateSerialButtons();
});

$('serial-pause').addEventListener('click', () => {
  if (!serialConn || !serialStreaming) return;
  if (serialPaused) { serialConn.resume(); serialPaused = false; logSerial('Resumed.'); }
  else { serialConn.pause(); serialPaused = true; logSerial('Paused — the plotter finishes the current line, then waits.'); }
  updateSerialButtons();
});

$('serial-cancel').addEventListener('click', () => {
  if (!serialConn || !serialStreaming) return;
  serialConn.cancel();
  logSerial('Cancelling — stopping after the current line…');
});

$('serial-home').addEventListener('click', async () => {
  if (!serialConn) return;
  setSerialStatus('Homing…', 'busy');
  logSerial('→ $H (home)');
  try { await serialConn.sendCommand('$H'); setSerialStatus('Connected — homed.', 'on'); logSerial('Homing finished.'); }
  catch (err) { setSerialStatus('Home failed: ' + (err as Error).message, ''); logSerial('Home failed: ' + (err as Error).message); }
  updateSerialButtons();
});

$('serial-unlock').addEventListener('click', async () => {
  if (!serialConn) return;
  logSerial('→ $X (unlock)');
  try { await serialConn.sendCommand('$X'); logSerial('Unlocked.'); }
  catch (err) { logSerial('Unlock failed: ' + (err as Error).message); }
  updateSerialButtons();
});

// Serial buttons also depend on whether G-code exists yet.
const baseRenderOutput = renderOutput;
renderOutput = function (): void {
  baseRenderOutput();
  updateSerialButtons();
};
updateSerialButtons();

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
