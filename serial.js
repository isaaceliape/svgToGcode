/**
 * serial.js — connect the plotter page to a GRBL pen plotter over USB.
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
 *    (requestPort, open, read loop, write). The page uses this one.
 *
 * Plain script, no dependencies, no build step. Works in the browser
 * (window.PlotterSerial) and in Node (module.exports) so the streamer
 * logic can be unit-tested.
 */

(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.PlotterSerial = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEFAULT_BAUD = 115200; // GRBL default; most GRBL boards use this
  var DEFAULT_OK_TIMEOUT_MS = 15000;
  var COMMAND_OK_TIMEOUT_MS = 60000; // homing ($H) can take a while

  function isSerialSupported() {
    return typeof navigator !== 'undefined' && !!navigator.serial;
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /**
   * Turn generated G-code into the lines that are actually sent.
   * Strips full-line and inline `;` comments, `(...)` comments, blank
   * lines and `%` program markers. GRBL ignores comments, but sending
   * them wastes buffer space and hides real errors.
   */
  function prepareLines(gcodeText) {
    return String(gcodeText || '').split(/\r?\n/).map(function (line) {
      return line
        .replace(/;.*$/, '')            // ; comment to end of line
        .replace(/\([^)]*\)/g, '')      // (comment)
        .trim();
    }).filter(function (line) {
      return line.length > 0 && line !== '%';
    });
  }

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
  function GrblStreamer(transport, opts) {
    var o = opts || {};
    this.transport = transport;
    this.onProgress = o.onProgress || function () {};
    this.onLog = o.onLog || function () {};
    this.okTimeoutMs = o.okTimeoutMs || DEFAULT_OK_TIMEOUT_MS;
    this.paused = false;
    this.cancelled = false;
    this._waiters = [];   // [{ resolve, reject }]
    this._pending = [];   // "ok"/error lines that arrived before a wait
  }

  GrblStreamer.prototype.feed = function (line) {
    var text = String(line || '').trim();
    if (!text) return;
    var lower = text.toLowerCase();
    if (lower === 'ok' || lower.indexOf('ok') === 0) {
      if (this._waiters.length) this._waiters.shift().resolve();
      else this._pending.push('ok');
    } else if (lower.indexOf('error') === 0 || lower.indexOf('alarm') === 0) {
      var err = new Error('GRBL replied: ' + text);
      if (this._waiters.length) this._waiters.shift().reject(err);
      else this._pending.push(err);
    } else {
      this.onLog(text);
    }
  };

  GrblStreamer.prototype._waitOk = function (timeoutMs) {
    var self = this;
    var pending = this._pending.shift();
    if (pending) {
      if (pending instanceof Error) return Promise.reject(pending);
      return Promise.resolve();
    }
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        var i = self._waiters.indexOf(waiter);
        if (i >= 0) self._waiters.splice(i, 1);
        reject(new Error('Timed out waiting for "ok" from the plotter'));
      }, timeoutMs || self.okTimeoutMs);
      var waiter = {
        resolve: function () { clearTimeout(timer); resolve(); },
        reject: function (e) { clearTimeout(timer); reject(e); }
      };
      self._waiters.push(waiter);
    });
  };

  GrblStreamer.prototype.pause = function () { this.paused = true; };
  GrblStreamer.prototype.resume = function () { this.paused = false; };
  GrblStreamer.prototype.cancel = function () {
    this.cancelled = true;
    this.paused = false;
  };

  /** Send one command and wait for its "ok" (for $H, $X, $$, ...). */
  GrblStreamer.prototype.sendCommand = async function (cmd, timeoutMs) {
    await this.transport.write(String(cmd).trim() + '\n');
    await this._waitOk(timeoutMs || COMMAND_OK_TIMEOUT_MS);
  };

  /**
   * Stream a whole G-code program. Resolves with { sent, total } when
   * every line was acknowledged, or rejects on a GRBL error / timeout.
   * Returns early with { sent, total, cancelled: true } if cancel() was
   * called. Progress is reported after each acknowledged line.
   */
  GrblStreamer.prototype.stream = async function (gcodeText, opts) {
    var o = opts || {};
    var lines = prepareLines(gcodeText);
    var total = lines.length;
    this.cancelled = false;
    var sent = 0;
    for (var i = 0; i < lines.length; i++) {
      if (this.cancelled) return { sent: sent, total: total, cancelled: true };
      while (this.paused && !this.cancelled) await sleep(100);
      if (this.cancelled) return { sent: sent, total: total, cancelled: true };
      await this.transport.write(lines[i] + '\n');
      await this._waitOk(o.okTimeoutMs);
      sent++;
      this.onProgress(sent, total);
      if (o.onProgress) o.onProgress(sent, total);
    }
    return { sent: sent, total: total, cancelled: false };
  };

  // ------------------------------------------------------- Web Serial wrapper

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
  function SerialPortConnection(opts) {
    var o = opts || {};
    this.onLog = o.onLog || function () {};
    this.onStatus = o.onStatus || function () {};
    this.onProgress = o.onProgress || function () {};
    this.port = null;
    this.writer = null;
    this.reader = null;
    this.streamer = null;
    this.connected = false;
    this._readLoopDone = null;
    this._keepReading = false;
  }

  SerialPortConnection.prototype.connect = async function (baudRate) {
    if (!isSerialSupported()) {
      throw new Error('Web Serial is not supported in this browser. '
        + 'Use Chrome or Edge, served over https:// or http://localhost.');
    }
    var port = await navigator.serial.requestPort();
    await port.open({ baudRate: baudRate || DEFAULT_BAUD });
    this.port = port;
    var self = this;
    var encoder = new TextEncoder();
    this.writer = port.writable.getWriter();
    this.streamer = new GrblStreamer({
      write: async function (line) {
        await self.writer.write(encoder.encode(line));
      }
    }, {
      onProgress: function (sent, total) { self.onProgress(sent, total); },
      onLog: function (text) { self.onLog(text); }
    });
    // Read loop: split the byte stream into lines and feed the streamer.
    this._keepReading = true;
    var decoder = new TextDecoder();
    var buffer = '';
    var reader = port.readable.getReader();
    this.reader = reader;
    this._readLoopDone = (async function () {
      try {
        for (;;) {
          var res = await reader.read();
          if (res.done) break;
          buffer += decoder.decode(res.value, { stream: true });
          var idx;
          while ((idx = buffer.indexOf('\n')) >= 0) {
            var line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (line) self.streamer.feed(line);
          }
          if (!self._keepReading) break;
        }
      } catch (e) {
        if (self._keepReading) self.onLog('Serial read error: ' + e.message);
      }
    })();
    this.connected = true;
    this.onStatus('connected');
    // GRBL resets on open and prints its greeting; give it a moment.
    await sleep(2000);
    return port;
  };

  SerialPortConnection.prototype.sendCommand = async function (cmd, timeoutMs) {
    if (!this.streamer) throw new Error('Not connected to a plotter.');
    await this.streamer.sendCommand(cmd, timeoutMs);
  };

  SerialPortConnection.prototype.stream = async function (gcodeText) {
    if (!this.streamer) throw new Error('Not connected to a plotter.');
    return this.streamer.stream(gcodeText);
  };

  SerialPortConnection.prototype.pause = function () {
    if (this.streamer) this.streamer.pause();
  };
  SerialPortConnection.prototype.resume = function () {
    if (this.streamer) this.streamer.resume();
  };
  SerialPortConnection.prototype.cancel = function () {
    if (this.streamer) this.streamer.cancel();
  };

  SerialPortConnection.prototype.disconnect = async function () {
    this._keepReading = false;
    if (this.streamer) this.streamer.cancel();
    try { if (this.reader) await this.reader.cancel(); } catch (e) { /* already closed */ }
    try { if (this.writer) await this.writer.close(); } catch (e) { /* already closed */ }
    try { if (this.port) await this.port.close(); } catch (e) { /* already closed */ }
    this.reader = null; this.writer = null; this.port = null;
    this.streamer = null; this.connected = false;
    this.onStatus('disconnected');
  };

  return {
    DEFAULT_BAUD: DEFAULT_BAUD,
    isSerialSupported: isSerialSupported,
    prepareLines: prepareLines,
    GrblStreamer: GrblStreamer,
    SerialPortConnection: SerialPortConnection
  };
});
