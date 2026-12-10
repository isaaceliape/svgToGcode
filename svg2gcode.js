/**
 * svg2gcode.js — SVG parsing + GRBL G-code generation for a pen plotter.
 *
 * Plain script, no dependencies, no build step. Works in the browser
 * (window.Svg2Gcode) and in Node (module.exports) so the same code can be
 * unit-tested.
 *
 * Supported SVG: <path> (M L H V C S Q T A Z, absolute + relative),
 * <line>, <polyline>, <polygon>, <rect>, <circle>, <ellipse>, and
 * <text> (see the stroke-font section below).
 * Basic transforms (translate / scale / rotate / matrix) on elements and
 * groups are applied. Fills are ignored — only outlines are plotted.
 */

(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.Svg2Gcode = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- helpers

  function dist(p, q) {
    var dx = p.x - q.x, dy = p.y - q.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function fmt(n) {
    // 3 decimals, trailing zeros trimmed ("12.500" -> "12.5", "5.000" -> "5")
    var s = n.toFixed(3);
    return s.replace(/\.?0+$/, '') || '0';
  }

  function dedupe(points) {
    var out = [];
    for (var i = 0; i < points.length; i++) {
      var p = points[i];
      if (out.length === 0 || dist(out[out.length - 1], p) > 1e-9) out.push(p);
    }
    return out;
  }

  // ------------------------------------------------------- 2D matrix [a b c d e f]
  // SVG matrix: x' = a*x + c*y + e ; y' = b*x + d*y + f
  var IDENTITY = [1, 0, 0, 1, 0, 0];

  function multiply(m1, m2) {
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

  function applyMatrix(m, p) {
    return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
  }

  function parseTransform(str) {
    if (!str) return IDENTITY.slice();
    var m = IDENTITY.slice();
    var re = /(\w+)\s*\(([^)]*)\)/g, match;
    while ((match = re.exec(str)) !== null) {
      var name = match[1];
      var args = match[2].trim().split(/[\s,]+/).filter(Boolean).map(Number);
      var t = null;
      if (name === 'translate') {
        t = [1, 0, 0, 1, args[0] || 0, args.length > 1 ? args[1] : 0];
      } else if (name === 'scale') {
        t = [args[0] || 1, 0, 0, args.length > 1 ? args[1] : (args[0] || 1), 0, 0];
      } else if (name === 'rotate') {
        var a = (args[0] || 0) * Math.PI / 180;
        var cos = Math.cos(a), sin = Math.sin(a);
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

  function flattenCubic(p0, p1, p2, p3, tol, out) {
    // Recursive subdivision; stop when control points are close to the chord.
    var dx = p3.x - p0.x, dy = p3.y - p0.y;
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    var d1 = Math.abs((p1.x - p0.x) * dy - (p1.y - p0.y) * dx) / len;
    var d2 = Math.abs((p2.x - p0.x) * dy - (p2.y - p0.y) * dx) / len;
    if (Math.max(d1, d2) <= tol) {
      out.push({ x: p3.x, y: p3.y });
      return;
    }
    var m = function (a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
    var p01 = m(p0, p1), p12 = m(p1, p2), p23 = m(p2, p3);
    var p012 = m(p01, p12), p123 = m(p12, p23), p0123 = m(p012, p123);
    flattenCubic(p0, p01, p012, p0123, tol, out);
    flattenCubic(p0123, p123, p23, p3, tol, out);
  }

  function flattenQuadratic(p0, p1, p2, tol, out) {
    var dx = p2.x - p0.x, dy = p2.y - p0.y;
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    var d = Math.abs((p1.x - p0.x) * dy - (p1.y - p0.y) * dx) / len;
    if (d <= tol) {
      out.push({ x: p2.x, y: p2.y });
      return;
    }
    var m = function (a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
    var p01 = m(p0, p1), p12 = m(p1, p2), p012 = m(p01, p12);
    flattenQuadratic(p0, p01, p012, tol, out);
    flattenQuadratic(p012, p12, p2, tol, out);
  }

  function flattenArc(p0, rx, ry, xAxisRotation, largeArc, sweep, p1, tol, out) {
    // Endpoint -> centre parameterisation (SVG spec F.6.5), then sample.
    var phi = xAxisRotation * Math.PI / 180;
    var cosPhi = Math.cos(phi), sinPhi = Math.sin(phi);
    var dx2 = (p0.x - p1.x) / 2, dy2 = (p0.y - p1.y) / 2;
    var x1p = cosPhi * dx2 + sinPhi * dy2;
    var y1p = -sinPhi * dx2 + cosPhi * dy2;
    rx = Math.abs(rx); ry = Math.abs(ry);
    if (rx === 0 || ry === 0) { out.push({ x: p1.x, y: p1.y }); return; }
    var lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lam > 1) { var s = Math.sqrt(lam); rx *= s; ry *= s; }
    var num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
    var den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
    var sq = Math.sqrt(Math.max(0, num / den));
    if (largeArc === sweep) sq = -sq;
    var cxp = sq * rx * y1p / ry;
    var cyp = -sq * ry * x1p / rx;
    var cx = cosPhi * cxp - sinPhi * cyp + (p0.x + p1.x) / 2;
    var cy = sinPhi * cxp + cosPhi * cyp + (p0.y + p1.y) / 2;
    var angle = function (ux, uy, vx, vy) {
      var dot = ux * vx + uy * vy;
      var l = Math.sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy));
      var a = Math.acos(Math.max(-1, Math.min(1, dot / l)));
      if (ux * vy - uy * vx < 0) a = -a;
      return a;
    };
    var ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry;
    var vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry;
    var theta1 = angle(1, 0, ux, uy);
    var dTheta = angle(ux, uy, vx, vy);
    if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
    if (sweep && dTheta < 0) dTheta += 2 * Math.PI;
    // Step so no segment is longer than ~tolerance in angle terms.
    var arcLen = Math.abs(dTheta) * Math.max(rx, ry);
    var steps = Math.max(2, Math.ceil(arcLen / Math.max(tol * 4, 0.5)));
    for (var i = 1; i <= steps; i++) {
      var th = theta1 + dTheta * i / steps;
      var ct = Math.cos(th), st = Math.sin(th);
      out.push({
        x: cx + rx * ct * cosPhi - ry * st * sinPhi,
        y: cy + rx * ct * sinPhi + ry * st * cosPhi
      });
    }
  }

  // ------------------------------------------------------- path data parsing

  var ARG_COUNTS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

  /**
   * Parse an SVG path `d` string into subpaths.
   * Returns [{ points: [{x,y}...], closed: bool }] in raw SVG units.
   */
  function parsePathData(d, tolerance) {
    var tol = tolerance || 0.5;
    var tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|-?\d*\.?\d+(?:[eE][+-]?\d+)?/g) || [];
    var subpaths = [];
    var cur = null;          // current subpath points array
    var closed = false;
    var cx = 0, cy = 0;      // current point
    var sx = 0, sy = 0;      // subpath start
    var prevCmd = '';
    var prevCubic = null;    // last cubic control point (for S)
    var prevQuad = null;     // last quadratic control point (for T)
    var i = 0;

    function startSubpath(x, y) {
      if (cur && cur.length > 0) subpaths.push({ points: dedupe(cur), closed: closed });
      cur = [{ x: x, y: y }];
      closed = false;
      sx = x; sy = y;
    }
    function lineTo(x, y) {
      if (!cur) startSubpath(x, y); else cur.push({ x: x, y: y });
    }

    while (i < tokens.length) {
      var tok = tokens[i];
      var cmd;
      if (/[A-Za-z]/.test(tok)) { cmd = tok; i++; }
      else if (prevCmd) { cmd = prevCmd; } // implicit repeat of previous command
      else { i++; continue; }
      var upper = cmd.toUpperCase();
      var rel = cmd !== upper;
      var need = ARG_COUNTS[upper];
      if (need === undefined) { prevCmd = ''; continue; }

      if (upper === 'Z') {
        if (cur && cur.length > 0) { closed = true; cur.push({ x: sx, y: sy }); }
        cx = sx; cy = sy;
        prevCubic = null; prevQuad = null;
        prevCmd = '';
        continue;
      }

      // M followed by extra coordinate pairs = implicit L
      var first = true;
      while (i + need <= tokens.length && !/[A-Za-z]/.test(tokens[i])) {
        var a = tokens.slice(i, i + need).map(Number);
        i += need;
        var isMove = upper === 'M' && first;
        var effCmd = isMove ? 'M' : (upper === 'M' ? 'L' : upper);

        if (effCmd === 'M') {
          var mx = rel ? cx + a[0] : a[0];
          var my = rel ? cy + a[1] : a[1];
          startSubpath(mx, my);
          cx = mx; cy = my;
        } else if (effCmd === 'L') {
          var lx = rel ? cx + a[0] : a[0];
          var ly = rel ? cy + a[1] : a[1];
          lineTo(lx, ly);
          cx = lx; cy = ly;
        } else if (effCmd === 'H') {
          var hx = rel ? cx + a[0] : a[0];
          lineTo(hx, cy); cx = hx;
        } else if (effCmd === 'V') {
          var vy = rel ? cy + a[0] : a[0];
          lineTo(cx, vy); cy = vy;
        } else if (effCmd === 'C') {
          var p0 = { x: cx, y: cy };
          var c1 = { x: rel ? cx + a[0] : a[0], y: rel ? cy + a[1] : a[1] };
          var c2 = { x: rel ? cx + a[2] : a[2], y: rel ? cy + a[3] : a[3] };
          var p3 = { x: rel ? cx + a[4] : a[4], y: rel ? cy + a[5] : a[5] };
          if (!cur) startSubpath(p0.x, p0.y);
          flattenCubic(p0, c1, c2, p3, tol, cur);
          prevCubic = c2; prevQuad = null;
          cx = p3.x; cy = p3.y;
        } else if (effCmd === 'S') {
          var p0s = { x: cx, y: cy };
          var c1s = prevCubic
            ? { x: 2 * cx - prevCubic.x, y: 2 * cy - prevCubic.y }
            : { x: cx, y: cy };
          var c2s = { x: rel ? cx + a[0] : a[0], y: rel ? cy + a[1] : a[1] };
          var p3s = { x: rel ? cx + a[2] : a[2], y: rel ? cy + a[3] : a[3] };
          if (!cur) startSubpath(p0s.x, p0s.y);
          flattenCubic(p0s, c1s, c2s, p3s, tol, cur);
          prevCubic = c2s; prevQuad = null;
          cx = p3s.x; cy = p3s.y;
        } else if (effCmd === 'Q') {
          var p0q = { x: cx, y: cy };
          var cq = { x: rel ? cx + a[0] : a[0], y: rel ? cy + a[1] : a[1] };
          var p2q = { x: rel ? cx + a[2] : a[2], y: rel ? cy + a[3] : a[3] };
          if (!cur) startSubpath(p0q.x, p0q.y);
          flattenQuadratic(p0q, cq, p2q, tol, cur);
          prevQuad = cq; prevCubic = null;
          cx = p2q.x; cy = p2q.y;
        } else if (effCmd === 'T') {
          var p0t = { x: cx, y: cy };
          var cqt = prevQuad
            ? { x: 2 * cx - prevQuad.x, y: 2 * cy - prevQuad.y }
            : { x: cx, y: cy };
          var p2t = { x: rel ? cx + a[0] : a[0], y: rel ? cy + a[1] : a[1] };
          if (!cur) startSubpath(p0t.x, p0t.y);
          flattenQuadratic(p0t, cqt, p2t, tol, cur);
          prevQuad = cqt; prevCubic = null;
          cx = p2t.x; cy = p2t.y;
        } else if (effCmd === 'A') {
          var p0a = { x: cx, y: cy };
          var p1a = { x: rel ? cx + a[5] : a[5], y: rel ? cy + a[6] : a[6] };
          if (!cur) startSubpath(p0a.x, p0a.y);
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
    if (cur && cur.length > 0) subpaths.push({ points: dedupe(cur), closed: closed });
    return subpaths.filter(function (s) { return s.points.length >= 2; });
  }

  // ------------------------------------------------------- shapes -> polylines

  function ellipsePoints(cx, cy, rx, ry, tol) {
    var pts = [];
    var circ = 2 * Math.PI * Math.max(rx, ry);
    var n = Math.max(12, Math.ceil(circ / Math.max(tol * 4, 0.5)));
    for (var i = 0; i <= n; i++) {
      var t = 2 * Math.PI * i / n;
      pts.push({ x: cx + rx * Math.cos(t), y: cy + ry * Math.sin(t) });
    }
    return pts;
  }

  function num(attrs, name, def) {
    var v = parseFloat(attrs[name]);
    return isNaN(v) ? def : v;
  }

  function pointsFromAttrs(str) {
    var nums = (str || '').trim().split(/[\s,]+/).filter(Boolean).map(Number);
    var pts = [];
    for (var i = 0; i + 1 < nums.length; i += 2) pts.push({ x: nums[i], y: nums[i + 1] });
    return pts;
  }

  /** Convert one shape element (tag + attributes) into subpaths. */
  function shapeToSubpaths(tag, attrs, tol) {
    var subs = [];
    if (tag === 'path') {
      return parsePathData(attrs.d || '', tol);
    }
    if (tag === 'line') {
      subs.push({ points: [
        { x: num(attrs, 'x1', 0), y: num(attrs, 'y1', 0) },
        { x: num(attrs, 'x2', 0), y: num(attrs, 'y2', 0) }
      ], closed: false });
    } else if (tag === 'polyline') {
      subs.push({ points: pointsFromAttrs(attrs.points), closed: false });
    } else if (tag === 'polygon') {
      var pp = pointsFromAttrs(attrs.points);
      if (pp.length) { pp.push({ x: pp[0].x, y: pp[0].y }); subs.push({ points: pp, closed: true }); }
    } else if (tag === 'rect') {
      var x = num(attrs, 'x', 0), y = num(attrs, 'y', 0);
      var w = num(attrs, 'width', 0), h = num(attrs, 'height', 0);
      if (w > 0 && h > 0) {
        subs.push({ points: [
          { x: x, y: y }, { x: x + w, y: y }, { x: x + w, y: y + h },
          { x: x, y: y + h }, { x: x, y: y }
        ], closed: true });
      }
    } else if (tag === 'circle') {
      subs.push({ points: ellipsePoints(num(attrs, 'cx', 0), num(attrs, 'cy', 0),
        num(attrs, 'r', 0), num(attrs, 'r', 0), tol), closed: true });
    } else if (tag === 'ellipse') {
      subs.push({ points: ellipsePoints(num(attrs, 'cx', 0), num(attrs, 'cy', 0),
        num(attrs, 'rx', 0), num(attrs, 'ry', 0), tol), closed: true });
    }
    return subs.filter(function (s) { return s.points.length >= 2; });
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

  var STROKE_FONT = {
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

  var GLYPH_CACHE = {};

  function glyphStrokes(ch) {
    if (GLYPH_CACHE[ch]) return GLYPH_CACHE[ch];
    var entry = STROKE_FONT[ch];
    if (!entry) return null;
    var strokes = [];
    if (entry[1]) {
      entry[1].split('|').forEach(function (stroke) {
        var pts = stroke.trim().split(/\s+/).map(function (pair) {
          var xy = pair.split(',');
          return { x: parseFloat(xy[0]), y: parseFloat(xy[1]) };
        }).filter(function (p) { return isFinite(p.x) && isFinite(p.y); });
        if (pts.length >= 2) strokes.push(pts);
      });
    }
    var glyph = { advance: entry[0], strokes: strokes };
    GLYPH_CACHE[ch] = glyph;
    return glyph;
  }

  function glyphAdvance(ch) {
    var g = glyphStrokes(ch);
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
  function textToSubpaths(runs, defaults) {
    var d = defaults || {};
    var baseX = (d.x !== undefined) ? d.x : 0;
    var baseY = (d.y !== undefined) ? d.y : 0;
    var baseSize = d.fontSize || 16;
    var anchor = d.anchor || 'start';
    var letterSpacing = d.letterSpacing || 0;
    var polylines = [];
    var skipped = [];
    var cursorX = baseX, cursorY = baseY;

    (runs || []).forEach(function (run, runIdx) {
      var text = run.text || '';
      if (!text) return;
      var fontSize = run.fontSize || baseSize;
      var scale = fontSize / 10; // font-size = cap height in SVG units
      var chars = text.split('');
      var width = 0;
      chars.forEach(function (ch, i) {
        width += glyphAdvance(ch) * scale;
        if (i < chars.length - 1) width += letterSpacing;
      });
      var hasOwnX = run.x !== undefined && run.x !== null;
      if (hasOwnX) cursorX = run.x;
      if (run.y !== undefined && run.y !== null) cursorY = run.y;
      // Anchor applies to the first run, and to any run positioned by x.
      if (runIdx === 0 || hasOwnX) {
        if (anchor === 'middle') cursorX -= width / 2;
        else if (anchor === 'end') cursorX -= width;
      }
      chars.forEach(function (ch, i) {
        var g = glyphStrokes(ch);
        if (!g) { skipped.push(ch); }
        else {
          g.strokes.forEach(function (stroke) {
            polylines.push({
              points: dedupe(stroke.map(function (p) {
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
      polylines: polylines.filter(function (s) { return s.points.length >= 2; }),
      skipped: skipped
    };
  }

  function decodeEntities(s) {
    return (s || '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  }

  // ------------------------------------------------------- SVG document parsing

  function parseAttrs(attrStr) {
    var attrs = {};
    var re = /([\w:-]+)\s*=\s*"([^"]*)"|([\w:-]+)\s*=\s*'([^']*)'/g, m;
    while ((m = re.exec(attrStr)) !== null) {
      attrs[m[1] || m[3]] = m[2] !== undefined ? m[2] : m[4];
    }
    return attrs;
  }

  function parseSvgFallback(svgText, tol) {
    // No DOM available (Node): flat regex extraction, element transforms only.
    var polylines = [];
    var svgTag = svgText.match(/<svg\b([^>]*)>/i);
    var svgAttrs = svgTag ? parseAttrs(svgTag[1]) : {};
    var vb = null;
    if (svgAttrs.viewBox) {
      var v = svgAttrs.viewBox.trim().split(/[\s,]+/).map(Number);
      if (v.length === 4) vb = { x: v[0], y: v[1], width: v[2], height: v[3] };
    }
    var width = num(svgAttrs, 'width', vb ? vb.width : 0);
    var height = num(svgAttrs, 'height', vb ? vb.height : 0);
    var re = /<(path|line|polyline|polygon|rect|circle|ellipse)\b([^>]*?)\/?>/gi, m;
    while ((m = re.exec(svgText)) !== null) {
      var attrs = parseAttrs(m[2]);
      var mat = parseTransform(attrs.transform);
      var subs = shapeToSubpaths(m[1].toLowerCase(), attrs, tol);
      subs.forEach(function (s) {
        polylines.push({
          points: dedupe(s.points.map(function (p) { return applyMatrix(mat, p); })),
          closed: s.closed
        });
      });
    }
    // <text>: runs are the element's own text plus any <tspan> children.
    var textSkipped = [];
    var tre = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi, tm;
    while ((tm = tre.exec(svgText)) !== null) {
      var tAttrs = parseAttrs(tm[1]);
      var matT = parseTransform(tAttrs.transform);
      var runs = textRunsFromInner(tm[2], tAttrs);
      var res = textToSubpaths(runs, {
        x: num(tAttrs, 'x', 0), y: num(tAttrs, 'y', 0),
        fontSize: num(tAttrs, 'font-size', 16),
        anchor: tAttrs['text-anchor'] || 'start',
        letterSpacing: num(tAttrs, 'letter-spacing', 0)
      });
      res.skipped.forEach(function (c) { if (textSkipped.indexOf(c) < 0) textSkipped.push(c); });
      res.polylines.forEach(function (s) {
        polylines.push({
          points: dedupe(s.points.map(function (p) { return applyMatrix(matT, p); })),
          closed: false
        });
      });
    }
    return { polylines: polylines, width: width, height: height, viewBox: vb, textSkipped: textSkipped };
  }

  // Split a <text> element's inner markup into runs: plain text between
  // tags, plus each <tspan> (which may carry its own x/y/font-size).
  function textRunsFromInner(inner, parentAttrs) {
    var runs = [];
    var re = /<tspan\b([^>]*)>([\s\S]*?)<\/tspan>|([^<]+)/gi, m;
    while ((m = re.exec(inner)) !== null) {
      if (m[3] !== undefined) {
        var plain = decodeEntities(m[3]).replace(/<[^>]*>/g, '');
        if (plain) runs.push({ text: plain });
      } else {
        var a = parseAttrs(m[1]);
        var text = decodeEntities(m[2]).replace(/<[^>]*>/g, '');
        if (text) runs.push({
          text: text,
          x: (a.x !== undefined) ? parseFloat(a.x) : undefined,
          y: (a.y !== undefined) ? parseFloat(a.y) : undefined,
          fontSize: (a['font-size'] !== undefined) ? parseFloat(a['font-size']) : undefined
        });
      }
    }
    return runs;
  }

  function parseSvgDom(svgText, tol) {
    var doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    var svgEl = doc.documentElement;
    var vb = null;
    if (svgEl.getAttribute('viewBox')) {
      var v = svgEl.getAttribute('viewBox').trim().split(/[\s,]+/).map(Number);
      if (v.length === 4) vb = { x: v[0], y: v[1], width: v[2], height: v[3] };
    }
    var width = parseFloat(svgEl.getAttribute('width')) || (vb ? vb.width : 0);
    var height = parseFloat(svgEl.getAttribute('height')) || (vb ? vb.height : 0);
    var polylines = [];
    var textSkipped = [];
    var SHAPES = { path: 1, line: 1, polyline: 1, polygon: 1, rect: 1, circle: 1, ellipse: 1 };

    function walk(node, mat) {
      var children = node.childNodes;
      for (var i = 0; i < children.length; i++) {
        var el = children[i];
        if (el.nodeType !== 1) continue; // element nodes only
        var tag = (el.tagName || '').toLowerCase();
        var m2 = multiply(mat, parseTransform(el.getAttribute('transform')));
        if (tag === 'g' || tag === 'svg' || tag === 'defs') { walk(el, m2); continue; }
        if (tag === 'text') {
          var runs = [];
          var kids = el.childNodes;
          for (var k = 0; k < kids.length; k++) {
            var kid = kids[k];
            if (kid.nodeType === 3) {
              if (kid.nodeValue) runs.push({ text: kid.nodeValue });
            } else if (kid.nodeType === 1 && (kid.tagName || '').toLowerCase() === 'tspan') {
              var tx = kid.getAttribute('x'), ty = kid.getAttribute('y'),
                tfs = kid.getAttribute('font-size');
              runs.push({
                text: kid.textContent || '',
                x: (tx !== null) ? parseFloat(tx) : undefined,
                y: (ty !== null) ? parseFloat(ty) : undefined,
                fontSize: (tfs !== null) ? parseFloat(tfs) : undefined
              });
            }
          }
          var res = textToSubpaths(runs, {
            x: parseFloat(el.getAttribute('x')) || 0,
            y: parseFloat(el.getAttribute('y')) || 0,
            fontSize: parseFloat(el.getAttribute('font-size')) || 16,
            anchor: el.getAttribute('text-anchor') || 'start',
            letterSpacing: parseFloat(el.getAttribute('letter-spacing')) || 0
          });
          res.skipped.forEach(function (c) { if (textSkipped.indexOf(c) < 0) textSkipped.push(c); });
          res.polylines.forEach(function (s) {
            polylines.push({
              points: dedupe(s.points.map(function (p) { return applyMatrix(m2, p); })),
              closed: false
            });
          });
          continue;
        }
        if (!SHAPES[tag]) continue;
        var attrs = {};
        for (var j = 0; j < el.attributes.length; j++) {
          attrs[el.attributes[j].name] = el.attributes[j].value;
        }
        var subs = shapeToSubpaths(tag, attrs, tol);
        subs.forEach(function (s) {
          polylines.push({
            points: dedupe(s.points.map(function (p) { return applyMatrix(m2, p); })),
            closed: s.closed
          });
        });
      }
    }
    walk(svgEl, parseTransform(svgEl.getAttribute('transform')));
    return { polylines: polylines, width: width, height: height, viewBox: vb, textSkipped: textSkipped };
  }

  /**
   * Parse an SVG document string.
   * Returns { polylines: [{points, closed}], width, height, viewBox }.
   * Coordinates are in raw SVG units; scaling to mm happens in toMachineCoords.
   */
  function parseSvg(svgText, tolerance) {
    var tol = tolerance || 0.5;
    if (typeof DOMParser !== 'undefined') {
      try { return parseSvgDom(svgText, tol); } catch (e) { /* fall through */ }
    }
    return parseSvgFallback(svgText, tol);
  }

  // ------------------------------------------------------- scaling to machine mm

  /**
   * Map parsed SVG polylines into machine coordinates (mm).
   * opts: { workWidth, workHeight, scaleToFit, scale (manual, if not fit),
   *         offsetX, offsetY, flipY, svgWidth, svgHeight }
   */
  function toMachineCoords(parsed, opts) {
    var o = opts || {};
    var workW = o.workWidth || 200, workH = o.workHeight || 200;
    var svgW = parsed.viewBox ? parsed.viewBox.width : (parsed.width || 0);
    var svgH = parsed.viewBox ? parsed.viewBox.height : (parsed.height || 0);
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    parsed.polylines.forEach(function (pl) {
      pl.points.forEach(function (p) {
        if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
      });
    });
    if (!isFinite(minX)) return { polylines: [], bounds: null, scale: 1 };
    var vbX = parsed.viewBox ? parsed.viewBox.x : minX;
    var vbY = parsed.viewBox ? parsed.viewBox.y : minY;
    var scale;
    if (o.scaleToFit !== false) {
      var s = Math.min(workW / (svgW || (maxX - minX) || 1), workH / (svgH || (maxY - minY) || 1));
      scale = isFinite(s) && s > 0 ? s : 1;
    } else {
      scale = o.scale || 1;
    }
    var ox = (o.offsetX || 0), oy = (o.offsetY || 0);
    var flipY = o.flipY !== false;
    var out = parsed.polylines.map(function (pl) {
      return {
        closed: pl.closed,
        points: dedupe(pl.points.map(function (p) {
          var x = (p.x - vbX) * scale + ox;
          var y = flipY
            ? (svgH - (p.y - vbY)) * scale + oy
            : (p.y - vbY) * scale + oy;
          return { x: x, y: y };
        }))
      };
    }).filter(function (pl) { return pl.points.length >= 2; });
    return {
      polylines: out,
      scale: scale,
      bounds: { minX: minX, minY: minY, maxX: maxX, maxY: maxY, svgWidth: svgW, svgHeight: svgH }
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

  function optimizePaths(polylines, startPos) {
    var start = startPos || { x: 0, y: 0 };
    var remaining = [];
    polylines.forEach(function (pl) {
      if (!pl.points || pl.points.length < 2) return;
      var pts = pl.points.slice();
      if (pl.closed) {
        // Strip the duplicated closing point (last == first) so the ring
        // can be rotated; it is re-added at the end after rotation.
        var n = pts.length;
        if (n >= 2 && dist(pts[n - 1], pts[0]) < 1e-9) pts = pts.slice(0, n - 1);
        if (pts.length < 2) return;
      }
      remaining.push({ points: pts, closed: !!pl.closed });
    });
    var ordered = [];
    var cur = { x: start.x, y: start.y };
    while (remaining.length > 0) {
      var bestIdx = -1, bestCost = Infinity, bestPoints = null, bestClosed = false;
      for (var i = 0; i < remaining.length; i++) {
        var pl = remaining[i];
        var pts = pl.points;
        if (pl.closed) {
          // Nearest vertex of the ring becomes the start; pen ends there too.
          var k = 0;
          for (var j = 1; j < pts.length; j++) {
            if (dist(cur, pts[j]) < dist(cur, pts[k])) k = j;
          }
          var cost = dist(cur, pts[k]);
          if (cost < bestCost) {
            bestIdx = i; bestCost = cost; bestClosed = true;
            var rotated = pts.slice(k).concat(pts.slice(0, k));
            rotated.push({ x: rotated[0].x, y: rotated[0].y });
            bestPoints = rotated;
          }
        } else {
          var fwdCost = dist(cur, pts[0]);
          var revCost = dist(cur, pts[pts.length - 1]);
          var cost2 = Math.min(fwdCost, revCost);
          if (cost2 < bestCost) {
            bestIdx = i; bestCost = cost2; bestClosed = false;
            bestPoints = (revCost < fwdCost) ? pts.slice().reverse() : pts.slice();
          }
        }
      }
      ordered.push({ points: bestPoints, closed: bestClosed });
      cur = bestPoints[bestPoints.length - 1];
      remaining.splice(bestIdx, 1);
    }
    return ordered;
  }

  // Total pen-up travel (mm) for drawing polylines in the given order,
  // starting at startPos and returning home at the end.
  function travelLengthOf(polylines, startPos) {
    var start = startPos || { x: 0, y: 0 };
    var total = 0;
    var cur = { x: start.x, y: start.y };
    polylines.forEach(function (pl) {
      if (!pl.points || pl.points.length < 2) return;
      total += dist(cur, pl.points[0]);
      cur = pl.points[pl.points.length - 1];
    });
    total += dist(cur, start);
    return total;
  }

  // ------------------------------------------------------- G-code generation

  // Fabric / T-shirt mode.
  var FABRIC_DEFAULT_DRAW_FEED = 600; // mm/min — slower so markers don't drag or bleed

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
  function shirtPlacement(design, shirt, opts) {
    var o = opts || {};
    var maxW = o.maxPrintWidth || 280, maxH = o.maxPrintHeight || 350;
    var topOffset = (o.topOffset !== undefined) ? o.topOffset : 70;
    var shirtW = (shirt && shirt.width) || 500;
    var shirtH = (shirt && shirt.height) || 700;
    var w = design.maxX - design.minX, h = design.maxY - design.minY;
    var scale = 1;
    if (w > 0 && h > 0) {
      scale = Math.min(maxW / w, maxH / h, 1);
    }
    var placedW = w * scale, placedH = h * scale;
    var x = (shirtW - placedW) / 2;
    var y = shirtH - topOffset - placedH;
    return {
      scale: scale,
      offsetX: x - design.minX * scale,
      offsetY: y - design.minY * scale,
      width: placedW,
      height: placedH,
      chest: { x: x, y: y, width: placedW, height: placedH },
      printArea: {
        x: (shirtW - maxW) / 2,
        y: shirtH - topOffset - maxH,
        width: maxW,
        height: maxH
      }
    };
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
   * Returns { gcode, stats: { lines, drawLength, travelLength, travelSaved,
   *   penLifts, estSeconds, paths }, polylines } — polylines is the order
   * actually plotted (optimised unless optimizeTravel is false), so the
   * preview can draw the same order as the G-code.
   */
  function generateGcode(polylines, settings) {
    var s = settings || {};
    var travelFeed = s.travelFeed || 3000;
    var drawFeed = s.drawFeed || 1000;
    var fabric = s.fabric || {};
    var fabricMode = !!fabric.enabled;
    if (fabricMode) drawFeed = fabric.drawFeed || FABRIC_DEFAULT_DRAW_FEED;
    var penUpZ = (s.penUpZ !== undefined) ? s.penUpZ : 5;
    var penDownZ = (s.penDownZ !== undefined) ? s.penDownZ : 0;
    var penMode = s.penMode || 'z';
    var servoUp = (s.servoUp !== undefined) ? s.servoUp : 0;
    var servoDown = (s.servoDown !== undefined) ? s.servoDown : 90;
    var homeX = (s.startX !== undefined) ? s.startX : 0;
    var homeY = (s.startY !== undefined) ? s.startY : 0;

    // Optimise path order (on by default) to cut pen-up travel. The
    // drawing itself is unchanged — only the order and direction of paths.
    var optimize = s.optimizeTravel !== false;
    var home = { x: homeX, y: homeY };
    var ordered = optimize ? optimizePaths(polylines, home)
      : polylines.filter(function (pl) { return pl.points && pl.points.length >= 2; });
    var travelSaved = 0;
    if (optimize) {
      travelSaved = Math.max(0, travelLengthOf(polylines, home) - travelLengthOf(ordered, home));
    }

    var lines = [];
    var drawLength = 0, travelLength = 0, lifts = 0;
    var cur = { x: homeX, y: homeY };

    function penUp() {
      if (penMode === 'servo') lines.push('M5 ; pen up (servo ' + servoUp + ')');
      else lines.push('G0 Z' + fmt(penUpZ) + ' ; pen up');
      lifts++;
    }
    function penDown() {
      if (penMode === 'servo') lines.push('M3 S' + servoDown + ' ; pen down (servo)');
      else lines.push('G1 Z' + fmt(penDownZ) + ' F' + drawFeed + ' ; pen down');
    }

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

    ordered.forEach(function (pl) {
      if (pl.points.length < 2) return;
      var start = pl.points[0];
      var d = dist(cur, start);
      travelLength += d;
      lines.push('G0 X' + fmt(start.x) + ' Y' + fmt(start.y) + ' F' + travelFeed + ' ; travel');
      cur = start;
      penDown();
      for (var i = 1; i < pl.points.length; i++) {
        var p = pl.points[i];
        drawLength += dist(cur, p);
        lines.push('G1 X' + fmt(p.x) + ' Y' + fmt(p.y) + ' F' + drawFeed);
        cur = p;
      }
      penUp();
    });

    // Return home with pen up, then end.
    var dh = dist(cur, { x: homeX, y: homeY });
    travelLength += dh;
    lines.push('G0 X' + fmt(homeX) + ' Y' + fmt(homeY) + ' F' + travelFeed + ' ; return home');
    lines.push('M2 ; end of program');

    var estSeconds = (drawLength / drawFeed + travelLength / travelFeed) * 60
      + lifts * 0.5; // rough allowance for pen up/down moves
    return {
      gcode: lines.join('\n') + '\n',
      stats: {
        lines: lines.length,
        paths: ordered.length,
        drawLength: drawLength,
        travelLength: travelLength,
        travelSaved: travelSaved,
        penLifts: lifts,
        estSeconds: estSeconds
      },
      polylines: ordered
    };
  }

  return {
    parsePathData: parsePathData,
    parseSvg: parseSvg,
    shapeToSubpaths: shapeToSubpaths,
    textToSubpaths: textToSubpaths,
    toMachineCoords: toMachineCoords,
    generateGcode: generateGcode,
    optimizePaths: optimizePaths,
    travelLengthOf: travelLengthOf,
    shirtPlacement: shirtPlacement,
    FABRIC_DEFAULT_DRAW_FEED: FABRIC_DEFAULT_DRAW_FEED,
    parseTransform: parseTransform,
    fmt: fmt
  };
});
