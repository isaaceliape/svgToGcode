/**
 * controller.ts — controller page glue (transitional phase 1).
 * Serial chrome (connect, machine buttons, send controls, file picker,
 * progress, log) is now the shared grbl-* components backed by
 * actions.ts + store.ts. The DRO, jog, MDI, probe, shortcuts and
 * console still live here and move into their own components in
 * phase 2.
 */
import './components/index';
import * as actions from './actions';
import type { JogAxis } from './store';
import { getState, subscribe, update } from './store';

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

// ----------------------------------------------------------------- DRO (transitional; becomes <grbl-dro>)

function fillRow(prefix: string, values: number[] | null): void {
  for (let i = 0; i < 6; i++) {
    const el = document.getElementById(prefix + i);
    if (!el) continue;
    const wrap = el.parentElement as HTMLElement;
    if (i >= 3) wrap.style.display = values && values.length > i ? '' : 'none';
    el.textContent = values && values.length > i ? values[i].toFixed(3) : '–';
  }
}

function renderPositions(s: ReturnType<typeof getState>): void {
  // Derive whichever position set is missing from the other + WCO.
  let wpos = s.wpos;
  let mpos = s.mpos;
  if (!wpos && mpos && s.wco) wpos = mpos.map((v, i) => v - (s.wco![i] ?? 0));
  if (!mpos && wpos && s.wco) mpos = wpos.map((v, i) => v + (s.wco![i] ?? 0));
  fillRow('pos-', wpos);
  fillRow('mpos-', mpos);
  fillRow('wco-', s.wco);
  $('dro-mpos').style.display = mpos ? '' : 'none';
  $('dro-wco').style.display = s.wco ? '' : 'none';
  const info = $('run-info');
  info.style.display = s.feed !== null || s.overrides ? '' : 'none';
  if (s.feed !== null) $('run-feed').textContent = s.feed.toFixed(0);
  if (s.spindle !== null) $('run-spindle').textContent = s.spindle.toFixed(0);
  if (s.overrides) {
    $('run-ov').textContent = 'F ' + s.overrides[0] + ' · R ' + s.overrides[1] + ' · S ' + s.overrides[2] + '%';
  }
}

subscribe((s) => {
  renderPositions(s);
  const offline = s.connState !== 'connected' || s.busy;
  document.querySelectorAll<HTMLButtonElement>('.jog').forEach((b) => { b.disabled = offline; });
  ($('jog-stop') as HTMLButtonElement).disabled = offline;
  document.querySelectorAll<HTMLButtonElement>('.mdi-btn').forEach((b) => { b.disabled = offline; });
  ($('probe-start') as HTMLButtonElement).disabled = offline;
  ($('status-btn') as HTMLButtonElement).disabled = s.connState !== 'connected';
  ($('console-send') as HTMLButtonElement).disabled = s.connState !== 'connected' || s.busy;
  ($('console-input') as HTMLInputElement).disabled = s.connState !== 'connected';
});

$('status-btn').addEventListener('click', () => { actions.sendRaw('?'); });

// ----------------------------------------------------------------- jogging

function jog(axis: JogAxis, sign: number): void {
  actions.jog(axis, sign);
}

function jogXY(axisX: JogAxis | null, signX: number, axisY: JogAxis | null, signY: number): void {
  actions.jogXY(axisX, signX, axisY, signY);
}

document.querySelectorAll<HTMLButtonElement>('.jog[data-x], .jog[data-axis]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (btn.dataset.axis) {
      jog(btn.dataset.axis as JogAxis, parseFloat(btn.dataset.sign!));
    } else {
      jogXY(
        btn.dataset.x ? 'X' : null, btn.dataset.x ? parseFloat(btn.dataset.x) : 0,
        btn.dataset.y ? 'Y' : null, btn.dataset.y ? parseFloat(btn.dataset.y) : 0
      );
    }
  });
});
$('jog-stop').addEventListener('click', () => { actions.stopJog(); });

['jog-dist', 'jog-feed'].forEach((id) => {
  $(id).addEventListener('change', () => {
    const dist = parseFloat(($('jog-dist') as HTMLSelectElement).value) || 1;
    const feed = parseFloat(($('jog-feed') as HTMLInputElement).value) || 3000;
    update({ jogDist: dist, jogFeed: feed });
  });
});

// ----------------------------------------------------------------- MDI buttons (saved one-click commands)

const MDI_STORE = 'controller.mdi.v1';
interface MdiButton { label: string; cmd: string; }

function loadMdi(): MdiButton[] {
  try {
    const raw = JSON.parse(localStorage.getItem(MDI_STORE) || '');
    if (Array.isArray(raw)) {
      return raw.filter((b: MdiButton) => b && typeof b.label === 'string' && typeof b.cmd === 'string');
    }
  } catch { /* first visit — fall through to defaults */ }
  return [
    { label: '⌂ Go to origin', cmd: 'G0 X0 Y0' },
    { label: 'Pen up (M5)', cmd: 'M5' },
    { label: 'Pen down (M3 S90)', cmd: 'M3 S90' },
    { label: 'Settings ($$)', cmd: '$$' }
  ];
}

const mdi: MdiButton[] = loadMdi();

function saveMdi(): void {
  localStorage.setItem(MDI_STORE, JSON.stringify(mdi));
}

function renderMdi(): void {
  const list = $('mdi-list');
  list.innerHTML = '';
  if (!mdi.length) {
    const empty = document.createElement('span');
    empty.style.cssText = 'color:var(--muted); font-size:0.85rem;';
    empty.textContent = 'No buttons yet — add one below.';
    list.appendChild(empty);
  }
  mdi.forEach((b, i) => {
    const btn = document.createElement('button');
    btn.className = 'mdi-btn';
    btn.textContent = b.label;
    btn.title = b.cmd;
    btn.disabled = !actions.connected() || getState().busy;
    btn.addEventListener('click', () => { actions.sendRaw(b.cmd); });
    const del = document.createElement('button');
    del.textContent = '✕';
    del.className = 'mdi-del';
    del.title = 'Remove button';
    del.addEventListener('click', () => {
      mdi.splice(i, 1);
      saveMdi();
      renderMdi();
    });
    list.appendChild(btn);
    list.appendChild(del);
  });
}

$('mdi-add').addEventListener('click', () => {
  const label = ($('mdi-label') as HTMLInputElement).value.trim();
  const cmd = ($('mdi-cmd') as HTMLInputElement).value.trim();
  if (!label || !cmd) return;
  mdi.push({ label, cmd });
  saveMdi();
  renderMdi();
  ($('mdi-label') as HTMLInputElement).value = '';
  ($('mdi-cmd') as HTMLInputElement).value = '';
});

// ----------------------------------------------------------------- Z-probe (G38.2 touch-off)

function numField(id: string, def: number): number {
  const n = parseFloat(($(id) as HTMLInputElement).value);
  return isNaN(n) ? def : n;
}

$('probe-start').addEventListener('click', () => {
  actions.probe(
    numField('probe-target', -5),
    numField('probe-plate', 1),
    numField('probe-feed', 100),
    numField('probe-lift', 5)
  );
});

// ----------------------------------------------------------------- keyboard shortcuts (remappable)

type ActionId = 'jogX-' | 'jogX+' | 'jogY-' | 'jogY+' | 'jogZ-' | 'jogZ+'
  | 'jogStop' | 'hold' | 'resume' | 'home' | 'unlock' | 'refresh';

interface ShortcutDef { id: ActionId; label: string; key: string; }

const SHORTCUT_DEFS: ShortcutDef[] = [
  { id: 'jogX-', label: 'Jog X −', key: 'ArrowLeft' },
  { id: 'jogX+', label: 'Jog X +', key: 'ArrowRight' },
  { id: 'jogY-', label: 'Jog Y −', key: 'ArrowDown' },
  { id: 'jogY+', label: 'Jog Y +', key: 'ArrowUp' },
  { id: 'jogZ-', label: 'Jog Z −', key: 'PageDown' },
  { id: 'jogZ+', label: 'Jog Z +', key: 'PageUp' },
  { id: 'jogStop', label: 'Stop jog', key: 'Escape' },
  { id: 'hold', label: 'Feed hold', key: 'h' },
  { id: 'resume', label: 'Resume', key: 'r' },
  { id: 'home', label: 'Home ($H)', key: '' },
  { id: 'unlock', label: 'Unlock ($X)', key: '' },
  { id: 'refresh', label: 'Refresh position', key: '' }
];

const KEY_STORE = 'controller.keys.v1';
const keyBindings: Record<string, string> = {
  ...Object.fromEntries(SHORTCUT_DEFS.map((d) => [d.id, d.key])),
  ...JSON.parse(localStorage.getItem(KEY_STORE) || '{}')
};

let captureAction: ActionId | null = null;

function keyLabel(key: string): string {
  const pretty: Record<string, string> = {
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    PageUp: 'PgUp', PageDown: 'PgDn', Escape: 'Esc', ' ': 'Space'
  };
  return pretty[key] || key;
}

function renderKeys(): void {
  const list = $('keys-list');
  list.innerHTML = '';
  SHORTCUT_DEFS.forEach((def) => {
    const row = document.createElement('div');
    row.className = 'key-row';
    const label = document.createElement('span');
    label.textContent = def.label;
    const btn = document.createElement('button');
    const capturing = captureAction === def.id;
    btn.textContent = capturing ? 'press a key…' : (keyBindings[def.id] ? keyLabel(keyBindings[def.id]) : 'click to set');
    if (capturing) btn.className = 'capturing';
    btn.addEventListener('click', () => {
      captureAction = capturing ? null : def.id;
      renderKeys();
    });
    row.appendChild(label);
    row.appendChild(btn);
    list.appendChild(row);
  });
}

function runAction(action: ActionId): void {
  switch (action) {
    case 'jogX-': jog('X', -1); break;
    case 'jogX+': jog('X', 1); break;
    case 'jogY-': jog('Y', -1); break;
    case 'jogY+': jog('Y', 1); break;
    case 'jogZ-': jog('Z', -1); break;
    case 'jogZ+': jog('Z', 1); break;
    case 'jogStop': actions.stopJog(); break;
    case 'hold': actions.writeRealtime('!'); break;
    case 'resume': actions.writeRealtime('~'); break;
    case 'home': actions.sendRaw('$H'); break;
    case 'unlock': actions.sendRaw('$X'); break;
    case 'refresh': actions.sendRaw('?'); break;
  }
}

document.addEventListener('keydown', (e) => {
  // Shortcut capture works even while an input has focus.
  if (captureAction) {
    e.preventDefault();
    if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) {
      // If another action already uses this key, take it over.
      for (const id of Object.keys(keyBindings)) {
        if (keyBindings[id] === e.key && id !== captureAction) delete keyBindings[id];
      }
      keyBindings[captureAction] = e.key;
      localStorage.setItem(KEY_STORE, JSON.stringify(keyBindings));
      captureAction = null;
      renderKeys();
    }
    return;
  }
  if (!actions.connected() || getState().busy) return;
  const tag = (document.activeElement && document.activeElement.tagName) || '';
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  const action = Object.keys(keyBindings).find((id) => keyBindings[id] === e.key);
  if (action) { e.preventDefault(); runAction(action as ActionId); }
});

// ----------------------------------------------------------------- console

$('console-send').addEventListener('click', () => {
  const input = $('console-input') as HTMLInputElement;
  actions.sendRaw(input.value);
  input.value = '';
  input.focus();
});
$('console-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    actions.sendRaw(($('console-input') as HTMLInputElement).value);
    ($('console-input') as HTMLInputElement).value = '';
  }
});

renderMdi();
renderKeys();
