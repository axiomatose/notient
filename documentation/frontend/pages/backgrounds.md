# Backgrounds

**Status:** ✅ Implemented | 26 backgrounds (18 light, 8 dark); Mac and iPhone

## Overview
Per-device page background, chosen separately for light and dark mode in Settings; `None` by default.

## Key Details
- **Source:** opensourceui.in background gradients, MIT, Copyright (c) 2026 Bidyut Kundu (github.com/bidyut10/opensourceui). Converted by script, not at build time.
- **`app/app.contract`:** `Backdrop(kind)` draws one design to fill its parent; `Glow(color)` is a radial fade; `Dots(color, step, dot)` a dot sheet; `Swatches` is the picker (`background-<light|dark>-<kind>`), showing `backdropThumb(kind)`; `backdropName`.
- **Exact 3 drawing (branch `chore/exact3`):** macOS/iOS take only single linear gradients (one colour fading in and out, or opaque stops) and no SVG `defs`/`pattern`. So:
  - Radial gradient -> stacked see-through SVG ellipses/rings, strength as `opacity` on the parent (faint per-disc alphas round away at 8 bits). Mac flattens a static SVG into one cached picture.
  - Stripes/grids -> one stroke as wide as the box with `stroke-dasharray="1 <gap>"`. Dots -> `stroke-dasharray="0 1"` with round caps; max 1,000 dashes a line.
  - Not used: `box-shadow` glows with a large offset. The Mac host sizes the shadow's bitmap to include the offset (hundreds of MB).
  - Frosted cards use `backgroundMaterial="thin"` instead of `backdrop-filter`.
  - Sand Drift: `Mound` (soft oval), `Ripples` (feathered bands), `Grain` (dots with uneven dash gaps).
- **Swatch thumbnails:** `app/assets/backgrounds/<kind>.png`, 216x156, rendered from the original gradients. Paths must be literal: a computed path is not bundled. A new or changed design needs a new thumbnail.
- **State:** `backdrop` = dark or light choice by `darkNow` (appearance, else `exactViewport().prefersColorScheme`). `app.ts` `loadPrefs` / `saveBackground(scheme, kind)`; store keys `background`, `background-dark`.
- **Placement:** wide: first child of `main`, behind the content and the sidebar; with a background the sidebar is frosted (`backdrop-filter`, translucent fill, `position="relative"`) and `titlebar-left` is clear. Phone: **last** child of each screen (before `header` it removes the native large title), `z-index=-1`, bled -180/-120pt under the bars, grouped list `background-color="transparent"`.
- **Frosted cards:** `app.forma` overrides `-exact-secondary-grouped-background` with a translucent colour (a row's own fill, material or `backdrop-filter` paints over the opaque iOS cell). Tasks home is `inset-grouped`. Wide note, list and template cards use `backdrop-filter` when a background is chosen.
- **Calendar:** month day cells and week day blocks take a translucent fill and soft border when a background is chosen (no `backdrop-filter`: iOS draws it heavy grey).
- **Conversion differences:** blurred blobs are radial fades; small shape blurs dropped; grain opacity ×1.5. Exact limits: 4 `background-image` layers per box, no `background-size`.
