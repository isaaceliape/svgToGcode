# Web components conversion plan

Goal: restructure the two pages around standards-based **custom
elements**, keeping the project's identity: no runtime framework, no
bundler beyond Bun, strict TypeScript, and static output the Pages
workflow can serve untouched.

## Why this fits here

The codebase already duplicates UI between pages — the serial connect
panel, log, status dot and progress bar exist in both `index.html`
(section 5) and `controller.html`, with two slightly different copies of
the wiring logic in `app.ts` / `controller.ts`. Components turn that
duplication into shared, tested elements. It also replaces the current
"query every element by id, wire in one giant IIFE" pattern with
self-contained units.

## Key design decisions (recommended)

### 1. Native custom elements, not Lit

`LitElement` would buy re-render scheduling and templating, but it adds
a runtime dependency the project has deliberately avoided. Native
`HTMLElement` subclasses + `attachInternals`/`template` nodes are enough
at this scale (≈15 components, mostly low-frequency UI). If rendering
perf ever matters (live DRO at 10 Hz), revisit.

### 2. Light DOM, shared stylesheet

**Light DOM** (no shadow roots) with the existing `styles.css`. Reasons:

- Zero duplication of styles; `styles.css` keeps working as the single
  design-token source.
- The console/log/`<pre>` styling, custom-properties theming and the
  fabric panel all live in global CSS today — shadow DOM would force
  copying them into each component or adopting constructable
  stylesheets for marginal benefit.
- Downside: no style encapsulation — accepted, since all styling is
  project-owned anyway.

If encapsulation is wanted later per component, shadow DOM can be
adopted one element at a time; that's the escape hatch, not the default.

### 3. A ~40-line reactive store instead of framework state

Connection state, serial log lines, DRO values and progress are shared
across components. Plan: `src/store.ts` — a typed pub/sub:

```ts
export interface AppState {
  connection: 'disconnected' | 'connecting' | 'connected' | 'busy';
  baud: number;
  lines: string[];          // serial log (ring buffer)
  wpos: number[] | null;
  mpos: number[] | null;
  wco: number[] | null;
  feed: number | null;
  spindle: number | null;
  overrides: [number, number, number] | null;
  machineState: string | null;
  progress: { sent: number; total: number } | null;
}
```

- Components subscribe with `store.subscribe((s) => …)` in
  `connectedCallback` and unsubscribe in `disconnectedCallback`.
- The existing `SerialPortConnection` stays **unchanged** — a
  `<grbl-connection>` element owns it and pushes updates into the store.
  This is the seam that already exists (`onLog`, `onStatus`,
  `onProgress` callbacks), so no serial-logic rewrites.
- Cross-component commands (jog, MDI, probe) dispatch
  `CustomEvent`s or call store-exposed action functions; no global
  `window` reach-through.

### 4. Component inventory

Leaf primitives (phase 2):

| Element | Wraps today | Notes |
| --- | --- | --- |
| `<stat-card>` | `.stat` divs | `label` attr, `value` prop; used by DRO, run-info, file info |
| `<serial-log>` | `#serial-log` / `#log` `<pre>` | ring buffer lives in store; auto-scroll, max-lines attr |
| `<status-dot>` | `.dot` + label | `state` prop: disconnected/connected/busy |
| `<gcode-progress>` | progress bar + label row | reads store.progress |
| `<field-text>` / `<field-select>` | `.field` label+input pairs | optional; only if the boilerplate reduction pays off |

Composites (phase 3):

| Element | Wraps today | Shared by |
| --- | --- | --- |
| `<grbl-connect-panel>` | baud select + connect/disconnect + status dot | both pages (kills the biggest duplication) |
| `<grbl-machine-controls>` | Home/Unlock/Settings/Hold/Resume buttons | both pages |
| `<grbl-dro>` | position grids + run-info | controller page |
| `<grbl-jog-pad>` | jog grid + distance/feed + stop | controller page |
| `<grbl-mdi>` | MDI buttons + editor | controller page |
| `<grbl-shortcuts>` | remappable key list | controller page |
| `<grbl-probe>` | G38.2 workflow | controller page |
| `<grbl-console>` | command input + `<serial-log>` | controller page |
| `<grbl-stream-panel>` | file picker + send/pause/cancel + progress | both pages (controller's file panel and index section 5 unify) |

Page hosts (phase 4): `index.html` and `controller.html` shrink to
semantically ordered custom elements plus the settings panels, which
**stay plain HTML** — form-heavy config UIs gain little from
componentization.

## Migration strategy (incremental, each phase shippable)

**Phase 0 — groundwork (no behavior change)**
- `src/store.ts` + `src/components/base.ts` (tiny `ReactiveElement`
  base: attribute → property reflection, subscriptions lifecycle).
- Convert `app.ts`/`controller.ts` shared logic into store actions
  (`connect`, `sendRaw`, `stream`, `jog`, `probe`) with the exact
  current behavior. Pages still update DOM directly.
- Gate: all 42 tests pass, both pages pixel-identical.

**Phase 1 — shared serial chrome**
- `<serial-log>`, `<status-dot>`, `<gcode-progress>`,
  `<grbl-connect-panel>`, `<grbl-machine-controls>`,
  `<grbl-stream-panel>`.
- Both pages adopt them; delete the duplicated wiring (~150 lines of
  copy-paste between app.ts and controller.ts).
- Gate: manual matrix — connect/jog/stream/probe on both pages.

**Phase 2 — controller-page widgets**
- `<grbl-dro>`, `<grbl-jog-pad>`, `<grbl-mdi>`, `<grbl-shortcuts>`,
  `<grbl-probe>`, `<grbl-console>`.
- Move their `localStorage` persistence into the components
  (self-contained, still same keys so no data loss).
- Gate: keyboard capture doesn't fight MDI/console inputs; probe flow
  unchanged against a fake GRBL transport test.

**Phase 3 — index page + templates**
- Extract `<preview-canvas>` (playback, playhead, shirt overlay) — the
  one genuinely stateful component; keep its math in `svg2gcode.ts`
  untouched.
- `index.html`/`controller.html` become template hosts.
- Gate: full E2E pass in Chrome + the Pages deploy.

**Phase 4 — tests & polish**
- Add `happy-dom` devDep; component tests: render, store reactions,
  attribute changes, persistence. Keep pure-logic tests (svg2gcode,
  streamer) untouched.
- Bundle check: Bun entrypoints import components; tree-shaken output
  should stay ≈ current size (no framework to pay for).

## Risks & mitigations

| Risk | Mitigation |
| --- | --- |
| Custom element upgrade order (children before parents) | Defer heavy logic to `connectedCallback`, not constructors; `customElements.whenDefined` in page glue |
| Store churn causing render thrash (DRO at report rate) | Batch: store notifies on microtask; DRO writes only changed text nodes |
| Global-CSS coupling if someone later adds shadow DOM | Keep every component's class names namespaced (`grbl-`) from the start |
| Bundle growth | Components import store + serial; Bun tree-shakes; watch dist size in CI (add a size check step) |
| localStorage keys changing | Phase 2 keeps existing keys verbatim |

## What deliberately does **not** change

- `src/serial.ts` — `GrblStreamer` / `SerialPortConnection` API.
- `src/svg2gcode.ts` — pure parsing/generation.
- Build/deploy: Bun build → `dist/`, GitHub Pages workflow.
- The fabric-mode settings form and SVG-loading UX stay plain HTML.
- The serial-bridge plan stays valid — `<grbl-connection>`'s transport
  seam is exactly where `BridgeConnection` plugs in later.
