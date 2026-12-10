/**
 * serial.ts — connect the plotter page to a GRBL pen plotter over USB.
 *
 * Uses the Web Serial API (navigator.serial), so it works in Chrome and
 * Edge, served over https:// or http://localhost — not from file:// and
 * not in Firefox/Safari, which do not implement Web Serial.
 *
 * Two parts:
 *  - GrblStreamer: transport-agnostic line-by-line streaming. It sends one
 *    G-code line, waits for GRBL's "ok" (or "error"/"ALARM"), then sends
 *    the next. This is the part unit tests exercise, with a fake transport.
 *  - SerialPortConnection: the real Web Serial wrapper around a port
 *    (requestPort, open, read loop, write). The pages use this one.
 *
 * Plain TypeScript module, no dependencies. Bundled for the browser by
 * Bun; GrblStreamer is also unit-tested directly with bun test.
 */

// ---------------------------------------------------------------- Web Serial types
// lib.dom does not include the Web Serial API yet, so declare the small
// surface this module actually touches.

export interface SerialTransport {
  /** Write a line ("\n" added by caller) or raw bytes (real-time chars
   *  like ! ~ ? 0x85, which must not be UTF-8 encoded). */
  write(data: string | Uint8Array): Promise<void>;
}

interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

interface SerialManager {
  requestPort(): Promise<SerialPortLike>;
}

interface SerialWriter {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  releaseLock(): void;
}

interface SerialReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(): Promise<void>;
  releaseLock(): void;
}

function serialManager(): SerialManager | null {
  const nav = typeof navigator !== 'undefined' ? (navigator as unknown as { serial?: SerialManager }) : null;
  return nav && nav.serial ? nav.serial : null;
}

export function isSerialSupported(): boolean {
  return serialManager() !== null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const DEFAULT_BAUD = 115200; // GRBL default; most GRBL boards use this
const DEFAULT_OK_TIMEOUT_MS = 15000;
const COMMAND_OK_TIMEOUT_MS = 60000; // homing ($H) can take a while

export interface StreamerOpts {
  onProgress?(sent: number, total: number): void;
  onLog?(text: string): void;
  okTimeoutMs?: number;
}

/**
 * Turn generated G-code into the lines that are actually sent.
 * Strips full-line and inline `;` comments, `(...)` comments, blank
 * lines and `%` program markers. GRBL ignores comments, but sending
 * them wastes buffer space and hides real errors.
 */
export function prepareLines(gcodeText: string): string[] {
  return String(gcodeText || '').split(/\r?\n/).map((line) => {
    return line
      .replace(/;.*$/, '')            // ; comment to end of line
      .replace(/\([^)]*\)/g, '')      // (comment)
      .trim();
  }).filter((line) => {
    return line.length > 0 && line !== '%';
  });
}

interface Waiter { resolve(): void; reject(e: Error): void; }

/**
 * Streams G-code lines to a transport, one line at a time, waiting for
 * GRBL's "ok" after each one.
 *
 * transport: { write(line: string): Promise<void> }
 *   — write() sends one line (without a trailing newline; the streamer
 *     adds "\n"). In the browser this is the serial writer; in tests it
 *     is a fake that records lines and feeds back "ok".
 * opts: { onProgress(sent, total), onLog(text), okTimeoutMs }
 *
 * feed(line): call with each line GRBL sends back. "ok" resolves the
 *   pending wait; "error:..." / "ALARM:..." rejects the pending wait
 *   and aborts the stream. Anything else is passed to onLog.
 */
export class GrblStreamer {
  transport: SerialTransport;
  onProgress: (sent: number, total: number) => void;
  onLog: (text: string) => void;
  okTimeoutMs: number;
  paused = false;
  cancelled = false;
  private _waiters: Waiter[] = [];   // pending "ok" waiters
  private _pending: ('ok' | Error)[] = []; // "ok"/error lines that arrived before a wait

  constructor(transport: SerialTransport, opts?: StreamerOpts) {
    const o = opts || {};
    this.transport = transport;
    this.onProgress = o.onProgress || (function () { });
    this.onLog = o.onLog || (function () { });
    this.okTimeoutMs = o.okTimeoutMs || DEFAULT_OK_TIMEOUT_MS;
  }

  feed(line: string): void {
    const text = String(line || '').trim();
    if (!text) return;
    const lower = text.toLowerCase();
    if (lower === 'ok' || lower.indexOf('ok') === 0) {
      if (this._waiters.length) this._waiters.shift()!.resolve();
      else this._pending.push('ok');
    } else if (lower.indexOf('error') === 0 || lower.indexOf('alarm') === 0) {
      const err = new Error('GRBL replied: ' + text);
      if (this._waiters.length) this._waiters.shift()!.reject(err);
      else this._pending.push(err);
    } else {
      this.onLog(text);
    }
  }

  private _waitOk(timeoutMs?: number): Promise<void> {
    const pending = this._pending.shift();
    if (pending) {
      if (pending instanceof Error) return Promise.reject(pending);
      return Promise.resolve();
    }
    const self = this;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = self._waiters.indexOf(waiter);
        if (i >= 0) self._waiters.splice(i, 1);
        reject(new Error('Timed out waiting for "ok" from the plotter'));
      }, timeoutMs || self.okTimeoutMs);
      const waiter: Waiter = {
        resolve() { clearTimeout(timer); resolve(); },
        reject(e) { clearTimeout(timer); reject(e); }
      };
      self._waiters.push(waiter);
    });
  }

  pause(): void { this.paused = true; }
  resume(): void { this.paused = false; }
  cancel(): void {
    this.cancelled = true;
    this.paused = false;
  }

  /** Send one command and wait for its "ok" (for $H, $X, $$, ...). */
  async sendCommand(cmd: string, timeoutMs?: number): Promise<void> {
    await this.transport.write(String(cmd).trim() + '\n');
    await this._waitOk(timeoutMs || COMMAND_OK_TIMEOUT_MS);
  }

  /**
   * Stream a whole G-code program. Resolves with { sent, total } when
   * every line was acknowledged, or rejects on a GRBL error / timeout.
   * Returns early with { sent, total, cancelled: true } if cancel() was
   * called. Progress is reported after each acknowledged line.
   */
  async stream(gcodeText: string, opts?: { okTimeoutMs?: number }): Promise<StreamResult> {
    const o = opts || {};
    const lines = prepareLines(gcodeText);
    const total = lines.length;
    this.cancelled = false;
    let sent = 0;
    for (let i = 0; i < lines.length; i++) {
      if (this.cancelled) return { sent, total, cancelled: true };
      while (this.paused && !this.cancelled) await sleep(100);
      if (this.cancelled) return { sent, total, cancelled: true };
      await this.transport.write(lines[i] + '\n');
      await this._waitOk(o.okTimeoutMs);
      sent++;
      this.onProgress(sent, total);
    }
    return { sent, total, cancelled: false };
  }
}

export interface StreamResult {
  sent: number;
  total: number;
  cancelled: boolean;
}

export interface ConnectionOpts {
  onLog?(text: string): void;
  onStatus?(state: 'connected' | 'disconnected'): void;
  onProgress?(sent: number, total: number): void;
}

/**
 * Real USB connection via the Web Serial API.
 *   conn = new SerialPortConnection({ onLog, onStatus, onProgress });
 *   await conn.connect(115200);   // shows the browser's port picker
 *   await conn.sendCommand('$H'); // home
 *   await conn.stream(gcodeText); // send the drawing, line by line
 *   await conn.disconnect();
 *
 * The browser picker is a user gesture: connect() must be called from a
 * click. GRBL resets when the port opens, so connect() waits ~2s for
 * the "Grbl ... ['$' for help]" greeting before returning.
 */
export class SerialPortConnection {
  onLog: (text: string) => void;
  onStatus: (state: 'connected' | 'disconnected') => void;
  onProgress: (sent: number, total: number) => void;
  port: SerialPortLike | null = null;
  writer: SerialWriter | null = null;
  reader: SerialReader | null = null;
  streamer: GrblStreamer | null = null;
  connected = false;
  private _readLoopDone: Promise<void> | null = null;
  private _keepReading = false;

  constructor(opts?: ConnectionOpts) {
    const o = opts || {};
    this.onLog = o.onLog || (function () { });
    this.onStatus = o.onStatus || (function () { });
    this.onProgress = o.onProgress || (function () { });
  }

  async connect(baudRate?: number): Promise<SerialPortLike> {
    const serial = serialManager();
    if (!serial) {
      throw new Error('Web Serial is not supported in this browser. '
        + 'Use Chrome or Edge, served over https:// or http://localhost.');
    }
    const port = await serial.requestPort();
    await port.open({ baudRate: baudRate || DEFAULT_BAUD });
    this.port = port;
    const self = this;
    const encoder = new TextEncoder();
    const writer = port.writable!.getWriter() as unknown as SerialWriter;
    this.writer = writer;
    this.streamer = new GrblStreamer({
      write: async (data) => {
        await writer.write(typeof data === 'string' ? encoder.encode(data) : data);
      }
    }, {
      onProgress: (sent, total) => { self.onProgress(sent, total); },
      onLog: (text) => { self.onLog(text); }
    });
    // Read loop: split the byte stream into lines and feed the streamer.
    this._keepReading = true;
    const decoder = new TextDecoder();
    let buffer = '';
    const reader = port.readable!.getReader() as unknown as SerialReader;
    this.reader = reader;
    this._readLoopDone = (async () => {
      try {
        for (;;) {
          const res = await reader.read();
          if (res.done) break;
          buffer += decoder.decode(res.value, { stream: true });
          let idx;
          while ((idx = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (line) self.streamer!.feed(line);
          }
          if (!self._keepReading) break;
        }
      } catch (e) {
        if (self._keepReading) self.onLog('Serial read error: ' + (e as Error).message);
      }
    })();
    this.connected = true;
    this.onStatus('connected');
    // GRBL resets on open and prints its greeting; give it a moment.
    await sleep(2000);
    return port;
  }

  async sendCommand(cmd: string, timeoutMs?: number): Promise<void> {
    if (!this.streamer) throw new Error('Not connected to a plotter.');
    await this.streamer.sendCommand(cmd, timeoutMs);
  }

  async stream(gcodeText: string): Promise<StreamResult> {
    if (!this.streamer) throw new Error('Not connected to a plotter.');
    return this.streamer.stream(gcodeText);
  }

  pause(): void {
    if (this.streamer) this.streamer.pause();
  }
  resume(): void {
    if (this.streamer) this.streamer.resume();
  }
  cancel(): void {
    if (this.streamer) this.streamer.cancel();
  }

  async disconnect(): Promise<void> {
    this._keepReading = false;
    if (this.streamer) this.streamer.cancel();
    try { if (this.reader) await this.reader.cancel(); } catch { /* already closed */ }
    try { if (this.writer) await this.writer.close(); } catch { /* already closed */ }
    try { if (this.port) await this.port.close(); } catch { /* already closed */ }
    this.reader = null; this.writer = null; this.port = null;
    this.streamer = null; this.connected = false;
    this.onStatus('disconnected');
  }
}
