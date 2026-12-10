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
import { clearJob, setJob, streamJob } from './actions';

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
}

const state: AppState = {
  svgText: '',
  fileName: '',
  parsed: null,
  machine: null,
  placement: null,
  display: null,
  gcode: '',
  stats: null
};

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const preview = document.getElementById('preview-canvas') as import('./components/preview-canvas').PreviewCanvasElement;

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

// ------------------------------------------------------------ settings persistence
// Machine configuration survives reloads: work area, feeds, pen heights,
// fabric preferences all live in localStorage. Saved debounced on every
// change; restored before the first plot; resettable.

const SETTINGS_STORE = 'app.settings.v1';
const SETTING_IDS = [
  'work-w', 'work-h', 'scale-fit', 'scale', 'tolerance', 'offset-x', 'offset-y',
  'flip-y', 'travel-feed', 'draw-feed', 'optimize-travel',
  'pen-up-z', 'pen-down-z', 'pen-mode', 'servo-up', 'servo-down',
  'fabric-mode', 'fabric-marker', 'shirt-color', 'shirt-size',
  'shirt-w', 'shirt-h', 'print-w', 'print-h', 'top-offset', 'fabric-feed'
];

const settingDefaults = new Map<string, string>();
for (const id of SETTING_IDS) {
  const el = $(id) as HTMLInputElement | HTMLSelectElement;
  settingDefaults.set(id, (el as HTMLInputElement).type === 'checkbox' ? String((el as HTMLInputElement).checked) : el.value);
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
function schedulePersist(): void {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persistSettings, 300);
}

function persistSettings(): void {
  const saved: Record<string, string> = {};
  for (const id of SETTING_IDS) {
    const el = $(id) as HTMLInputElement | HTMLSelectElement;
    saved[id] = (el as HTMLInputElement).type === 'checkbox' ? String((el as HTMLInputElement).checked) : el.value;
  }
  localStorage.setItem(SETTINGS_STORE, JSON.stringify(saved));
}

function applySettingVisibility(): void {
  const penMode = ($('pen-mode') as HTMLSelectElement).value;
  $('servo-fields').style.display = penMode === 'servo' ? '' : 'none';
  $('z-fields').style.display = penMode === 'servo' ? 'none' : '';
  const fabricOn = ($('fabric-mode') as HTMLInputElement).checked;
  $('fabric-fields').style.display = fabricOn ? '' : 'none';
  if (fabricOn) updateMarkerNote();
}

function restoreSettings(): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_STORE) || '{}');
    let restored = 0;
    for (const id of SETTING_IDS) {
      if (typeof saved[id] !== 'string') continue;
      const el = $(id) as HTMLInputElement | HTMLSelectElement;
      if ((el as HTMLInputElement).type === 'checkbox') (el as HTMLInputElement).checked = saved[id] === 'true';
      else el.value = saved[id];
      restored++;
    }
    return restored > 0;
  } catch {
    return false;
  }
}

function resetSettings(): void {
  localStorage.removeItem(SETTINGS_STORE);
  for (const [id, value] of settingDefaults) {
    const el = $(id) as HTMLInputElement | HTMLSelectElement;
    if ((el as HTMLInputElement).type === 'checkbox') (el as HTMLInputElement).checked = value === 'true';
    else el.value = value;
  }
  applySettingVisibility();
  rebuild();
}

$('reset-settings').addEventListener('click', resetSettings);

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

function setStatus(msg: string, isError?: boolean, cls?: string): void {
  const el = $('status');
  el.textContent = msg || '';
  el.className = isError ? 'error' : (cls || '');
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
    // Physical-safety guards: warn (amber) and hold the job back until
    // the values can't hurt the machine or the pen.
    const warnings: string[] = [];
    if ((settings.penUpZ ?? 5) <= (settings.penDownZ ?? 0)) {
      warnings.push('pen-up Z must be above pen-down Z; as set, the pen never lifts off the paper');
    }
    if ((settings.travelFeed ?? 3000) > 20000 || (settings.drawFeed ?? 1000) > 20000) {
      warnings.push('feeds above 20000 mm/min exceed most machines\' max rate; GRBL will error');
    }
    if (settings.fabricMode && settings.fabricDrawFeed > 3000) {
      warnings.push('fabric feed above 3000 mm/min will drag and bleed on fabric');
    }
    if (!settings.fabricMode && !settings.scaleToFit && state.machine.bounds) {
      const b = state.machine.bounds;
      const workW = settings.workWidth ?? 200, workH = settings.workHeight ?? 200;
      if (b.maxX > workW + 0.5 || b.maxY > workH + 0.5 || b.minX < -0.5 || b.minY < -0.5) {
        warnings.push('with manual scale + offset, the drawing extends outside the work area; GRBL soft limits will stop it');
      }
    }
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
    let msg = state.parsed.polylines.length + ' path(s) parsed from '
      + (state.fileName || 'SVG') + ': ' + state.stats.lines + ' lines of G-code.';
    if (state.stats.travelSaved > 1) {
      msg += ' Path order optimised, saved about '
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
    if (warnings.length) {
      // Amber warning: the drawing still previews, but sending is blocked.
      setStatus('⚠ ' + warnings.join(' · '), false, 'warning');
      clearJob();
      return;
    }
    setJob(state.fileName || 'drawing', state.gcode);
    setStatus(msg);
  } catch (err) {
    setStatus('Could not parse that SVG: ' + (err as Error).message, true);
  }
  preview.setSettings({
      fabricMode: settings.fabricMode,
      workWidth: settings.workWidth ?? 200,
      workHeight: settings.workHeight ?? 200,
      shirtWidth: settings.shirtWidth,
      shirtHeight: settings.shirtHeight,
      shirtColor: settings.shirtColor
    });
    preview.setData({
      machine: state.machine,
      display: state.display,
      placement: state.placement,
      estSeconds: state.stats?.estSeconds ?? 0
    });
    renderOutput();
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
  el.addEventListener('input', () => { rebuild(); schedulePersist(); });
  el.addEventListener('change', () => { rebuild(); schedulePersist(); });
});

$('pen-mode').addEventListener('change', function (this: HTMLSelectElement) {
  applySettingVisibility();
});

// ------------------------------------------------------------ fabric mode
const MARKER_NOTES: Record<string, string> = {
  'Tulip fine-tip': 'Tulip fine-tip: no heat setting needed. Let the ink dry for a day before wearing or washing. A good first choice on light cotton.',
  'Tulip dual-tip': 'Tulip dual-tip (fine + brush): no heat setting needed; let dry for a day. The brush tip lays down more ink, so keep the feed slow.',
  'ARTISTRO': 'ARTISTRO: let dry, then iron on the reverse to help set the ink for a more wash-resistant finish.',
  'Edding': 'Edding textile marker: let dry, then iron to heat-set. Check the pen\u2019s own instructions for time and temperature.'
};
const SHIRT_SIZES: Record<string, { w: number; h: number }> = {
  S: { w: 460, h: 660 }, M: { w: 500, h: 690 },
  L: { w: 540, h: 720 }, XL: { w: 580, h: 750 }
};

function updateMarkerNote(): void {
  $('marker-note').textContent = MARKER_NOTES[($('fabric-marker') as HTMLSelectElement).value] || '';
}

$('fabric-mode').addEventListener('change', function (this: HTMLInputElement) {
  applySettingVisibility();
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
    () => { setStatus('Copy failed. Select the text manually.', true); });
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

// ------------------------------------------------------------ collapsible setup rail

const RAIL_STORE = 'app.setup-rail.v1';
const mainGrid = document.getElementById('main-grid') as HTMLElement;
const setupToggle = $('setup-toggle') as HTMLButtonElement;
const setupPill = $('setup-pill') as HTMLButtonElement;

function applySetupRail(collapsed: boolean): void {
  mainGrid.classList.toggle('setup-collapsed', collapsed);
  setupToggle.setAttribute('aria-expanded', String(!collapsed));
  setupToggle.textContent = collapsed ? '\u2699 Plot setup' : '\u2715 Collapse setup';
  setupPill.style.display = collapsed ? 'inline-block' : 'none';
  localStorage.setItem(RAIL_STORE, collapsed ? 'collapsed' : 'open');
  // The preview canvas needs a fresh fit at its new column width.
  window.dispatchEvent(new Event('resize'));
}

let railCollapsed = false;
try {
  railCollapsed = localStorage.getItem(RAIL_STORE) === 'collapsed';
} catch { /* first visit */ }
setupToggle.addEventListener('click', () => {
  railCollapsed = !railCollapsed;
  applySetupRail(railCollapsed);
});
setupPill.addEventListener('click', () => {
  railCollapsed = false;
  applySetupRail(railCollapsed);
});
applySetupRail(railCollapsed);

// Restore the last session's machine configuration, then start with the
// star example so the page is never empty.
applySettingVisibility();
if (restoreSettings()) applySettingVisibility();
loadSvg(EXAMPLES.star, 'example: Star');
