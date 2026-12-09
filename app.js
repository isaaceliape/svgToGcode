/* UI for SVG to G-code Plotter. Depends on svg2gcode.js (window.Svg2Gcode). */
(function () {
  'use strict';
  var S = window.Svg2Gcode;

  var EXAMPLES = {
    star: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
      + '<path d="M50 5 L61 38 L96 38 L68 59 L79 92 L50 71 L21 92 L32 59 L4 38 L39 38 Z"/></svg>',
    spiral: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
      + '<path d="M50 50 C60 50 68 42 68 32 C68 20 56 12 44 14 C28 16 18 30 22 46 '
      + 'C26 62 42 70 58 66 C76 62 86 46 82 30 C78 14 62 4 46 8" fill="none"/></svg>',
    house: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 100">'
      + '<rect x="25" y="45" width="70" height="45"/>'
      + '<polygon points="20,48 60,15 100,48"/>'
      + '<rect x="52" y="62" width="16" height="28"/>'
      + '<circle cx="82" cy="62" r="7"/></svg>'
  };

  var state = {
    svgText: '',
    fileName: '',
    parsed: null,       // raw SVG units
    machine: null,      // mm polylines
    gcode: '',
    stats: null,
    playhead: 0,        // 0..1 fraction of draw segments shown
    playing: false
  };

  var $ = function (id) { return document.getElementById(id); };
  var canvas = $('preview'), ctx = canvas.getContext('2d');

  function readSettings() {
    return {
      workWidth: num($('work-w').value, 200),
      workHeight: num($('work-h').value, 200),
      scaleToFit: $('scale-fit').checked,
      scale: num($('scale').value, 1),
      offsetX: num($('offset-x').value, 0),
      offsetY: num($('offset-y').value, 0),
      flipY: $('flip-y').checked,
      tolerance: num($('tolerance').value, 0.5),
      travelFeed: num($('travel-feed').value, 3000),
      drawFeed: num($('draw-feed').value, 1000),
      penUpZ: num($('pen-up-z').value, 5),
      penDownZ: num($('pen-down-z').value, 0),
      penMode: $('pen-mode').value,
      servoUp: num($('servo-up').value, 0),
      servoDown: num($('servo-down').value, 90)
    };
  }
  function num(v, def) { var n = parseFloat(v); return isNaN(n) ? def : n; }

  function setStatus(msg, isError) {
    var el = $('status');
    el.textContent = msg || '';
    el.className = isError ? 'error' : '';
  }

  function rebuild() {
    if (!state.svgText) return;
    var settings = readSettings();
    try {
      state.parsed = S.parseSvg(state.svgText, settings.tolerance);
      state.machine = S.toMachineCoords(state.parsed, settings);
      var result = S.generateGcode(state.machine.polylines, settings);
      state.gcode = result.gcode;
      state.stats = result.stats;
      state.playhead = 1;
      state.playing = false;
      renderPreview();
      renderOutput();
      setStatus(state.parsed.polylines.length + ' path(s) parsed from '
        + (state.fileName || 'SVG') + ' — ' + state.stats.lines + ' lines of G-code.');
    } catch (err) {
      setStatus('Could not parse that SVG: ' + err.message, true);
    }
  }

  function renderOutput() {
    $('gcode').textContent = state.gcode || '; Load an SVG to generate G-code.';
    var st = state.stats;
    if (!st) return;
    $('stat-paths').textContent = st.paths;
    $('stat-lines').textContent = st.lines;
    $('stat-draw').textContent = (st.drawLength / 1000).toFixed(2) + ' m';
    $('stat-travel').textContent = (st.travelLength / 1000).toFixed(2) + ' m';
    $('stat-time').textContent = formatTime(st.estSeconds);
    $('download').disabled = false;
    $('copy').disabled = false;
    $('play').disabled = false;
  }

  function formatTime(sec) {
    sec = Math.max(0, Math.round(sec));
    var m = Math.floor(sec / 60), s = sec % 60;
    return m > 0 ? m + 'm ' + s + 's' : s + 's';
  }

  // ------------------------------------------------------------ preview canvas
  function renderPreview() {
    var settings = readSettings();
    var W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    var pad = 24;
    var scale = Math.min((W - pad * 2) / settings.workWidth, (H - pad * 2) / settings.workHeight);
    var ox = (W - settings.workWidth * scale) / 2;
    var oy = (H - settings.workHeight * scale) / 2;
    function X(x) { return ox + x * scale; }
    function Y(y) { return oy + (settings.workHeight - y) * scale; } // machine Y up

    // Work area outline
    ctx.strokeStyle = '#3b82f6';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(X(0), Y(settings.workHeight), settings.workWidth * scale, settings.workHeight * scale);
    ctx.fillStyle = '#9aa3b2';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText('0,0', X(0) + 3, Y(0) - 5);
    ctx.fillText(settings.workWidth + ' x ' + settings.workHeight + ' mm', X(0) + 3, Y(settings.workHeight) + 14);

    if (!state.machine) return;
    var pls = state.machine.polylines;
    // Count total draw segments for the playhead.
    var totalSegs = 0;
    pls.forEach(function (pl) { totalSegs += Math.max(0, pl.points.length - 1); });
    var segsToShow = Math.floor(totalSegs * state.playhead);
    var shown = 0;

    // Travel moves (dashed grey) — full path, faint.
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    var cur = { x: 0, y: 0 };
    pls.forEach(function (pl) {
      if (!pl.points.length) return;
      ctx.beginPath();
      ctx.moveTo(X(cur.x), Y(cur.y));
      ctx.lineTo(X(pl.points[0].x), Y(pl.points[0].y));
      ctx.stroke();
      cur = pl.points[pl.points.length - 1];
    });
    ctx.setLineDash([]);

    // Drawing moves (cyan), up to the playhead.
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    pls.forEach(function (pl) {
      ctx.beginPath();
      for (var i = 0; i < pl.points.length; i++) {
        if (i > 0) {
          if (shown >= segsToShow) break;
          shown++;
        }
        var p = pl.points[i];
        if (i === 0) ctx.moveTo(X(p.x), Y(p.y)); else ctx.lineTo(X(p.x), Y(p.y));
      }
      ctx.stroke();
      // Start dot for each path.
      if (pl.points.length) {
        ctx.fillStyle = '#f472b6';
        ctx.beginPath();
        ctx.arc(X(pl.points[0].x), Y(pl.points[0].y), 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }

  // ------------------------------------------------------------ playback
  var rafId = null;
  function play() {
    if (!state.stats) return;
    stopPlay();
    state.playing = true;
    state.playhead = 0;
    $('play').textContent = '⏸ Pause';
    var start = performance.now();
    var duration = Math.min(15000, Math.max(2000, state.stats.estSeconds * 1000 * 0.25));
    function tick(now) {
      var t = (now - start) / duration;
      state.playhead = Math.min(1, t);
      $('progress').value = Math.round(state.playhead * 100);
      renderPreview();
      if (t < 1 && state.playing) rafId = requestAnimationFrame(tick);
      else { state.playing = false; $('play').textContent = '▶ Play through'; }
    }
    rafId = requestAnimationFrame(tick);
  }
  function stopPlay() {
    state.playing = false;
    if (rafId) cancelAnimationFrame(rafId);
    $('play').textContent = '▶ Play through';
  }

  // ------------------------------------------------------------ events
  function loadSvg(text, name) {
    state.svgText = text;
    state.fileName = name || 'SVG';
    rebuild();
  }

  $('file-input').addEventListener('change', function (e) {
    var f = e.target.files[0];
    if (!f) return;
    var reader = new FileReader();
    reader.onload = function () { loadSvg(String(reader.result), f.name); };
    reader.readAsText(f);
  });

  var dz = $('dropzone');
  ['dragenter', 'dragover'].forEach(function (ev) {
    dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('drag'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('drag'); });
  });
  dz.addEventListener('drop', function (e) {
    var f = e.dataTransfer.files[0];
    if (!f) return;
    var reader = new FileReader();
    reader.onload = function () { loadSvg(String(reader.result), f.name); };
    reader.readAsText(f);
  });

  document.querySelectorAll('[data-example]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      loadSvg(EXAMPLES[btn.getAttribute('data-example')], 'example: ' + btn.textContent);
    });
  });

  document.querySelectorAll('input, select').forEach(function (el) {
    el.addEventListener('input', rebuild);
    el.addEventListener('change', rebuild);
  });

  $('pen-mode').addEventListener('change', function () {
    $('servo-fields').style.display = this.value === 'servo' ? '' : 'none';
    $('z-fields').style.display = this.value === 'servo' ? 'none' : '';
  });

  $('download').addEventListener('click', function () {
    var blob = new Blob([state.gcode], { type: 'text/plain' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (state.fileName || 'drawing').replace(/\.svg$/i, '') + '.gcode';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  });

  $('copy').addEventListener('click', function () {
    navigator.clipboard.writeText(state.gcode).then(
      function () { setStatus('G-code copied to clipboard.'); },
      function () { setStatus('Copy failed — select the text manually.', true); });
  });

  $('play').addEventListener('click', function () {
    if (state.playing) { stopPlay(); state.playhead = 1; $('progress').value = 100; renderPreview(); }
    else play();
  });
  $('progress').addEventListener('input', function () {
    stopPlay();
    state.playhead = parseInt(this.value, 10) / 100;
    renderPreview();
  });

  // Resize canvas to its displayed size (keeps preview crisp).
  function fitCanvas() {
    var rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(300, Math.round(rect.width * window.devicePixelRatio));
    canvas.height = Math.round(canvas.width * 0.62);
    renderPreview();
  }
  window.addEventListener('resize', fitCanvas);

  // Start with the star example so the page is never empty.
  fitCanvas();
  loadSvg(EXAMPLES.star, 'example: Star');
})();
