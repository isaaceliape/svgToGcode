/**
 * svg2gcode.ts — SVG parsing + GRBL G-code generation for a pen plotter.
 *
 * Pure TypeScript module, no dependencies. Runs in the browser (bundled
 * by Bun into dist/) and in Bun/Node for unit tests (bun test).
 *
 * Supported SVG: <path> (M L H V C S Q T A Z, absolute + relative),
 * <line>, <polyline>, <polygon>, <rect>, <circle>, <ellipse>, and
 * <text> (see the stroke-font section below).
 * Basic transforms (translate / scale / rotate / matrix) on elements and
 * groups are applied. Fills are ignored — only outlines are plotted.
 */

// ---------------------------------------------------------------- types

export interface Point { x: number; y: number; }

export interface Polyline {
  points: Point[];
  closed: boolean;
}

export interface ViewBox { x: number; y: number; width: number; height: number; }

export interface ParsedSvg {
  polylines: Polyline[];
  width: number;
  height: number;
  viewBox: ViewBox | null;
  textSkipped: string[];
}

export interface Bounds {
  minX: number; minY: number; maxX: number; maxY: number;
  svgWidth: number; svgHeight: number;
}

export interface MachineCoords {
  polylines: Polyline[];
  scale: number;
  bounds: Bounds | null;
}

export interface MachineOpts {
  workWidth?: number;
  workHeight?: number;
  scaleToFit?: boolean;
  scale?: number;
  offsetX?: number;
  offsetY?: number;
  flipY?: boolean;
}

export interface FabricOpts {
  enabled?: boolean;
  marker?: string;
  drawFeed?: number;
}

export interface GcodeSettings {
  travelFeed?: number;
  drawFeed?: number;
  penUpZ?: number;
  penDownZ?: number;
  penMode?: 'z' | 'servo';
  servoUp?: number;
  servoDown?: number;
  startX?: number;
  startY?: number;
  optimizeTravel?: boolean;
  fabric?: FabricOpts;
}

export interface GcodeStats {
  lines: number;
  paths: number;
  drawLength: number;
  travelLength: number;
  travelSaved: number;
  penLifts: number;
  estSeconds: number;
}

export interface GcodeResult {
  gcode: string;
  stats: GcodeStats;
  polylines: Polyline[];
}

export interface ShirtOpts {
  width?: number;
  height?: number;
}

export interface PrintArea extends Rect { }
export interface Rect { x: number; y: number; width: number; height: number; }

export interface Placement {
  scale: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  chest: Rect;
  printArea: Rect;
}

export interface DesignBounds { minX: number; minY: number; maxX: number; maxY: number; }

export interface TextRun {
  text: string;
  x?: number;
  y?: number;
  fontSize?: number;
}

export interface TextDefaults {
  x?: number;
  y?: number;
  fontSize?: number;
  anchor?: 'start' | 'middle' | 'end';
  letterSpacing?: number;
}

export type Matrix = number[]; // [a, b, c, d, e, f]

// ---------------------------------------------------------------- helpers

function dist(p: Point, q: Point): number {
  const dx = p.x - q.x, dy = p.y - q.y;
  return Math.sqrt(dx * dx + dy * dy);
}

export function fmt(n: number): string {
  // 3 decimals, trailing zeros trimmed ("12.500" -> "12.5", "5.000" -> "5")
  const s = n.toFixed(3);
  return s.replace(/\.?0+$/, '') || '0';
}

function dedupe(points: Point[]): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (out.length === 0 || dist(out[out.length - 1], p) > 1e-9) out.push(p);
  }
  return out;
}

// ------------------------------------------------------- 2D matrix [a b c d e f]
// SVG matrix: x' = a*x + c*y + e ; y' = b*x + d*y + f

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

export function multiply(m1: Matrix, m2: Matrix): Matrix {
  // returns m1 * m2 (apply m2 first, then m1)
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
  ];
}

export function applyMatrix(m: Matrix, p: Point): Point {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

export function parseTransform(str: string | null | undefined): Matrix {
  if (!str) return IDENTITY.slice();
  let m = IDENTITY.slice();
  const re = /(\w+)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(str)) !== null) {
    const name = match[1];
    const args = match[2].trim().split(/[\s,]+/).filter(Boolean).map(Number);
    let t: Matrix | null = null;
    if (name === 'translate') {
      t = [1, 0, 0, 1, args[0] || 0, args.length > 1 ? args[1] : 0];
    } else if (name === 'scale') {
      t = [args[0] || 1, 0, 0, args.length > 1 ? args[1] : (args[0] || 1), 0, 0];
    } else if (name === 'rotate') {
      const a = (args[0] || 0) * Math.PI / 180;
      const cos = Math.cos(a), sin = Math.sin(a);
      t = [cos, sin, -sin, cos, 0, 0];
      if (args.length > 2) {
        // rotate(a, cx, cy) = translate(cx,cy) * rotate(a) * translate(-cx,-cy)
        t = multiply([1, 0, 0, 1, args[1], args[2]],
          multiply(t, [1, 0, 0, 1, -args[1], -args[2]]));
      }
    } else if (name === 'matrix' && args.length >= 6) {
      t = args.slice(0, 6);
    } else if (name === 'skewX') {
      t = [1, 0, Math.tan((args[0] || 0) * Math.PI / 180), 1, 0, 0];
    } else if (name === 'skewY') {
      t = [1, Math.tan((args[0] || 0) * Math.PI / 180), 0, 1, 0, 0];
    }
    if (t) m = multiply(m, t);
  }
  return m;
}

// ------------------------------------------------------- curve flattening

function flattenCubic(p0: Point, p1: Point, p2: Point, p3: Point, tol: number, out: Point[]): void {
  // Recursive subdivision; stop when control points are close to the chord.
  const dx = p3.x - p0.x, dy = p3.y - p0.y;
  const len = Math.sqrt(dx * dx + dy * dy) || 1;
  const d1 = Math.abs((p1.x - p0.x) * dy - (p1.y - p0.y) * dx) / len;
  const d2 = Math.abs((p2.x - p0.x) * dy - (p2.y - p0.y) * dx) / len;
  if (Math.max(d1, d2) <= tol) {
    out.push({ x: p3.x, y: p3.y });
    return;
  }
  const m = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const p01 = m(p0, p1), p12 = m(p1, p2), p23 = m(p2, p3);
  const p012 = m(p01, p12), p123 = m(p12, p23), p0123 = m(p012, p123);
  flattenCubic(p0, p01, p012, p0123, tol, out);
  flattenCubic(p0123, p123, p23, p3, tol, out);
}

function flattenQuadratic(p0: Point, p1: Point, p2: Point, tol: number, out: Point[]): void {
  const dx = p2.x - p0.x, dy = p2.y - p0.y;
  const len = Math.sqrt(dx * dx + dy * dy) || 1;
  const d = Math.abs((p1.x - p0.x) * dy - (p1.y - p0.y) * dx) / len;
  if (d <= tol) {
    out.push({ x: p2.x, y: p2.y });
    return;
  }
  const m = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const p01 = m(p0, p1), p12 = m(p1, p2), p012 = m(p01, p12);
  flattenQuadratic(p0, p01, p012, tol, out);
  flattenQuadratic(p012, p12, p2, tol, out);
}

function flattenArc(
  p0: Point, rxIn: number, ryIn: number, xAxisRotation: number,
  largeArc: number, sweep: number, p1: Point, tol: number, out: Point[]
): void {
  // Endpoint -> centre parameterisation (SVG spec F.6.5), then sample.
  const phi = xAxisRotation * Math.PI / 180;
  const cosPhi = Math.cos(phi), sinPhi = Math.sin(phi);
  const dx2 = (p0.x - p1.x) / 2, dy2 = (p0.y - p1.y) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;
  let rx = Math.abs(rxIn), ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0) { out.push({ x: p1.x, y: p1.y }); return; }
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) { const s = Math.sqrt(lam); rx *= s; ry *= s; }
  const numr = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  let sq = Math.sqrt(Math.max(0, numr / den));
  if (largeArc === sweep) sq = -sq;
  const cxp = sq * rx * y1p / ry;
  const cyp = -sq * ry * x1p / rx;
  const cx = cosPhi * cxp - sinPhi * cyp + (p0.x + p1.x) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (p0.y + p1.y) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number): number => {
    const dot = ux * vx + uy * vy;
    const l = Math.sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy));
    let a = Math.acos(Math.max(-1, Math.min(1, dot / l)));
    if (ux * vy - uy * vx < 0) a = -a;
    return a;
  };
  const ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry;
  const theta1 = angle(1, 0, ux, uy);
  let dTheta = angle(ux, uy, vx, vy);
  if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
  if (sweep && dTheta < 0) dTheta += 2 * Math.PI;
  // Step so no segment is longer than ~tolerance in angle terms.
  const arcLen = Math.abs(dTheta) * Math.max(rx, ry);
  const steps = Math.max(2, Math.ceil(arcLen / Math.max(tol * 4, 0.5)));
  for (let i = 1; i <= steps; i++) {
    const th = theta1 + dTheta * i / steps;
    const ct = Math.cos(th), st = Math.sin(th);
    out.push({
      x: cx + rx * ct * cosPhi - ry * st * sinPhi,
      y: cy + rx * ct * sinPhi + ry * st * cosPhi
    });
  }
}

// ------------------------------------------------------- path data parsing

const ARG_COUNTS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/**
 * Parse an SVG path `d` string into subpaths.
 * Returns [{ points: [{x,y}...], closed: bool }] in raw SVG units.
 */
export function parsePathData(d: string, tolerance?: number): Polyline[] {
  const tol = tolerance || 0.5;
  const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|-?\d*\.?\d+(?:[eE][+-]?\d+)?/g) || [];
  const subpaths: Polyline[] = [];
  let cur: Point[] | null = null;      // current subpath points array
  let closed = false;
  let cx = 0, cy = 0;                  // current point
  let sx = 0, sy = 0;                  // subpath start
  let prevCmd = '';
  let prevCubic: Point | null = null;  // last cubic control point (for S)
  let prevQuad: Point | null = null;   // last quadratic control point (for T)
  let i = 0;

  // Returns the new subpath array; assign it back: cur = startSubpath(...).
  function startSubpath(x: number, y: number): Point[] {
    if (cur && cur.length > 0) subpaths.push({ points: dedupe(cur), closed });
    const fresh: Point[] = [{ x, y }];
    cur = fresh;
    closed = false;
    sx = x; sy = y;
    return fresh;
  }
  function lineTo(x: number, y: number): void {
    if (!cur) { cur = startSubpath(x, y); return; }
    cur.push({ x, y });
  }

  while (i < tokens.length) {
    const tok = tokens[i];
    let cmd: string;
    if (/[A-Za-z]/.test(tok)) { cmd = tok; i++; }
    else if (prevCmd) { cmd = prevCmd; } // implicit repeat of previous command
    else { i++; continue; }
    const upper = cmd.toUpperCase();
    const rel = cmd !== upper;
    const need = ARG_COUNTS[upper];
    if (need === undefined) { prevCmd = ''; continue; }

    if (upper === 'Z') {
      if (cur && cur.length > 0) { closed = true; cur.push({ x: sx, y: sy }); }
      cx = sx; cy = sy;
      prevCubic = null; prevQuad = null;
      prevCmd = '';
      continue;
    }

    // M followed by extra coordinate pairs = implicit L
    let first = true;
    while (i + need <= tokens.length && !/[A-Za-z]/.test(tokens[i])) {
      const a = tokens.slice(i, i + need).map(Number);
      i += need;
      const isMove = upper === 'M' && first;
      const effCmd = isMove ? 'M' : (upper === 'M' ? 'L' : upper);

      if (effCmd === 'M') {
        const mx = rel ? cx + a[0] : a[0];
        const my = rel ? cy + a[1] : a[1];
        startSubpath(mx, my);
        cx = mx; cy = my;
      } else if (effCmd === 'L') {
        const lx = rel ? cx + a[0] : a[0];
        const ly = rel ? cy + a[1] : a[1];
        lineTo(lx, ly);
        cx = lx; cy = ly;
      } else if (effCmd === 'H') {
        const hx = rel ? cx + a[0] : a[0];
        lineTo(hx, cy); cx = hx;
      } else if (effCmd === 'V') {
        const vy = rel ? cy + a[0] : a[0];
        lineTo(cx, vy); cy = vy;
      } else if (effCmd === 'C') {
        const p0 = { x: cx, y: cy };
        const c1 = { x: rel ? cx + a[0] : a[0], y: rel ? cy + a[1] : a[1] };
        const c2 = { x: rel ? cx + a[2] : a[2], y: rel ? cy + a[3] : a[3] };
        const p3 = { x: rel ? cx + a[4] : a[4], y: rel ? cy + a[5] : a[5] };
        if (!cur) cur = startSubpath(p0.x, p0.y);
        flattenCubic(p0, c1, c2, p3, tol, cur);
        prevCubic = c2; prevQuad = null;
        cx = p3.x; cy = p3.y;
      } else if (effCmd === 'S') {
        const p0s = { x: cx, y: cy };
        const c1s = prevCubic
          ? { x: 2 * cx - prevCubic.x, y: 2 * cy - prevCubic.y }
          : { x: cx, y: cy };
        const c2s = { x: rel ? cx + a[0] : a[0], y: rel ? cy + a[1] : a[1] };
        const p3s = { x: rel ? cx + a[2] : a[2], y: rel ? cy + a[3] : a[3] };
        if (!cur) cur = startSubpath(p0s.x, p0s.y);
        flattenCubic(p0s, c1s, c2s, p3s, tol, cur);
        prevCubic = c2s; prevQuad = null;
        cx = p3s.x; cy = p3s.y;
      } else if (effCmd === 'Q') {
        const p0q = { x: cx, y: cy };
        const cq = { x: rel ? cx + a[0] : a[0], y: rel ? cy + a[1] : a[1] };
        const p2q = { x: rel ? cx + a[2] : a[2], y: rel ? cy + a[3] : a[3] };
        if (!cur) cur = startSubpath(p0q.x, p0q.y);
        flattenQuadratic(p0q, cq, p2q, tol, cur);
        prevQuad = cq; prevCubic = null;
        cx = p2q.x; cy = p2q.y;
      } else if (effCmd === 'T') {
        const p0t = { x: cx, y: cy };
        const cqt: Point = prevQuad
          ? { x: 2 * cx - prevQuad.x, y: 2 * cy - prevQuad.y }
          : { x: cx, y: cy };
        const p2t = { x: rel ? cx + a[0] : a[0], y: rel ? cy + a[1] : a[1] };
        if (!cur) cur = startSubpath(p0t.x, p0t.y);
        flattenQuadratic(p0t, cqt, p2t, tol, cur);
        prevQuad = cqt; prevCubic = null;
        cx = p2t.x; cy = p2t.y;
      } else if (effCmd === 'A') {
        const p0a = { x: cx, y: cy };
        const p1a = { x: rel ? cx + a[5] : a[5], y: rel ? cy + a[6] : a[6] };
        if (!cur) cur = startSubpath(p0a.x, p0a.y);
        flattenArc(p0a, a[0], a[1], a[2], a[3], a[4], p1a, tol, cur);
        prevCubic = null; prevQuad = null;
        cx = p1a.x; cy = p1a.y;
      }

      if (upper !== 'C' && upper !== 'S') prevCubic = (upper === 'C' || upper === 'S') ? prevCubic : null;
      if (upper !== 'Q' && upper !== 'T') prevQuad = null;
      first = false;
      if (upper === 'M') prevCmd = 'L'; else prevCmd = cmd;
      // Only repeat while the next token is a number; loop condition handles it.
      if (i >= tokens.length || /[A-Za-z]/.test(tokens[i])) break;
    }
    if (upper === 'M') prevCmd = 'L';
    else if (upper !== 'Z') prevCmd = cmd;
  }
  if (cur && cur.length > 0) subpaths.push({ points: dedupe(cur), closed });
  return subpaths.filter((s) => s.points.length >= 2);
}

// ------------------------------------------------------- shapes -> polylines

function ellipsePoints(cx: number, cy: number, rx: number, ry: number, tol: number): Point[] {
  const pts: Point[] = [];
  const circ = 2 * Math.PI * Math.max(rx, ry);
  const n = Math.max(12, Math.ceil(circ / Math.max(tol * 4, 0.5)));
  for (let i = 0; i <= n; i++) {
    const t = 2 * Math.PI * i / n;
    pts.push({ x: cx + rx * Math.cos(t), y: cy + ry * Math.sin(t) });
  }
  return pts;
}

function numAttr(attrs: Record<string, string>, name: string, def: number): number {
  const v = parseFloat(attrs[name]);
  return isNaN(v) ? def : v;
}

function pointsFromAttrs(str: string | undefined): Point[] {
  const nums = (str || '').trim().split(/[\s,]+/).filter(Boolean).map(Number);
  const pts: Point[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) pts.push({ x: nums[i], y: nums[i + 1] });
  return pts;
}

/** Convert one shape element (tag + attributes) into subpaths. */
export function shapeToSubpaths(tag: string, attrs: Record<string, string>, tol: number): Polyline[] {
  const subs: Polyline[] = [];
  if (tag === 'path') {
    return parsePathData(attrs.d || '', tol);
  }
  if (tag === 'line') {
    subs.push({ points: [
      { x: numAttr(attrs, 'x1', 0), y: numAttr(attrs, 'y1', 0) },
      { x: numAttr(attrs, 'x2', 0), y: numAttr(attrs, 'y2', 0) }
    ], closed: false });
  } else if (tag === 'polyline') {
    subs.push({ points: pointsFromAttrs(attrs.points), closed: false });
  } else if (tag === 'polygon') {
    const pp = pointsFromAttrs(attrs.points);
    if (pp.length) { pp.push({ x: pp[0].x, y: pp[0].y }); subs.push({ points: pp, closed: true }); }
  } else if (tag === 'rect') {
    const x = numAttr(attrs, 'x', 0), y = numAttr(attrs, 'y', 0);
    const w = numAttr(attrs, 'width', 0), h = numAttr(attrs, 'height', 0);
    if (w > 0 && h > 0) {
      subs.push({ points: [
        { x, y }, { x: x + w, y }, { x: x + w, y: y + h },
        { x, y: y + h }, { x, y }
      ], closed: true });
    }
  } else if (tag === 'circle') {
    subs.push({ points: ellipsePoints(numAttr(attrs, 'cx', 0), numAttr(attrs, 'cy', 0),
      numAttr(attrs, 'r', 0), numAttr(attrs, 'r', 0), tol), closed: true });
  } else if (tag === 'ellipse') {
    subs.push({ points: ellipsePoints(numAttr(attrs, 'cx', 0), numAttr(attrs, 'cy', 0),
      numAttr(attrs, 'rx', 0), numAttr(attrs, 'ry', 0), tol), closed: true });
  }
  return subs.filter((s) => s.points.length >= 2);
}

// ------------------------------------------------------- <text> stroke font
//
// Real <text> elements are supported with a built-in single-line stroke
// font — the right kind for a pen plotter, since every letter is drawn
// as one or more open strokes with no fills and no outlines to trace
// twice. It is deliberately NOT the SVG's named font-family: a plotter
// cannot use installed fonts, and converting a TrueType font to paths
// needs font files the browser does not have.
//
// Glyph grid: x 0..5, y 0..10 (y down), cap height 10, baseline y=10,
// lowercase x-height y 4..10, descenders to y=13. Each entry is
// [advance width in units, "stroke|stroke", ...] where a stroke is
// space-separated "x,y" points. font-size = cap height in SVG units.
// Supported: A-Z, a-z, 0-9, space and . , ! ? ' " - _ : ; ( ) / & + = * % @ # $.
// Anything else is skipped (and reported in parseSvg's textSkipped).
// Not supported: dx/dy lists, textPath, per-glyph rotation, vertical text.

const STROKE_FONT: Record<string, [number, string]> = {
  'A': [6, '0,10 2.5,0 5,10|1.4,6.3 3.6,6.3'],
  'B': [6, '0,0 0,10|0,0 4,0 5,2 4,4 0,4|0,4 4,4 5,6 4,8 3,10 0,10'],
  'C': [6, '5,2 4,0 1,0 0,2 0,8 1,10 4,10 5,8'],
  'D': [6, '0,0 0,10|0,0 3,0 5,2 5,8 3,10 0,10'],
  'E': [6, '5,0 0,0 0,10 5,10|0,5 4,5'],
  'F': [6, '0,10 0,0 5,0|0,5 4,5'],
  'G': [6, '5,2 4,0 1,0 0,2 0,8 1,10 4,10 5,8 5,5 3,5'],
  'H': [6, '0,0 0,10|5,0 5,10|0,5 5,5'],
  'I': [4, '2,0 2,10|0.5,0 3.5,0|0.5,10 3.5,10'],
  'J': [6, '1,0 4,0|3,0 3,8 2,10 0.5,9'],
  'K': [6, '0,0 0,10|5,0 0,5 5,10'],
  'L': [6, '0,0 0,10 5,10'],
  'M': [7.5, '0,10 0,0 3,6 6,0 6,10'],
  'N': [6, '0,10 0,0 5,10 5,0'],
  'O': [6, '2.5,0 5,2 5,8 2.5,10 0,8 0,2 2.5,0'],
  'P': [6, '0,10 0,0|0,0 4,0 5,2 4,4 0,4'],
  'Q': [6, '2.5,0 5,2 5,8 2.5,10 0,8 0,2 2.5,0|3.5,7 5,10'],
  'R': [6, '0,10 0,0|0,0 4,0 5,2 4,4 0,4|2.5,5 5,10'],
  'S': [6, '5,2 4,0 1,0 0,2 0,4 1,5 4,5 5,6 5,8 4,10 1,10 0,8'],
  'T': [6, '0,0 5,0|2.5,0 2.5,10'],
  'U': [6, '0,0 0,8 1,10 4,10 5,8 5,0'],
  'V': [6, '0,0 2.5,10 5,0'],
  'W': [7.5, '0,0 1.5,10 3,4 4.5,10 6,0'],
  'X': [6, '0,0 5,10|5,0 0,10'],
  'Y': [6, '0,0 2.5,5 5,0|2.5,5 2.5,10'],
  'Z': [6, '0,0 5,0 0,10 5,10'],
  'a': [6, '1,4 0,5 0,9 1,10 4,10 5,9 5,5 4,4 1,4|5,4 5,10'],
  'b': [6, '0,0 0,10|0,6 1,4 4,4 5,6 5,8 4,10 1,10 0,8'],
  'c': [6, '5,6 4,4 1,4 0,6 0,8 1,10 4,10 5,8'],
  'd': [6, '5,0 5,10|5,6 4,4 1,4 0,6 0,8 1,10 4,10 5,8'],
  'e': [6, '5,5 4,4 1,4 0,6 0,8 1,10 4,10 5,8|0,7 4,7'],
  'f': [4, '3.5,2 2.5,0 1.5,0 1.5,10|0,6 3.5,6'],
  'g': [6, '5,4 4,4 1,4 0,6 0,8 1,10 4,10 5,8|5,8 5,11 4,13 2,13 1,12'],
  'h': [6, '0,0 0,10|0,6 1,4 4,4 5,6 5,10'],
  'i': [3.5, '1.75,4 1.75,10|1.75,1 1.75,2'],
  'j': [3.5, '2,4 2,11 1,13 0,12|2,1 2,2'],
  'k': [6, '0,0 0,10|4.5,4 0.5,7 5,10'],
  'l': [3.5, '1.75,0 1.75,10'],
  'm': [7.5, '0,10 0,4 1,4 2.5,5 2.5,10|2.5,5 3.5,4 5,4 6,5 6,10'],
  'n': [6, '0,10 0,4 1,4 4,4 5,6 5,10'],
  'o': [6, '2.5,4 5,6 5,8 2.5,10 0,8 0,6 2.5,4'],
  'p': [6, '0,4 0,13|0,6 1,4 4,4 5,6 5,8 4,10 1,10 0,8'],
  'q': [6, '5,4 5,13|5,6 4,4 1,4 0,6 0,8 1,10 4,10 5,8'],
  'r': [6, '0,10 0,4|0,6 1,4 3,4 4,5'],
  's': [6, '5,5 4,4 1,4 0,5.5 0,6.5 1,7.5 4,7.5 5,8.5 5,9 4,10 1,10 0,9'],
  't': [4, '2,3 2.5,4 2.5,10|0.5,6.5 3.5,6.5|2.5,10 3.5,10'],
  'u': [6, '0,4 0,8 1,10 4,10 5,8 5,4|5,4 5,10'],
  'v': [6, '0,4 2.5,10 5,4'],
  'w': [7.5, '0,4 1.5,10 3,6 4.5,10 6,4'],
  'x': [6, '0,4 5,10|5,4 0,10'],
  'y': [6, '0,4 2.5,10 5,4|2.5,10 2,13 0,12'],
  'z': [6, '0,4 5,4 0,10 5,10'],
  '0': [6, '2.5,0 5,2 5,8 2.5,10 0,8 0,2 2.5,0'],
  '1': [4, '1,2 2.5,0 2.5,10|0.5,10 4,10'],
  '2': [6, '0,2 1,0 4,0 5,2 5,4 0,10 5,10'],
  '3': [6, '0,2 1,0 4,0 5,2 3,5 5,6 5,8 4,10 1,10 0,8'],
  '4': [6, '4,0 0,7 5,7|4,0 4,10'],
  '5': [6, '5,0 0,0 0,5 4,5 5,6 5,8 4,10 0,10'],
  '6': [6, '5,2 4,0 1,0 0,2 0,8 1,10 4,10 5,8 5,6 3,5 1,5'],
  '7': [6, '0,0 5,0 2,10'],
  '8': [6, '1,0 4,0 5,2 4,4.5 1,4.5 0,2 1,0|1,5 4,5 5,6.5 4,9 3,10 1,10 0,8 1,5.5'],
  '9': [6, '5,8 4,10 1,10 0,8 0,2 1,0 4,0 5,2 5,5 4,6 1,6'],
  ' ': [4, ''],
  '.': [3.5, '2,9 3,10'],
  ',': [3.5, '2,9 3,10|2.5,10 2,12'],
  '!': [3.5, '1.75,0 1.75,7|1.75,9 1.75,10'],
  '?': [6, '1,2 2,0 4,0 5,2 4,4 2,5 2,7|2,9 2,10'],
  "'": [3.5, '1.75,0 1.75,4'],
  '"': [5, '1.5,0 1.5,3|3.5,0 3.5,3'],
  '-': [6, '0.5,6.5 4.5,6.5'],
  '_': [6, '0,12 5,12'],
  ':': [3.5, '1.75,4 1.75,5|1.75,9 1.75,10'],
  ';': [3.5, '1.75,4 1.75,5|1.75,9 1.75,10 1,12'],
  '(': [4, '3.5,0 1.5,2 1.5,8 3.5,10'],
  ')': [4, '0.5,0 2.5,2 2.5,8 0.5,10'],
  '/': [6, '1,10 4,0'],
  '&': [6, '4,0 2,0 1,2 2,4 4,4 5,6 4,10 1,10 0,8 3,6'],
  '+': [6, '2.5,4 2.5,10|0,7 5,7'],
  '=': [6, '0,4 5,4|0,7 5,7'],
  '*': [6, '2.5,3 2.5,9|0,4.5 5,7.5|5,4.5 0,7.5'],
  '%': [7.5, '1,0 2,0 2,2 1,2 1,0|4,10 5,10 5,8 4,8 4,10|1,10 6,0'],
  '@': [6.5, '4,2 5,4 5,8 4,10 1,10 0,8 0,4 1,2 3,2 4,4 4,7 3,8 2,8 2,6'],
  '#': [7.5, '2,0 2,10|5,0 5,10|0,3.5 7,3.5|0,6.5 7,6.5'],
  '$': [6, '5,2 4,0 1,0 0,2 0,4 1,5 4,5 5,6 5,8 4,10 1,10 0,8|2.5,-1 2.5,11']
};

interface Glyph {
  advance: number;
  strokes: Point[][];
}

const GLYPH_CACHE: Record<string, Glyph> = {};

function glyphStrokes(ch: string): Glyph | null {
  if (GLYPH_CACHE[ch]) return GLYPH_CACHE[ch];
  const entry = STROKE_FONT[ch];
  if (!entry) return null;
  const strokes: Point[][] = [];
  if (entry[1]) {
    entry[1].split('|').forEach((stroke) => {
      const pts = stroke.trim().split(/\s+/).map((pair) => {
        const xy = pair.split(',');
        return { x: parseFloat(xy[0]), y: parseFloat(xy[1]) };
      }).filter((p) => isFinite(p.x) && isFinite(p.y));
      if (pts.length >= 2) strokes.push(pts);
    });
  }
  const glyph: Glyph = { advance: entry[0], strokes };
  GLYPH_CACHE[ch] = glyph;
  return glyph;
}

function glyphAdvance(ch: string): number {
  const g = glyphStrokes(ch);
  return g ? g.advance : 6; // unknown chars still take a space of room
}

/**
 * Convert text runs to subpaths in raw SVG units (y down, baseline at y).
 * runs: [{ text, x?, y?, fontSize? }] — x/y/fontSize on a run override
 *   the defaults (used for <tspan x="..">); runs without x/y continue
 *   from where the previous run ended.
 * defaults: { x, y, fontSize (default 16), anchor ('start'|'middle'|'end'),
 *   letterSpacing (default 0) }.
 * Returns { polylines: [{points, closed:false}], skipped: [chars] }.
 * A run's width is measured first, so text-anchor applies per run.
 */
export function textToSubpaths(runs: TextRun[], defaults?: TextDefaults): { polylines: Polyline[]; skipped: string[] } {
  const d = defaults || {};
  let baseX = (d.x !== undefined) ? d.x : 0;
  const baseY = (d.y !== undefined) ? d.y : 0;
  const baseSize = d.fontSize || 16;
  const anchor = d.anchor || 'start';
  const letterSpacing = d.letterSpacing || 0;
  const polylines: Polyline[] = [];
  const skipped: string[] = [];
  let cursorX = baseX, cursorY = baseY;

  (runs || []).forEach((run, runIdx) => {
    const text = run.text || '';
    if (!text) return;
    const fontSize = run.fontSize || baseSize;
    const scale = fontSize / 10; // font-size = cap height in SVG units
    const chars = text.split('');
    let width = 0;
    chars.forEach((ch, i) => {
      width += glyphAdvance(ch) * scale;
      if (i < chars.length - 1) width += letterSpacing;
    });
    const hasOwnX = run.x !== undefined && run.x !== null;
    if (hasOwnX) cursorX = run.x as number;
    if (run.y !== undefined && run.y !== null) cursorY = run.y;
    // Anchor applies to the first run, and to any run positioned by x.
    if (runIdx === 0 || hasOwnX) {
      if (anchor === 'middle') cursorX -= width / 2;
      else if (anchor === 'end') cursorX -= width;
    }
    chars.forEach((ch, i) => {
      const g = glyphStrokes(ch);
      if (!g) { skipped.push(ch); }
      else {
        g.strokes.forEach((stroke) => {
          polylines.push({
            points: dedupe(stroke.map((p) => {
              return { x: cursorX + p.x * scale, y: cursorY + (p.y - 10) * scale };
            })),
            closed: false
          });
        });
      }
      cursorX += glyphAdvance(ch) * scale;
      if (i < chars.length - 1) cursorX += letterSpacing;
    });
  });

  return {
    polylines: polylines.filter((s) => s.points.length >= 2),
    skipped
  };
}

function decodeEntities(s: string | undefined): string {
  return (s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

// ------------------------------------------------------- SVG document parsing

function parseAttrs(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([\w:-]+)\s*=\s*"([^"]*)"|([\w:-]+)\s*=\s*'([^']*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1] || m[3]] = m[2] !== undefined ? m[2] : m[4];
  }
  return attrs;
}

function parseSvgFallback(svgText: string, tol: number): ParsedSvg {
  // No DOM available (Bun tests / Node): flat regex extraction, element transforms only.
  const polylines: Polyline[] = [];
  const svgTag = svgText.match(/<svg\b([^>]*)>/i);
  const svgAttrs = svgTag ? parseAttrs(svgTag[1]) : {};
  let vb: ViewBox | null = null;
  if (svgAttrs.viewBox) {
    const v = svgAttrs.viewBox.trim().split(/[\s,]+/).map(Number);
    if (v.length === 4) vb = { x: v[0], y: v[1], width: v[2], height: v[3] };
  }
  const width = numAttr(svgAttrs, 'width', vb ? vb.width : 0);
  const height = numAttr(svgAttrs, 'height', vb ? vb.height : 0);
  const re = /<(path|line|polyline|polygon|rect|circle|ellipse)\b([^>]*?)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(svgText)) !== null) {
    const attrs = parseAttrs(m[2]);
    const mat = parseTransform(attrs.transform);
    const subs = shapeToSubpaths(m[1].toLowerCase(), attrs, tol);
    subs.forEach((s) => {
      polylines.push({
        points: dedupe(s.points.map((p) => applyMatrix(mat, p))),
        closed: s.closed
      });
    });
  }
  // <text>: runs are the element's own text plus any <tspan> children.
  const textSkipped: string[] = [];
  const tre = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  let tm: RegExpExecArray | null;
  while ((tm = tre.exec(svgText)) !== null) {
    const tAttrs = parseAttrs(tm[1]);
    const matT = parseTransform(tAttrs.transform);
    const runs = textRunsFromInner(tm[2], tAttrs);
    const res = textToSubpaths(runs, {
      x: numAttr(tAttrs, 'x', 0), y: numAttr(tAttrs, 'y', 0),
      fontSize: numAttr(tAttrs, 'font-size', 16),
      anchor: (tAttrs['text-anchor'] as TextDefaults['anchor']) || 'start',
      letterSpacing: numAttr(tAttrs, 'letter-spacing', 0)
    });
    res.skipped.forEach((c) => { if (textSkipped.indexOf(c) < 0) textSkipped.push(c); });
    res.polylines.forEach((s) => {
      polylines.push({
        points: dedupe(s.points.map((p) => applyMatrix(matT, p))),
        closed: false
      });
    });
  }
  return { polylines, width, height, viewBox: vb, textSkipped };
}

// Split a <text> element's inner markup into runs: plain text between
// tags, plus each <tspan> (which may carry its own x/y/font-size).
function textRunsFromInner(inner: string, _parentAttrs: Record<string, string>): TextRun[] {
  const runs: TextRun[] = [];
  const re = /<tspan\b([^>]*)>([\s\S]*?)<\/tspan>|([^<]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner)) !== null) {
    if (m[3] !== undefined) {
      const plain = decodeEntities(m[3]).replace(/<[^>]*>/g, '');
      if (plain) runs.push({ text: plain });
    } else {
      const a = parseAttrs(m[1]);
      const text = decodeEntities(m[2]).replace(/<[^>]*>/g, '');
      if (text) runs.push({
        text,
        x: (a.x !== undefined) ? parseFloat(a.x) : undefined,
        y: (a.y !== undefined) ? parseFloat(a.y) : undefined,
        fontSize: (a['font-size'] !== undefined) ? parseFloat(a['font-size']) : undefined
      });
    }
  }
  return runs;
}

function parseSvgDom(svgText: string, tol: number): ParsedSvg {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const svgEl = doc.documentElement;
  let vb: ViewBox | null = null;
  if (svgEl.getAttribute('viewBox')) {
    const v = svgEl.getAttribute('viewBox')!.trim().split(/[\s,]+/).map(Number);
    if (v.length === 4) vb = { x: v[0], y: v[1], width: v[2], height: v[3] };
  }
  const width = parseFloat(svgEl.getAttribute('width') || '') || (vb ? vb.width : 0);
  const height = parseFloat(svgEl.getAttribute('height') || '') || (vb ? vb.height : 0);
  const polylines: Polyline[] = [];
  const textSkipped: string[] = [];
  const SHAPES: Record<string, number> = { path: 1, line: 1, polyline: 1, polygon: 1, rect: 1, circle: 1, ellipse: 1 };

  function walk(node: Node, mat: Matrix): void {
    const children = node.childNodes;
    for (let i = 0; i < children.length; i++) {
      const el = children[i];
      if (el.nodeType !== 1) continue; // element nodes only
      const element = el as Element;
      const tag = (element.tagName || '').toLowerCase();
      const m2 = multiply(mat, parseTransform(element.getAttribute('transform')));
      if (tag === 'g' || tag === 'svg' || tag === 'defs') { walk(el, m2); continue; }
      if (tag === 'text') {
        const runs: TextRun[] = [];
        const kids = el.childNodes;
        for (let k = 0; k < kids.length; k++) {
          const kid = kids[k];
          if (kid.nodeType === 3) {
            if (kid.nodeValue) runs.push({ text: kid.nodeValue });
          } else if (kid.nodeType === 1 && (kid as Element).tagName.toLowerCase() === 'tspan') {
            const span = kid as Element;
            const tx = span.getAttribute('x'), ty = span.getAttribute('y'),
              tfs = span.getAttribute('font-size');
            runs.push({
              text: span.textContent || '',
              x: (tx !== null) ? parseFloat(tx) : undefined,
              y: (ty !== null) ? parseFloat(ty) : undefined,
              fontSize: (tfs !== null) ? parseFloat(tfs) : undefined
            });
          }
        }
        const res = textToSubpaths(runs, {
          x: parseFloat(element.getAttribute('x') || '') || 0,
          y: parseFloat(element.getAttribute('y') || '') || 0,
          fontSize: parseFloat(element.getAttribute('font-size') || '') || 16,
          anchor: (element.getAttribute('text-anchor') as TextDefaults['anchor']) || 'start',
          letterSpacing: parseFloat(element.getAttribute('letter-spacing') || '') || 0
        });
        res.skipped.forEach((c) => { if (textSkipped.indexOf(c) < 0) textSkipped.push(c); });
        res.polylines.forEach((s) => {
          polylines.push({
            points: dedupe(s.points.map((p) => applyMatrix(m2, p))),
            closed: false
          });
        });
        continue;
      }
      if (!SHAPES[tag]) continue;
      const attrs: Record<string, string> = {};
      for (let j = 0; j < element.attributes.length; j++) {
        attrs[element.attributes[j].name] = element.attributes[j].value;
      }
      const subs = shapeToSubpaths(tag, attrs, tol);
      subs.forEach((s) => {
        polylines.push({
          points: dedupe(s.points.map((p) => applyMatrix(m2, p))),
          closed: s.closed
        });
      });
    }
  }
  walk(svgEl, parseTransform(svgEl.getAttribute('transform')));
  return { polylines, width, height, viewBox: vb, textSkipped };
}

/**
 * Parse an SVG document string.
 * Returns { polylines: [{points, closed}], width, height, viewBox }.
 * Coordinates are in raw SVG units; scaling to mm happens in toMachineCoords.
 */
export function parseSvg(svgText: string, tolerance?: number): ParsedSvg {
  const tol = tolerance || 0.5;
  if (typeof DOMParser !== 'undefined') {
    try { return parseSvgDom(svgText, tol); } catch { /* fall through */ }
  }
  return parseSvgFallback(svgText, tol);
}

// ------------------------------------------------------- scaling to machine mm

/**
 * Map parsed SVG polylines into machine coordinates (mm).
 * opts: { workWidth, workHeight, scaleToFit, scale (manual, if not fit),
 *         offsetX, offsetY, flipY }
 */
export function toMachineCoords(parsed: ParsedSvg, opts?: MachineOpts): MachineCoords {
  const o = opts || {};
  const workW = o.workWidth || 200, workH = o.workHeight || 200;
  const svgW = parsed.viewBox ? parsed.viewBox.width : (parsed.width || 0);
  const svgH = parsed.viewBox ? parsed.viewBox.height : (parsed.height || 0);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  parsed.polylines.forEach((pl) => {
    pl.points.forEach((p) => {
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    });
  });
  if (!isFinite(minX)) return { polylines: [], bounds: null, scale: 1 };
  const vbX = parsed.viewBox ? parsed.viewBox.x : minX;
  const vbY = parsed.viewBox ? parsed.viewBox.y : minY;
  let scale: number;
  if (o.scaleToFit !== false) {
    const s = Math.min(workW / (svgW || (maxX - minX) || 1), workH / (svgH || (maxY - minY) || 1));
    scale = isFinite(s) && s > 0 ? s : 1;
  } else {
    scale = o.scale || 1;
  }
  const ox = (o.offsetX || 0), oy = (o.offsetY || 0);
  const flipY = o.flipY !== false;
  const out = parsed.polylines.map((pl) => {
    return {
      closed: pl.closed,
      points: dedupe(pl.points.map((p) => {
        const x = (p.x - vbX) * scale + ox;
        const y = flipY
          ? (svgH - (p.y - vbY)) * scale + oy
          : (p.y - vbY) * scale + oy;
        return { x, y };
      }))
    };
  }).filter((pl) => pl.points.length >= 2);
  return {
    polylines: out,
    scale,
    bounds: { minX, minY, maxX, maxY, svgWidth: svgW, svgHeight: svgH }
  };
}

// ------------------------------------------------------- path ordering
//
// Pen-up travel is wasted time: the pen lifts, moves, and lowers again
// without drawing anything. Before generating G-code, reorder the paths
// so each next path starts as close as possible to where the pen ended:
//   - Greedy nearest neighbour: from the pen's current position, pick
//     the remaining path whose nearer end is closest.
//   - Open paths may be flipped: if the far end is nearer, draw the
//     path backwards instead. Two parallel lines are the classic case —
//     draw the first left-to-right, then step across to the near end of
//     the second line and draw it right-to-left, instead of travelling
//     all the way back to its start.
//   - Closed loops may start at any vertex: rotate the loop so its
//     nearest vertex becomes the start (the pen ends where it started).
// This is a greedy heuristic, not an exact travelling-salesman solve —
// exact is exponential and unnecessary here; greedy is fast and close.
// It never changes what gets drawn, only the order and direction.
// Input polylines are not mutated; a new ordered array is returned.

export function optimizePaths(polylines: Polyline[], startPos?: Point): Polyline[] {
  const start = startPos || { x: 0, y: 0 };
  const remaining: { points: Point[]; closed: boolean }[] = [];
  polylines.forEach((pl) => {
    if (!pl.points || pl.points.length < 2) return;
    let pts = pl.points.slice();
    if (pl.closed) {
      // Strip the duplicated closing point (last == first) so the ring
      // can be rotated; it is re-added at the end after rotation.
      const n = pts.length;
      if (n >= 2 && dist(pts[n - 1], pts[0]) < 1e-9) pts = pts.slice(0, n - 1);
      if (pts.length < 2) return;
    }
    remaining.push({ points: pts, closed: !!pl.closed });
  });
  const ordered: Polyline[] = [];
  let cur: Point = { x: start.x, y: start.y };
  while (remaining.length > 0) {
    let bestIdx = -1, bestCost = Infinity, bestPoints: Point[] | null = null, bestClosed = false;
    for (let i = 0; i < remaining.length; i++) {
      const pl = remaining[i];
      const pts = pl.points;
      if (pl.closed) {
        // Nearest vertex of the ring becomes the start; pen ends there too.
        let k = 0;
        for (let j = 1; j < pts.length; j++) {
          if (dist(cur, pts[j]) < dist(cur, pts[k])) k = j;
        }
        const cost = dist(cur, pts[k]);
        if (cost < bestCost) {
          bestIdx = i; bestCost = cost; bestClosed = true;
          const rotated = pts.slice(k).concat(pts.slice(0, k));
          rotated.push({ x: rotated[0].x, y: rotated[0].y });
          bestPoints = rotated;
        }
      } else {
        const fwdCost = dist(cur, pts[0]);
        const revCost = dist(cur, pts[pts.length - 1]);
        const cost2 = Math.min(fwdCost, revCost);
        if (cost2 < bestCost) {
          bestIdx = i; bestCost = cost2; bestClosed = false;
          bestPoints = (revCost < fwdCost) ? pts.slice().reverse() : pts.slice();
        }
      }
    }
    if (!bestPoints) break; // defensive; remaining entries always have >= 2 points
    ordered.push({ points: bestPoints, closed: bestClosed });
    cur = bestPoints[bestPoints.length - 1];
    remaining.splice(bestIdx, 1);
  }
  return ordered;
}

// Total pen-up travel (mm) for drawing polylines in the given order,
// starting at startPos and returning home at the end.
export function travelLengthOf(polylines: Polyline[], startPos?: Point): number {
  const start = startPos || { x: 0, y: 0 };
  let total = 0;
  let cur: Point = { x: start.x, y: start.y };
  polylines.forEach((pl) => {
    if (!pl.points || pl.points.length < 2) return;
    total += dist(cur, pl.points[0]);
    cur = pl.points[pl.points.length - 1];
  });
  total += dist(cur, start);
  return total;
}

// ------------------------------------------------------- G-code generation

// Fabric / T-shirt mode.
export const FABRIC_DEFAULT_DRAW_FEED = 600; // mm/min — slower so markers don't drag or bleed

/**
 * Place a design (machine mm bounds) on a T-shirt chest.
 * design: { minX, minY, maxX, maxY } in mm (machine coords, Y up).
 * shirt:  { width, height } in mm.
 * opts:   { maxPrintWidth, maxPrintHeight, topOffset } in mm —
 *         the chest print area, topOffset below the collar.
 * The design is scaled down (never up) to fit the print area, centred
 * horizontally on the shirt, with its top edge topOffset below the collar.
 * Returns { scale, offsetX, offsetY, width, height, chest, printArea }.
 * Apply with: px = p.x * scale + offsetX, py = p.y * scale + offsetY.
 */
export function shirtPlacement(design: DesignBounds, shirt: ShirtOpts | null, opts?: PlacementOpts): Placement {
  const o = opts || {};
  const maxW = o.maxPrintWidth || 280, maxH = o.maxPrintHeight || 350;
  const topOffset = (o.topOffset !== undefined) ? o.topOffset : 70;
  const shirtW = (shirt && shirt.width) || 500;
  const shirtH = (shirt && shirt.height) || 700;
  const w = design.maxX - design.minX, h = design.maxY - design.minY;
  let scale = 1;
  if (w > 0 && h > 0) {
    scale = Math.min(maxW / w, maxH / h, 1);
  }
  const placedW = w * scale, placedH = h * scale;
  const x = (shirtW - placedW) / 2;
  const y = shirtH - topOffset - placedH;
  return {
    scale,
    offsetX: x - design.minX * scale,
    offsetY: y - design.minY * scale,
    width: placedW,
    height: placedH,
    chest: { x, y, width: placedW, height: placedH },
    printArea: {
      x: (shirtW - maxW) / 2,
      y: shirtH - topOffset - maxH,
      width: maxW,
      height: maxH
    }
  };
}

export interface PlacementOpts {
  maxPrintWidth?: number;
  maxPrintHeight?: number;
  topOffset?: number;
}

/**
 * settings: {
 *   travelFeed, drawFeed, penUpZ, penDownZ,
 *   penMode: 'z' | 'servo', servoUp, servoDown,
 *   startX, startY (home return position, default 0,0)
 *   fabric: { enabled, marker, drawFeed } — when enabled, the fabric
 *           draw feed (default 600 mm/min) replaces drawFeed and a
 *           header comment marks the file as a fabric plot.
 *   optimizeTravel (default true) — reorder/flip paths with
 *           optimizePaths so pen-up travel is minimised.
 * }
 * Returns { gcode, stats: {...}, polylines } — polylines is the order
 * actually plotted (optimised unless optimizeTravel is false), so the
 * preview can draw the same order as the G-code.
 */
export function generateGcode(polylines: Polyline[], settings?: GcodeSettings): GcodeResult {
  const s = settings || {};
  let travelFeed = s.travelFeed || 3000;
  let drawFeed = s.drawFeed || 1000;
  const fabric = s.fabric || {};
  const fabricMode = !!fabric.enabled;
  if (fabricMode) drawFeed = fabric.drawFeed || FABRIC_DEFAULT_DRAW_FEED;
  const penUpZ = (s.penUpZ !== undefined) ? s.penUpZ : 5;
  const penDownZ = (s.penDownZ !== undefined) ? s.penDownZ : 0;
  const penMode = s.penMode || 'z';
  const servoUp = (s.servoUp !== undefined) ? s.servoUp : 0;
  const servoDown = (s.servoDown !== undefined) ? s.servoDown : 90;
  const homeX = (s.startX !== undefined) ? s.startX : 0;
  const homeY = (s.startY !== undefined) ? s.startY : 0;

  // Optimise path order (on by default) to cut pen-up travel. The
  // drawing itself is unchanged — only the order and direction of paths.
  const optimize = s.optimizeTravel !== false;
  const home: Point = { x: homeX, y: homeY };
  const ordered = optimize ? optimizePaths(polylines, home)
    : polylines.filter((pl) => pl.points && pl.points.length >= 2);
  let travelSaved = 0;
  if (optimize) {
    travelSaved = Math.max(0, travelLengthOf(polylines, home) - travelLengthOf(ordered, home));
  }

  const lines: string[] = [];
  let drawLength = 0, travelLength = 0, lifts = 0;
  let cur: Point = { x: homeX, y: homeY };

  const penUp = (): void => {
    if (penMode === 'servo') lines.push('M5 ; pen up (servo ' + servoUp + ')');
    else lines.push('G0 Z' + fmt(penUpZ) + ' ; pen up');
    lifts++;
  };
  const penDown = (): void => {
    if (penMode === 'servo') lines.push('M3 S' + servoDown + ' ; pen down (servo)');
    else lines.push('G1 Z' + fmt(penDownZ) + ' F' + drawFeed + ' ; pen down');
  };

  lines.push('; Generated by SVG to G-code Plotter (svg-to-gcode-plotter)');
  lines.push('; GRBL-compatible. Units: mm, absolute positioning.');
  lines.push('; Paths: ' + ordered.length);
  if (optimize) {
    lines.push('; Path order optimised to reduce pen-up travel'
      + (travelSaved > 0 ? ' (saved ~' + (travelSaved / 1000).toFixed(2) + ' m)' : ''));
  }
  if (fabricMode) {
    lines.push('; Fabric mode: T-shirt plot');
    lines.push('; Marker: ' + (fabric.marker || 'fabric marker'));
    lines.push('; Draw feed ' + drawFeed + ' mm/min (slower for fabric)');
  }
  lines.push('G21 ; mm');
  lines.push('G90 ; absolute positioning');
  penUp();
  // lift counter: the initial pen-up is not a lift between paths
  lifts = 0;

  ordered.forEach((pl) => {
    if (pl.points.length < 2) return;
    const start = pl.points[0];
    const d = dist(cur, start);
    travelLength += d;
    lines.push('G0 X' + fmt(start.x) + ' Y' + fmt(start.y) + ' F' + travelFeed + ' ; travel');
    cur = start;
    penDown();
    for (let i = 1; i < pl.points.length; i++) {
      const p = pl.points[i];
      drawLength += dist(cur, p);
      lines.push('G1 X' + fmt(p.x) + ' Y' + fmt(p.y) + ' F' + drawFeed);
      cur = p;
    }
    penUp();
  });

  // Return home with pen up, then end.
  const dh = dist(cur, { x: homeX, y: homeY });
  travelLength += dh;
  lines.push('G0 X' + fmt(homeX) + ' Y' + fmt(homeY) + ' F' + travelFeed + ' ; return home');
  lines.push('M2 ; end of program');

  const estSeconds = (drawLength / drawFeed + travelLength / travelFeed) * 60
    + lifts * 0.5; // rough allowance for pen up/down moves
  return {
    gcode: lines.join('\n') + '\n',
    stats: {
      lines: lines.length,
      paths: ordered.length,
      drawLength,
      travelLength,
      travelSaved,
      penLifts: lifts,
      estSeconds
    },
    polylines: ordered
  };
}
