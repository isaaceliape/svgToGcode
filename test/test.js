// Node tests for svg2gcode.js — run: node test/test.js
// Exercises the same code the browser uses (svg2gcode.js is UMD).
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const S = require('../svg2gcode.js');
const Serial = require('../serial.js');

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('ok -', name); }
  catch (e) { console.error('FAIL -', name, '\n  ', e.message); process.exitCode = 1; }
}
// Async checks (for the serial streamer): collected, run at the end.
const asyncChecks = [];
function checkAsync(name, fn) { asyncChecks.push([name, fn]); }

const starSvg = fs.readFileSync(path.join(__dirname, '..', 'examples', 'star.svg'), 'utf8');
const spiralSvg = fs.readFileSync(path.join(__dirname, '..', 'examples', 'spiral.svg'), 'utf8');
const houseSvg = fs.readFileSync(path.join(__dirname, '..', 'examples', 'house.svg'), 'utf8');
const helloSvg = fs.readFileSync(path.join(__dirname, '..', 'examples', 'hello.svg'), 'utf8');

check('path: absolute + relative lines, H/V, Z', () => {
  const subs = S.parsePathData('M0 0 L10 0 h10 v10 l-5 5 Z', 0.5);
  assert.strictEqual(subs.length, 1);
  assert.deepStrictEqual(subs[0].points[0], { x: 0, y: 0 });
  assert.ok(subs[0].closed);
  assert.ok(subs[0].points.length >= 6);
});

check('path: cubic + smooth cubic + quadratic + smooth quad', () => {
  const subs = S.parsePathData('M0 0 C10 0 20 10 30 10 S50 20 60 10 Q70 0 80 10 T100 10', 0.1);
  assert.strictEqual(subs.length, 1);
  assert.ok(subs[0].points.length > 10, 'curves should flatten to many points');
  const last = subs[0].points[subs[0].points.length - 1];
  assert.ok(Math.abs(last.x - 100) < 0.01 && Math.abs(last.y - 10) < 0.01);
});

check('path: arc flattens to a curve, not a straight line', () => {
  const subs = S.parsePathData('M0 0 A25 25 0 0 1 50 0', 0.5);
  assert.ok(subs[0].points.length > 5);
  const mid = subs[0].points[Math.floor(subs[0].points.length / 2)];
  assert.ok(mid.y < -5, 'arc should bulge, got y=' + mid.y);
});

check('shapes: line, polyline, polygon, rect, circle, ellipse', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
    + '<line x1="0" y1="0" x2="10" y2="10"/>'
    + '<polyline points="20,20 30,20 30,30"/>'
    + '<polygon points="40,40 50,40 50,50"/>'
    + '<rect x="60" y="60" width="10" height="10"/>'
    + '<circle cx="80" cy="20" r="5"/>'
    + '<ellipse cx="20" cy="80" rx="8" ry="4"/></svg>';
  const parsed = S.parseSvg(svg, 0.5);
  assert.strictEqual(parsed.polylines.length, 6, 'expected 6 polylines, got ' + parsed.polylines.length);
});

check('transforms: translate + scale on an element', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
    + '<rect x="0" y="0" width="10" height="10" transform="translate(5,5) scale(2)"/></svg>';
  const parsed = S.parseSvg(svg, 0.5);
  const pts = parsed.polylines[0].points;
  assert.deepStrictEqual(pts[0], { x: 5, y: 5 });
  assert.deepStrictEqual(pts[1], { x: 25, y: 5 });
});

check('star example parses and scales to fit 200x200', () => {
  const parsed = S.parseSvg(starSvg, 0.5);
  assert.strictEqual(parsed.polylines.length, 1);
  const m = S.toMachineCoords(parsed, { workWidth: 200, workHeight: 200, scaleToFit: true, flipY: true });
  assert.ok(Math.abs(m.scale - 2) < 0.01, 'scale should be 2, got ' + m.scale);
  const xs = m.polylines[0].points.map(p => p.x);
  assert.ok(Math.max(...xs) <= 200.01 && Math.min(...xs) >= -0.01);
});

check('spiral example: curves flatten, G-code is sane', () => {
  const parsed = S.parseSvg(spiralSvg, 0.5);
  const m = S.toMachineCoords(parsed, { workWidth: 200, workHeight: 200, scaleToFit: true, flipY: true });
  assert.ok(m.polylines[0].points.length > 20, 'spiral should have many points');
  const res = S.generateGcode(m.polylines, { travelFeed: 3000, drawFeed: 1000, penUpZ: 5, penDownZ: 0 });
  const g = res.gcode;
  assert.ok(g.includes('G21'), 'missing G21');
  assert.ok(g.includes('G90'), 'missing G90');
  assert.ok(g.includes('G0 Z5'), 'missing pen-up Z');
  assert.ok(g.includes('G1 Z0'), 'missing pen-down Z');
  assert.ok(/^G0 X/m.test(g), 'missing G0 travel move');
  assert.ok(/^G1 X/m.test(g), 'missing G1 draw move');
  assert.ok(g.trimEnd().endsWith('M2 ; end of program'), 'should end with M2');
  assert.ok(res.stats.drawLength > 0 && res.stats.lines > 20);
  // Pen must end up: last Z move before M2 is a pen-up.
  const zMoves = g.split('\n').filter(l => /Z/.test(l));
  assert.ok(zMoves[zMoves.length - 1].startsWith('G0 Z5'), 'last Z move should be pen up');
});

check('house example: rect + polygon + circle all plot', () => {
  const parsed = S.parseSvg(houseSvg, 0.5);
  assert.strictEqual(parsed.polylines.length, 4, 'expected 4 polylines, got ' + parsed.polylines.length);
  const res = S.generateGcode(S.toMachineCoords(parsed, { workWidth: 200, workHeight: 200 }).polylines, {});
  assert.strictEqual(res.stats.penLifts, 4, 'one lift per path');
  assert.ok(res.stats.estSeconds > 0);
});

check('servo pen mode uses M3/M5 instead of Z', () => {
  const res = S.generateGcode([{ points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], closed: false }],
    { penMode: 'servo', servoUp: 0, servoDown: 90 });
  assert.ok(res.gcode.includes('M3 S90'), 'missing M3 S90 pen down');
  assert.ok(res.gcode.includes('M5'), 'missing M5 pen up');
  assert.ok(!/G0 Z/.test(res.gcode), 'servo mode should not emit Z moves');
});

check('empty SVG produces header + M2 only, no crash', () => {
  const parsed = S.parseSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>', 0.5);
  assert.strictEqual(parsed.polylines.length, 0);
  const res = S.generateGcode([], {});
  assert.ok(res.gcode.includes('M2'));
});

check('fmt: trims trailing zeros, keeps negatives', () => {
  assert.strictEqual(S.fmt(12.5), '12.5');
  assert.strictEqual(S.fmt(5), '5');
  assert.strictEqual(S.fmt(0), '0');
  assert.strictEqual(S.fmt(-2.5), '-2.5');
  assert.strictEqual(S.fmt(1.23456), '1.235');
});

check('parseTransform: rotate, matrix, skewX', () => {
  const rot = S.parseTransform('rotate(90)');
  assert.ok(Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1] - 1) < 1e-9);
  assert.ok(Math.abs(rot[2] + 1) < 1e-9 && Math.abs(rot[3]) < 1e-9);
  assert.deepStrictEqual(S.parseTransform('matrix(1,0,0,1,10,20)'), [1, 0, 0, 1, 10, 20]);
  const skew = S.parseTransform('skewX(45)');
  assert.ok(Math.abs(skew[2] - 1) < 1e-9, 'skewX(45) should have tan(45)=1, got ' + skew[2]);
  assert.deepStrictEqual(S.parseTransform(''), [1, 0, 0, 1, 0, 0]);
});

check('path: multiple subpaths, implicit L after M, empty d', () => {
  const subs = S.parsePathData('M0 0 L10 0 M20 20 L30 20', 0.5);
  assert.strictEqual(subs.length, 2);
  assert.strictEqual(subs[1].points[0].x, 20);
  const implicit = S.parsePathData('M0 0 10 0 10 10', 0.5);
  assert.strictEqual(implicit.length, 1);
  assert.strictEqual(implicit[0].points.length, 3);
  assert.deepStrictEqual(S.parsePathData('', 0.5), []);
  assert.deepStrictEqual(S.parsePathData('M0 0', 0.5), [], 'single point is dropped');
});

check('path: duplicate points are deduped, zero-radius arc is a line', () => {
  const subs = S.parsePathData('M0 0 L0 0 L10 0', 0.5);
  assert.strictEqual(subs[0].points.length, 2);
  const arc = S.parsePathData('M0 0 A0 0 0 0 1 10 0', 0.5);
  assert.strictEqual(arc[0].points.length, 2);
  assert.deepStrictEqual(arc[0].points[1], { x: 10, y: 0 });
});

check('path: tighter tolerance flattens curves to more points', () => {
  const fine = S.parsePathData('M0 0 C10 0 20 10 30 10', 0.1);
  const coarse = S.parsePathData('M0 0 C10 0 20 10 30 10', 5);
  assert.ok(fine[0].points.length > coarse[0].points.length,
    'fine=' + fine[0].points.length + ' coarse=' + coarse[0].points.length);
});

check('shapes: rect corners + closed, polygon closed, polyline open', () => {
  const rect = S.shapeToSubpaths('rect', { x: '10', y: '20', width: '30', height: '40' }, 0.5);
  assert.strictEqual(rect.length, 1);
  assert.ok(rect[0].closed);
  assert.deepStrictEqual(rect[0].points, [
    { x: 10, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 60 }, { x: 10, y: 60 }, { x: 10, y: 20 }]);
  assert.strictEqual(S.shapeToSubpaths('rect', { x: '0', y: '0', width: '0', height: '10' }, 0.5).length, 0,
    'zero-width rect should be dropped');
  assert.ok(S.shapeToSubpaths('polygon', { points: '0,0 10,0 10,10' }, 0.5)[0].closed);
  assert.ok(!S.shapeToSubpaths('polyline', { points: '0,0 10,0 10,10' }, 0.5)[0].closed);
});

check('parseSvg: viewBox offset is honoured, <text> is ignored', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="10 20 100 100">'
    + '<text x="50" y="50">Hello</text>'
    + '<rect x="10" y="20" width="10" height="10"/></svg>';
  const parsed = S.parseSvg(svg, 0.5);
  assert.strictEqual(parsed.polylines.length, 1, 'text should not become a polyline');
  assert.deepStrictEqual(parsed.viewBox, { x: 10, y: 20, width: 100, height: 100 });
  const m = S.toMachineCoords(parsed, { workWidth: 200, workHeight: 200, scaleToFit: true, flipY: true });
  assert.ok(Math.abs(m.scale - 2) < 0.01);
  assert.deepStrictEqual(m.polylines[0].points[0], { x: 0, y: 200 });
});

check('toMachineCoords: flipY off, manual scale + offset, empty input', () => {
  const parsed = S.parseSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">'
    + '<line x1="0" y1="0" x2="10" y2="10"/></svg>', 0.5);
  const flipped = S.toMachineCoords(parsed, { workWidth: 100, workHeight: 100, flipY: true });
  assert.deepStrictEqual(flipped.polylines[0].points[0], { x: 0, y: 100 });
  assert.deepStrictEqual(flipped.polylines[0].points[1], { x: 100, y: 0 });
  const raw = S.toMachineCoords(parsed, { workWidth: 100, workHeight: 100, flipY: false });
  assert.deepStrictEqual(raw.polylines[0].points[1], { x: 100, y: 100 });
  const manual = S.toMachineCoords(parsed, { scaleToFit: false, scale: 2, offsetX: 5, offsetY: 7, flipY: true });
  assert.deepStrictEqual(manual.polylines[0].points[1], { x: 25, y: 7 });
  assert.deepStrictEqual(S.toMachineCoords({ polylines: [] }, {}),
    { polylines: [], bounds: null, scale: 1 });
});

check('generateGcode: custom feeds, Z heights and home position', () => {
  const res = S.generateGcode([{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false }],
    { travelFeed: 2000, drawFeed: 500, penUpZ: 3, penDownZ: -1, startX: 5, startY: 6 });
  assert.ok(res.gcode.includes('G0 Z3'), 'missing G0 Z3');
  assert.ok(res.gcode.includes('G1 Z-1 F500'), 'missing G1 Z-1 F500');
  assert.ok(res.gcode.includes('G0 X5 Y6 F2000 ; return home'), 'missing return home');
  assert.strictEqual(res.stats.penLifts, 1);
  assert.ok(Math.abs(res.stats.drawLength - 10) < 0.01, 'drawLength should be 10');
});

check('generateGcode: two paths = two lifts, single-point path skipped', () => {
  const two = S.generateGcode([
    { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false },
    { points: [{ x: 20, y: 20 }, { x: 30, y: 20 }], closed: false }
  ], {});
  assert.strictEqual(two.stats.penLifts, 2);
  assert.strictEqual(two.stats.paths, 2);
  assert.ok(two.stats.travelLength > 0 && two.stats.estSeconds > 0);
  const one = S.generateGcode([{ points: [{ x: 0, y: 0 }], closed: false }], {});
  assert.strictEqual(one.stats.penLifts, 0);
  assert.strictEqual(one.stats.drawLength, 0);
  assert.ok(one.gcode.includes('M2'));
});

check('optimizePaths: two parallel lines — second line is drawn on the way back', () => {
  const lines = [
    { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], closed: false },
    { points: [{ x: 0, y: 10 }, { x: 100, y: 10 }], closed: false }
  ];
  const ordered = S.optimizePaths(lines, { x: 0, y: 0 });
  // First line drawn left-to-right as-is.
  assert.deepStrictEqual(ordered[0].points[0], { x: 0, y: 0 });
  assert.deepStrictEqual(ordered[0].points[1], { x: 100, y: 0 });
  // Second line flipped: step 10 mm across, then draw right-to-left.
  assert.deepStrictEqual(ordered[1].points[0], { x: 100, y: 10 });
  assert.deepStrictEqual(ordered[1].points[1], { x: 0, y: 10 });
  const opt = S.travelLengthOf(ordered, { x: 0, y: 0 });
  const raw = S.travelLengthOf(lines, { x: 0, y: 0 });
  assert.ok(Math.abs(opt - 20) < 0.01, 'optimised travel should be 20 mm, got ' + opt);
  assert.ok(raw > 200, 'unordered travel should be over 200 mm, got ' + raw);
  // Input must not be mutated.
  assert.deepStrictEqual(lines[1].points[0], { x: 0, y: 10 });
});

check('generateGcode: optimisation cuts travel, drawing length unchanged', () => {
  const lines = [
    { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], closed: false },
    { points: [{ x: 0, y: 10 }, { x: 100, y: 10 }], closed: false }
  ];
  const opt = S.generateGcode(lines, {});
  const raw = S.generateGcode(lines, { optimizeTravel: false });
  assert.ok(Math.abs(opt.stats.travelLength - 20) < 0.01,
    'optimised travel should be 20 mm, got ' + opt.stats.travelLength);
  assert.ok(opt.stats.travelLength < raw.stats.travelLength,
    'optimised should beat unordered: ' + opt.stats.travelLength + ' vs ' + raw.stats.travelLength);
  assert.ok(Math.abs(opt.stats.travelSaved - (raw.stats.travelLength - opt.stats.travelLength)) < 0.01,
    'travelSaved should be the difference');
  assert.strictEqual(opt.stats.drawLength, raw.stats.drawLength, 'drawing itself must not change');
  assert.strictEqual(opt.stats.penLifts, 2);
  assert.strictEqual(raw.stats.travelSaved, 0, 'optimisation off should save nothing');
  assert.ok(opt.gcode.includes('; Path order optimised'), 'header should say the order was optimised');
  assert.ok(!raw.gcode.includes('optimised'), 'header should not claim optimisation when off');
  // With optimisation off the second line keeps its original direction.
  assert.deepStrictEqual(raw.polylines[1].points[0], { x: 0, y: 10 });
});

check('optimizePaths: closed loop starts at its nearest vertex', () => {
  const square = { points: [
    { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 0 }
  ], closed: true };
  const ordered = S.optimizePaths([square], { x: 12, y: 0 });
  assert.deepStrictEqual(ordered[0].points[0], { x: 10, y: 0 }, 'nearest vertex (10,0) should start');
  const last = ordered[0].points[ordered[0].points.length - 1];
  assert.deepStrictEqual(last, { x: 10, y: 0 }, 'closed loop still ends where it started');
  assert.strictEqual(ordered[0].points.length, 5, 'loop keeps all 4 corners + closing point');
  assert.ok(ordered[0].closed);
  // Same loop, approached from the other side, starts at the other corner.
  const other = S.optimizePaths([square], { x: -3, y: 10 });
  assert.deepStrictEqual(other[0].points[0], { x: 0, y: 10 });
});

check('optimizePaths: nearest path goes first, empty input is fine', () => {
  const far = { points: [{ x: 90, y: 90 }, { x: 100, y: 90 }], closed: false };
  const near = { points: [{ x: 5, y: 0 }, { x: 5, y: 10 }], closed: false };
  const ordered = S.optimizePaths([far, near], { x: 0, y: 0 });
  assert.deepStrictEqual(ordered[0].points[0], { x: 5, y: 0 }, 'near path should go first');
  assert.deepStrictEqual(ordered[1].points[0], { x: 90, y: 90 });
  assert.deepStrictEqual(S.optimizePaths([], { x: 0, y: 0 }), []);
  assert.deepStrictEqual(S.optimizePaths([{ points: [{ x: 0, y: 0 }], closed: false }], { x: 0, y: 0 }), [],
    'single-point paths are dropped');
});

check('hello example: wordmark parses to 12 paths, scales and plots', () => {
  const parsed = S.parseSvg(helloSvg, 0.5);
  // H (3 subpaths) + E (4) + L + L + O (ellipse) + flourish curve + diamond = 12.
  assert.strictEqual(parsed.polylines.length, 12, 'expected 12 polylines, got ' + parsed.polylines.length);
  const m = S.toMachineCoords(parsed, { workWidth: 200, workHeight: 200, scaleToFit: true, flipY: true });
  assert.ok(Math.abs(m.scale - 2 / 3) < 0.01, 'scale should be 200/300, got ' + m.scale);
  const opt = S.generateGcode(m.polylines, {});
  const raw = S.generateGcode(m.polylines, { optimizeTravel: false });
  assert.strictEqual(opt.stats.penLifts, 12, 'one lift per path');
  assert.ok(opt.stats.drawLength > 0);
  assert.ok(opt.stats.travelLength < raw.stats.travelLength,
    'optimiser should cut travel on the wordmark: ' + opt.stats.travelLength + ' vs ' + raw.stats.travelLength);
  assert.ok(opt.stats.travelSaved > 0);
  assert.ok(opt.gcode.includes('M2'));
});

check('servo pen mode: custom servo values in M3/M5', () => {
  const res = S.generateGcode([{ points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], closed: false }],
    { penMode: 'servo', servoUp: 10, servoDown: 45 });
  assert.ok(res.gcode.includes('M3 S45'), 'missing M3 S45');
  assert.ok(res.gcode.includes('M5 ; pen up (servo 10)'), 'missing M5 servo 10');
});

check('fabric: default draw feed 600 overrides the paper feed, header marks fabric mode', () => {
  const res = S.generateGcode([{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false }],
    { travelFeed: 3000, drawFeed: 1000, fabric: { enabled: true, marker: 'Tulip fine-tip' } });
  assert.ok(res.gcode.includes('; Fabric mode: T-shirt plot'), 'missing fabric header');
  assert.ok(res.gcode.includes('; Marker: Tulip fine-tip'), 'missing marker line');
  assert.ok(res.gcode.includes('G1 X10 Y0 F600'), 'draw moves should use 600, got:\n' + res.gcode);
  assert.ok(!res.gcode.includes('F1000'), 'paper feed 1000 should not appear in fabric mode');
});

check('fabric: custom fabric feed is respected, servo mode still uses M3/M5', () => {
  const res = S.generateGcode([{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false }],
    { drawFeed: 1000, fabric: { enabled: true, marker: 'Edding', drawFeed: 450 } });
  assert.ok(res.gcode.includes('G1 X10 Y0 F450'), 'draw moves should use 450');
  assert.ok(res.gcode.includes('; Marker: Edding'), 'missing Edding marker line');
  const servo = S.generateGcode([{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false }],
    { penMode: 'servo', servoUp: 0, servoDown: 90, fabric: { enabled: true, marker: 'ARTISTRO' } });
  assert.ok(servo.gcode.includes('M3 S90'), 'fabric + servo should still use M3');
  assert.ok(servo.gcode.includes('; Fabric mode: T-shirt plot'), 'fabric header missing in servo mode');
});

check('fabric off: no fabric header, paper feed kept', () => {
  const res = S.generateGcode([{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false }],
    { drawFeed: 1000 });
  assert.ok(!res.gcode.includes('Fabric mode'), 'paper mode should not mention fabric');
  assert.ok(res.gcode.includes('G1 X10 Y0 F1000'), 'paper feed should be 1000');
});

check('shirtPlacement: design centred on the chest, top offset below the collar', () => {
  // Design 100 x 50 mm, shirt 500 x 690, print area 280 x 350, 70 below collar.
  const p = S.shirtPlacement({ minX: 0, minY: 0, maxX: 100, maxY: 50 },
    { width: 500, height: 690 }, { maxPrintWidth: 280, maxPrintHeight: 350, topOffset: 70 });
  assert.strictEqual(p.scale, 1, 'small design should not scale up');
  assert.strictEqual(p.width, 100);
  assert.strictEqual(p.height, 50);
  assert.strictEqual(p.chest.x, 200, 'centred: (500-100)/2 = 200');
  assert.strictEqual(p.chest.y, 570, 'top edge 70 below collar: 690-70-50 = 570');
  assert.strictEqual(p.offsetX, 200);
  assert.strictEqual(p.offsetY, 570);
  assert.deepStrictEqual(p.printArea, { x: 110, y: 270, width: 280, height: 350 });
  // Applying the placement maps the design corners onto the chest rect.
  const tl = { x: 0 * p.scale + p.offsetX, y: 50 * p.scale + p.offsetY };
  assert.deepStrictEqual(tl, { x: 200, y: 620 }, 'design top-left should sit at chest top-left');
});

check('shirtPlacement: large design scales down to fit, keeps aspect, stays centred', () => {
  // Design 400 x 200 mm (offset origin) — wider than the 280 print area.
  const p = S.shirtPlacement({ minX: 10, minY: 20, maxX: 410, maxY: 220 },
    { width: 500, height: 690 }, { maxPrintWidth: 280, maxPrintHeight: 350, topOffset: 70 });
  assert.ok(Math.abs(p.scale - 0.7) < 1e-9, 'scale should be 280/400 = 0.7, got ' + p.scale);
  assert.ok(Math.abs(p.width - 280) < 1e-9);
  assert.ok(Math.abs(p.height - 140) < 1e-9);
  assert.ok(Math.abs(p.chest.x - 110) < 1e-9, 'centred in the 280-wide print area');
  assert.ok(Math.abs(p.chest.y - (690 - 70 - 140)) < 1e-9, 'top edge 70 below collar');
  // A tall design is limited by height instead.
  const tall = S.shirtPlacement({ minX: 0, minY: 0, maxX: 100, maxY: 700 },
    { width: 500, height: 690 }, { maxPrintWidth: 280, maxPrintHeight: 350, topOffset: 70 });
  assert.ok(Math.abs(tall.scale - 0.5) < 1e-9, 'scale should be 350/700 = 0.5');
  assert.ok(Math.abs(tall.chest.x - (500 - 50) / 2) < 1e-9, 'tall design still centred');
});

check('serial: prepareLines strips comments, blanks and % markers', () => {
  assert.deepStrictEqual(Serial.prepareLines(
    'G21 ; mm\r\n\nG90 ; absolute\n; a comment\nG0 X0 Y0 (travel)\n%\nM2 ; end\n'),
    ['G21', 'G90', 'G0 X0 Y0', 'M2']);
  assert.deepStrictEqual(Serial.prepareLines(''), []);
});

check('serial: Web Serial is not available in Node', () => {
  assert.strictEqual(Serial.isSerialSupported(), false);
  assert.strictEqual(Serial.DEFAULT_BAUD, 115200);
});

// Fake GRBL transport: records lines, immediately feeds back "ok".
function fakeTransport() {
  const written = [];
  let streamer = null;
  return {
    written,
    attach(s) { streamer = s; },
    async write(line) { written.push(line.trim()); streamer.feed('ok'); }
  };
}

checkAsync('serial: streamer sends lines in order, one ok at a time', async () => {
  const t = fakeTransport();
  const progress = [];
  const streamer = new Serial.GrblStreamer(t, { onProgress: (s, n) => progress.push([s, n]) });
  t.attach(streamer);
  const res = await streamer.stream('G21\nG90\nG0 X10 Y10\nM2\n');
  assert.deepStrictEqual(t.written, ['G21', 'G90', 'G0 X10 Y10', 'M2']);
  assert.deepStrictEqual(res, { sent: 4, total: 4, cancelled: false });
  assert.deepStrictEqual(progress, [[1, 4], [2, 4], [3, 4], [4, 4]]);
});

checkAsync('serial: streamer stops on a GRBL error and reports it', async () => {
  const written = [];
  let streamer = null;
  const t = {
    async write(line) {
      written.push(line.trim());
      streamer.feed(written.length === 2 ? 'error:2' : 'ok');
    }
  };
  streamer = new Serial.GrblStreamer(t, {});
  await assert.rejects(streamer.stream('G21\nG0 X10\nG0 Y10\n'), /GRBL replied: error:2/);
  assert.deepStrictEqual(written, ['G21', 'G0 X10'], 'should stop after the erroring line');
});

checkAsync('serial: streamer cancel stops after the current line', async () => {
  const written = [];
  let streamer = null;
  const t = {
    async write(line) {
      written.push(line.trim());
      if (written.length === 1) streamer.cancel();
      streamer.feed('ok');
    }
  };
  streamer = new Serial.GrblStreamer(t, {});
  const res = await streamer.stream('G21\nG90\nG0 X10\nM2\n');
  assert.strictEqual(res.cancelled, true);
  assert.strictEqual(res.sent, 1);
});

checkAsync('serial: sendCommand waits for ok', async () => {
  const t = fakeTransport();
  const streamer = new Serial.GrblStreamer(t, {});
  t.attach(streamer);
  await streamer.sendCommand('$X');
  assert.deepStrictEqual(t.written, ['$X']);
});

// Run async checks, then report the total.
(async () => {
  for (const [name, fn] of asyncChecks) {
    try { await fn(); passed++; console.log('ok -', name); }
    catch (e) { console.error('FAIL -', name, '\n  ', e.message); process.exitCode = 1; }
  }
  console.log(passed + ' tests passed');
})();
