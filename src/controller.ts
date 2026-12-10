/**
 * controller.ts — standalone plotter controller page (controller.html).
 * Pairs with the page markup and reuses serial.ts: SerialPortConnection
 * for USB transport, GrblStreamer for ok/error line-by-line streaming.
 * Plain TypeScript module, no dependencies.
 */
import * as PS from './serial';

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

const conn = new PS.SerialPortConnection({
  onStatus,
  // Late-bound: onLog is re-assigned below to also parse status reports.
  onLog: (text: string) => onLog(text),
  onProgress
});

let gcodeText: string | null = null; // loaded file contents
let streaming = false;
let busy = false;                    // true while a command/job is in flight

const LOG_MAX = 400;
function logLine(text: string): void {
  const el = $('log');
  const time = new Date().toTimeString().slice(0, 8);
  el.textContent += '[' + time + '] ' + text + '\n';
  while (el.textContent.split('\n').length > LOG_MAX) {
    el.textContent = el.textContent.slice(el.textContent.indexOf('\n') + 1);
  }
  el.scrollTop = el.scrollHeight;
}
let onLog: (text: string) => void = function (text: string): void {
  logLine('< ' + text);
};
// (re-assigned near the bottom of this file to also parse status reports)

// ----------------------------------------------------------------- status

function onStatus(state: 'connected' | 'disconnected'): void {
  if (state === 'connected') {
    $('dot').className = 'dot on';
    $('status-label').textContent = 'Connected';
  } else {
    $('dot').className = 'dot';
    $('status-label').textContent = 'Not connected';
  }
  updateButtons();
}

function updateButtons(): void {
  const connected = conn.connected;
  const btn = (id: string) => $(id) as HTMLButtonElement;
  btn('connect').disabled = connected;
  btn('disconnect').disabled = !connected;
  ($('baud') as HTMLSelectElement).disabled = connected;
  btn('home').disabled = !connected || busy;
  btn('unlock').disabled = !connected || busy;
  btn('hold').disabled = !connected || busy;   // feed hold '!'
  btn('resume').disabled = !connected || busy; // cycle resume '~'
  btn('status-btn').disabled = !connected;     // '?'
  btn('console-send').disabled = !connected || busy;
  btn('send-file').disabled = !connected || !gcodeText || busy || streaming;
  btn('pause').disabled = !streaming;
  btn('cancel').disabled = !streaming;
  ($('console-input') as HTMLInputElement).disabled = !connected;
  document.querySelectorAll<HTMLButtonElement>('.jog').forEach((b) => { b.disabled = !connected || busy; });
  document.querySelectorAll<HTMLButtonElement>('.mdi-btn').forEach((b) => { b.disabled = !connected || busy; });
  btn('probe-start').disabled = !connected || busy;
}

// ----------------------------------------------------------------- status-report parsing
// GRBL v1.1 status report fields:
//   <State|MPos:x,y,z|WCO:...|FS:feed,spindle|Ov:f,r,s|Pn:...>
// WPos and MPos are mutually exclusive (depends on $10); WCO lets us
// derive the missing one (MPos = WPos + WCO).

const REPORT_RE = {
  state: /^\s*<(\w+)/,
  pos: /(WPos|MPos):\s*(-?[\d.]+(?:,-?[\d.]+)*)/,
  wco: /WCO:\s*(-?[\d.]+(?:,-?[\d.]+)*)/,
  fs: /FS:\s*([\d.]+),\s*([\d.]+)/,
  ov: /Ov:\s*(\d+),\s*(\d+),\s*(\d+)/,
  prb: /\[PRB:(-?[\d.]+(?:,-?[\d.]+)*)?:(\d+)\]/
};

interface ReportState {
  wpos: number[] | null;
  mpos: number[] | null;
  wco: number[] | null;
  feed: number | null;
  spindle: number | null;
  ov: [number, number, number] | null;
}

const report: ReportState = { wpos: null, mpos: null, wco: null, feed: null, spindle: null, ov: null };

function fillRow(prefix: string, values: number[] | null): void {
  for (let i = 0; i < 6; i++) {
    const el = document.getElementById(prefix + i);
    if (!el) continue;
    const wrap = el.parentElement as HTMLElement;
    if (i >= 3) wrap.style.display = values && values.length > i ? '' : 'none';
    el.textContent = values && values.length > i ? values[i].toFixed(3) : '–';
  }
}

function renderPositions(): void {
  // Derive whichever position set is missing from the other + WCO.
  let wpos = report.wpos;
  let mpos = report.mpos;
  if (!wpos && mpos && report.wco) {
    wpos = mpos.map((v, i) => v - (report.wco![i] ?? 0));
  }
  if (!mpos && wpos && report.wco) {
    mpos = wpos.map((v, i) => v + (report.wco![i] ?? 0));
  }
  fillRow('pos-', wpos);
  fillRow('mpos-', mpos);
  fillRow('wco-', report.wco);
  $('dro-mpos').style.display = mpos ? '' : 'none';
  $('dro-wco').style.display = report.wco ? '' : 'none';
  const info = $('run-info');
  info.style.display = report.feed !== null || report.ov ? '' : 'none';
  if (report.feed !== null) $('run-feed').textContent = report.feed.toFixed(0);
  if (report.spindle !== null) $('run-spindle').textContent = report.spindle.toFixed(0);
  if (report.ov) {
    $('run-ov').textContent = 'F ' + report.ov[0] + ' · R ' + report.ov[1] + ' · S ' + report.ov[2] + '%';
  }
}

function handleReport(line: string): void {
  const state = REPORT_RE.state.exec(line);
  if (state) {
    $('machine-state').textContent = state[1];
    dotForState(state[1]);
  }
  const pos = REPORT_RE.pos.exec(line);
  if (pos) {
    const vals = pos[2].split(',').map(Number);
    if (pos[1] === 'WPos') report.wpos = vals; else report.mpos = vals;
  }
  const wco = REPORT_RE.wco.exec(line);
  if (wco) report.wco = wco[1].split(',').map(Number);
  const fs = REPORT_RE.fs.exec(line);
  if (fs) { report.feed = parseFloat(fs[1]); report.spindle = parseFloat(fs[2]); }
  const ov = REPORT_RE.ov.exec(line);
  if (ov) report.ov = [parseInt(ov[1], 10), parseInt(ov[2], 10), parseInt(ov[3], 10)];
  const prb = REPORT_RE.prb.exec(line);
  if (prb) {
    const success = prb[2] !== '0';
    const z = prb[1].split(',')[2] ?? prb[1];
    $('probe-result').textContent = success
      ? `Probe contact at Z ${z} mm (direction ${prb[2]}).`
      : 'Probe failed — no contact before the target distance.';
  }
  if (state || pos || wco || fs || ov || prb) renderPositions();
}

function dotForState(state: string): void {
  const dot = $('dot');
  const s = state.toLowerCase();
  if (s === 'alarm') dot.className = 'dot busy';
  else if (s === 'run' || s === 'jog' || s === 'hold') dot.className = 'dot busy';
  else dot.className = 'dot on';
}

// ----------------------------------------------------------------- connection

$('connect').addEventListener('click', async () => {
  try {
    const baud = parseInt(($('baud') as HTMLSelectElement).value, 10);
    logLine('Connecting at ' + baud + ' baud…');
    await conn.connect(baud);
    logLine('Connected. GRBL greeting shown above (if any).');
    updateButtons();
    sendRaw('?'); // ask for a status report to fill the position readout
  } catch (e) {
    logLine('Connect failed: ' + (e as Error).message);
  }
});

$('disconnect').addEventListener('click', async () => {
  try {
    if (streaming) ($('cancel') as HTMLButtonElement).click();
    await conn.disconnect();
    logLine('Disconnected.');
  } catch (e) {
    logLine('Disconnect failed: ' + (e as Error).message);
  }
  updateButtons();
});

// ----------------------------------------------------------------- raw command console

/** Write bytes without waiting for "ok" — real-time chars (?, !, ~, 0x85). */
async function writeRaw(data: string | Uint8Array): Promise<void> {
  if (!conn.streamer) throw new Error('Not connected to a plotter.');
  await conn.streamer.transport.write(data);
}

async function sendRaw(cmd: string): Promise<void> {
  cmd = String(cmd || '').trim();
  if (!cmd || !conn.connected) return;
  busy = true; updateButtons();
  logLine('> ' + cmd);
  if (cmd === '?') {
    // '?' gets an instant status report back, not "ok" — write it directly
    try {
      await writeRaw('?\n');
    } catch (e) { logLine('Write failed: ' + (e as Error).message); }
  } else {
    try {
      await conn.sendCommand(cmd);
    } catch (e) { logLine('Error: ' + (e as Error).message); }
  }
  busy = false; updateButtons();
}

$('console-send').addEventListener('click', () => {
  const input = $('console-input') as HTMLInputElement;
  sendRaw(input.value);
  input.value = '';
  input.focus();
});
$('console-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    sendRaw(($('console-input') as HTMLInputElement).value);
    ($('console-input') as HTMLInputElement).value = '';
  }
});

// ----------------------------------------------------------------- machine buttons

$('home').addEventListener('click', () => { sendRaw('$H'); });
$('unlock').addEventListener('click', () => { sendRaw('$X'); });
$('settings').addEventListener('click', () => { sendRaw('$$'); });

$('hold').addEventListener('click', async () => {
  try {
    await writeRaw('!');
    logLine('> ! (feed hold)');
  } catch (e) { logLine('Write failed: ' + (e as Error).message); }
});
$('resume').addEventListener('click', async () => {
  try {
    await writeRaw('~');
    logLine('> ~ (cycle resume)');
  } catch (e) { logLine('Write failed: ' + (e as Error).message); }
});
$('status-btn').addEventListener('click', () => { sendRaw('?'); });

// ----------------------------------------------------------------- jogging

function jog(axis: 'X' | 'Y' | 'Z', sign: number): void {
  jogXY(axis, sign, null, 0);
}

/** One $J command; dx/dy are ±dist or null. Diagonals use a single
 *  command so GRBL moves both axes at once (true diagonal). */
function jogXY(axisX: 'X' | 'Y' | 'Z' | null, signX: number,
  axisY: 'X' | 'Y' | 'Z' | null, signY: number): void {
  if (!conn.connected) return;
  const dist = parseFloat(($('jog-dist') as HTMLSelectElement).value) || 1;
  const feed = parseFloat(($('jog-feed') as HTMLInputElement).value) || 3000;
  let move = '';
  if (axisX) move += axisX + (signX * dist);
  if (axisY) move += axisY + (signY * dist);
  if (move) sendRaw('$J=G91 G21 ' + move + ' F' + feed);
}

document.querySelectorAll<HTMLButtonElement>('.jog[data-x], .jog[data-axis]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (btn.dataset.axis) {
      jog(btn.dataset.axis as 'X' | 'Y' | 'Z', parseFloat(btn.dataset.sign!));
    } else {
      jogXY(
        btn.dataset.x ? 'X' : null, btn.dataset.x ? parseFloat(btn.dataset.x) : 0,
        btn.dataset.y ? 'Y' : null, btn.dataset.y ? parseFloat(btn.dataset.y) : 0
      );
    }
  });
});
$('jog-stop').addEventListener('click', () => { stopJog(); });

// 0x85 is GRBL v1.1 jog cancel
async function stopJog(): Promise<void> {
  try {
    await writeRaw(new Uint8Array([0x85]));
    logLine('> [jog cancel 0x85]');
  } catch (e) { logLine('Write failed: ' + (e as Error).message); }
}

// ----------------------------------------------------------------- G-code file streaming

$('file-input').addEventListener('change', function (this: HTMLInputElement) {
  const file = this.files![0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    gcodeText = String(reader.result);
    const lines = PS.prepareLines(gcodeText).length;
    $('file-name').textContent = file.name;
    $('file-info').textContent = lines + ' lines to send';
    updateButtons();
  };
  reader.readAsText(file);
});

$('send-file').addEventListener('click', async () => {
  if (!gcodeText || !conn.connected) return;
  streaming = true;
  busy = true;
  onProgress(0, PS.prepareLines(gcodeText).length);
  logLine('Streaming G-code…');
  updateButtons();
  try {
    const result = await conn.stream(gcodeText);
    if (result.cancelled) {
      logLine('Stream cancelled after ' + result.sent + '/' + result.total + ' lines.');
    } else {
      logLine('Done — ' + result.sent + '/' + result.total + ' lines acked by GRBL.');
    }
  } catch (e) {
    logLine('Stream failed: ' + (e as Error).message);
  }
  streaming = false;
  busy = false;
  updateButtons();
});

$('pause').addEventListener('click', () => {
  // Pause mid-stream: GRBL feed hold now, pause the queued lines too.
  ($('hold') as HTMLButtonElement).click();
  conn.pause();
  logLine('Stream paused (feed hold). Resume to continue.');
  ($('pause') as HTMLButtonElement).disabled = true;
  ($('resume-stream') as HTMLButtonElement).disabled = false;
});

$('resume-stream').addEventListener('click', () => {
  conn.resume();
  ($('resume') as HTMLButtonElement).click();
  logLine('Stream resumed.');
  ($('pause') as HTMLButtonElement).disabled = false;
  ($('resume-stream') as HTMLButtonElement).disabled = true;
});

$('cancel').addEventListener('click', () => {
  conn.cancel();
  logLine('Cancelling stream…');
  ($('cancel') as HTMLButtonElement).disabled = true;
});

function onProgress(sent: number, total: number): void {
  const pct = total ? Math.round((sent / total) * 100) : 0;
  ($('progress') as HTMLProgressElement).value = pct;
  $('progress-label').textContent = sent + '/' + total + ' · ' + pct + '%';
  if (pct >= 100) {
    ($('pause') as HTMLButtonElement).disabled = true;
    ($('resume-stream') as HTMLButtonElement).disabled = true;
  }
}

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
    case 'jogStop': stopJog(); break;
    case 'hold': ($('hold') as HTMLButtonElement).click(); break;
    case 'resume': ($('resume') as HTMLButtonElement).click(); break;
    case 'home': sendRaw('$H'); break;
    case 'unlock': sendRaw('$X'); break;
    case 'refresh': sendRaw('?'); break;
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
  if (!conn.connected || busy) return;
  const tag = (document.activeElement && document.activeElement.tagName) || '';
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  const action = Object.keys(keyBindings).find((id) => keyBindings[id] === e.key);
  if (action) { e.preventDefault(); runAction(action as ActionId); }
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
    btn.disabled = !conn.connected || busy;
    btn.addEventListener('click', () => { sendRaw(b.cmd); });
    const del = document.createElement('button');
    del.textContent = '✕';
    del.className = 'mdi-del';
    del.title = 'Remove button';
    del.addEventListener('click', () => {
      mdi.splice(i, 1);
      saveMdi();
      renderMdi();
      updateButtons();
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
  updateButtons();
  ($('mdi-label') as HTMLInputElement).value = '';
  ($('mdi-cmd') as HTMLInputElement).value = '';
});

// ----------------------------------------------------------------- Z-probe (G38.2 touch-off)

function numField(id: string, def: number): number {
  const n = parseFloat(($(id) as HTMLInputElement).value);
  return isNaN(n) ? def : n;
}

$('probe-start').addEventListener('click', async () => {
  const travel = numField('probe-target', -5);   // negative: downward travel
  const plate = numField('probe-plate', 1);
  const feed = Math.max(1, numField('probe-feed', 100));
  const lift = numField('probe-lift', 5);
  busy = true;
  updateButtons();
  logLine(`Probing… G38.2 Z${travel} F${feed}`);
  try {
    await conn.sendCommand(`G38.2 Z${travel} F${feed}`);
    // [PRB:...] already parsed by handleReport; on success, zero at the plate top.
    logLine(`Probe contact. Setting Z0 to plate top (${plate} mm).`);
    await conn.sendCommand(`G10 L20 P0 Z${plate}`);
    if (lift > 0) {
      await conn.sendCommand(`G0 Z${lift}`);
      logLine(`Pen lifted to Z ${lift} mm.`);
    }
    logLine('Done — Z zeroed at the plate top.');
  } catch (e) {
    logLine('Probe failed: ' + (e as Error).message
      + ' — "no contact" usually means the plate is farther than the travel you set.');
  }
  busy = false;
  updateButtons();
});

// Status reports from the plotter arrive as log lines; parse them here.
const baseOnLog = onLog;
onLog = function (text: string) {
  baseOnLog(text);
  handleReport(text);
};

updateButtons();
renderMdi();
renderKeys();
