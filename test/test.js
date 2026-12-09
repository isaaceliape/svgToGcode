// Node tests for svg2gcode.js — run: node test/test.js
// Exercises the same code the browser uses (svg2gcode.js is UMD).
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const S = require('../svg2gcode.js');

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('ok -', name); }
  catch (e) { console.error('FAIL -', name, '\n  ', e.message); process.exitCode = 1; }
}

const starSvg = fs.readFileSync(path.join(__dirname, '..', 'examples', 'star.svg'), 'utf8');
const spiralSvg = fs.readFileSync(path.join(__dirname, '..', 'examples', 'spiral.svg'), 'utf8');
const houseSvg = fs.readFileSync(path.join(__dirname, '..', 'examples', 'house.svg'), 'utf8');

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

console.log(passed + ' tests passed');
