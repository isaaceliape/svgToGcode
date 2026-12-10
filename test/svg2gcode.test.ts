// Tests for src/svg2gcode.ts — run: bun test
import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as S from '../src/svg2gcode';

const ex = (name: string): string =>
  readFileSync(new URL(`../examples/${name}.svg`, import.meta.url), 'utf8');
const starSvg = ex('star');
const spiralSvg = ex('spiral');
const houseSvg = ex('house');
const helloSvg = ex('hello');

describe('parsePathData', () => {
  test('path: absolute + relative lines, H/V, Z', () => {
    const subs = S.parsePathData('M0 0 L10 0 h10 v10 l-5 5 Z', 0.5);
    expect(subs.length).toBe(1);
    expect(subs[0].points[0]).toEqual({ x: 0, y: 0 });
    expect(subs[0].closed).toBe(true);
    expect(subs[0].points.length).toBeGreaterThanOrEqual(6);
  });

  test('path: cubic + smooth cubic + quadratic + smooth quad', () => {
    const subs = S.parsePathData('M0 0 C10 0 20 10 30 10 S50 20 60 10 Q70 0 80 10 T100 10', 0.1);
    expect(subs.length).toBe(1);
    expect(subs[0].points.length).toBeGreaterThan(10);
    const last = subs[0].points[subs[0].points.length - 1];
    expect(Math.abs(last.x - 100) < 0.01 && Math.abs(last.y - 10) < 0.01).toBe(true);
  });

  test('path: arc flattens to a curve, not a straight line', () => {
    const subs = S.parsePathData('M0 0 A25 25 0 0 1 50 0', 0.5);
    expect(subs[0].points.length).toBeGreaterThan(5);
    const mid = subs[0].points[Math.floor(subs[0].points.length / 2)];
    expect(mid.y < -5).toBe(true);
  });

  test('path: multiple subpaths, implicit L after M, empty d', () => {
    const subs = S.parsePathData('M0 0 L10 0 M20 20 L30 20', 0.5);
    expect(subs.length).toBe(2);
    expect(subs[1].points[0].x).toBe(20);
    const implicit = S.parsePathData('M0 0 10 0 10 10', 0.5);
    expect(implicit.length).toBe(1);
    expect(implicit[0].points.length).toBe(3);
    expect(S.parsePathData('', 0.5)).toEqual([]);
    expect(S.parsePathData('M0 0', 0.5)).toEqual([]);
  });

  test('path: duplicate points are deduped, zero-radius arc is a line', () => {
    const subs = S.parsePathData('M0 0 L0 0 L10 0', 0.5);
    expect(subs[0].points.length).toBe(2);
    const arc = S.parsePathData('M0 0 A0 0 0 0 1 10 0', 0.5);
    expect(arc[0].points.length).toBe(2);
    expect(arc[0].points[1]).toEqual({ x: 10, y: 0 });
  });

  test('path: tighter tolerance flattens curves to more points', () => {
    const fine = S.parsePathData('M0 0 C10 0 20 10 30 10', 0.1);
    const coarse = S.parsePathData('M0 0 C10 0 20 10 30 10', 5);
    expect(fine[0].points.length).toBeGreaterThan(coarse[0].points.length);
  });
});

describe('shapes', () => {
  test('line, polyline, polygon, rect, circle, ellipse', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
      + '<line x1="0" y1="0" x2="10" y2="10"/>'
      + '<polyline points="20,20 30,20 30,30"/>'
      + '<polygon points="40,40 50,40 50,50"/>'
      + '<rect x="60" y="60" width="10" height="10"/>'
      + '<circle cx="80" cy="20" r="5"/>'
      + '<ellipse cx="20" cy="80" rx="8" ry="4"/></svg>';
    const parsed = S.parseSvg(svg, 0.5);
    expect(parsed.polylines.length).toBe(6);
  });

  test('rect corners + closed, polygon closed, polyline open', () => {
    const rect = S.shapeToSubpaths('rect', { x: '10', y: '20', width: '30', height: '40' }, 0.5);
    expect(rect.length).toBe(1);
    expect(rect[0].closed).toBe(true);
    expect(rect[0].points).toEqual([
      { x: 10, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 60 }, { x: 10, y: 60 }, { x: 10, y: 20 }]);
    expect(S.shapeToSubpaths('rect', { x: '0', y: '0', width: '0', height: '10' }, 0.5).length).toBe(0);
    expect(S.shapeToSubpaths('polygon', { points: '0,0 10,0 10,10' }, 0.5)[0].closed).toBe(true);
    expect(S.shapeToSubpaths('polyline', { points: '0,0 10,0 10,10' }, 0.5)[0].closed).toBe(false);
  });

  test('transforms: translate + scale on an element', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
      + '<rect x="0" y="0" width="10" height="10" transform="translate(5,5) scale(2)"/></svg>';
    const parsed = S.parseSvg(svg, 0.5);
    const pts = parsed.polylines[0].points;
    expect(pts[0]).toEqual({ x: 5, y: 5 });
    expect(pts[1]).toEqual({ x: 25, y: 5 });
  });
});

describe('parseSvg + toMachineCoords', () => {
  test('star example parses and scales to fit 200x200', () => {
    const parsed = S.parseSvg(starSvg, 0.5);
    expect(parsed.polylines.length).toBe(1);
    const m = S.toMachineCoords(parsed, { workWidth: 200, workHeight: 200, scaleToFit: true, flipY: true });
    expect(Math.abs(m.scale - 2) < 0.01).toBe(true);
    const xs = m.polylines[0].points.map((p) => p.x);
    expect(Math.max(...xs) <= 200.01 && Math.min(...xs) >= -0.01).toBe(true);
  });

  test('viewBox offset is honoured, <text> now plots with the built-in font', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="10 20 100 100">'
      + '<rect x="10" y="20" width="10" height="10"/>'
      + '<text x="50" y="50">Hello</text></svg>';
    const parsed = S.parseSvg(svg, 0.5);
    // 1 rect + Hello in the stroke font: H(3) + e(2) + l(1) + l(1) + o(1) = 8.
    expect(parsed.polylines.length).toBe(9);
    expect(parsed.textSkipped).toEqual([]);
    expect(parsed.viewBox).toEqual({ x: 10, y: 20, width: 100, height: 100 });
    const m = S.toMachineCoords(parsed, { workWidth: 200, workHeight: 200, scaleToFit: true, flipY: true });
    expect(Math.abs(m.scale - 2) < 0.01).toBe(true);
    expect(m.polylines[0].points[0]).toEqual({ x: 0, y: 200 });
  });

  test('flipY off, manual scale + offset, empty input', () => {
    const parsed = S.parseSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">'
      + '<line x1="0" y1="0" x2="10" y2="10"/></svg>', 0.5);
    const flipped = S.toMachineCoords(parsed, { workWidth: 100, workHeight: 100, flipY: true });
    expect(flipped.polylines[0].points[0]).toEqual({ x: 0, y: 100 });
    expect(flipped.polylines[0].points[1]).toEqual({ x: 100, y: 0 });
    const raw = S.toMachineCoords(parsed, { workWidth: 100, workHeight: 100, flipY: false });
    expect(raw.polylines[0].points[1]).toEqual({ x: 100, y: 100 });
    const manual = S.toMachineCoords(parsed, { scaleToFit: false, scale: 2, offsetX: 5, offsetY: 7, flipY: true });
    expect(manual.polylines[0].points[1]).toEqual({ x: 25, y: 7 });
    expect(S.toMachineCoords({ polylines: [] } as unknown as S.ParsedSvg, {})).toEqual({
      polylines: [], bounds: null, scale: 1
    });
  });
});

describe('parseTransform / fmt', () => {
  test('fmt: trims trailing zeros, keeps negatives', () => {
    expect(S.fmt(12.5)).toBe('12.5');
    expect(S.fmt(5)).toBe('5');
    expect(S.fmt(0)).toBe('0');
    expect(S.fmt(-2.5)).toBe('-2.5');
    expect(S.fmt(1.23456)).toBe('1.235');
  });

  test('parseTransform: rotate, matrix, skewX', () => {
    const rot = S.parseTransform('rotate(90)');
    expect(Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1] - 1) < 1e-9).toBe(true);
    expect(Math.abs(rot[2] + 1) < 1e-9 && Math.abs(rot[3]) < 1e-9).toBe(true);
    expect(S.parseTransform('matrix(1,0,0,1,10,20)')).toEqual([1, 0, 0, 1, 10, 20]);
    const skew = S.parseTransform('skewX(45)');
    expect(Math.abs(skew[2] - 1) < 1e-9).toBe(true);
    expect(S.parseTransform('')).toEqual([1, 0, 0, 1, 0, 0]);
  });
});

describe('text / stroke font', () => {
  test('"Hi" at font-size 20 — strokes land at the right place and size', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
      + '<text x="10" y="30" font-size="20">Hi</text></svg>';
    const parsed = S.parseSvg(svg, 0.5);
    // H(3 strokes) + i(2 strokes: stem + dot) = 5 polylines.
    expect(parsed.polylines.length).toBe(5);
    const xs: number[] = [], ys: number[] = [];
    parsed.polylines.forEach((pl) => {
      pl.points.forEach((p) => { xs.push(p.x); ys.push(p.y); });
    });
    expect(Math.abs(Math.min(...xs) - 10) < 0.01).toBe(true);
    expect(Math.abs(Math.min(...ys) - 10) < 0.01).toBe(true);
    expect(Math.abs(Math.max(...ys) - 30) < 0.01).toBe(true);
    // H advance 6 units + i advance 3.5 units, at scale 2 = 19 of advance;
    // the ink itself ends at the i stem (1.75 units in): 22 + 3.5 = 25.5.
    expect(Math.abs(Math.max(...xs) - 25.5) < 0.01).toBe(true);
  });

  test('font-size doubles the letter size', () => {
    const small = S.textToSubpaths([{ text: 'A' }], { x: 0, y: 20, fontSize: 10 });
    const big = S.textToSubpaths([{ text: 'A' }], { x: 0, y: 20, fontSize: 20 });
    expect(small.polylines.length).toBe(2);
    expect(big.polylines.length).toBe(2);
    const wSmall = Math.max(...small.polylines.flatMap((pl) => pl.points.map((p) => p.x)));
    const wBig = Math.max(...big.polylines.flatMap((pl) => pl.points.map((p) => p.x)));
    expect(Math.abs(wSmall - 5) < 0.01).toBe(true);
    expect(Math.abs(wBig - 10) < 0.01).toBe(true);
  });

  test('lowercase descender drops below the baseline, anchor middle centres', () => {
    const g = S.textToSubpaths([{ text: 'g' }], { x: 0, y: 20, fontSize: 10 });
    const ys = g.polylines.flatMap((pl) => pl.points.map((p) => p.y));
    expect(Math.max(...ys) > 20).toBe(true);
    expect(Math.abs(Math.max(...ys) - 23) < 0.01).toBe(true);
    const centred = S.textToSubpaths([{ text: 'I' }], { x: 50, y: 20, fontSize: 10, anchor: 'middle' });
    const xs = centred.polylines.flatMap((pl) => pl.points.map((p) => p.x));
    expect(Math.abs(Math.min(...xs) - 48.5) < 0.01).toBe(true);
    expect(Math.abs(Math.max(...xs) - 51.5) < 0.01).toBe(true);
    const right = S.textToSubpaths([{ text: 'I' }], { x: 50, y: 20, fontSize: 10, anchor: 'end' });
    const rx = right.polylines.flatMap((pl) => pl.points.map((p) => p.x));
    expect(Math.abs(Math.max(...rx) - 49.5) < 0.01).toBe(true);
  });

  test('tspan with its own x starts a new chunk, unknown chars are skipped and reported', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">'
      + '<text x="10" y="30" font-size="10">A<tspan x="100" y="30">B</tspan></text></svg>';
    const parsed = S.parseSvg(svg, 0.5);
    expect(parsed.polylines.length).toBe(5);
    const xs = parsed.polylines.flatMap((pl) => pl.points.map((p) => p.x));
    expect(Math.max(...xs) > 100).toBe(true);
    const weird = S.parseSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
      + '<text x="10" y="30" font-size="10">A\u20acB</text></svg>', 0.5);
    expect(weird.polylines.length).toBe(5);
    expect(weird.textSkipped).toEqual(['\u20ac']);
    expect(S.textToSubpaths([{ text: '' }], { x: 0, y: 0 }).polylines).toEqual([]);
  });

  test('"Oliver 6" plots end to end and generates G-code', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 100">'
      + '<text x="10" y="65" font-size="40">Oliver 6</text></svg>';
    const parsed = S.parseSvg(svg, 0.5);
    // O(1) + l(1) + i(2) + v(1) + e(2) + r(2) + space(0) + 6(1) = 10 strokes.
    expect(parsed.polylines.length).toBe(10);
    expect(parsed.textSkipped).toEqual([]);
    const m = S.toMachineCoords(parsed, { workWidth: 200, workHeight: 200, scaleToFit: true, flipY: true });
    const res = S.generateGcode(m.polylines, {});
    expect(res.gcode.includes('M2')).toBe(true);
    expect(res.stats.penLifts).toBe(parsed.polylines.length);
    expect(res.stats.drawLength > 0).toBe(true);
  });
});

describe('generateGcode', () => {
  test('spiral example: curves flatten, G-code is sane', () => {
    const parsed = S.parseSvg(spiralSvg, 0.5);
    const m = S.toMachineCoords(parsed, { workWidth: 200, workHeight: 200, scaleToFit: true, flipY: true });
    expect(m.polylines[0].points.length).toBeGreaterThan(20);
    const res = S.generateGcode(m.polylines, { travelFeed: 3000, drawFeed: 1000, penUpZ: 5, penDownZ: 0 });
    const g = res.gcode;
    expect(g.includes('G21')).toBe(true);
    expect(g.includes('G90')).toBe(true);
    expect(g.includes('G0 Z5')).toBe(true);
    expect(g.includes('G1 Z0')).toBe(true);
    expect(/^G0 X/m.test(g)).toBe(true);
    expect(/^G1 X/m.test(g)).toBe(true);
    expect(g.trimEnd().endsWith('M2 ; end of program')).toBe(true);
    expect(res.stats.drawLength > 0 && res.stats.lines > 20).toBe(true);
    // Pen must end up: last Z move before M2 is a pen-up.
    const zMoves = g.split('\n').filter((l) => /Z/.test(l));
    expect(zMoves[zMoves.length - 1].startsWith('G0 Z5')).toBe(true);
  });

  test('house example: rect + polygon + circle all plot', () => {
    const parsed = S.parseSvg(houseSvg, 0.5);
    expect(parsed.polylines.length).toBe(4);
    const res = S.generateGcode(S.toMachineCoords(parsed, { workWidth: 200, workHeight: 200 }).polylines, {});
    expect(res.stats.penLifts).toBe(4);
    expect(res.stats.estSeconds > 0).toBe(true);
  });

  test('servo pen mode uses M3/M5 instead of Z', () => {
    const res = S.generateGcode([{ points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], closed: false }],
      { penMode: 'servo', servoUp: 0, servoDown: 90 });
    expect(res.gcode.includes('M3 S90')).toBe(true);
    expect(res.gcode.includes('M5')).toBe(true);
    expect(/G0 Z/.test(res.gcode)).toBe(false);
  });

  test('empty SVG produces header + M2 only, no crash', () => {
    const parsed = S.parseSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>', 0.5);
    expect(parsed.polylines.length).toBe(0);
    const res = S.generateGcode([], {});
    expect(res.gcode.includes('M2')).toBe(true);
  });

  test('custom feeds, Z heights and home position', () => {
    const res = S.generateGcode([{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false }],
      { travelFeed: 2000, drawFeed: 500, penUpZ: 3, penDownZ: -1, startX: 5, startY: 6 });
    expect(res.gcode.includes('G0 Z3')).toBe(true);
    expect(res.gcode.includes('G1 Z-1 F500')).toBe(true);
    expect(res.gcode.includes('G0 X5 Y6 F2000 ; return home')).toBe(true);
    expect(res.stats.penLifts).toBe(1);
    expect(Math.abs(res.stats.drawLength - 10) < 0.01).toBe(true);
  });

  test('two paths = two lifts, single-point path skipped', () => {
    const two = S.generateGcode([
      { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false },
      { points: [{ x: 20, y: 20 }, { x: 30, y: 20 }], closed: false }
    ], {});
    expect(two.stats.penLifts).toBe(2);
    expect(two.stats.paths).toBe(2);
    expect(two.stats.travelLength > 0 && two.stats.estSeconds > 0).toBe(true);
    const one = S.generateGcode([{ points: [{ x: 0, y: 0 }], closed: false }], {});
    expect(one.stats.penLifts).toBe(0);
    expect(one.stats.drawLength).toBe(0);
    expect(one.gcode.includes('M2')).toBe(true);
  });

  test('optimisation cuts travel, drawing length unchanged', () => {
    const lines = [
      { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], closed: false },
      { points: [{ x: 0, y: 10 }, { x: 100, y: 10 }], closed: false }
    ];
    const opt = S.generateGcode(lines, {});
    const raw = S.generateGcode(lines, { optimizeTravel: false });
    expect(Math.abs(opt.stats.travelLength - 20) < 0.01).toBe(true);
    expect(opt.stats.travelLength < raw.stats.travelLength).toBe(true);
    expect(Math.abs(opt.stats.travelSaved - (raw.stats.travelLength - opt.stats.travelLength)) < 0.01).toBe(true);
    expect(opt.stats.drawLength).toBe(raw.stats.drawLength);
    expect(opt.stats.penLifts).toBe(2);
    expect(raw.stats.travelSaved).toBe(0);
    expect(opt.gcode.includes('; Path order optimised')).toBe(true);
    expect(raw.gcode.includes('optimised')).toBe(false);
    // With optimisation off the second line keeps its original direction.
    expect(raw.polylines[1].points[0]).toEqual({ x: 0, y: 10 });
  });

  test('servo pen mode: custom servo values in M3/M5', () => {
    const res = S.generateGcode([{ points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], closed: false }],
      { penMode: 'servo', servoUp: 10, servoDown: 45 });
    expect(res.gcode.includes('M3 S45')).toBe(true);
    expect(res.gcode.includes('M5 ; pen up (servo 10)')).toBe(true);
  });
});

describe('optimizePaths', () => {
  test('two parallel lines — second line is drawn on the way back', () => {
    const lines = [
      { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], closed: false },
      { points: [{ x: 0, y: 10 }, { x: 100, y: 10 }], closed: false }
    ];
    const ordered = S.optimizePaths(lines, { x: 0, y: 0 });
    expect(ordered[0].points[0]).toEqual({ x: 0, y: 0 });
    expect(ordered[0].points[1]).toEqual({ x: 100, y: 0 });
    expect(ordered[1].points[0]).toEqual({ x: 100, y: 10 });
    expect(ordered[1].points[1]).toEqual({ x: 0, y: 10 });
    const opt = S.travelLengthOf(ordered, { x: 0, y: 0 });
    const raw = S.travelLengthOf(lines, { x: 0, y: 0 });
    expect(Math.abs(opt - 20) < 0.01).toBe(true);
    expect(raw > 200).toBe(true);
    // Input must not be mutated.
    expect(lines[1].points[0]).toEqual({ x: 0, y: 10 });
  });

  test('closed loop starts at its nearest vertex', () => {
    const square = { points: [
      { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 0 }
    ], closed: true };
    const ordered = S.optimizePaths([square], { x: 12, y: 0 });
    expect(ordered[0].points[0]).toEqual({ x: 10, y: 0 });
    const last = ordered[0].points[ordered[0].points.length - 1];
    expect(last).toEqual({ x: 10, y: 0 });
    expect(ordered[0].points.length).toBe(5);
    expect(ordered[0].closed).toBe(true);
    const other = S.optimizePaths([square], { x: -3, y: 10 });
    expect(other[0].points[0]).toEqual({ x: 0, y: 10 });
  });

  test('nearest path goes first, empty input is fine', () => {
    const far = { points: [{ x: 90, y: 90 }, { x: 100, y: 90 }], closed: false };
    const near = { points: [{ x: 5, y: 0 }, { x: 5, y: 10 }], closed: false };
    const ordered = S.optimizePaths([far, near], { x: 0, y: 0 });
    expect(ordered[0].points[0]).toEqual({ x: 5, y: 0 });
    expect(ordered[1].points[0]).toEqual({ x: 90, y: 90 });
    expect(S.optimizePaths([], { x: 0, y: 0 })).toEqual([]);
    expect(S.optimizePaths([{ points: [{ x: 0, y: 0 }], closed: false }], { x: 0, y: 0 })).toEqual([]);
  });

  test('hello example: wordmark parses to 12 paths, scales and plots', () => {
    const parsed = S.parseSvg(helloSvg, 0.5);
    // H (3 subpaths) + E (4) + L + L + O (ellipse) + flourish curve + diamond = 12.
    expect(parsed.polylines.length).toBe(12);
    const m = S.toMachineCoords(parsed, { workWidth: 200, workHeight: 200, scaleToFit: true, flipY: true });
    expect(Math.abs(m.scale - 2 / 3) < 0.01).toBe(true);
    const opt = S.generateGcode(m.polylines, {});
    const raw = S.generateGcode(m.polylines, { optimizeTravel: false });
    expect(opt.stats.penLifts).toBe(12);
    expect(opt.stats.drawLength > 0).toBe(true);
    expect(opt.stats.travelLength < raw.stats.travelLength).toBe(true);
    expect(opt.stats.travelSaved > 0).toBe(true);
    expect(opt.gcode.includes('M2')).toBe(true);
  });
});

describe('fabric mode', () => {
  const line = [{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false }];

  test('default draw feed 600 overrides the paper feed, header marks fabric mode', () => {
    const res = S.generateGcode(line, { travelFeed: 3000, drawFeed: 1000, fabric: { enabled: true, marker: 'Tulip fine-tip' } });
    expect(res.gcode.includes('; Fabric mode: T-shirt plot')).toBe(true);
    expect(res.gcode.includes('; Marker: Tulip fine-tip')).toBe(true);
    expect(res.gcode.includes('G1 X10 Y0 F600')).toBe(true);
    expect(res.gcode.includes('F1000')).toBe(false);
  });

  test('custom fabric feed is respected, servo mode still uses M3/M5', () => {
    const res = S.generateGcode(line, { drawFeed: 1000, fabric: { enabled: true, marker: 'Edding', drawFeed: 450 } });
    expect(res.gcode.includes('G1 X10 Y0 F450')).toBe(true);
    expect(res.gcode.includes('; Marker: Edding')).toBe(true);
    const servo = S.generateGcode(line,
      { penMode: 'servo', servoUp: 0, servoDown: 90, fabric: { enabled: true, marker: 'ARTISTRO' } });
    expect(servo.gcode.includes('M3 S90')).toBe(true);
    expect(servo.gcode.includes('; Fabric mode: T-shirt plot')).toBe(true);
  });

  test('fabric off: no fabric header, paper feed kept', () => {
    const res = S.generateGcode(line, { drawFeed: 1000 });
    expect(res.gcode.includes('Fabric mode')).toBe(false);
    expect(res.gcode.includes('G1 X10 Y0 F1000')).toBe(true);
  });
});

describe('shirtPlacement', () => {
  test('design centred on the chest, top offset below the collar', () => {
    const p = S.shirtPlacement({ minX: 0, minY: 0, maxX: 100, maxY: 50 },
      { width: 500, height: 690 }, { maxPrintWidth: 280, maxPrintHeight: 350, topOffset: 70 });
    expect(p.scale).toBe(1);
    expect(p.width).toBe(100);
    expect(p.height).toBe(50);
    expect(p.chest.x).toBe(200);
    expect(p.chest.y).toBe(570);
    expect(p.offsetX).toBe(200);
    expect(p.offsetY).toBe(570);
    expect(p.printArea).toEqual({ x: 110, y: 270, width: 280, height: 350 });
    const tl = { x: 0 * p.scale + p.offsetX, y: 50 * p.scale + p.offsetY };
    expect(tl).toEqual({ x: 200, y: 620 });
  });

  test('large design scales down to fit, keeps aspect, stays centred', () => {
    const p = S.shirtPlacement({ minX: 10, minY: 20, maxX: 410, maxY: 220 },
      { width: 500, height: 690 }, { maxPrintWidth: 280, maxPrintHeight: 350, topOffset: 70 });
    expect(Math.abs(p.scale - 0.7) < 1e-9).toBe(true);
    expect(Math.abs(p.width - 280) < 1e-9).toBe(true);
    expect(Math.abs(p.height - 140) < 1e-9).toBe(true);
    expect(Math.abs(p.chest.x - 110) < 1e-9).toBe(true);
    expect(Math.abs(p.chest.y - (690 - 70 - 140)) < 1e-9).toBe(true);
    const tall = S.shirtPlacement({ minX: 0, minY: 0, maxX: 100, maxY: 700 },
      { width: 500, height: 690 }, { maxPrintWidth: 280, maxPrintHeight: 350, topOffset: 70 });
    expect(Math.abs(tall.scale - 0.5) < 1e-9).toBe(true);
    expect(Math.abs(tall.chest.x - (500 - 50) / 2) < 1e-9).toBe(true);
  });
});
