// Tests for src/serial.ts (GrblStreamer) — run: bun test
import { describe, test, expect } from 'bun:test';
import * as Serial from '../src/serial';

describe('prepareLines', () => {
  test('strips comments, blanks and % markers', () => {
    expect(Serial.prepareLines(
      'G21 ; mm\r\n\nG90 ; absolute\n; a comment\nG0 X0 Y0 (travel)\n%\nM2 ; end\n'))
      .toEqual(['G21', 'G90', 'G0 X0 Y0', 'M2']);
    expect(Serial.prepareLines('')).toEqual([]);
  });
});

describe('Web Serial in Bun', () => {
  test('Web Serial is not available outside the browser', () => {
    expect(Serial.isSerialSupported()).toBe(false);
    expect(Serial.DEFAULT_BAUD).toBe(115200);
  });
});

// Fake GRBL transport: records lines, immediately feeds back "ok".
interface FakeTransport {
  written: string[];
  streamer: Serial.GrblStreamer | null;
  write(line: string | Uint8Array): Promise<void>;
}

function fakeTransport(): FakeTransport {
  const t: FakeTransport = {
    written: [],
    streamer: null,
    async write(line) {
      t.written.push(String(line).trim());
      t.streamer!.feed('ok');
    }
  };
  return t;
}

describe('GrblStreamer', () => {
  test('sends lines in order, one ok at a time', async () => {
    const t = fakeTransport();
    const progress: [number, number][] = [];
    const streamer = new Serial.GrblStreamer(t, { onProgress: (s, n) => progress.push([s, n]) });
    t.streamer = streamer;
    const res = await streamer.stream('G21\nG90\nG0 X10 Y10\nM2\n');
    expect(t.written).toEqual(['G21', 'G90', 'G0 X10 Y10', 'M2']);
    expect(res).toEqual({ sent: 4, total: 4, cancelled: false });
    expect(progress).toEqual([[1, 4], [2, 4], [3, 4], [4, 4]]);
  });

  test('stops on a GRBL error and reports it', async () => {
    const written: string[] = [];
    let streamer: Serial.GrblStreamer | null = null;
    const t = {
      async write(line: string | Uint8Array) {
        written.push(String(line).trim());
        streamer!.feed(written.length === 2 ? 'error:2' : 'ok');
      }
    };
    streamer = new Serial.GrblStreamer(t, {});
    await expect(streamer.stream('G21\nG0 X10\nG0 Y10\n')).rejects.toThrow('GRBL replied: error:2');
    // The stream rejects; written stops after the erroring line.
    expect(written).toEqual(['G21', 'G0 X10']);
  });

  test('cancel stops after the current line', async () => {
    const written: string[] = [];
    let streamer: Serial.GrblStreamer | null = null;
    const t = {
      async write(line: string | Uint8Array) {
        written.push(String(line).trim());
        if (written.length === 1) streamer!.cancel();
        streamer!.feed('ok');
      }
    };
    streamer = new Serial.GrblStreamer(t, {});
    const res = await streamer.stream('G21\nG90\nG0 X10\nM2\n');
    expect(res.cancelled).toBe(true);
    expect(res.sent).toBe(1);
  });

  test('sendCommand waits for ok', async () => {
    const t = fakeTransport();
    const streamer = new Serial.GrblStreamer(t, {});
    t.streamer = streamer;
    await streamer.sendCommand('$X');
    expect(t.written).toEqual(['$X']);
  });
});
