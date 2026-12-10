---
name: SVG to G-code Plotter
description: "The Plotting Bench: a calm workshop instrument for turning drawings into plotter motion"
colors:
  bench-bg: "#0f1115"
  bench-surface: "#171a21"
  bench-surface-raised: "#1e222c"
  bench-ink: "#e8eaf0"
  bench-ink-muted: "#9aa3b2"
  bench-line: "#2a2f3a"
  pen-cyan: "#22d3ee"
  pen-cyan-deep: "#0891b2"
  flourish-pink: "#f472b6"
  ok-green: "#22c55e"
  busy-amber: "#f59e0b"
  alarm-red: "#f87171"
  paper-dark: "#0b0d12"
  paper-code-text: "#c9d4e3"
typography:
  body:
    fontFamily: "system-ui, -apple-system, \"Segoe UI\", Roboto, sans-serif"
    fontSize: "0.95rem"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "system-ui, -apple-system, \"Segoe UI\", Roboto, sans-serif"
    fontSize: "0.85rem"
    fontWeight: 400
    lineHeight: 1.45
  data:
    fontFamily: "ui-monospace, \"SF Mono\", Menlo, Consolas, monospace"
    fontSize: "0.85rem"
    fontWeight: 400
  title:
    fontFamily: "system-ui, -apple-system, \"Segoe UI\", Roboto, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 400
    lineHeight: 1.25
rounded:
  sm: "6px"
  md: "8px"
  lg: "10px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button:
    backgroundColor: "{colors.bench-surface-raised}"
    textColor: "{colors.bench-ink}"
    rounded: "{rounded.sm}"
    padding: "8px 12px"
  button-primary:
    backgroundColor: "{colors.pen-cyan}"
    textColor: "#062a33"
    rounded: "{rounded.sm}"
    padding: "8px 12px"
  panel:
    backgroundColor: "{colors.bench-surface}"
    textColor: "{colors.bench-ink}"
    rounded: "{rounded.lg}"
    padding: "16px"
  field:
    backgroundColor: "{colors.bench-surface-raised}"
    textColor: "{colors.bench-ink}"
    rounded: "{rounded.sm}"
---

## Overview

The Plotting Bench. A quiet workshop instrument: dark like a bench under
a task lamp at night, but warm, never industrial. The interface is a
tool that stays out of the way while a physical machine draws. Calm
surfaces, one confident cyan accent (the pen's ink), pink reserved for
moments of delight (path starts). Everything dense-but-clear; nothing
decorates for its own sake. Anti-references: gray industrial CNC
software, SaaS dashboards, alarm-fatiguing red everywhere.

## Colors

- **Pen Cyan** (`pen-cyan`): the accent. Primary actions, focus, live
  DRO values, links. On dark: `#22d3ee`; on light theme: `#0891b2`
  (deep enough for contrast on white).
- **Flourish Pink** (`flourish-pink`): secondary accent, deliberately
  scarce. Path-start dots, machine-state highlights.
- **Bench neutrals** (`bench-bg/surface/surface-raised/line`): a
  blue-tinted dark ramp. Tonal layering instead of shadows: bg → panel
  → raised surface is the whole elevation story.
- **Status hues** (`ok-green`, `busy-amber`, `alarm-red`): connection
  dots and states only, never decoration.

## Typography

One system sans carries everything; one mono carries everything a
machine reads or writes (G-code, serial log, DRO values, key caps).
Scale is tight and fixed (rem steps 0.75–1.5), hierarchy comes from
size + weight contrast plus uppercase letter-spaced panel headings.

## Elevation

Flat with tonal layering. No box-shadow elevation; depth is expressed
by three surface tones (page → panel → raised). The only shadows in the
system are the 6px connection-dot glows, which are status signals, not
depth.

## Components

- **Buttons**: quiet dark surface, 6px radius; primary is solid pen
  cyan with dark ink text. Hover = cyan border on quiet buttons.
  Disabled at 45% opacity.
- **Panels**: `bench-surface` cards, 10px radius, uppercase muted
  section headings.
- **Fields**: raised-surface inputs/selects with hairline borders.
- **Code surfaces** (G-code output, serial log): near-black `paper-dark`
  background, mono, code-text gray — the "machine's voice" surfaces.
- **Status dot**: 10px circle; idle gray, connected green (glow), busy
  amber (glow).

## Do's and Don'ts

- Do keep the plot (preview canvas, G-code) the visual center of gravity.
- Do use the cyan accent for exactly one primary action per view.
- Do show physical consequences (feeds, Z heights, work area) before
  machine motion.
- Don't add colored glows or gradients; the bench is matte.
- Don't introduce a second sans or display font.
- Don't blanket the UI in warnings; red is for real alarms.
- Don't invent non-standard form controls; familiarity is an affordance.
