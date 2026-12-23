# Backgrounds

**Status:** ✅ Implemented | 26 backgrounds (18 light, 8 dark); Mac and iPhone

## Overview
Per-device page background, chosen separately for light and dark mode in Settings; `None` by default.

## Key Details
- **Source:** opensourceui.in background gradients, MIT, Copyright (c) 2026 Bidyut Kundu (github.com/bidyut10/opensourceui). Converted by script, not at build time.
- **`app/app.contract`:** `Backdrop(kind)`: one picture stretched to the page (`backdropPicture`, `assets/backgrounds/<kind>.webp`, 1600x1000) and its texture at natural size on top (`backdropTexture`, `<kind>-texture.png|webp`, 2560x1600). `Swatches` is the picker, showing `backdropThumb(kind)`; `backdropName`.
- **Source:** the drawn designs are `tools/backgrounds/app.contract` (`BackdropBase`, `BackdropTexture`, `Glow`, `Dots`, `Mound`, `Grain`, `Ripples`). Edit there, then `bun tools/backgrounds/render.mjs`. Paths in the app must be literal: a computed path is not bundled.
- **Why pictures:** drawn in the app, their dozens of see-through layers doubled WindowServer CPU while scrolling on macOS (5-6 s per 5 s, against 2-3 s with none). As pictures they cost the same as none.
- **Exact 3 limits met on the way:** macOS/iOS take only single linear gradients and no SVG `defs`/`pattern`; faint discs stacked at low alpha round away (put the strength on the parent); a large `box-shadow` offset allocates a bitmap that size.
- Frosted cards use `backgroundMaterial="thin"` instead of `backdrop-filter`.
- **Swatch thumbnails:** `app/assets/backgrounds/<kind>.png`, 216x156, rendered from the original gradients. Paths must be literal: a computed path is not bundled. A new or changed design needs a new thumbnail.
- **State:** `backdrop` = dark or light choice by `darkNow` (appearance, else `exactViewport().prefersColorScheme`). `app.ts` `loadPrefs` / `saveBackground(scheme, kind)`; store keys `background`, `background-dark`.
- **Placement:** wide: first child of `main`, behind the content and the sidebar; with a background the sidebar is frosted (`backdrop-filter`, translucent fill, `position="relative"`) and `titlebar-left` is clear. Phone: **last** child of each screen (before `header` it removes the native large title), `z-index=-1`, bled -180/-120pt under the bars, grouped list `background-color="transparent"`.
- **Frosted cards:** `app.forma` overrides `-exact-secondary-grouped-background` with a translucent colour (a row's own fill, material or `backdrop-filter` paints over the opaque iOS cell). Tasks home is `inset-grouped`. Wide note, list and template cards use `backdrop-filter` when a background is chosen.
- **Calendar:** month day cells and week day blocks take a translucent fill and soft border when a background is chosen (no `backdrop-filter`: iOS draws it heavy grey).
- **Conversion differences:** blurred blobs are radial fades; small shape blurs dropped; grain opacity ×1.5. Exact limits: 4 `background-image` layers per box, no `background-size`.
