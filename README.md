# SVG to G-code Plotter

A small web app that turns SVG artwork into GRBL G-code
for a pen plotter. Open it in a browser, drop in an SVG, preview the
toolpaths, and download a `.gcode` file ready to send to your plotter.

Everything runs locally in your browser — your SVG never leaves your machine.

No runtime dependencies: the browser gets plain bundled JavaScript;
TypeScript + [Bun](https://bun.sh) are the only tooling, and only at
build/test time.

## Run it

Using [Bun](https://bun.sh):

```sh
bun install
bun run build     # bundle src/ TypeScript into dist/ (plain JS)
bun run dev       # dev server on http://localhost:8000
```

`bun run dev` serves the repo root, so `dist/`, `styles.css`,
`examples/` and both pages (`/`, `/controller.html`) all work.
During development, `bun run watch` rebuilds on save.

No-build option: the committed `dist/` output is plain static JS, so
any static server works too, e.g. `python3 -m http.server 8000`.
Opening `index.html` directly from disk also works, but USB serial
(Web Serial) needs http://localhost or https://.

## Design system

Styling is token-driven: three layers of CSS custom properties at the
top of `styles.css` (primitives → semantic roles → component knobs),
documented in [`docs/design-system.md`](docs/design-system.md). Dark is
the default; a light theme is opt-in via `<html data-theme="light">` —
the toolpath canvas reads the same tokens, so both themes stay in sync.

## Continuous integration & GitHub Pages

`.github/workflows/ci.yml` builds with Bun on every push/PR: install,
bundle, typecheck, test — then publishes the staged site (pages +
bundles + assets) to **GitHub Pages** on pushes to `main`. GitHub Pages
serves over HTTPS, which is what the Web Serial API requires, so the
hosted copy supports USB plotting too (the plotter still plugs into the
machine running the browser).

One-time repo setting: **Settings → Pages → Source: GitHub Actions**.
The site lives at `https://<user>.github.io/svgToGcode/`.

## Controller page

`controller.html` is a standalone GRBL controller: jog with the on-screen
pad (or remappable keyboard shortcuts), home, unlock, read the live
DRO (WPos/MPos/WCO + feed/spindle/overrides) from `?` status reports,
feed hold / resume, one-click MDI command buttons (saved per browser),
a G38.2 Z-probe touch-off workflow, raw commands from a console, and
stream any `.gcode` file with pause/cancel and a progress bar. Same Web
Serial support as the main page (Chrome/Edge over http://localhost or
https://). Feature parity notes vs CNCjs: see
`docs/serial-bridge-plan.md` for the planned serial-bridge server that
would unlock multi-client/Firefox support.

## How to use

1. **Load an SVG** — drag & drop a file, choose one, or try the built-in
   Star / Spiral / House / Hello examples. Hello is the most complex one:
   the word HELLO drawn as stroked paths, with a curved flourish
   underneath — 12 paths, and a good demo of the path order optimiser.
   You can also type any word in the box under the examples: real
   `<text>` elements now plot too, using a built-in single-line font
   made for plotters (A–Z, a–z, 0–9 and common punctuation; `x`, `y`,
   `font-size`, `text-anchor`, `letter-spacing` and `<tspan>` are honoured).
2. **Set the work area** — width/height in mm for your plotter bed. "Scale to
   fit" scales the drawing to fill the area while keeping its aspect ratio.
3. **Check the preview** — cyan lines are pen-down drawing, dashed grey
   lines are pen-up travel moves, pink dots mark path starts. Use
   **Play through** to watch the drawing order.
4. **Download the `.gcode`** (or copy it) and send it to your plotter with
   your usual GRBL sender (e.g. UGS, Candle, LaserGRBL in pen mode) — or
   use section 5 on the page to send it straight over USB (see below).

## Fabric / T-shirt mode

Tick **Fabric / T-shirt mode** (section 4) to plot on a shirt with a
fabric marker instead of paper:

- **Shirt preview** — the canvas shows a T-shirt outline (light or dark,
  your choice) with the design placed on the chest and the print area
  dashed in. The design is scaled down to fit the print area (never
  scaled up) and centred on the chest, with its top edge the set distance
  below the collar.
- **Marker** — pick Tulip fine-tip, Tulip dual-tip, ARTISTRO or Edding;
  the page shows a short note for the one you pick.
- **Fabric feed** — drawing feed defaults to 600 mm/min (slower than
  paper, so markers don't drag or bleed) and is adjustable. Travel feed
  is unchanged.
- **G-code** — the same GRBL output, but with a `; Fabric mode` header
  comment naming the marker, and the Download button reads
  "Download fabric .gcode" (the file gets a `-fabric` suffix).
- **Before plotting** — prewash the shirt (no fabric softener) and let it
  dry flat; press the marker just enough to touch the fabric; test on a
  scrap first. The G-code origin is the shirt's bottom-left corner, so
  home the plotter there. Marker care notes in the page are general
  guidance — always check your marker's own instructions.

## Path order optimisation

Before generating G-code, the paths are reordered to cut pen-up travel
(the pen lifts, moves, and lowers again without drawing anything):

- **Nearest first** — from where the pen ended, the next path drawn is
  the one whose nearer end is closest (greedy nearest neighbour).
- **Paths can be flipped** — if a path's far end is nearer, it is drawn
  backwards. Two parallel lines are the classic case: the first is drawn
  left-to-right, then the pen steps across to the near end of the second
  line and draws it right-to-left, instead of travelling all the way back
  to its start.
- **Closed loops start at the nearest corner** — a square or circle can
  start at any vertex, so the loop is rotated to the vertex closest to
  the pen.

What gets drawn never changes — only the order and direction. The
status line reports how much pen-up travel was saved, and the G-code
header records it. It's on by default; untick **Optimise path order**
(section 3) to keep the SVG's original path order.

## Connect to the plotter over USB

The page can talk to a GRBL pen plotter directly, using the Web Serial
API — no separate sender app needed.

**Requirements:** Chrome or Edge, served over `https://` or
`http://localhost` (so GitHub Pages works, and so does
`python3 -m http.server` locally). It does **not** work from `file://`,
and Firefox / Safari do not support Web Serial.

**How to use it:**

1. Plug the plotter in by USB and open the page.
2. In section 5, "Connect to plotter (USB)", check the baud rate —
   115200 is the GRBL default, change it only if your board uses another.
3. Click **Connect** and pick the plotter's USB serial port in the
   browser picker. GRBL resets when the port opens; its greeting shows
   in the serial log.
4. **Home ($H)** first, then **Send to plotter**. The page streams the
   G-code one line at a time, waiting for GRBL's `ok` after each line,
   with a progress bar and a live log of the plotter's replies.
5. **Pause** / **Resume** and **Cancel** are available while plotting.
   **Unlock ($X)** clears an alarm lock if GRBL reports one.
6. If a line is rejected, streaming stops and the error is shown in the
   log — check the plotter before sending again. Comments and blank
   lines are stripped before sending, so only real commands go over USB.

**Safety:** sending starts only after a confirmation, and the page
asks you to check paper, pen and work area first. Do a dry run (pen
lifted) for a new drawing, and stay nearby while it plots.

## What it supports

- SVG elements: `<path>`, `<line>`, `<polyline>`, `<polygon>`, `<rect>`,
  `<circle>`, `<ellipse>`.
- Path commands: `M L H V C S Q T A Z`, absolute and relative.
- Curves (cubic, quadratic, arcs) are flattened to line segments with an
  adjustable tolerance.
- Basic transforms (`translate`, `scale`, `rotate`, `matrix`, `skewX/Y`)
  on elements and groups.
- Fills are ignored — only outlines are plotted (that's what a pen does).

## GRBL output

The generated G-code uses:

| Setting | Default | Notes |
| --- | --- | --- |
| Units / mode | `G21`, `G90` | Millimetres, absolute positioning |
| Travel | `G0 … F3000` | Pen up, configurable feed |
| Drawing | `G1 … F1000` | Pen down, configurable feed |
| Pen up/down (Z mode) | `G0 Z5` / `G1 Z0` | Z heights configurable |
| Pen up/down (servo mode) | `M5` / `M3 S90` | For servo pen lifts; S values configurable |
| End | `G0 X0 Y0`, `M2` | Pen up, return home, end of program |

Y is flipped by default (SVG y grows downwards, machine y grows upwards)
so your art isn't mirrored. Turn "Flip Y" off if your machine wants raw
SVG coordinates.

## Before you run G-code on your plotter — check these

- **Work area**: set the width/height to your actual bed size. The default
  is 200 × 200 mm — measure yours.
- **Pen-up / pen-down Z**: the defaults (up 5 mm, down 0 mm) assume Z0 is
  the pen touching the paper. Home/zero your machine accordingly, and test
  on scrap paper first. If your pen lift is a servo, switch "Pen control"
  to servo mode and check the S values against your plotter's range.
- **Homing**: home the machine before starting, and make sure the origin
  (0,0) is where you expect it.
- **Feed rates**: start slow (drawing feed ~500–1000 mm/min) and raise it
  once you're happy with the result.
- **Dry run first**: run the file with the pen lifted (or no pen) to check
  the motion stays inside the bed.

## Not yet supported

- Fills, stroke widths, colours, gradients — a pen plotter draws outlines.
- `<text>` niceties: `dx`/`dy` lists, `textPath`, per-glyph rotation, and
  characters outside the built-in font (they are skipped and named in
  the status line). The font is single-line by design — it is not the
  SVG's named `font-family`.
- Clipping paths, masks, and very complex nested transforms.
- Multi-colour / pen-change jobs (one continuous single-pen plot per file).
- SVG files that rely on CSS classes for geometry (inline `d`/`points`/
  `x`/`y` attributes are what get read).

## Files

| File | What it is |
| --- | --- |
| `index.html` | The app page |
| `controller.html` | Standalone plotter controller page |
| `styles.css` | Shared styling |
| `src/svg2gcode.ts` | The core: SVG parsing, curve flattening, G-code generation (pure functions, no DOM) |
| `src/serial.ts` | USB / Web Serial: GRBL line-by-line streaming with ok/error handling (streamer is unit-testable headless) |
| `src/store.ts` | Tiny typed pub/sub store shared by the UI components |
| `src/actions.ts` | Page behaviors on top of the store: connection, commands, streaming, jog, probe |
| `src/components/` | Custom elements: serial chrome, controller widgets, preview canvas |
| `src/app.ts` | Main page glue: SVG loading, settings, G-code job setup |
| `src/controller.ts` | Controller page entry (all UI lives in components) |
| `server.ts` | Tiny `Bun.serve` dev server |
| `dist/` | Bun build output (plain JS bundles the pages load) |
| `examples/` | Star, Spiral, House and Hello sample SVGs |
| `test/` | `bun:test` suites for the parser, generator, serial streamer and DOM components |
| `docs/` | Design-system reference and the serial-bridge plan |
| `.github/workflows/ci.yml` | Build + typecheck + test + Pages deploy |

## Tests & typecheck

```sh
bun test          # 56 tests (pure logic + DOM components via happy-dom)
tsc --noEmit      # via `bun run typecheck`
```

The UI is built from standards-based custom elements (see
`docs/web-components-plan.md`): a tiny typed store feeds light-DOM
elements (`<serial-log>`, `<status-dot>`, `<grbl-dro>`,
`<grbl-jog-pad>`, `<grbl-mdi>`, `<grbl-shortcuts>`, `<grbl-probe>`,
`<grbl-console>`, `<preview-canvas>`, …) with zero runtime
dependencies. CI also fails the build if a bundle exceeds 200 KB.

Covers the parser, G-code generator and serial streamer
(paths, curves, arcs, shapes, transforms, scaling, Z and servo pen
modes, empty input, plus number formatting, viewBox offsets,
flip-Y/manual scaling, custom feeds and home position, pen-lift
counting, path-order optimisation, the Hello wordmark example, and
G-code line preparation, ok/error handling and cancel), plus the fabric
mode checks (fabric feed override and header comment, and
shirt-placement scaling/centring).
