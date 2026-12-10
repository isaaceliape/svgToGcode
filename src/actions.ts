/**
 * actions.ts — page-level behaviors on top of serial.ts and store.ts:
 * connection lifecycle, raw commands, G-code streaming, jogging and the
 * Z-probe flow. Components and page glue both call these; all resulting
 * state lands in the store. One connection instance per page.
 */
import * as PS from './serial';
import { Alert, JogAxis, appendLog, getState, update } from './store';

// ------------------------------------------------------- GRBL error/alarm translation

const GRBL_ERRORS: Record<string, string> = {
  '1': 'a G-code word was missing its command letter',
  '2': 'a numeric value has a bad format',
  '3': 'that $ system command is not recognized',
  '4': 'a negative value was sent where a positive one is required',
  '5': 'homing is not enabled ($22) — enable homing or use soft limits',
  '6': 'a settings step-pulse time is below the 3 µs minimum',
  '7': 'the EEPROM read failed (settings restored to defaults)'
};

const GRBL_ALARMS: Record<string, string> = {
  '1': 'hard limit triggered — jog clear of the limit switch, then Unlock ($X)',
  '2': 'soft limit triggered — the target is outside the machine travel; jog back inside, then Unlock ($X)',
  '3': 'the machine lost position (reset while in motion) — home ($H) before plotting',
  '4': 'probe failed: no contact within the travel distance',
  '5': 'probe failed: the probe contact opened before the move ended',
  '6': 'homing failed: reset while homing',
  '7': 'homing failed: a limit switch was never found',
  '8': 'homing failed: could not clear the limit switch at cycle start',
  '9': 'homing failed: could not find the limit switch within travel'
};

/** Translate a raw GRBL "error:N" / "ALARM:N" reply into plain language. */
export function humanizeGrbl(line: string): string {
  let m = /\berror:(\d+)/i.exec(line);
  if (m) {
    const meaning = GRBL_ERRORS[m[1]] ?? 'see the GRBL docs for this error code';
    return `GRBL ${line.trim()} — ${meaning}`;
  }
  m = /\bALARM:(\d+)/i.exec(line);
  if (m) {
    const meaning = GRBL_ALARMS[m[1]] ?? 'the machine stopped for safety — home ($H) or Unlock ($X) to recover';
    return `Machine alarm — ${meaning}`;
  }
  return line;
}

let conn: PS.SerialPortConnection | null = null;

function stamp(): string {
  return new Date().toTimeString().slice(0, 8);
}

export function log(text: string): void {
  appendLog(`[${stamp()}] ${text}`);
}

export function connected(): boolean {
  return !!conn && conn.connected;
}

// ------------------------------------------------------- status-report parsing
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

function applyReport(line: string): void {
  if (/^\s*ALARM/i.test(line)) {
    const a: Alert = { level: 'alarm', text: humanizeGrbl(line) };
    update({ alert: a });
  }
  const state = REPORT_RE.state.exec(line);
  if (state) update({ machineState: state[1] });
  const pos = REPORT_RE.pos.exec(line);
  if (pos) {
    const vals = pos[2].split(',').map(Number);
    if (pos[1] === 'WPos') update({ wpos: vals }); else update({ mpos: vals });
  }
  const wco = REPORT_RE.wco.exec(line);
  if (wco) update({ wco: wco[1].split(',').map(Number) });
  const fs = REPORT_RE.fs.exec(line);
  if (fs) update({ feed: parseFloat(fs[1]), spindle: parseFloat(fs[2]) });
  const ov = REPORT_RE.ov.exec(line);
  if (ov) update({ overrides: [parseInt(ov[1], 10), parseInt(ov[2], 10), parseInt(ov[3], 10)] });
  const prb = REPORT_RE.prb.exec(line);
  if (prb) {
    const success = prb[2] !== '0';
    const z = prb[1] ? (prb[1].split(',')[2] ?? prb[1]) : null;
    update({ probeMessage: success
      ? `Probe contact at Z ${z} mm (direction ${prb[2]}).`
      : 'Probe failed — no contact before the target distance.' });
  }
}

// ------------------------------------------------------- connection

export function isSerialSupported(): boolean {
  return PS.isSerialSupported();
}

export async function connect(baud: number): Promise<void> {
  if (connected()) return;
  if (!PS.isSerialSupported()) {
    update({ alert: { level: 'error', text: 'Web Serial is not available in this browser. Use Chrome or Edge, served over https:// or http://localhost (not file://).' } });
    log('Web Serial is not supported here. Use Chrome or Edge, served over https:// or http://localhost (not file://).');
    return;
  }
  update({ connState: 'connecting' });
  log('Opening the port picker — pick the USB serial port for your plotter.');
  try {
    const c = new PS.SerialPortConnection({
      onLog: (text) => { applyReport(text); log('← ' + text); },
      onStatus: () => { /* store-driven */ },
      onProgress: (sent, total) => update({ progress: { sent, total, streaming: true } })
    });
    await c.connect(baud);
    conn = c;
    update({ connState: 'connected', baud });
    log(`Connected — ${baud} baud. Waiting for the GRBL greeting… (GRBL resets when the port opens.)`);
    // Ask for a status report to fill the DRO.
    await writeRealtime('?\n');
  } catch (err) {
    const e = err as Error;
    update({ connState: 'disconnected' });
    if (e && (e.name === 'NotFoundError' || e.name === 'AbortError')) log('No port selected.');
    else {
      update({ alert: { level: 'error', text: 'Could not connect: ' + e.message } });
      log('Connect failed: ' + e.message);
    }
  }
}

export async function disconnect(): Promise<void> {
  if (!conn) return;
  if (getState().streaming) cancelStream();
  try {
    await conn.disconnect();
    log('Disconnected.');
  } catch (e) {
    log('Disconnect failed: ' + (e as Error).message);
  }
  conn = null;
  update({ connState: 'disconnected', busy: false, streaming: false, paused: false, progress: null });
}

// ------------------------------------------------------- commands

/** Write bytes without waiting for "ok" — real-time chars (?, !, ~, 0x85). */
export async function writeRealtime(data: string | Uint8Array): Promise<void> {
  if (!conn || !conn.streamer) { log('Not connected to a plotter.'); return; }
  try {
    await conn.streamer.transport.write(data);
    if (typeof data === 'string') log('> ' + data.trim());
  } catch (e) {
    log('Write failed: ' + (e as Error).message);
  }
}

/**
 * Send one command and wait for its "ok". Real-time characters (?, !, ~)
 * are written directly instead (they get an instant report, never "ok").
 */
export async function sendRaw(raw: string): Promise<void> {
  if (!conn || !conn.connected) return;
  const cmd = String(raw || '').trim();
  if (!cmd) return;
  if (cmd === '?' || cmd === '!' || cmd === '~') {
    await writeRealtime(cmd === '?' ? '?\n' : cmd);
    return;
  }
  update({ busy: true });
  log('> ' + cmd);
  try {
    await conn.sendCommand(cmd);
  } catch (e) {
    log('Error: ' + (e as Error).message);
  } finally {
    update({ busy: false });
  }
}

// ------------------------------------------------------- job streaming

export function setJob(name: string, text: string): void {
  update({ job: { name, text, lines: PS.prepareLines(text).length } });
}

export function clearJob(): void {
  update({ job: null });
}

export async function streamJob(text?: string): Promise<void> {
  const job = getState().job;
  const gcode = text ?? (job ? job.text : null);
  if (!gcode || !conn || !conn.connected) return;
  const lines = PS.prepareLines(gcode).length;
  update({ streaming: true, busy: true, progress: { sent: 0, total: lines, streaming: true } });
  log(`Sending ${lines} lines…`);
  try {
    const res = await conn.stream(gcode);
    if (res.cancelled) {
      log(`Stream cancelled after ${res.sent}/${res.total} lines. Pen is up at the end of the file — check the plotter before restarting.`);
    } else {
      log(`Done — plot finished, ${res.sent} lines acknowledged by GRBL.`);
    }
  } catch (e) {
    const msg = humanizeGrbl((e as Error).message);
    update({ alert: { level: 'error', text: msg + ' — check the plotter before sending again.' } });
    log('Stream failed: ' + (e as Error).message + ' — check the plotter (alarm / error) before sending again.');
  }
  const progress = getState().progress;
  update({
    streaming: false,
    busy: false,
    paused: false,
    progress: progress ? { ...progress, streaming: false } : null
  });
}

export async function pauseStream(): Promise<void> {
  if (!conn || !getState().streaming) return;
  conn.pause();
  await writeRealtime('!');
  update({ paused: true });
  log('Paused — the plotter finishes the current line, then waits. Resume to continue.');
}

export async function resumeStream(): Promise<void> {
  if (!conn || !getState().streaming) return;
  conn.resume();
  await writeRealtime('~');
  update({ paused: false });
  log('Resumed.');
}

export function cancelStream(): void {
  if (!conn || !getState().streaming) return;
  conn.cancel();
  log('Cancelling stream…');
}

// ------------------------------------------------------- jogging

export function jog(axis: JogAxis, sign: number): void {
  jogXY(axis, sign, null, 0);
}

/** One $J command; diagonals move both axes at once (true diagonal). */
export function jogXY(axisX: JogAxis | null, signX: number, axisY: JogAxis | null, signY: number): void {
  if (!connected()) return;
  const s = getState();
  let move = '';
  if (axisX) move += axisX + (signX * s.jogDist);
  if (axisY) move += axisY + (signY * s.jogDist);
  if (move) sendRaw(`$J=G91 G21 ${move} F${s.jogFeed}`);
}

/** 0x85 is GRBL v1.1 jog cancel. */
export async function stopJog(): Promise<void> {
  if (!conn || !conn.streamer) return;
  try {
    await conn.streamer.transport.write(new Uint8Array([0x85]));
    log('> [jog cancel 0x85]');
  } catch (e) {
    log('Write failed: ' + (e as Error).message);
  }
}

// ------------------------------------------------------- Z-probe (G38.2 touch-off)

export async function probe(travel: number, plate: number, feed: number, lift: number): Promise<void> {
  if (!conn || !conn.connected) return;
  feed = Math.max(1, feed);
  update({ busy: true });
  log(`Probing… G38.2 Z${travel} F${feed}`);
  try {
    // [PRB:...] is parsed in applyReport and lands in state.probeMessage.
    await conn.sendCommand(`G38.2 Z${travel} F${feed}`);
    log(`Probe contact. Setting Z0 to plate top (${plate} mm).`);
    await conn.sendCommand(`G10 L20 P0 Z${plate}`);
    if (lift > 0) {
      await conn.sendCommand(`G0 Z${lift}`);
      log(`Pen lifted to Z ${lift} mm.`);
    }
    log('Done — Z zeroed at the plate top.');
  } catch (e) {
    log('Probe failed: ' + (e as Error).message
      + ' — "no contact" usually means the plate is farther than the travel you set.');
  } finally {
    update({ busy: false });
  }
}
