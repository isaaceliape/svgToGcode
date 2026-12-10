# Design system

The app is styled through a three-layer CSS custom-property (variable)
system defined at the top of [`styles.css`](../styles.css). It exists so
that pages, components and inline styles all speak the same language —
and so a theme change is one override, not a hunt for hex values.

## The three layers

```
:root {
  1. Primitives   --gray-*, --cyan-*, --pink-*, --space-*, --text-*,
                    --font-*, --radius-*, --dur-*, --ease-out…
  2. Semantic     --color-bg, --color-surface, --color-accent,
                    --color-danger, --canvas-draw, --code-bg…
  3. Component    --button-*, --field-*, --dot-*, --dropzone-*…
}
[data-theme="light"] { …semantic + component overrides… }
```

| Layer | Purpose | Example |
| --- | --- | --- |
| **Primitives** | Raw, context-free scales. Never used directly by components. | `--cyan-400: #22d3ee`, `--space-3: 12px`, `--radius-md: 8px` |
| **Semantic** | Contextual roles that survive re-theming. | `--color-accent: var(--cyan-400)`, `--color-danger: var(--red-400)` |
| **Component** | Knobs for a specific widget, built on semantic tokens. | `--button-primary-bg: var(--color-accent)` |

## Usage rules

1. **Consume semantic or component tokens only.** A component should say
   *what it is* (`--color-danger`), not *which paint* (`--red-400`).
2. **Never hardcode hex/px outside the primitive layer.** If a value is
   missing, add a primitive first, then wire it into a semantic token.
3. **Prefer component tokens for widget-specific knobs** — e.g. the
   button hover border is `--button-hover-border`, so changing it never
   touches the global accent.
4. **Legacy aliases** (`--bg`, `--panel`, `--accent`, `--radius`,
   `--draw`, …) are kept for older inline styles and map onto the
   semantic layer. New code should use the semantic names; the aliases
   are deprecated but still safe.

## Spacing scale (4px base)

| Token | Value | Typical use |
| --- | --- | --- |
| `--space-1` | 4px | icon gaps, tight offsets |
| `--space-1-5` | 6px | jog-pad gaps |
| `--space-2` | 8px | button rows, card gaps |
| `--space-2-5` | 10px | label gaps, DRO gaps |
| `--space-3` | 12px | field spacing, panel padding-y |
| `--space-4` | 16px | panel padding, main gap |
| `--space-5` | 20px | header padding |
| `--space-6` | 24px | page gutter |
| `--space-8` | 32px | main bottom padding |

## Typography

- Fonts: `--font-sans` (UI), `--font-mono` (G-code, log, DRO values, key caps).
- Sizes: `--text-xs` 0.75 → `--text-xl` 1.5rem.
- Weights: `--weight-normal`, `--weight-semibold`.

## Color roles

| Token | Dark | Light | Used for |
| --- | --- | --- | --- |
| `--color-bg` | `#0f1115` | `#f4f5f7` | page background |
| `--color-surface` | `#171a21` | `#ffffff` | panels |
| `--color-surface-2` | `#1e222c` | `#eef0f4` | fields, cards, buttons |
| `--color-border` | `#2a2f3a` | `#d6dae2` | hairlines |
| `--color-text` / `--color-text-muted` | gray-800 / gray-500 | `#16181d` / `#5b6472` | copy |
| `--color-accent` | cyan-400 | cyan-600 | primary actions, focus, links |
| `--color-accent-2` | pink-400 | pink-600 | secondary accents |
| `--color-danger / warning / success / info` | red-400 / amber / green / blue | red-600 / amber / green-600 / blue | status |

### Plot-surface tokens (semantic, themed)

The toolpath canvas and code panels have their own roles so the drawing
stays legible in both themes:

- `--canvas-bg`, `--canvas-draw`, `--canvas-travel`, `--canvas-area`
  (work-area outline), `--canvas-path-dot`
- `--code-bg`, `--code-text` (G-code output + serial log)

## Theming

Dark is the default (`:root`). Light theme is opt-in per page:

```html
<html lang="en" data-theme="light">
```

or at runtime (e.g. a future toggle):

```ts
document.documentElement.dataset.theme = 'light'; // or 'dark'
```

Only the semantic + component layers change; primitives stay fixed, so
both themes derive from one palette.

## Motion

- Durations: `--dur-fast` (120ms, hovers/borders), `--dur-base` (180ms).
- Easing: `--ease-out` for all transitions.
- Focus: `:focus-visible` draws a 2px `--color-focus` outline with offset.

## Extending

When adding a component style:

1. Pick the closest semantic token; only add a component token if the
   widget needs a knob others don't have (see `--dropzone-drag-bg`).
2. Use spacing/radius/type tokens for all measurements.
3. If you need a brand-new color, add it to the primitives as a ramp
   step (`--teal-500`), then decide its semantic role — never reference
   the primitive directly from a rule.
