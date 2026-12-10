# PRODUCT.md

## Register

Product. The design serves the task: turning SVG artwork into GRBL
G-code and driving a pen plotter over USB. The interface is an
instrument, not a spectacle.

## Users

Hobbyist pen-plotter owners (DIY CNC, AxiDraw-style machines). They use
it in a workshop or at a desk, usually with the plotter humming next to
the keyboard. A secondary audience plots on fabric (T-shirts with
fabric markers). They arrive with a drawing and one job: get it onto
paper (or fabric) without fighting software. Skill level ranges from
"first plot ever" to "runs a home workshop"; many arrive knowing GRBL
senders (UGS, Candle, LaserGRBL) and comparing this tool to those.

## Product purpose

A dependency-free web app that converts SVG to GRBL-compatible G-code,
previews toolpaths, and streams the result to the plotter over Web
Serial — plus a standalone controller page (jog, home, DRO, MDI,
probe). Everything runs locally; nothing leaves the browser.

## Brand personality

Friendly maker. Approachable and warm like a good makerspace, but
precise where it matters: the user is about to move a physical pen
across real paper. Capable without being intimidating; slightly
playful without clowning. Workshop-instrument clarity with maker
community warmth.

## Anti-references

- Industrial CNC software: gray bezels, dense toolbars, Windows-98
  vibes, intimidating warning sprawl.
- SaaS dashboard clichés: gradient hero metrics, glassy cards, filler
  empty states.
- Over-warned safety culture: constant red banners that train users to
  ignore real warnings.

## Strategic design principles

1. **The plot is the star.** Preview and G-code are the center of
   gravity; chrome supports, never competes.
2. **Physical consequences are one glance away.** Anything that moves
   the pen or spends paper must show its effect (feeds, Z heights,
   work area) clearly before the user commits.
3. **First plot in under a minute.** A new user goes from landing to a
   plotted line with no docs; the default example exists so no screen
   is ever empty.
4. **Honest machine state.** Connection, machine state and progress
   mirror the real plotter; never fake progress, never hide alarms.

## Accessibility

Baseline: keyboard-operable, visible focus, safe contrast, labeled
controls. Reduced-motion support is desirable (play-through animation).
No full screen-reader certification targeted today.
