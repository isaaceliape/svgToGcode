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
}

// ----------------------------------------------------------------- position (WPos from <Idle|WPos:...> reports)

const WPOS_RE = /WPos:\s*(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+)/;

function handleReport(line: string): void {
  const m = WPOS_RE.exec(line);
  if (m) {
    $('pos-x').textContent = m[1];
    $('pos-y').textContent = m[2];
    $('pos-z').textContent = m[3];
    return;
  }
  const state = /^\s*<(\w+)/.exec(line);
  if (state) {
    $('machine-state').textContent = state[1];
    dotForState(state[1]);
  }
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
$('jog-stop').addEventListener('click', async () => {
  // 0x85 is GRBL v1.1 jog cancel
  try {
    await writeRaw(new Uint8Array([0x85]));
    logLine('> [jog cancel 0x85]');
  } catch (e) { logLine('Write failed: ' + (e as Error).message); }
});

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

// ----------------------------------------------------------------- keyboard jogging (arrow keys)

document.addEventListener('keydown', (e) => {
  if (!conn.connected || busy) return;
  const tag = (document.activeElement && document.activeElement.tagName) || '';
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  const map: Record<string, [axis: 'X' | 'Y' | 'Z', sign: number]> = {
    ArrowUp: ['Y', 1], ArrowDown: ['Y', -1], ArrowRight: ['X', 1], ArrowLeft: ['X', -1],
    PageUp: ['Z', 1], PageDown: ['Z', -1]
  };
  const j = map[e.key];
  if (j) { e.preventDefault(); jog(j[0], j[1]); }
});

// Status reports from the plotter arrive as log lines; parse them here.
const baseOnLog = onLog;
onLog = function (text: string) {
  baseOnLog(text);
  handleReport(text);
};

updateButtons();
